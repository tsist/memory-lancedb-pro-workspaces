import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTempDbPath, removeTempDbPath } from './setup.js';
import {initializeAssetStore,closeAssetStore} from '../dist/store/asset-store.js';
import { createLanceDBStore } from '../dist/store/lancedb-store.js';
import { memoryUpdate } from '../dist/tools/update.js';
import { initializeStoreTool, closeStoreTool, memoryStore } from '../dist/tools/store.js';
import { initializeRecallTool, memoryRecall } from '../dist/tools/recall.js';

const dbPath = createTempDbPath();
const config = {dbPath,tableName:'memories',embeddingDimension:4,connectionMode:'embedded',
    readConsistencyIntervalSeconds:0, defaultScope:'default',
    embedding:{provider:'dashscope',apiKeyEnv:'LOCAL_FAKE_KEY_WM_TEST_713',dimension:4},
    retrieval:{fts:true,hybrid:false,rerank:false}};
const store=createLanceDBStore(config);
const peer=createLanceDBStore(config);
const scope='agent:test';
const make=()=>store.create({scope,content:'old fact',embedding:[0.1,0.2,0.3,0.4],
    metadata:{sourceRef:'before.md',legacy:'keep',access_count:2}});
const inspect=(memoryId,scopeFilter=scope)=>memoryUpdate({memoryId,scopeFilter,inspect:true});
const offline=vi.fn(async()=>{throw Error('No external requests allowed')});
beforeAll(async()=>{
    vi.stubGlobal('fetch',offline);
    await store.initialize();
    await peer.initialize();
    await initializeStoreTool(config,store);
});
afterAll(async()=>{
    await closeStoreTool();await peer.close();
    removeTempDbPath(dbPath);
    vi.unstubAllGlobals();
});

