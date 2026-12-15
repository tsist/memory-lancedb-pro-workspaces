// Exercise the documented examples over an isolated stdio session. No Markdown is evaluated as code.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const skill = 'memory-lancedb-pro';
const read = p => fs.readFileSync(path.join(root, p), 'utf8');
const manifest = p => JSON.parse(read(p));
const codex = manifest('.codex-plugin/plugin.json');
const claw = manifest('openclaw.plugin.json');
const folder = path.resolve(root, codex.skills);
assert.equal(folder, path.join(root, 'skills'));
assert(claw.skills.some(d => path.resolve(root, d) === folder));
assert.deepEqual(fs.readdirSync(folder).filter(d => fs.existsSync(path.join(folder, d, 'SKILL.md'))), [skill]);
const entry = read('skills/' + skill + '/SKILL.md');
assert.match(entry, /^---\r?\nname: memory-lancedb-pro\r?\n/);
const refs = new Map();
for (const [, file] of entry.matchAll(/\]\(references\/([a-z-]+)\.md\)/g)) {
  const doc = read('skills/' + skill + '/references/' + file + '.md');
  const calls = [...doc.matchAll(/^((?:memory|wiki)_\w+)\((\{.*\})\)\r?$/gm)]
    .map(([, name, json]) => ({name, args: JSON.parse(json)}));
  refs.set(file, calls);
}
assert.deepEqual([...refs.keys()].sort(), ['revisions', 'wiki', 'working-memory']);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'workspaces-skill-'));
const wiki = path.join(tmp, 'wiki');
const client = new Client({name: 'skill-examples', version:'1.0.0'});
const transport = new StdioClientTransport({
  command: process.execPath, cwd: root, stderr: 'pipe',
  args: ['--require', path.join(root,'scripts/offline.cjs'), path.join(root,'codex/mcp-server.mjs')],
  env: {CODEX_MEMORY_ROOT:tmp, CODEX_MEMORY_DB_PATH:path.join(tmp,'db'),
    CODEX_MEMORY_WIKI_PATH:wiki, WIKI_ROOT:wiki, WIKI_MEDIA_SOURCE_ROOTS:tmp,
    CODEX_MEMORY_AUTORECALL:'false', CODEX_MEMORY_REFLECTION:'false', CODEX_MEMORY_DREAMING:'false'}
});
try {
  await client.connect(transport);
  const {tools} = await client.listTools();
  const schemas = new Map(tools.map(t => [t.name,t.inputSchema.properties]));
  const invoke = async (name, args, expectedCode) => {
    for (const k of Object.keys(args)) assert(Object.hasOwn(schemas.get(name), k), name + ' unknown field ' + k);
    const r = await client.callTool({name, arguments: args});
    assert(!r.isError, name + ' ' + r.content?.[0]?.text);
    const data = r.structuredContent;
    if (expectedCode) assert.equal(data.code,expectedCode);
    else assert(data && data.success !== false, name + ' ' + JSON.stringify(data));
    return data;
  };
  function examples(file) {
    const pending = [...refs.get(file)];
    return {
      take(name) {
        const next = pending.shift();
        assert.equal(next?.name, name, file + ' example order');
        return next.args;
      },
      done() { assert.equal(pending.length, 0, file + ' unchecked examples'); }
    };
  }

  const m = examples('revisions');
  const fact = m.take('memory_store');
  assert(fact.localOnly && !fact.assets);
  const {record} = await invoke('memory_store', fact);
  const list = await invoke('memory_list',m.take('memory_list'));
  assert.equal(list.memories[0].memoryId,record.id);
  const inspect = m.take('memory_update');
  assert(inspect.inspect && inspect.memoryId === '<id>');
  inspect.memoryId = record.id;
  const initial = await invoke('memory_update', inspect);
  const edit = m.take('memory_update');
  assert(edit.dryRun && !edit.reembed && edit.ifRevision === '<revision>' && edit.memoryId === '<id>');
  Object.assign(edit, {memoryId:record.id, ifRevision:initial.revision});
  assert((await invoke('memory_update', edit)).dryRun);
  assert.equal((await invoke('memory_update',inspect)).revision,initial.revision);
  edit.dryRun = false;
  await invoke('memory_update', edit);
  assert((await invoke('memory_update',edit)).replayed);
  await invoke('memory_update',{...edit,text:'obsolete',requestId:'stale'},'REVISION_CONFLICT');
  const current = await invoke('memory_update',inspect);
  assert.equal(current.record.content,edit.text);
  assert.notEqual(current.revision,initial.revision);
  m.done();

  const wm = examples('working-memory');
  const step = name => invoke(name, wm.take(name));
  for (let i=0;i<3;i++) await step('memory_wm_create');
  assert.equal((await step('memory_wm_board')).total,3);
  await invoke('memory_wm_get',{},'AMBIGUOUS_TASK');
  await step('memory_wm_focus');
  const task = (await step('memory_wm_get')).record;
  assert.equal(task.documents[0].role,'current');
  assert.equal(task.ancestors.length,1);
  await step('memory_wm_claim');
  await step('memory_wm_claim');
  assert.equal((await step('memory_wm_board')).total,2);
  const handoff = wm.take('memory_wm_append');
  await invoke('memory_wm_append',{...handoff, contextKey:'other'},'LEASE_HELD');
  await invoke('memory_wm_append',handoff);
  assert.deepEqual((await step('memory_wm_get')).items,handoff.nextActions);
  await step('memory_wm_claim');
  await step('memory_wm_claim');
  assert.equal((await invoke('memory_wm_board',{filter:'leased'})).total,0);
  wm.done();

  const w = examples('wiki');
  const query = w.take('wiki_query');
  const lookup = w.take('wiki_get');
  assert.equal(query.mode,'keyword');
  const page = (await invoke('wiki_new',w.take('wiki_new'))).path.replaceAll('\\','/');
  assert.equal(page,'references/audio-check.md');
  fs.appendFileSync(path.join(wiki,page),'\n'+query.query+'\n');
  for (const n of ['wiki_sync_links','wiki_index','wiki_build']) await invoke(n,w.take(n));
  assert.equal((await invoke('wiki_doctor',w.take('wiki_doctor'))).brokenLinkCount,0);
  assert.equal((await invoke('wiki_query',query)).pages[0].path,page);
  assert((await invoke('wiki_get',lookup)).entry.content.includes(query.query));

  // 100 ms of silence at 8 kHz, mono PCM16.
  const wav = Buffer.alloc(1644);
  wav.write('RIFF'); wav.writeUInt32LE(wav.length-8,4); wav.write('WAVEfmt ',8);
  wav.writeUInt32LE(16,16); wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22);
  wav.writeUInt32LE(8000,24); wav.writeUInt32LE(16000,28); wav.writeUInt16LE(2,32);
  wav.writeUInt16LE(16,34); wav.write('data',36); wav.writeUInt32LE(1600,40);
  const audio = w.take('wiki_media');
  assert.equal(audio.sourcePath,'<audio>');
  audio.sourcePath = path.join(tmp,'test.wav');
  fs.writeFileSync(audio.sourcePath,wav);
  const media = await invoke('wiki_media',audio);
  assert.equal(media.record.sha256,createHash('sha256').update(wav).digest('hex'));
  const result = await invoke('wiki_media',w.take('wiki_media'));
  assert(result.items.some(i => i.id===media.record.id && i.verified));
  assert((await invoke('wiki_get',w.take('wiki_get'))).entry.content.includes('wiki-media:'));
  assert.equal((await invoke('wiki_build',w.take('wiki_build'))).vectorIndex.requests,0);
  const preview = w.take('wiki_vector_sync');
  assert.equal(preview.dryRun,true);
  assert((await invoke('wiki_vector_sync',preview)).dryRun);
  w.done();
  console.log('PASS one skill, three references,', [...refs.values()].flat().length,
    'documented calls, revision conflict, parallel handoff, attachment readback and vector preview');
} finally {
  await client.close();
  if (path.dirname(tmp)===path.resolve(os.tmpdir()) && path.basename(tmp).startsWith('workspaces-skill-'))
    fs.rmSync(tmp,{recursive:true,force:true,maxRetries:3});
}
