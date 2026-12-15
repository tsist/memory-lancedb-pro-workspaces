// Real MCP transport. Database, Wiki, fake files and config are always disposable.
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
const plugin=path.resolve(process.argv[2] ?? fileURLToPath(new URL('..',import.meta.url)));
const host=process.argv[3]??'codex';
assert(['codex','zcode','kimi'].includes(host));
const command=host==='codex'?'codex/mcp-server.mjs':host+'/server.mjs';
const kimiRuntime=host==='kimi' && process.argv[5]==='desktop';
const executable=kimiRuntime?path.join(process.env.LOCALAPPDATA,'Programs/kimi-desktop/Kimi.exe'):process.execPath;
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'memory-wiki-smoke-'));
const wiki=path.join(tmp,'wiki'),db=path.join(tmp,'db');
const block=path.join(tmp,'offline.cjs');
const marker=path.join(tmp,'network-attempt');
fs.writeFileSync(block,"globalThis.fetch=async()=>{require('node:fs').writeFileSync("+JSON.stringify(marker)+",'blocked');throw Error('offline test')}");
const env={CODEX_MEMORY_ROOT:tmp,CODEX_MEMORY_DB_PATH:db,CODEX_MEMORY_WIKI_PATH:wiki,WIKI_ROOT:wiki,
    ...(kimiRuntime?{ELECTRON_RUN_AS_NODE:'1'}:{}),
    CODEX_MEMORY_AUTORECALL:'false',CODEX_MEMORY_REFLECTION:'false',CODEX_MEMORY_DREAMING:'false',
    CODEX_MEMORY_EMBEDDING_BASE_URL:'https://offline.invalid',CODEX_THREAD_ID:'offline-smoke',
};
async function run(fn){
    const client=new Client({name:'wiki-isolated-test',version:'1'});
    const transport=new StdioClientTransport({command:executable,args:['--require',block,path.join(plugin,command)],env,cwd:plugin,stderr:'pipe'});
    try{
        await client.connect(transport,{timeout:15000});
        const {tools}=await client.listTools();
        assert.equal(tools.length,38);
        for(const name of ['wiki_media','wiki_vector_sync','wiki_build','memory_update','memory_store'])
            assert.equal(tools.find(t=>t.name===name)?.annotations.readOnlyHint,false,name);
        assert.equal(tools.filter(t=>t.name.startsWith('memory_wm_')).length,10);
        const call=async(name,args={})=>{
            const r=await client.callTool({name,arguments:args});
            assert(!r.isError,name+' '+(r.isError?r.content[0].text:''));
            return r.structuredContent;
        };
        await fn(call);
        assert(!fs.existsSync(marker),'Provider call attempted');
    }finally{await client.close();}
}
let page,memoryId,accepted;
try{
    await run(async call=>{
        const entry=await call('wiki_new',{category:'reference',title:'wiki-demo'});
        page=entry.path.replaceAll('\\','/');
        assert.equal(page,'references/wiki-demo.md');
        assert.equal((await call('wiki_get',{lookup:'wiki-demo'})).entry.path.replaceAll('\\','/'),page);
        fs.appendFileSync(path.join(wiki,page),'\n这里有唯一的增量检索短语\n');
        const wav=Buffer.alloc(44+1600);
        wav.write('RIFF');wav.writeUInt32LE(wav.length-8,4);wav.write('WAVEfmt ',8);wav.writeUInt32LE(16,16);
        wav.writeUInt16LE(1,20);wav.writeUInt16LE(1,22);wav.writeUInt32LE(8000,24);wav.writeUInt32LE(16000,28);
        wav.writeUInt16LE(2,32);wav.writeUInt16LE(16,34);wav.write('data',36);wav.writeUInt32LE(1600,40);
        const sourcePath=path.join(tmp,'audio.wav');
        fs.writeFileSync(sourcePath,wav);
        const ref={action:'import',sourcePath,page,title:'音频样本',caption:'核验时间片段',startSeconds:0,endSeconds:0.05};
        const first=await call('wiki_media',ref);
        assert(first.success,JSON.stringify(first));
        assert.equal(first.record.sha256,createHash('sha256').update(wav).digest('hex'));
        assert((await call('wiki_media',ref)).alreadyLinked);
        fs.renameSync(sourcePath,path.join(tmp,'source-moved'));
        await call('wiki_sync_links');
        await call('wiki_index');
        const cold=await call('wiki_build',{force:true});
        assert.equal(cold.extracted,1,JSON.stringify(cold));
        assert.equal(cold.vectorIndex.requests,0);
        assert((await call('wiki_build')).skipped);
        assert.equal((await call('wiki_vector_sync')).dryRun,true);
        const scope='agent:'+host;
        const r=await call('memory_store',{scope,localOnly:true,text:'首次离线写入',category:'fact'});
        assert(r.success,JSON.stringify(r));memoryId=r.record.id;
        const protectedRecord=await call('memory_archive',{scope,memoryId});
        assert.equal(protectedRecord.success,false);
        assert.equal(protectedRecord.wasHardDelete,false);
        const view=await call('memory_update',{scopeFilter:scope,memoryId,inspect:true});
        assert.equal(view.revision,r.record.revision);assert(view.revision);
        assert(!(await call('memory_update',{scopeFilter:'agent:unrelated',memoryId,inspect:true})).found);
        const edit={memoryId,scopeFilter:scope,ifRevision:view.revision,text:'修订后',requestId:'smoke-1',reason:'核验',effectiveAt:'2026-12-15T03:00:00Z'};
        assert((await call('memory_update',{...edit,dryRun:true})).dryRun);
        const applied=await call('memory_update',edit);
        assert(applied.success,JSON.stringify(applied));accepted=applied.revision;
        assert(accepted&&accepted!==view.revision);
        assert((await call('memory_update',edit)).replayed);
        assert.equal((await call('memory_update',{...edit,requestId:'conflict',text:'旧版本'})).code,'REVISION_CONFLICT');
        assert.equal((await call('memory_update',{...edit,ifRevision:accepted,requestId:'old',text:'过期内容',effectiveAt:'2026-12-14T01:00:00Z'})).code,'STALE_EFFECTIVE_TIME');
    });
    await run(async call=>{
        const get=await call('wiki_get',{lookup:page});
        assert(get.found&&get.entry.content.includes('wiki-media:'));
        if(host!=='codex'&&process.argv[4]==='shared')assert((await call('wiki_get',{lookup:'wiki-demo'})).found);
        assert.equal((await call('wiki_media',{action:'search',query:'核验时间'})).total,1);
        assert((await call('wiki_media',{action:'verify',page})).items[0].verified);
        assert((await call('wiki_build')).skipped);
        assert.equal((await call('wiki_query',{query:'增量检索短语',mode:'keyword'})).pages[0].path,page);
        const v=await call('memory_update',{memoryId,inspect:true,scopeFilter:'agent:'+host});
        assert.equal(v.history.length,1);assert.equal(v.record.content,'修订后');assert.equal(v.revision,accepted);
        assert.equal((await call('memory_list',{scope:'agent:'+host})).memories[0].revision,accepted);
    });
    console.log(JSON.stringify({plugin,host,command,executable,tools:38,processes:2,localBuild:true,mediaReadback:true,cas:true,providerAttempts:0}));
}finally{
    assert(path.dirname(tmp)===path.resolve(os.tmpdir())&&path.basename(tmp).startsWith('memory-wiki-smoke-'));
    fs.rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