describe('guarded corrections',()=>{
    it('does not send attached files, paths or captions on create and append, even with a provider configured',async()=>{
        await initializeAssetStore({...config,embedding:{...config.embedding,apiKey:'stub'}});
        try {
            const asset={storagePath:'local-only.png',caption:'private caption',mimeType:'image/png',modality:'image'};
            const s=await memoryStore({scope,text:'offline assets',localOnly:true,assets:[asset]});
            expect(s.assets?.successCount).toBe(1);
            const updated=await memoryUpdate({memoryId:s.record.id,ifRevision:s.record.revision,appendAssets:[asset]});
            expect(updated.appendedAssets?.successCount).toBe(1);
            expect(offline).not.toHaveBeenCalled();
            vi.stubEnv(config.embedding.apiKeyEnv,'stub');
            offline.mockResolvedValueOnce({ok:true,text:async()=>JSON.stringify({output:{embeddings:[{embedding:[1,1,1,1]}]}})});
            const normal=await memoryStore({scope,text:'normal text',assets:[asset]});
            expect(normal.assets?.successCount).toBe(1);
            expect(offline).toHaveBeenCalledTimes(1);
            expect(JSON.parse(offline.mock.calls[0][1].body).input.contents).toEqual([{text:'normal text'}]);
        } finally {await closeAssetStore();vi.unstubAllEnvs();offline.mockClear();}
    });
    it('supports local creation without provider access, including subsequent guarded edits',async()=>{
        const before=offline.mock.calls.length;
        const saved=await memoryStore({scope,text:'本地创建',localOnly:true});
        expect(saved.success).toBe(true);
        expect(saved.record.reindexRequired).toBe(true);
        expect(saved.record.revision).toBe((await inspect(saved.record.id)).revision);
        expect((await memoryUpdate({memoryId:saved.record.id,ifRevision:saved.record.revision,text:'本地更正'})).success).toBe(true);
        expect(offline.mock.calls.length).toBe(before);
    });
    it('previews without touching the table, embedding or creating attachments',async()=>{
        const r=await make();
        const first=await inspect(r.id);
        expect(first.revision).toBe(r.revision);
        const version=await store.table.version();
        const dry=await memoryUpdate({memoryId:r.id,text:'new fact',dryRun:true,sourceRef:'new.md',
            reembed:true,appendAssets:[{storagePath:'ignored'}]});
        expect(dry.success).toBe(true);
        expect(dry.record.content).toBe('new fact');
        expect(dry.revision).toBe(r.revision);
        expect(dry.willAppendAssets).toBe(1);
        expect((await store.get(r.id)).content).toBe('old fact');
        expect(await store.table.version()).toBe(version);
        expect(offline).not.toHaveBeenCalled();
    });
    it('rejects wrong scope, malformed filters, unguarded scope moves and reserved metadata',async()=>{
        const r=await make();
        expect((await inspect(r.id,'agent:other')).found).toBe(false);
        expect((await inspect(r.id,'??')).code).toBe('INVALID_SCOPE');
        expect((await memoryUpdate({memoryId:r.id,scope:'agent:else'})).code).toBe('SCOPE_CHANGE_REQUIRES_FILTER_AND_REVISION');
        expect((await memoryUpdate({memoryId:r.id,metadata:{_memoryCorrection:{head:'hack'}}})).code).toBe('RESERVED_METADATA');
        expect((await store.get(r.id)).scope).toBe(scope);
    });
    it('retains provenance, handles idempotent retries and rejects stale corrections',async()=>{
        const r=await make();
        const update={memoryId:r.id,text:'new city',ifRevision:r.revision,scopeFilter:scope,sourceRef:'change.md',
            reason:'user correction',requestId:'msg-17',effectiveAt:'2026-12-15T11:22:03+08:00'};
        const changed=await memoryUpdate(update);
        expect(changed.success).toBe(true);
        expect(changed.reindexRequired).toBe(true);
        const beforeRetry=await store.table.version();
        expect((await memoryUpdate(update)).replayed).toBe(true);
        expect(await store.table.version()).toBe(beforeRetry);
        expect((await memoryUpdate({...update,text:'third'})).code).toBe('REQUEST_ID_REUSED');
        expect((await memoryUpdate({...update,text:'other city',requestId:undefined})).code).toBe('REVISION_CONFLICT');
        expect((await memoryUpdate({memoryId:r.id,text:'older',effectiveAt:'2026-12-15T03:21:03Z'})).code).toBe('STALE_EFFECTIVE_TIME');
        expect((await memoryUpdate({memoryId:r.id,text:'other',effectiveAt:'2026-12-15T03:22:03Z'})).code).toBe('EFFECTIVE_TIME_CONFLICT');
        expect((await memoryUpdate({memoryId:r.id,text:'other',effectiveAt:'2026-02-30T00:00:00Z'})).code).toBe('INVALID_EFFECTIVE_AT');
        const final=await inspect(r.id);
        expect(final.history.length).toBe(1);
        expect(final.history[0]).toMatchObject({previousSourceRef:'before.md',sourceRef:'change.md',reason:'user correction',
            revision:changed.revision,previousRevision:r.revision});
        expect(final.history[0].before).not.toBe(final.history[0].after);
        expect(JSON.stringify(final.history)).not.toContain('old fact');
        expect((await store.get(r.id)).metadata.legacy).toBe('keep');
        expect((await store.get(r.id)).embedding).toEqual([0,0,0,0]);
    });
    it('makes same-revision writers mutually exclusive at the physical merge',async()=>{
        const r=await make();
        const options={correction:{ifRevision:r.revision}};
        let seen=0,release;
        const barrier=new Promise<void>(resolve=>{release=resolve;});
        const spies=[store,peer].map(s=>{
            const merge=s.table.mergeInsert.bind(s.table);
            return vi.spyOn(s.table,'mergeInsert').mockImplementation((key)=>{
                return {whenMatchedUpdateAll:opts=>({execute:async rows=>{
                    if(++seen===2)release();
                    await barrier;
                    return merge(key).whenMatchedUpdateAll(opts).execute(rows);
                }})};
            });
        });
        try {
            const results=await Promise.allSettled([
                store.update(r.id,{content:'writer A'},scope,options),
                peer.update(r.id,{content:'writer B'},scope,options),
            ]);
            expect(seen).toBe(2);
            expect(results.filter(x=>x.status==='fulfilled')).toHaveLength(1);
            expect(results.find(x=>x.status==='rejected')?.reason?.memoryIssue?.code).toBe('REVISION_CONFLICT');
            expect((await inspect(r.id)).history).toHaveLength(1);
            expect(await store.table.countRows("id = '"+r.id+"'")).toBe(1);
        } finally {spies.forEach(x=>x.mockRestore());}
    });
    it('never deletes or resurrects records on merge failure',async()=>{
        const r=await make();
        const remove=vi.spyOn(store.table,'delete');
        const merge=vi.spyOn(store.table,'mergeInsert').mockImplementationOnce(()=>{throw Error('disk failure')});
        try{
            expect((await memoryUpdate({memoryId:r.id,text:'lost'})).code).toBe('MEMORY_WRITE_FAILED');
            expect(remove).not.toHaveBeenCalled();
            expect((await inspect(r.id)).revision).toBe(r.revision);
        }finally{merge.mockRestore();remove.mockRestore();}
        const original=store.table.mergeInsert.bind(store.table);
        const race=vi.spyOn(store.table,'mergeInsert').mockImplementationOnce(key=>{
            return {whenMatchedUpdateAll:opts=>({execute:async rows=>{
                await peer.delete(r.id,scope);
                return original(key).whenMatchedUpdateAll(opts).execute(rows);
            }})};
        });
        try{
            expect((await memoryUpdate({memoryId:r.id,text:'raced'})).code).toBe('REVISION_CONFLICT');
            expect((await inspect(r.id)).found).toBe(false);
        }finally{race.mockRestore();}
    });
    it('keeps a bounded history and tolerates access telemetry, metadata and legacy importance=0',async()=>{
        const r=await make();
        for(let i=0;i<14;i++) expect((await memoryUpdate({memoryId:r.id,text:'value'+i})).success).toBe(true);
        const previous=await inspect(r.id);
        expect(previous.history).toHaveLength(12);
        expect(await store.recordAccess([r.id],'query-1')).toBe(1);
        expect((await inspect(r.id)).revision).toBe(previous.revision);
        expect((await store.get(r.id)).metadata.access_count).toBe(3);
        const patch=await memoryUpdate({memoryId:r.id,importance:0,ifRevision:previous.revision});
        expect(patch.success).toBe(true);
        expect(patch.record.importance).toBe(0);
        await store.update(r.id,{metadata:JSON.stringify({tier:'core'})},[scope]);
        expect((await inspect(r.id)).history).toHaveLength(12);
        expect((await store.get(r.id)).metadata.sourceRef).toBe('before.md');
    });
    it('re-embeds only with explicit opt-in and preserves the old row on failure',async()=>{
        const r=await make();
        expect(offline).not.toHaveBeenCalled();
        vi.stubEnv('LOCAL_FAKE_KEY_WM_TEST_713','not-a-real-key');
        try{
            const failed=await memoryUpdate({memoryId:r.id,text:'cannot embed',reembed:true});
            expect(failed.code).toBe('REEMBED_FAILED_NO_WRITE');
            expect((await inspect(r.id)).revision).toBe(r.revision);
            offline.mockImplementationOnce(async()=>({ok:true,text:async()=>JSON.stringify({output:{embeddings:[{embedding:[1,1,1,1]}]}})}));
            const good=await memoryUpdate({memoryId:r.id,text:'text only',reembed:true});
            expect(good.success).toBe(true);
            expect(good.reindexRequired).toBe(false);
            expect(JSON.parse(offline.mock.calls.at(-1)[1].body).input.contents).toEqual([{text:'text only'}]);
        }finally{vi.unstubAllEnvs();offline.mockClear();}
    });
    it('reports missing FTS and denies unsafe multi-effect retries',async()=>{
        const local=createLanceDBStore({...config,tableName:'local_no_fts',retrieval:{fts:false}});
        try {
            await local.initialize();
            await initializeStoreTool(config,local);
            const r=await local.create({scope,content:'local',embedding:[1,2,3,4]});
            const changed=await memoryUpdate({memoryId:r.id,text:'local update'});
            expect(changed.warning).toBe('VECTOR_INVALIDATED_FTS_UNAVAILABLE_USE_ID');
            const blocked=await memoryUpdate({memoryId:r.id,text:'x',requestId:'r',appendAssets:[{}]});
            expect(blocked.code).toBe('REQUEST_ID_REQUIRES_SEPARATE_ASSETS');
            expect((await inspect(r.id)).revision).toBe(changed.revision);
            await expect(local.create({scope,content:'bad',metadata:{_memoryCorrection:{}},embedding:[1,2,3,4]})).rejects.toThrow('RESERVED_METADATA');
        } finally {
            await initializeStoreTool(config,store);
            await local.close();
        }
    });
    it('recalls new Chinese keywords after invalidating stale vectors',async()=>{
        const r=await make();
        const changed=await memoryUpdate({memoryId:r.id,text:'金属热量散失测试'});
        expect(changed.keywordIndexAvailable).toBe(true);
        const hits=await store.table.query().fullTextSearch('金属热量').select(['id','_score']).toArray();
        expect(hits.some(t=>t.id===r.id)).toBe(true);
        await initializeRecallTool(config,store);
        const found=await memoryRecall({query:'金属热量散失测试',scope,mode:'lexical'});
        expect(found.success).toBe(true);
        expect(found.results.some(item=>item.path.endsWith(r.id))).toBe(true);
        expect(offline).not.toHaveBeenCalled();
        await store.recordAccess([r.id],'flush');
    });
});
