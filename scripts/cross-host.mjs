import {createRequire} from 'node:module';
import path from 'node:path';
import os from 'node:os';
import fs from 'node:fs';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const dir=path.dirname(fileURLToPath(import.meta.url));
const plugin=path.resolve(dir,'..');
const shared=plugin;
const req=createRequire(path.join(plugin,'package.json'));
const {Client}=req('@modelcontextprotocol/sdk/client/index.js');
const {StdioClientTransport}=req('@modelcontextprotocol/sdk/client/stdio.js');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'memory-three-sessions-'));
const clients=[];
try {
  for(const host of ['codex','zcode','kimi']){
    const root=host==='codex'?plugin:shared;
    const client=new Client({name:'isolated-conflict-test',version:'1'});
    const tr=new StdioClientTransport({command:process.execPath,
      args:['--require',path.join(dir,'offline.cjs'),path.join(root,host==='codex'?'codex/mcp-server.mjs':host+'/server.mjs')],cwd:root,stderr:'pipe',
      env:{CODEX_MEMORY_ROOT:tmp,CODEX_MEMORY_DB_PATH:path.join(tmp,'db'),CODEX_MEMORY_WIKI_PATH:path.join(tmp,'wiki'),
        CODEX_MEMORY_REFLECTION:'false',CODEX_MEMORY_DREAMING:'false',CODEX_MEMORY_AUTORECALL:'false',
        CODEX_THREAD_ID:'qa-'+host}});
    await client.connect(tr,{timeout:15000});
    clients.push({client,host,call:async(name,args)=>{
      const r=await client.callTool({name,arguments:args});
      assert(!r.isError,JSON.stringify(r.content));return r.structuredContent;
    }});
  }
  const scopeFilter='global';
  const create=await clients[0].call('memory_store',{scope:scopeFilter,localOnly:true,text:'基线'});
  assert(create.success);
  const memoryId=create.record.id;
  const inspect=()=>Promise.all(clients.map(c=>c.call('memory_update',{memoryId,scopeFilter,inspect:true})));
  const rounds=[];
  for(let round=0;round<4;round++){
    const views=await inspect();
    const ifRevision=views[0].revision;
    assert(views.every(v=>v.success&&ifRevision&&v.revision===ifRevision));
    const edits=clients.map(c=>({memoryId,scopeFilter,ifRevision,text:'轮次'+round+c.host,requestId:round+'-'+c.host}));
    const writes=await Promise.all(clients.map((c,i)=>c.call('memory_update',edits[i])));
    const winner=writes.findIndex(x=>x.success);
    assert.equal(writes.filter(x=>x.success).length,1,JSON.stringify(writes));
    assert.equal(writes.filter(x=>x.code==='REVISION_CONFLICT').length,2,JSON.stringify(writes));
    const after=await inspect();
    assert(after.every(v=>v.record.content===edits[winner].text&&v.revision===writes[winner].revision&&v.history.length===round+1));
    const replay=await clients[(winner+1)%3].call('memory_update',edits[winner]);
    assert(replay.replayed);
    rounds.push({round:round+1,committed:1,rejected:2,replay:true,consistentReads:3});
  }
  const page=(await clients[0].call('wiki_new',{category:'references',title:'跨宿主共享测试'})).path;
  const wiki=path.join(tmp,'wiki');
  const inbox=path.join(wiki,'_media','inbox');fs.mkdirSync(inbox,{recursive:true});
  const imports=await Promise.all(clients.map(c=>{
    const sourcePath=path.join(inbox,c.host+'.txt');fs.writeFileSync(sourcePath,c.host);
    return c.call('wiki_media',{action:'import',page,sourcePath,caption:'联合验证'});
  }));
  assert(imports.every(r=>r.success));
  const builds=await Promise.all(clients.map(c=>c.call('wiki_build',{})));
  assert.equal(builds.filter(b=>b.skipped).length,2,JSON.stringify(builds));
  const checks=await Promise.all(clients.map(c=>c.call('wiki_media',{action:'verify',page})));
  assert(checks.every(c=>c.success&&c.total===3&&c.items.every(i=>i.verified)));
  console.log(JSON.stringify({plugin,shared,lanes:clients.map(c=>c.host),rounds,concurrentMedia:3,builds:3,reusedBuilds:2,allVerified:true},null,2));
}finally{
  await Promise.allSettled(clients.map(c=>c.client.close()));
  assert(path.dirname(tmp)===path.resolve(os.tmpdir())&&path.basename(tmp).startsWith('memory-three-sessions-'));
  fs.rmSync(tmp,{recursive:true,force:true,maxRetries:5});
}
