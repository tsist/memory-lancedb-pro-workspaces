// The graph contains references to WM tasks in one lane. Never infer links from IDs or directories.
import path from 'node:path';
import { createHash } from 'node:crypto';

export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const active = r => ['planned', 'in_progress', 'blocked'].includes(r.status);
export const passed = r => !!r && (r.status === 'completed' && (!r.outcome || r.outcome === 'success')
    || r.status === 'archived' && r.outcome === 'success');
const live = lease => lease && Date.parse(lease.until) > Date.now();
export function check(ok, code, detail = {}) {
    if (!ok) throw Object.assign(new Error(code), { wm: { success: false, error: code, code, ...detail } });
}
export const clip = (s, n = 110) => String(s ?? '').slice(0, n);
export const summary = r => ({
    task_id: r.task_id, scope: r.scope, goal: clip(r.goal), status: r.status, priority: r.priority,
    owner: clip(r.owner, 64), updated_at: r.updated_at, outcome: r.outcome || undefined,
});
const text = (v, max = 1024) => typeof v === 'string' && v.trim() === v && !!v && v.length <= max && !v.includes('\0');
const array = (value, max, field) => check(Array.isArray(value) && value.length <= max, 'INVALID_ARRAY', { field, max });
const keys = (value, allowed) => {
    check(value && typeof value === 'object' && !Array.isArray(value), 'INVALID_OBJECT');
    for (const key of Object.keys(value)) check(allowed.includes(key), 'UNKNOWN_FIELD', { field: key });
};
const unique = (items, key) => check(new Set(items.map(key)).size === items.length, 'DUPLICATE_ENTRY');
export const fields = ['parentId','order','group','participation','startAfter','acceptAfter','workspaces','documents','gates','acceptance','deliverables','label'];
// Lexical, local paths only. This is task coordination, not an OS file lock or a permission grant.
function canonical(value) {
    check(text(value) && !/^[\\/]{2}/.test(value), 'LOCAL_ABSOLUTE_PATH_REQUIRED');
    if (/^[a-zA-Z]:[\\/]/.test(value)) {
        check(!value.slice(2).includes(':') && !/[. ](?:[\\/]|$)/.test(value.replace(/\.\.(?=[\\/])/g, '')), 'INVALID_WINDOWS_PATH');
        return path.win32.normalize(value).toLowerCase().replaceAll('\\','/').replace(/\/+$/, '') + '/';
    }
    check(value.startsWith('/'), 'LOCAL_ABSOLUTE_PATH_REQUIRED');
    return path.posix.normalize(value).replace(/\/+$/, '') + '/';
}
export function normalize(old, patch) {
    keys(patch, fields);
    const m = { ...old, ...patch };
    if (m.parentId === '') m.parentId = null;
    if (m.parentId !== undefined) check(m.parentId === null || text(m.parentId, 256), 'INVALID_PARENT');
    if (m.order !== undefined) check(Number.isSafeInteger(m.order) && m.order >= 0, 'INVALID_ORDER');
    for (const f of ['label','group','acceptance','deliverables']) {
        if (m[f] !== undefined) check(m[f] === '' || text(m[f], f === 'group' ? 64 : 2048), 'INVALID_TEXT', { field: f });
    }
    if (m.participation !== undefined) check(['required','support','optional','deferred'].includes(m.participation), 'INVALID_PARTICIPATION');
    for (const f of ['startAfter','acceptAfter']) {
        if (!Object.hasOwn(m,f)) continue;
        array(m[f], 512, f);
        check(m[f].every(id => text(id, 256)), 'INVALID_EDGE');
        unique(m[f], id => id);
    }
    for (const f of ['workspaces','documents','gates']) {
        if (m[f] !== undefined) array(m[f], f === 'documents' ? 128 : 32, f);
    }
    for (const w of m.workspaces ?? []) {
        keys(w, ['path','access','label']);
        check(['read','write'].includes(w.access) && (w.label === undefined || text(w.label, 128)), 'INVALID_WORKSPACE');
        canonical(w.path);
    }
    unique(m.workspaces ?? [], w => canonical(w.path));
    for (const d of m.documents ?? []) {
        keys(d, ['uri','role','title','version','supersedes']);
        check(text(d.uri, 2048) && ['current','design','acceptance','handoff','evidence','history'].includes(d.role), 'INVALID_DOCUMENT');
        for (const f of ['title','version','supersedes']) if (d[f] !== undefined) check(text(d[f], 2048), 'INVALID_DOCUMENT');
        check(d.supersedes !== d.uri, 'INVALID_DOCUMENT_LINK');
    }
    unique(m.documents ?? [], d => JSON.stringify([d.uri,d.version,d.role]));
    for (const g of m.gates ?? []) {
        keys(g, ['id','stage','label','version','evidence','evidenceVersion']);
        check(text(g.id, 100) && text(g.label) && text(g.version, 100) && ['start','finish'].includes(g.stage), 'INVALID_GATE');
        if (g.evidence !== undefined || g.evidenceVersion !== undefined) {
            check(text(g.evidence, 2048) && text(g.evidenceVersion, 100), 'INVALID_EVIDENCE');
        }
    }
    unique(m.gates ?? [], g => g.id);
    return m;
}
export function assertLeaseAccess(info, actor) {
    const lease = info?.lease;
    check(!live(lease) || actor === lease.actor, 'LEASE_HELD', { until: lease?.until });
}
export function checkWorkspace(claim, others) {
    const writes = m => (m?.workspaces ?? []).filter(w => w.access === 'write').map(w => canonical(w.path));
    const mine = writes(claim.structure);
    for (const other of others) {
        if (claim.uid === other.uid && claim.scope === other.scope || !live(other.lease)) continue;
        for (const target of writes(other.structure)) {
            check(!mine.some(p => p.startsWith(target) || target.startsWith(p)), 'WORKSPACE_BUSY', {
                until: other.lease.until, ...(claim.scope === other.scope ? { conflict: other.taskId } : {})
            });
        }
    }
}
export function nodesOf(rows, meta) {
    const nodes = new Map();
    for (const r of rows) {
        check(!nodes.has(r.task_id), 'DUPLICATE_TASK_ID', { taskId: r.task_id });
        const info = meta.get(r.id);
        check(!info || info.taskId === r.task_id && info.scope === r.scope, 'IDENTITY_MISMATCH');
        nodes.set(r.task_id, { r, m: info?.structure ?? {}, lease: active(r) ? info?.lease : undefined, children: [] });
    }
    return nodes;
}
// Parent completion waits on required children. All ancestry is acyclic even for optional children.
export function link(nodes) {
    for (const n of nodes.values()) n.children = [];
    for (const [id, n] of nodes) {
        const parent = n.m.parentId;
        if (parent) {
            check(nodes.has(parent), 'MISSING_PARENT', { taskId: id, parent });
            nodes.get(parent).children.push(id);
        }
        for (const dep of deps(n)) check(nodes.has(dep), 'MISSING_DEPENDENCY', { taskId: id, dependency: dep });
    }
    const sorted = ids => ids.sort((a,b) => (nodes.get(a).m.order ?? 1e9) - (nodes.get(b).m.order ?? 1e9) || a.localeCompare(b));
    for (const n of nodes.values()) sorted(n.children);
    function validate(edge, code) {
        const seen = new Set(), trail = new Set();
        function visit(id) {
            if (seen.has(id)) return;
            check(!trail.has(id), code, { taskId: id, path: [...trail, id].slice(-20) });
            check(trail.size < 512, 'GRAPH_DEPTH_EXCEEDED');
            trail.add(id);
            for (const next of edge(nodes.get(id))) visit(next);
            trail.delete(id);
            seen.add(id);
        }
        for (const id of nodes.keys()) visit(id);
    }
    validate(n => n.children, 'PARENT_CYCLE');
    validate(n => [...deps(n), ...required(n, nodes)], 'DEPENDENCY_CYCLE');
    return nodes;
}
const deps = n => [...(n.m.startAfter ?? []), ...(n.m.acceptAfter ?? [])];
const required = (n,nodes) => n.children.filter(id => (nodes.get(id).m.participation ?? 'required') === 'required');
export function collect(nodes, ids, edges) {
    const seen = new Set(), stack = [...ids].reverse();
    while (stack.length) {
        const id = stack.pop();
        if (seen.has(id)) continue;
        seen.add(id);
        stack.push(...edges(nodes.get(id)).slice().reverse());
    }
    return [...seen];
}
export const prerequisites = (nodes, n) => collect(nodes, deps(n), deps);
export const descendants = (nodes, n) => collect(nodes, n.children, child => child.children);

