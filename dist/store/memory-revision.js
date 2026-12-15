// Logical revision excludes recall statistics. Physical row CAS also covers those
// fields via updatedAt. The bounded audit is metadata, not a second memory store.
import {createHash,randomUUID} from 'node:crypto';
import {isValidScope} from './scope-manager.js';

const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const MAX_HISTORY = 12;
export function fail(code,extra={}) {
    throw Object.assign(new Error(code),{memoryIssue:{code,...extra}});
}
export function checkedScope(scope) {
    if (scope === undefined) return undefined;
    if (Array.isArray(scope) && scope.length===1) scope=scope[0]; // dreaming's [scope] form
    if (typeof scope!=='string') fail('INVALID_SCOPE');
    const normalized=scope.toLowerCase().trim().replace(/\s+/g,'-');
    if (!isValidScope(normalized)) fail('INVALID_SCOPE');
    return normalized;
}
export function parseMetadata(value) {
    if (value===undefined || value===null || value==='') return {};
    try {
        for(let i=0; i<2 && typeof value==='string'; i++) value=JSON.parse(value);
    } catch {fail('INVALID_METADATA');}
    if(!value || typeof value!=='object' || Array.isArray(value)) fail('INVALID_METADATA');
    return value;
}
export function revisionOf(r) {
    const md=r.metadata;
    return hash([r.id,r.scope,r.content,r.category,r.importance,r.createdAt,
        md?.sourceRef,md?.sourceType,md?._memoryCorrection?.head]);
}
function checkedString(s,max) {
    if(typeof s!=='string'|| !s.trim() || s.length>max || /[\u0000-\u0008]/.test(s)) fail('INVALID_CORRECTION_FIELD');
    return s;
}
function eventTime(s) {
    if(s===undefined) return;
    const match=typeof s==='string' && s.match(/^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/);
    if(!match || !Number.isFinite(Date.parse(s)) || new Date(match[1]+'T00:00:00Z').toISOString().slice(0,10)!==match[1]) fail('INVALID_EFFECTIVE_AT');
    return new Date(s).toISOString();
}
export function historyOf(record) {
    const audit=record.metadata?._memoryCorrection;
    if(!audit || audit.v!==1) return [];
    return audit.changes.slice(-MAX_HISTORY).map(({at,effectiveAt,fields,reason,sourceRef,previousSourceRef,before,after,previousRevision,revision})=>
        ({at,effectiveAt,fields,reason,sourceRef,previousSourceRef,before,after,previousRevision,revision}));
}
export function prepareCorrection(existing, updates, input, now) {
    const md=existing.metadata;
    const audit=md._memoryCorrection ?? {v:1,changes:[]};
    if(audit.v!==1 || !Array.isArray(audit.changes)) fail('UNKNOWN_AUDIT_FORMAT');
    const prior=revisionOf(existing);
    const reason=input.reason===undefined?undefined:checkedString(input.reason,512);
    const suppliedTime=eventTime(input.effectiveAt);
    const key=input.requestId===undefined?undefined:hash(checkedString(input.requestId,256));
    const signature=hash([updates,reason,suppliedTime,!!input.reembed]);
    if(key) {
        if(input.appendAssets?.length) fail('REQUEST_ID_REQUIRES_SEPARATE_ASSETS');
        const seen=audit.changes.find(e=>e.key===key);
        if(seen) {
            if(seen.signature!==signature) fail('REQUEST_ID_REUSED');
            return {replayed:true,appliedRevision:seen.revision,revision:prior};
        }
    }
    if(input.ifRevision!==undefined && input.ifRevision!==prior) fail('REVISION_CONFLICT',{currentRevision:prior});
    if(updates.scope && updates.scope!==existing.scope && (!input.ifRevision || checkedScope(input.scopeFilter)!==existing.scope))
        fail('SCOPE_CHANGE_REQUIRES_FILTER_AND_REVISION');
    if(updates.metadata?._memoryCorrection!==undefined) fail('RESERVED_METADATA');
    const next={...existing,...updates,metadata:{...md,...updates.metadata}};
    const fields=['scope','content','category','importance'].filter(k=>existing[k]!==next[k]);
    for(const k of Object.keys(updates.metadata??{})) {
        if(JSON.stringify(next.metadata[k])!==JSON.stringify(md[k])) fields.push(k);
    }
    if(input.appendAssets?.length) fields.push('appendAssets');
    if(input.reembed) fields.push('embedding');
    const textChanged=next.content!==existing.content;
    const changesFact=fields.some(k=>['content','scope','category','sourceRef','sourceType'].includes(k));
    if (changesFact && suppliedTime && audit.effectiveAt && suppliedTime<=audit.effectiveAt)
        fail(suppliedTime===audit.effectiveAt?'EFFECTIVE_TIME_CONFLICT':'STALE_EFFECTIVE_TIME',{currentEffectiveAt:audit.effectiveAt});
    const effectiveAt=changesFact ? (suppliedTime ?? (now>audit.effectiveAt?now:audit.effectiveAt??now)) : audit.effectiveAt;
    const stale=input.reembed?false:(textChanged||!!audit.reindexRequired);
    const changed=fields.length>0 || !!key || !!reason;
    if(!changed) return {unchanged:true,revision:prior,fields};
    const header={v:1,head:randomUUID(),effectiveAt,reindexRequired:stale};
    next.metadata._memoryCorrection=header;
    const revision=revisionOf(next);
    const event={at:now,effectiveAt,fields,reason,sourceRef:next.metadata.sourceRef?.toString().slice(0,1024),
        previousSourceRef:md.sourceRef?.toString().slice(0,1024),before:hash(existing.content),after:hash(next.content),
        previousRevision:prior,revision,...(key?{key,signature}:{})};
    header.changes=[...audit.changes.slice(1-MAX_HISTORY),event];
    return {next,fields,textChanged,revision:prior};
}
