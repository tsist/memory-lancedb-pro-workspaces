// Local LanceDB coordination for the WM table. No task status, progress or artifacts are copied here.
import { createServer } from 'node:net';
import { realpath, open, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { Field, Schema, Utf8 } from 'apache-arrow';
import { active, assertLeaseAccess, board, check, checkWorkspace, clip, digest, effective, link, nodesOf,
    normalize, prerequisites, preview, protectDependents, summary, waits } from './wm-graph.js';

const idOf = (scope, kind, key) => digest([scope,kind,key]);
const esc = s => String(s).replaceAll("'", "''");
const select = ['id','scope','task_id','goal','status','priority','owner','updated_at','outcome'];
const statusLive = l => l && Date.parse(l.until) > Date.now();
const arrays = ['decisions','plan','learnings','artifacts','next_actions','blockers','risks'];
const revision = (record,info) => digest([record,info?.revision ?? '']);
const parse = raw => typeof raw === 'string' ? JSON.parse(raw) : raw;
const sortRecent = (a,b) => b.updated_at.localeCompare(a.updated_at) || a.task_id.localeCompare(b.task_id);
const error = (code,detail={}) => ({ success:false, error:code, code, ...detail });

// One short writer section per local DB/table covers read -> validate -> commit, including two-way edge races.
// A Windows named pipe is released on process exit. No server requests or user data are ever accepted.
async function lock(dbPath, name) {
    check(!/^[a-z]+:\/\//i.test(dbPath), 'LOCAL_DATABASE_REQUIRED');
    const dir = await realpath(dbPath);
    const key = digest([process.platform === 'win32' ? dir.toLowerCase() : dir,name]);
    const until = Date.now() + 15000;
    for (;;) {
        try {
            if (process.platform === 'win32') {
                const server = createServer(socket => socket.destroy());
                await new Promise((resolve,reject) => {
                    server.once('error', reject);
                    server.listen({ path:'\\\\.\\pipe\\memory-wm-' + key, exclusive:true }, resolve);
                });
                return () => new Promise(resolve => server.close(resolve));
            }
            const file = path.join(dir,'.wm-' + key + '.lock');
            const handle = await open(file,'wx',0o600);
            return async () => { await handle.close(); await unlink(file); };
        } catch (err) {
            if (!['EADDRINUSE','EEXIST'].includes(err.code)) throw err;
            check(Date.now() < until, 'WRITER_BUSY');
            await delay(8 + Math.random()*25);
        }
    }
}
const contextId = opts => {
    if (!opts?.contextKey) return undefined;
    check(typeof opts.contextKey === 'string' && opts.contextKey.length <= 256 && opts.contextKey.trim().length, 'INVALID_CONTEXT');
    return digest([opts.lane ?? '', opts.contextKey]);
};
function current(record, info) {
    return { ...record, revision:revision(record,info), structure:info?.structure ?? {},
        claimedUntil:active(record) && statusLive(info?.lease) ? info.lease.until : undefined, organizedAt:info?.updatedAt };
}
function expectVersion(record, info, expected, required = false) {
    const latest = revision(record,info);
    if (required) check(expected, 'REVISION_REQUIRED', { taskId:record.task_id, revision:latest });
    if (expected !== undefined) check(latest === expected, 'REVISION_CONFLICT', { taskId:record.task_id, revision:latest });
}
export function coordinateStore(base,config,handles) {
    const tableName = config.tableName + '_coordination';
    let control;
    const openControl = async (create=false) => {
        if (control) return control;
        const { db } = handles();
        if ((await db.tableNames({limit:10000})).includes(tableName)) control = await db.openTable(tableName);
        else if (create) {
            const schema = new Schema(['id','scope','kind','payload'].map(k => new Field(k,new Utf8(),false)));
            control = await db.createEmptyTable(tableName,schema,{existOk:true});
        }
        return control;
    };
    async function queryControl(where) {
        const t = await openControl();
        if (!t) return [];
        const rows = await t.query().where(where).toArray();
        const ids = new Set();
        return rows.map(r => {
            check(!ids.has(r.id), 'DUPLICATE_COORDINATION_ROW');
            ids.add(r.id);
            const value = JSON.parse(r.payload);
            check(value && value.v === 1 && r.scope === value.scope && r.id === idOf(r.scope,r.kind,value.uid), 'INVALID_COORDINATION_ROW');
            return value;
        });
    }
    const infoFor = async (scope,uid,kind='task') => (await queryControl("id = '" + idOf(scope,kind,uid) + "'"))[0];
    const infos = async scope => queryControl("kind = 'task'" + (scope ? " AND scope = '" + esc(scope) + "'" : ''));
    async function persist(items,kind='task') {
        const t = await openControl(true);
        const rows = items.map(item => ({ id:idOf(item.scope,kind,item.uid), scope:item.scope, kind, payload:JSON.stringify(item) }));
        const res = await t.mergeInsert('id').whenMatchedUpdateAll().whenNotMatchedInsertAll().execute(rows);
        check(res.numInsertedRows + res.numUpdatedRows === rows.length, 'COORDINATION_WRITE_MISMATCH');
    }
    const toInfo = (r, prev, structure, lease=prev?.lease) => ({ v:1, uid:r.id, scope:r.scope, taskId:r.task_id,
        revision:randomUUID(), updatedAt:new Date().toISOString(), structure, lease });
    async function project(scope,plans=false) {
        await base.initialize();
        let q = handles().table.query().select(plans ? [...select,'plan'] : select);
        if (scope) q = q.where("scope = '" + esc(scope) + "'");
        const rows = await q.toArray();
        return rows.map(r => ({...Object.fromEntries(select.map(k => [k,r[k]])), ...(plans ? {plan:parse(r.plan || '[]')} : {})}));
    }
    async function graph(scope, plans=false, mapping) {
        const rows = await project(scope,plans);
        const meta = new Map((await infos(scope)).map(m => [m.uid,m]));
        const nodes = link(nodesOf(rows,meta));
        return plans ? { ...preview(nodes, mapping), meta } : { nodes, meta };
    }
    const safe = async fn => {
        try { await base.initialize(); return await fn(); }
        catch (e) { if (e.wm) return e.wm; throw e; }
    };
    const write = fn => safe(async () => {
        const unlock = await lock(config.dbPath,config.tableName);
        try { return await fn(); } finally { await unlock(); }
    });
    async function fetch(scope,id) {
        const record = await base.getByTaskId(scope,id);
        check(record, 'TASK_NOT_FOUND', { taskId:id });
        const info = await infoFor(scope,record.id);
        if (info) check(info.taskId === id, 'IDENTITY_MISMATCH');
        return {record,info};
    }
    function assertMutable(record,info,options) {
        check(record.status !== 'archived', 'ARCHIVED', {error:'task is archived (read-only)'});
        if (active(record)) assertLeaseAccess(info,contextId(options));
    }
    const validParent = (nodes,node,old) => {
        const parent = node.m.parentId;
        const changed = parent !== old?.parentId || (node.m.participation ?? 'required') !== (old?.participation ?? 'required');
        if (changed) for (const id of [parent,old?.parentId]) {
            if (id) check(active(nodes.get(id).r), 'PARENT_CLOSED', { parent:id });
        }
    };
    function transition(nodes,n,status,outcome) {
        if (status === 'in_progress' && status !== n.r.status) {
            const state = waits(n,nodes);
            check(state.canStart, 'START_BLOCKED', state);
        }
        if (status === 'completed' || status === 'archived' && outcome === 'success') {
            const state = waits(n,nodes);
            check(state.canFinish, 'ACCEPTANCE_BLOCKED', state);
        }
        if (status === 'archived') {
            const children = n.children.filter(id => active(nodes.get(id).r) && (nodes.get(id).m.participation ?? 'required') === 'required');
            check(!children.length,'OPEN_CHILDREN',{children});
        }
    }
    async function change(action,scope,id,patch,options) {
        check(id,'TASK_ID_REQUIRED');
        let {record,info} = await fetch(scope,id);
        if (action==='archive' && record.status==='archived') return error('ARCHIVED',{error:'task already archived'});
        assertMutable(record,info,options);
        expectVersion(record,info,options?.ifRevision,action==='update' && arrays.some(k => patch[k] !== undefined));
        if (action === 'update') check(patch.status !== 'archived', 'USE_ARCHIVE');
        if (action === 'archive') {
            const terminal = patch.status ?? (record.status === 'abandoned' ? 'abandoned' : 'completed');
            check(!(terminal === 'abandoned' && (patch.outcome ?? record.outcome) === 'success'), 'INVALID_OUTCOME');
            patch = {...patch,status:terminal};
        }
        if (action==='archive' || action==='update' && (patch.status || patch.outcome !== undefined)) {
            const {nodes} = await graph(scope);
            const n = nodes.get(id);
            const nextStatus = action==='archive' ? 'archived' : (patch.status ?? record.status);
            const nextOutcome = patch.outcome ?? record.outcome;
            protectDependents(nodes,n,nextStatus,nextOutcome);
            transition(nodes,n,nextStatus,nextOutcome);
        }
        if (!active(record) && info?.lease) {
            info = toInfo(record,info,info.structure,null);
            await persist([info]);
        }
        const res = await base[action](scope,id,patch);
        if (res.success && !active(res.record) && info?.lease) {
            const released = toInfo(record,info,info.structure,null);
            try { await persist([released]); info = released; }
            catch { res.warning = 'TASK_COMMITTED_CLAIM_CLEANUP_PENDING'; }
        }
        return res.success ? { ...res,record:current(res.record,info) } : res;
    }
    return {
        ...base,
        async close() { control?.close(); control = undefined; await base.close(); },
        create: input => write(async () => {
            if (!input.structure) return decorate(await base.create(input));
            check(input.task_id && input.scope && input.goal,'TASK_ID_SCOPE_GOAL_REQUIRED');
            const { nodes } = await graph(input.scope);
            check(!nodes.has(input.task_id),'TASK_EXISTS');
            const r = { ...input, id:randomUUID(), status:input.status ?? 'planned' };
            const n = { r:{...r,status:'planned'}, m:normalize({},input.structure),children:[] };
            nodes.set(r.task_id,n);
            link(nodes);
            validParent(nodes,n);
            check(['planned','in_progress'].includes(r.status),'INVALID_INITIAL_STATUS');
            transition(nodes,n,r.status);
            // Publish the base row last. A failed base insert can leave an unreachable metadata UID, never a detached child.
            const info = toInfo(r,undefined,n.m);
            await persist([info]);
            return decorate(await base.create(input,r.id),info);
        }),
        importRecord: (r,opts) => write(() => base.importRecord(r,opts)),
        update: (scope,id,patch,opts) => write(() => change('update',scope,id,patch,opts)),
        append: (scope,id,patch,opts) => write(() => change('append',scope,id,patch,opts)),
        archive: (scope,id,patch={},opts) => write(() => change('archive',scope,id,patch,opts)),
        async getByTaskId(scope,id) {
            await base.initialize();
            const r = await base.getByTaskId(scope,id);
            return r ? current(r,await infoFor(scope,r.id)) : null;
        },
        async getActive(scope) {
            const rows = (await project(scope)).filter(active);
            return rows.length === 1 ? this.getByTaskId(scope,rows[0].task_id) : null;
        },
        resolve: (scope,p) => safe(async () => {
            let taskId = p.taskId;
            if (!taskId) {
                const ctx = contextId(p);
                const pinned = ctx && await infoFor(scope,ctx,'focus');
                if (pinned?.taskId) {
                    const target = await base.getByTaskId(scope,pinned.taskId);
                    check(target && target.id === pinned.target && active(target), 'STALE_FOCUS', { taskId:pinned.taskId });
                    taskId = pinned.taskId;
                } else {
                    const rows = (await project(scope)).filter(active).sort(sortRecent);
                    if (!rows.length) return {success:true,empty:true,scope,message:'no active task in this lane'};
                    if (rows.length > 1) return error('AMBIGUOUS_TASK',{scope,total:rows.length,candidates:rows.slice(0,12).map(summary),
                        hint:'Use memory_wm_board to filter tasks, then specify taskId or bind a context with memory_wm_focus.'});
                    taskId = rows[0].task_id;
                }
            }
            const {record,info} = await fetch(scope,taskId);
            const full = current(record,info);
            if (p.field) {
                check(arrays.includes(p.field), 'INVALID_FIELD');
                const values = record[p.field], start = p.offset ?? 0, limit = p.limit ?? 20;
                check(Number.isSafeInteger(start) && start >= 0 && Number.isInteger(limit) && limit>=1 && limit<=100,'INVALID_PAGE');
                return {success:true,taskId,revision:full.revision,field:p.field,total:values.length,
                    items:values.slice(start,start+limit),hasMore:values.length > start+limit};
            }
            if (p.view === 'resume') {
                const {nodes, warnings} = await graph(scope,p.previewPlan !== false);
                const n = nodes.get(taskId);
                const counts = Object.fromEntries(arrays.map(k => [k,record[k].length]));
                return { success:true,record:{ ...summary(record),revision:full.revision,source:record.source,
                    current_step: record.current_step, notes:clip(record.notes,900), next_actions:record.next_actions.slice(0,5),
                    blockers:record.blockers.slice(-5), decisions:record.decisions.slice(-3), counts,
                    structure:full.structure, previewStructure:n.preview ? n.m : undefined, claimedUntil:full.claimedUntil,
                    ...effective(nodes,n), children:n.children, prerequisites:prerequisites(nodes,n), waits:waits(n,nodes) },
                    warnings:warnings?.filter(w => w.taskId === taskId).slice(0,10) };
            }
            return { success:true, record:full };
        }),
        focus: (scope,p) => write(async () => {
            const uid = contextId(p);
            check(uid,'CONTEXT_REQUIRED');
            check(p.clear === true ? !p.taskId : !!p.taskId,'SPECIFY_TASK_OR_CLEAR');
            const r = p.clear ? null : (await fetch(scope,p.taskId)).record;
            check(!r || active(r),'FOCUS_NOT_ACTIVE');
            await persist([{v:1,scope,uid,taskId:r?.task_id,target:r?.id}], 'focus');
            return {success:true,scope,taskId:r?.task_id,cleared:!r};
        }),
        board: (scope,p={}) => safe(async () => {
            const { nodes,warnings,proposals } = await graph(scope,p.previewPlan !== false,p.groupRoles);
            const result = board(nodes,{...p,scope},warnings);
            if (p.propose) {
                check(p.rootId && proposals,'PREVIEW_AND_ROOT_REQUIRED');
                const changes = [];
                for (const [taskId,patch] of proposals) {
                    if (patch.parentId !== p.rootId || nodes.get(taskId).r.status === 'archived') continue;
                    const {record,info} = await fetch(scope,taskId);
                    const parent = nodes.get(p.rootId).r;
                    changes.push({taskId,ifRevision:revision(record,info),ifPlan:digest([parent.id,parent.plan]),patch});
                }
                result.changes = changes;
            }
            return result;
        }),
        organize: (scope,p) => write(async () => {
            check(Array.isArray(p.changes) && p.changes.length && p.changes.length <= 128,'INVALID_CHANGESET');
            const {nodes} = await graph(scope);
            const ids = new Set(), updates = [], receipts = [], planVersions = new Map();
            for (const item of p.changes) {
                const {taskId,ifRevision,patch} = item;
                check(taskId && !ids.has(taskId), 'DUPLICATE_OR_MISSING_TARGET');
                if (item.ifPlan !== undefined) {
                    check(patch?.parentId, 'PLAN_PARENT_REQUIRED');
                    if (!planVersions.has(patch.parentId)) {
                        const parent = (await fetch(scope,patch.parentId)).record;
                        planVersions.set(patch.parentId,digest([parent.id,parent.plan]));
                    }
                    check(planVersions.get(patch.parentId) === item.ifPlan, 'PLAN_CHANGED', { parentId:patch.parentId });
                }
                ids.add(taskId);
                const {record,info} = await fetch(scope,taskId);
                assertMutable(record,info,p);
                expectVersion(record,info,ifRevision,p.dryRun === false);
                const n = nodes.get(taskId);
                n.m = normalize(n.m,patch);
                const next = toInfo(record,info,n.m);
                updates.push(next);
                receipts.push({taskId,revision:revision(record,p.dryRun === false ? next : info)});
            }
            link(nodes);
            const all = await infos();
            for (const item of updates) {
                const n = nodes.get(item.taskId);
                validParent(nodes,n,all.find(m => m.uid === item.uid && m.scope === scope)?.structure);
                if (statusLive(item.lease)) checkWorkspace(item,[...all.filter(m=>m.scope!==scope || !ids.has(m.taskId)),...updates]);
                if (n.r.status === 'completed') transition(nodes,n,'completed',n.r.outcome);
            }
            if (p.dryRun === false) await persist(updates);
            return {success:true,dryRun:p.dryRun !== false,tasks:receipts};
        }),
        claim: (scope,p) => write(async () => {
            const actor = contextId(p);
            check(actor,'CONTEXT_REQUIRED');
            const {record,info} = await fetch(scope,p.taskId);
            const action = p.action ?? 'acquire';
            check(['acquire','release','renew'].includes(action),'INVALID_ACTION');
            assertLeaseAccess(info,actor);
            expectVersion(record,info,p.ifRevision);
            if (action !== 'acquire') check(statusLive(info?.lease) && info.lease.actor === actor,'LEASE_NOT_OWNED');
            let lease = null;
            if (action !== 'release') {
                check(active(record) && record.status !== 'blocked', 'NOT_CLAIMABLE');
                const duration = p.minutes ?? 30;
                check(Number.isInteger(duration) && duration >= 1 && duration <= 480,'INVALID_DURATION');
                const { nodes } = await graph(scope);
                const n = nodes.get(record.task_id);
                const state = waits(n,nodes);
                check(state.canStart,'START_BLOCKED', state);
                lease = { actor, until:new Date(Date.now()+duration*60000).toISOString() };
            }
            const next = toInfo(record,info,info?.structure ?? {},lease);
            if (lease) {
                const live = new Set((await project()).filter(active).map(r=>idOf(r.scope,'task',r.id)));
                checkWorkspace(next,(await infos()).filter(m=>live.has(idOf(m.scope,'task',m.uid))));
            }
            await persist([next]);
            return { success:true,scope,taskId:p.taskId,action,until:lease?.until,revision:revision(record,next) };
        }),
        async list(options={}) {
            const filtered = (await project(options.scope))
                .filter(r => options.status ? r.status === options.status : options.excludeArchived === false || r.status !== 'archived')
                .sort(sortRecent);
            const offset = options.offset ?? 0, limit = Math.min(options.limit ?? 20,100);
            const page = filtered.slice(offset,offset+limit);
            const tasks = [];
            for (const r of page) tasks.push(options.summary ? summary(r) : await this.getByTaskId(r.scope,r.task_id));
            return {tasks,total:filtered.length,hasMore:filtered.length>offset+limit,success:true};
        },
        async laneOverview() {
            const lanes = new Map();
            for (const r of (await project()).sort(sortRecent)) {
                const s = lanes.get(r.scope) ?? {scope:r.scope,active:0,archived:0,closed:0,latestActive:null};
                if (active(r)) { s.active++; s.latestActive ??= summary(r); }
                else if (r.status === 'archived') s.archived++;
                else s.closed++;
                lanes.set(r.scope,s);
            }
            return {lanes:[...lanes.values()].sort((a,b)=>a.scope.localeCompare(b.scope)),success:true};
        }
    };
    function decorate(res,info) { return res.success ? {...res,record:current(res.record,info)} : res; }
}