// A prerequisite can become invalid when a descendant is reopened by an older client.
// Never accept an ancestor based solely on an intermediate "completed" flag.
export function verified(n, nodes, cache=new Map()) {
    if (cache.has(n)) return cache.get(n);
    const ok = passed(n.r) && (n.m.gates ?? []).every(g => g.evidence && g.evidenceVersion === g.version)
        && [...deps(n), ...required(n,nodes)].every(id => verified(nodes.get(id),nodes,cache));
    cache.set(n,ok);
    return ok;
}
export function protectDependents(nodes,n,status,outcome) {
    if (!passed(n.r) || passed({...n.r,status,outcome})) return;
    for (const [id,other] of nodes) {
        if (!passed(other.r)) continue;
        if (deps(other).includes(n.r.task_id) || required(other,nodes).includes(n.r.task_id)) {
            check(false,'REOPEN_DEPENDENT_FIRST',{taskId:n.r.task_id,dependent:id,status:other.r.status});
        }
    }
}

export function waits(n, nodes, cache=new Map()) {
    const pending = id => !verified(nodes.get(id),nodes,cache);
    const gates = (n.m.gates ?? []).filter(g => !g.evidence || g.evidenceVersion !== g.version);
    const start = (n.m.startAfter ?? []).filter(pending);
    const accept = (n.m.acceptAfter ?? []).filter(pending);
    const children = required(n,nodes).filter(pending);
    const needsStart = gates.filter(g => g.stage === 'start').map(g => g.id);
    const needsFinish = gates.filter(g => g.stage === 'finish').map(g => g.id);
    const canStart = !(start.length || needsStart.length);
    const canFinish = canStart && !(accept.length || children.length || needsFinish.length);
    return { canStart, canFinish, start, accept, children, needsStart, needsFinish };
}
export function effective(nodes, n) {
    const ancestors = [];
    let cursor = n;
    while (cursor.m.parentId) {
        ancestors.unshift(cursor.m.parentId);
        cursor = nodes.get(cursor.m.parentId);
    }
    const chain = ancestors.map(id => nodes.get(id)).reverse();
    const spaces = n.m.workspaces ?? chain.find(p => p.m.workspaces !== undefined)?.m.workspaces?.map(w => ({...w, access: 'read', inherited: true})) ?? [];
    const inheritedDocs = chain.flatMap(p => (p.m.documents ?? []).filter(d => ['current','acceptance','design'].includes(d.role))
        .map(d => ({...d, inheritedFrom: p.r.task_id})));
    const docs = [...(n.m.documents ?? []), ...inheritedDocs];
    return { ancestors, workspaces: spaces, documents: docs.filter((d,i) => !d.inheritedFrom || docs.findIndex(x => x.uri === d.uri && x.role === d.role) === i) };
}

