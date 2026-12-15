// Modified for Memory LanceDB Pro · Workspaces by tsist (2026). See NOTICE and MODIFICATIONS.md.
/**
 * Working Memory（工作任务）Tools - memory_wm_* 多任务工具
 *
 * 通过工具工厂绑定调用者车道（ctx.agentId → agent:<id>），实现：
 * - 写入隔离：非授权 agent 只能写自己的车道
 * - 跨车道只读：显式传 scope 可查看他人车道
 * - 主 Agent 代管：crossAgentWriteAllowlist（默认 ["main"]）可跨车道写
 *
 * 注册路径：register.js → registerWmTools(registerTool, deps)
 * 工厂返回 null 时宿主跳过该工具（enabled=false 灰度开关）。
 */
import {
    getWorkingMemoryStore,
} from '../store/working-memory-store.js';

/** 与 hooks/auto-memory.js normalizeAgentId 保持一致（去掉前导非字母数字） */
function normalizeAgentId(agentId) {
    if (!agentId) return undefined;
    return agentId.replace(/^[^a-zA-Z0-9]+/, '');
}

/** ctx.agentId → 车道 scope；缺失时降级 defaultScope，保证工具可用 */
export function resolveLane(ctx, config) {
    const id = normalizeAgentId(ctx?.agentId);
    return id ? `agent:${id.toLowerCase()}` : (config?.defaultScope ?? 'default');
}

/** 是否在跨车道写白名单（主 Agent 代管权） */
export function isAdminLane(ctx, config) {
    const id = normalizeAgentId(ctx?.agentId)?.toLowerCase();
    if (!id) return false;
    const allow = config?.workingMemory?.crossAgentWriteAllowlist ?? ['main'];
    return allow.map((s) => String(s).toLowerCase()).includes(id);
}

/**
 * 写操作车道断言：目标 scope 必须等于本车道，除非在白名单内。
 * @returns {{scope: string, error?: string}}
 */
export function assertLaneWritable(lane, isAdmin, targetScope) {
    const scope = targetScope ?? lane;
    if (scope !== lane && !isAdmin) {
        return { scope, error: `lane isolation: cannot write scope "${scope}" from lane "${lane}" (read is allowed via memory_wm_get/memory_wm_list)` };
    }
    return { scope };
}

