// Real stdio WM smoke test. Only a unique, disposable local database; no embeddings or provider credentials.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fileURLToPath } from 'node:url';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const root = fs.mkdtempSync(path.join(os.tmpdir(),'wm-stdio-'));
const plugin = path.resolve(process.argv[2] ?? fileURLToPath(new URL('..',import.meta.url)));
const host = process.argv[3] ?? 'codex';
assert(['codex','kimi','zcode'].includes(host));
const env = {
    CODEX_MEMORY_ROOT:root,
    CODEX_MEMORY_REFLECTION:'false',CODEX_MEMORY_DREAMING:'false',CODEX_MEMORY_AUTORECALL:'false',
    CODEX_THREAD_ID:'local-test-thread',
};
const command = host==='codex' ? 'codex/mcp-server.mjs' : host+'/server.mjs';
async function run(fn) {
    const client = new Client({name:'wm-offline-test',version:'1.0.0'});
    const transport = new StdioClientTransport({command:process.execPath,args:[path.join(plugin,command)],env,cwd:plugin,stderr:'pipe'});
    try {
        await client.connect(transport,{timeout:15000});
        const {tools} = await client.listTools();
        const wm = tools.filter(t=>t.name.startsWith('memory_wm_'));
        assert.equal(wm.length,10);
        for (const t of wm) assert.equal(t.annotations.readOnlyHint,['memory_wm_get','memory_wm_list','memory_wm_board'].includes(t.name));
        const call = async (tool,args={}) => {
            const result=await client.callTool({name:'memory_wm_'+tool,arguments:args});
            if(result.isError) return {transportError:true,error:result.content?.[0]?.text};
            return result.structuredContent;
        };
        await fn(call,tools.length);
    } finally { await client.close(); }
}
const parent='wm-2026-12-15-example',taskId=parent+'-docs';
try {
    await run(async (call,total)=>{
        const p=await call('create',{taskId:parent,goal:'示例',plan:[{taskId,phase:'配套'}]});
        assert.equal(p.record?.scope,'agent:'+host,JSON.stringify(p));
        const a=await call('create',{taskId,goal:'交接',structure:{workspaces:[{path:'F:/demo',access:'write'}],
            documents:[{role:'current',uri:'F:/demo/说明.md'}]}});
        assert.equal(a.success,true,JSON.stringify(a));
        assert.equal((await call('get')).code,'AMBIGUOUS_TASK');
        assert.equal((await call('append',{artifacts:['x']})).transportError,true);
        assert.equal((await call('focus',{taskId})).success,true);
        const b=await call('board',{rootId:parent,propose:true,groupRoles:{'配套':'support'}});
        assert.equal(b.changes?.[0]?.patch?.participation,'support',JSON.stringify(b));
        assert.equal((await call('organize',{changes:b.changes})).dryRun,true);
        assert.equal((await call('organize',{changes:b.changes,dryRun:false})).success,true);
        assert.equal((await call('claim',{taskId})).success,true);
        assert.equal((await call('update',{taskId,notes:'conflict',contextKey:'second'})).code,'LEASE_HELD');
        assert.equal((await call('append',{taskId,artifacts:['test'],decisions:['ok'],learnings:['done']})).success,true);
        assert.equal((await call('update',{taskId,scope:'agent:other',notes:'cross'})).success,false);
        assert.equal((await call('list')).tasks[0].artifacts,undefined);
        console.log('tools',total,'WM',10,'lane',p.record.scope);
    });
    await run(async call=>{
        const resumed=await call('get',{view:'resume'});
        assert.equal(resumed.record?.task_id,taskId);
        assert.equal(resumed.record.documents[0].role,'current');
        assert.deepEqual(resumed.record.ancestors,[parent]);
        assert.equal((await call('claim',{taskId,action:'release'})).success,true);
        assert.equal((await call('archive',{taskId,outcome:'success'})).success,true);
        assert.equal((await call('get')).code,'STALE_FOCUS');
        assert.equal((await call('get',{taskId:parent})).record.status,'planned');
    });
    assert(fs.existsSync(path.join(root,'db','working_memory.lance')));
    assert(fs.existsSync(path.join(root,'wiki')));
    console.log('PASS',host,'stdio, restart, focus, graph, lease, isolation and archive');
} finally {
    if(path.dirname(root)===path.resolve(os.tmpdir()) && path.basename(root).startsWith('wm-stdio-'))
        fs.rmSync(root,{recursive:true,force:true,maxRetries:3});
}