// Existing plan references are suggestions. They never affect writes, claims or closure until adopted.
export function preview(nodes, mapping = {}) {
    const warnings = [], proposals = new Map(), ambiguous = new Set();
    for (const [parentId, parent] of nodes) {
        const plan = parent.r.plan;
        if (!Array.isArray(plan)) continue;
        plan.forEach((step, order) => {
            const id = step?.taskId;
            if (!id || typeof id !== 'string') return;
            if (!nodes.has(id)) { warnings.push({ code: 'UNRESOLVED_PLAN_REF', parentId, taskId:id }); return; }
            const child = nodes.get(id);
            if (Object.hasOwn(child.m, 'parentId')) {
                if (child.m.parentId !== parentId) warnings.push({ code: 'EXPLICIT_LINK_WINS', taskId:id });
                return;
            }
            if (proposals.has(id)) { ambiguous.add(id); return; }
            const patch = { parentId, order };
            if (typeof step.phase === 'string' && step.phase) {
                patch.group = step.phase;
                if (Object.hasOwn(mapping, step.phase)) patch.participation = mapping[step.phase];
            }
            for (const [key, out] of [['description','label'],['acceptance','acceptance'],['deliverables','deliverables']]) {
                if (typeof step[key] === 'string' && step[key]) patch[out] = step[key].trim();
            }
            if (Array.isArray(step.dependsOn)) patch.acceptAfter = step.dependsOn;
            if (typeof step.gate === 'string' && step.gate) {
                patch.gates = [{ id:'plan-review', stage:'finish', label:step.gate, version:'unreviewed' }];
                warnings.push({ code:'REVIEW_GATE_STAGE_AND_VERSION', taskId:id });
            }
            const delta = Object.fromEntries(Object.entries(patch).filter(([key]) => !Object.hasOwn(child.m,key)));
            proposals.set(id, delta);
        });
    }
    for (const id of ambiguous) {
        proposals.delete(id);
        warnings.push({ code:'MULTIPLE_PLAN_LINKS', taskId:id });
    }
    const apply = subset => {
        const view = new Map([...nodes].map(([id,n]) => [id,{...n,children:[]}]));
        for (const [id, delta] of subset) {
            const n = view.get(id);
            n.m = normalize(n.m, delta);
            n.preview = true;
        }
        return link(view);
    };
    try {
        return { nodes:apply(proposals), proposals, warnings };
    } catch (e) {
        if (!e.wm) throw e;
        // Keep unrelated, well-formed projects visible if an old plan references missing tasks.
        const grouped = new Map();
        for (const entry of proposals) {
            const key = entry[1].parentId;
            if (!grouped.has(key)) grouped.set(key,[]);
            grouped.get(key).push(entry);
        }
        let accepted = new Map(), view = nodes;
        for (const [parentId,entries] of grouped) {
            const batch = new Map([...accepted, ...entries]);
            try { view = apply(batch); accepted = batch; }
            catch (bad) {
                if (!bad.wm) throw bad;
                warnings.push({...bad.wm,parentId,skipped:entries.length});
            }
        }
        return { nodes:view, proposals:accepted, warnings };
    }
}
export function board(nodes, p, warnings = []) {
    if (p.rootId) check(nodes.has(p.rootId), 'TASK_NOT_FOUND', { taskId:p.rootId });
    const root = nodes.get(p.rootId);
    const all = root ? [p.rootId,...descendants(nodes,root)] : [...nodes.keys()];
    const statusCounts = {}, byGroup = {}, cache = new Map();
    const rows = [];
    for (const id of all) {
        const n = nodes.get(id), { r, m } = n;
        const w = waits(n,nodes,cache);
        const deferred = ['optional','deferred'].includes(m.participation);
        const ready = r.status === 'planned' && w.canStart && !live(n.lease) && !deferred && !n.children.length;
        const blocked = active(r) && (!w.canStart || r.status === 'blocked');
        statusCounts[r.status] = (statusCounts[r.status] ?? 0) + 1;
        const group = m.group || '—';
        if (!Object.hasOwn(byGroup, group)) Object.defineProperty(byGroup, group, { value: { total:0, passed:0 }, enumerable:true });
        byGroup[group].total++;
        if (verified(n,nodes,cache)) byGroup[group].passed++;
        const mode = p.filter ?? (root ? 'all' : 'active');
        if (mode === 'active' && !active(r) || mode === 'ready' && !ready || mode === 'blocked' && !blocked ||
            mode === 'roots' && (m.parentId || !active(r)) || mode === 'leased' && !live(n.lease)) continue;
        if (p.group && p.group !== m.group) continue;
        if (p.workspace && !effective(nodes,n).workspaces.some(s => canonical(p.workspace).startsWith(canonical(s.path)))) continue;
        if (p.search && ![r.task_id,r.goal,r.owner,m.label,m.group,...(m.documents ?? []).flatMap(d=>[d.title,d.uri])]
            .some(v => v?.toLowerCase().includes(p.search.toLowerCase()))) continue;
        let progress;
        if (n.children.length && (!m.parentId || id === p.rootId)) {
            const sub = descendants(nodes,n).map(child => nodes.get(child));
            const core = collect(nodes,required(n,nodes),child => required(child,nodes)).map(child => nodes.get(child));
            progress = { total:sub.length, passed:sub.filter(child=>verified(child,nodes,cache)).length,
                required:core.length, requiredPassed:core.filter(child=>verified(child,nodes,cache)).length,
                blocked:sub.filter(child=>active(child.r) && (child.r.status==='blocked' || !waits(child,nodes,cache).canStart)).length,
                leased:sub.filter(child=>live(child.lease)).length, preview:sub.some(child=>child.preview) };
        }
        rows.push({ ...summary(r), label:clip(m.label) || undefined, parentId:m.parentId, group:m.group, participation:m.participation, progress,
            preview:n.preview, children:n.children.length, childrenPassed:n.children.filter(c => verified(nodes.get(c),nodes,cache)).length,
            ready, waitingStart:[...w.start,...w.needsStart], waitingAcceptance:[...w.accept,...w.needsFinish],
            requiredChildrenPending:w.children.length, claimedUntil:live(n.lease) ? n.lease.until : undefined });
    }
    if (!root) rows.sort((a,b) => Number(!!a.parentId)-Number(!!b.parentId) || b.updated_at.localeCompare(a.updated_at) || a.task_id.localeCompare(b.task_id));
    const offset = p.offset ?? 0, limit = p.limit ?? 30;
    check(Number.isInteger(offset) && offset >= 0 && Number.isInteger(limit) && limit >= 1 && limit <= 100, 'INVALID_PAGE');
    return { success:true, scope:p.scope, rootId:p.rootId, statusCounts, byGroup, rootPrerequisites:root ? prerequisites(nodes,root) : undefined,
        total:rows.length, hasMore:rows.length > offset + limit, tasks:rows.slice(offset,offset+limit),
        warningCount:warnings.length, warnings:warnings.slice(0,20) };
}
