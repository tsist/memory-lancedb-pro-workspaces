// Modified for Memory LanceDB Pro · Workspaces by tsist (2026). See NOTICE and MODIFICATIONS.md.
// Same-ID corrections. The storage layer owns revision checks and the matched-only conditional write.
import {checkedScope,fail,historyOf} from '../store/memory-revision.js';
import { getStoreInstance } from './store.js';
import { getAssetStore, } from '../store/asset-store.js';
/**
 * Build memory path from scope and id.
 */
function buildMemoryPath(scope, id) {
    return `memory://${scope}/${id}`;
}
/**
 * Truncate content for display.
 */
function truncateForDisplay(content, maxChars = 180) {
    if (content.length <= maxChars) {
        return content;
    }
    return content.substring(0, maxChars) + '...';
}

function display(record) {
    return {
        id:record.id,scope:record.scope,content:truncateForDisplay(record.content),
        category:record.category,importance:record.importance,updatedAt:record.updatedAt,
        sourceType:record.metadata?.sourceType,sourceRef:record.metadata?.sourceRef,
        effectiveAt:record.metadata?._memoryCorrection?.effectiveAt,revision:record.revision,
    };
}

export async function memoryUpdate(input) {
    const {memoryId}=input;
    const empty={memoryId,record:{id:'',scope:'',content:'',category:'',importance:0,updatedAt:''},path:'',success:false,found:false};
    if(typeof memoryId!=='string'||!memoryId.trim()) return {...empty,error:'memoryId is required'};
    try {
        const store=getStoreInstance();
        const filter=checkedScope(input.scopeFilter);
        const scope=checkedScope(input.scope);
        for(const flag of ['inspect','dryRun','reembed']) if(input[flag]!==undefined && typeof input[flag]!=='boolean') fail('INVALID_FLAG');
        if(input.appendAssets!==undefined && !Array.isArray(input.appendAssets)) fail('INVALID_ASSETS');
        if(input.text!==undefined && (typeof input.text!=='string'||!input.text.trim())) fail('INVALID_CONTENT');
        if(input.importance!==undefined && (!Number.isFinite(input.importance)||input.importance<0||input.importance>1)) fail('INVALID_IMPORTANCE');
        if(input.sourceRef!==undefined && (typeof input.sourceRef!=='string'||!input.sourceRef.trim()||input.sourceRef.length>1024)) fail('INVALID_SOURCE_REF');
        if(input.metadata!==undefined && (!input.metadata||typeof input.metadata!=='object'||Array.isArray(input.metadata))) fail('INVALID_METADATA');
        const updates={};
        if(input.text!==undefined) updates.content=input.text;
        if(scope) updates.scope=scope;
        if(input.category) updates.category=input.category;
        if(input.importance!==undefined) updates.importance=input.importance;
        if(input.metadata||input.sourceType||input.sourceRef) updates.metadata={
            ...input.metadata,...(input.sourceType && {sourceType:input.sourceType}),...(input.sourceRef && {sourceRef:input.sourceRef}),
        };
        let record;
        if(input.inspect) {
            // Fresh read; scope here is strictly a filter. An inspection never appends assets or embeds.
            if(filter && scope && filter!==scope) fail('SCOPE_FILTER_MISMATCH');
            await store.table?.checkoutLatest?.();
            record=await store.get(memoryId,filter??scope);
        } else {
            if(!Object.keys(updates).length && !input.reembed && !input.appendAssets?.length)
                return {...empty,error:'At least one update field is required'};
            record=await store.update(memoryId,updates,filter,{correction:input});
        }
        if(!record) return {...empty,error:'Memory not found'};
        const result={success:true,found:true,memoryId,record:display(record),path:buildMemoryPath(record.scope,record.id),
            revision:record.revision,reindexRequired:!!record.metadata?._memoryCorrection?.reindexRequired};
        if(input.inspect) return {...result,inspect:true,history:historyOf(record),historyLimit:12,
            keywordIndexAvailable:!!store.ftsIndexCreated};
        if(record.change) Object.assign(result,record.change);
        if(input.dryRun) return {...result,dryRun:true,willReembed:!!input.reembed,willAppendAssets:input.appendAssets?.length??0};
        if(result.reindexRequired) {
            result.keywordIndexAvailable=!!store.ftsIndexCreated;
            result.warning=result.keywordIndexAvailable?'VECTOR_INVALIDATED_USE_KEYWORD_SEARCH':'VECTOR_INVALIDATED_FTS_UNAVAILABLE_USE_ID';
        }
        if(input.appendAssets?.length && !result.replayed) {
            try {
                const batch=await getAssetStore().batchCreate(record.id,input.appendAssets);
                result.appendedAssets={records:batch.assets,successCount:batch.successCount,failCount:batch.failCount,errors:batch.errors};
                if(batch.failCount) result.partial=true;
            } catch {
                result.partial=true;
                result.error='Memory updated but asset append failed';
            }
        }
        return result;
    } catch (err) {
        const detail=err.memoryIssue;
        if(detail) return {...empty,...detail,error:detail.code,found:!!detail.currentRevision};
        return {...empty,error:err.message?.includes('not initialized')?'Store tool not initialized':'Memory operation failed'};
    }
}