// ============================================================================
// YAML 输出（保持文件层人工可读传统，仅支持本域数据类型）
// ============================================================================
function yamlScalar(value) {
    if (value === null || value === undefined) return '""';
    if (typeof value === 'number' || typeof value === 'boolean') return String(value);
    const s = String(value);
    if (s === '') return '""';
    if (/[:#\n"'\[\]{}]|^\s|\s$/.test(s)) return JSON.stringify(s);
    return s;
}

function toYaml(value, indent = '') {
    if (Array.isArray(value)) {
        if (value.length === 0) return ' []';
        return '\n' + value.map((item) => {
            if (item !== null && typeof item === 'object') {
                const entries = Object.entries(item);
                const first = entries[0];
                const rest = entries.slice(1);
                let out = `${indent}- ${first ? `${first[0]}: ${yamlScalar(first[1])}` : ''}`;
                for (const [k, v] of rest) {
                    out += `\n${indent}  ${k}: ${yamlScalar(v)}`;
                }
                return out;
            }
            return `${indent}- ${yamlScalar(item)}`;
        }).join('\n');
    }
    if (value !== null && typeof value === 'object') {
        return '\n' + Object.entries(value)
            .map(([k, v]) => `${indent}${k}:${toYaml(v, indent + '  ')}`)
            .join('\n');
    }
    return ` ${yamlScalar(value)}`;
}

export function recordToYaml(record) {
    return Object.entries(record)
        .map(([k, v]) => `${k}:${toYaml(v, '  ')}`)
        .join('\n');
}

// ============================================================================
// 工具工厂
// ============================================================================
function textResult(result) {
    return { content: [{ type: 'text', text: typeof result === 'string' ? result : JSON.stringify(result, null, 2) }], details: result };
}

const str = {type:'string'}, flag = {type:'boolean'}, id = {type:'string',minLength:1};
const one = (...values) => ({type:'string',enum:values});
const array = items => ({type:'array',items});
const obj = (properties,...required) => ({type:'object',properties,required});
const integer = (minimum,maximum) => ({type:'integer',minimum,maximum});
const strings = array(str);
const partial = { plan:array({type:'object'}), decisions:strings, learnings:strings, risks:strings,
    blockers:strings, artifacts:strings, nextActions:strings, notes:str };
const outcomes = ['success','partial','failure','cancelled'];
const shared = {scope:{...id,description:'Lane, defaults to the current agent. Other lanes are read-only except for configured admins.'}};
const session = {contextKey:{...id,description:'Stable, unique per thread or worker. Required for focus/claims when host has no thread ID. Never a secret.'}};
const expected = {ifRevision:{...id,description:'Use the revision from get. Required for array replacements. On conflict re-read and reconcile.'}};
const task = {taskId:id};
const page = {offset:integer(0,10000000),limit:integer(1,100)};
const priority = one('low','medium','high','critical');
const structure = obj({
    parentId:{...str,description:'Parent in this lane. Empty string detaches and suppresses plan previews.'},
    label:str, order:integer(0,1000000), group:str, participation:one('required','support','optional','deferred'),
    startAfter:{...strings,description:'Task IDs required to start or claim.'},
    acceptAfter:{...strings,description:'Task IDs required for completion, not preparation.'},
    acceptance:str,deliverables:str,
    workspaces:array(obj({path:id,access:one('read','write'),label:str},'path','access')),
    documents:array(obj({uri:id,role:one('current','design','acceptance','handoff','evidence','history'),
        title:str,version:str,supersedes:str},'uri','role')),
    gates:array(obj({id,stage:one('start','finish'),label:id,version:id,evidence:str,evidenceVersion:str},
        'id','stage','label','version')),
});
const fieldMap = {currentStep:'current_step',nextActions:'next_actions'};
const patch = (p,fields) => Object.fromEntries(Object.keys(fields).filter(k=>p[k]!==undefined).map(k=>[fieldMap[k] ?? k,p[k]]));
const editable = { ...partial,goal:str,status:one('planned','in_progress','blocked','completed','abandoned'),
    priority,currentStep:{type:'number'},outcome:one(...outcomes,'') };
const properties = {
    get:obj({...shared,...task,...session,format:one('json','yaml'),view:one('full','resume'),previewPlan:flag,
        field:one('artifacts','plan','decisions','learnings','risks','blockers','next_actions'),...page}),
    create:obj({...shared,...task,goal:id,status:one('planned','in_progress'),priority,source:str,owner:str,
        plan:partial.plan,notes:str,structure},'taskId','goal'),
    update:obj({...shared,...task,...session,...expected,...editable},'taskId'),
    append:obj({...shared,...task,...session,...expected,...partial},'taskId'),
    list:obj({...shared,...page,view:one('summary','full'),scopes:flag,
        status:one('planned','in_progress','blocked','completed','abandoned','archived')}),
    archive:obj({...shared,...task,...session,...expected,notes:str,outcome:one(...outcomes),
        status:one('completed','abandoned')},'taskId'),
    board:obj({...shared,...page,rootId:id,filter:one('active','all','ready','blocked','leased','roots'),
        group:str,workspace:str,search:str,previewPlan:flag,propose:flag,
        groupRoles:{type:'object',description:'Optional map of plan phase names to required/support/optional/deferred.'}}),
    focus:obj({...task,...session,clear:flag}),
    organize:obj({...shared,...session,dryRun:flag,changes:array(obj({taskId:id,ifRevision:id,ifPlan:id,patch:structure},'taskId','patch'))},'changes'),
    claim:obj({...shared,...task,...session,...expected,action:one('acquire','renew','release'),minutes:integer(1,480)},'taskId'),
};
const descriptions = {
    get:'Resume a task by taskId, focus or unique active candidate. Use view=resume for dependencies, workspace, docs, counts and revision. Use field and offset for long arrays. Ambiguity returns candidates.',
    create:'Create a top-level goal or child task in the same lane. Use structure to set parentId, dependencies, documents, workspaces and versioned review gates.',
    update:'Patch a named task. Replacing any array requires ifRevision. Use append for incremental entries.',
    append:'Append to a named task without replacing existing arrays. Optional notes replaces the scalar.',
    list:'List compact task summaries by lane/status (full records via view=full). Use scopes=true for lane counts.',
    archive:'Archive only the named task after validating required fields and required children. Never cascades.',
    board:'Browse WM roots, ordered subtrees, readiness, blocked tasks, active leases and progress. Plan references marked preview are read-only proposals. Set rootId and propose=true to review adoption changes.',
    focus:'Bind this thread or explicit contextKey to an active task for reads. Use clear=true to unbind. Mutations always require explicit task IDs.',
    organize:'Validate or apply a batch of same-lane task relationships, workspaces, document links and gates. Default dryRun=true. To commit, supply dryRun=false and ifRevision per task. Arrays replace. Evidence must refer to the reviewed version.',
    claim:'Acquire/renew/release the named task for this context (1–480 minutes, default 30). Active claims exclude overlapping declared write directories. Advisory only, no OS file locks.',
};

function createTool(action,binding) {
    const read = ['get','list','board'].includes(action);
    return {
        name:'memory_wm_'+action,description:descriptions[action],parameters:properties[action],
        execute: async (params={}) => {
            const scope = params.scope ?? binding.lane;
            if (typeof scope !== 'string' || !scope.trim()) return textResult({success:false,error:'invalid scope'});
            if (!read) {
                const {error} = assertLaneWritable(binding.lane,action !== 'focus' && binding.isAdmin,scope);
                if (error) return textResult({success:false,error});
            }
            const p = {...params,lane:binding.lane,contextKey:params.contextKey ?? binding.contextKey};
            if (properties[action].required.includes('taskId') && !(typeof p.taskId === 'string' && p.taskId.trim())) {
                return textResult({success:false,code:'TASK_ID_REQUIRED',error:'taskId is required. Use memory_wm_board to select the task.'});
            }
            const store = getWorkingMemoryStore();
            let result;
            switch (action) {
                case 'get':
                    result = await store.resolve(scope,p);
                    if (result.record && p.format === 'yaml') return {content:[{type:'text',text:recordToYaml(result.record)}],details:result};
                    break;
                case 'create':
                    if (typeof p.goal !== 'string' || !p.goal.trim()) return textResult({success:false,error:'goal required'});
                    result = await store.create({ task_id:p.taskId,scope,goal:p.goal,status:p.status ?? 'planned',
                        priority:p.priority ?? 'medium',owner:p.owner ?? binding.lane,source:p.source ?? '',
                        plan:p.plan,notes:p.notes,structure:p.structure });
                    break;
                case 'append': result = await store.append(scope,p.taskId,patch(p,partial),p); break;
                case 'update': {
                    const changes = patch(p,editable);
                    result = Object.keys(changes).length ? await store.update(scope,p.taskId,changes,p) : {success:false,error:'no patch fields provided'};
                    break;
                }
                case 'archive': result = await store.archive(scope,p.taskId,patch(p,{status:1,outcome:1,notes:1}),p); break;
                case 'list':
                    result = p.scopes ? { ...await store.laneOverview(),yourLane:binding.lane }
                        : { ...await store.list({scope,status:p.status,limit:p.limit,offset:p.offset,summary:p.view!=='full'}),scope };
                    break;
                default: result = await store[action](scope,p);
            }
            return textResult(result);
        },
    };
}

export function registerWmTools(registerTool,deps) {
    for (const action of Object.keys(properties)) {
        registerTool(ctx => {
            const config = deps.getConfig();
            if (config?.workingMemory?.enabled === false) return null;
            return deps.adapt(createTool(action,{lane:resolveLane(ctx,config), isAdmin:isAdminLane(ctx,config),
                contextKey:ctx?.sessionKey || ctx?.threadId || undefined}));
        },{name:'memory_wm_'+action});
    }
}
