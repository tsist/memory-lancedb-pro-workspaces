#!/usr/bin/env node
/** Run the installed local wiki_build / wiki_doctor tools without launching a host. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

const usage = 'node codex/wiki-local.mjs <build|doctor> [--vault <absolute path>] [--force]';
async function run() {
  const {values,positionals} = parseArgs({
    allowPositionals: true, strict: true,
    options: { vault:{type:'string'}, force:{type:'boolean'}, help:{type:'boolean',short:'h'} }
  });
  if (values.help) { console.log(usage); return; }
  const [cmd] = positionals;
  if (positionals.length !== 1 || !['build','doctor'].includes(cmd) || (values.force && cmd !== 'build')) {
    throw Error(usage);
  }

  // Read only the vault setting. No secret file, LanceDB startup, vector provider, or model calls.
  const home = process.env.CODEX_HOME || path.join(os.homedir(),'.codex');
  const root = process.env.CODEX_MEMORY_ROOT || path.join(home,'memory-lancedb-pro-v4');
  let vault = values.vault ?? process.env.CODEX_MEMORY_WIKI_PATH;
  if (vault === undefined) {
    const file = path.join(root,'config.json');
    if (!fs.existsSync(file)) throw Error('No configured vault. Use --vault with the absolute path to an existing wiki.');
    try { vault = JSON.parse(fs.readFileSync(file,'utf8')).vaultPath; }
    catch { throw Error('Could not read the configured vault path.'); }
  }
  if (typeof vault !== 'string' || !path.isAbsolute(vault) || !fs.statSync(vault).isDirectory()) {
    throw Error('Use --vault with the absolute path to an existing wiki.');
  }
  vault = fs.realpathSync(vault);
  if (cmd === 'build' && !fs.lstatSync(path.join(vault,'INDEX.md')).isFile()) {
    throw Error('Expected an existing Wiki with INDEX.md.');
  }
  process.env.WIKI_ROOT = vault;
  globalThis.fetch = async () => { throw Error('Network requests are disabled for local Wiki commands'); };
  const {registerAllWikiTools,setWikiToolConfigGetter} = await import('../dist/tools/wiki-tools.js');
  const tools = new Map();
  setWikiToolConfigGetter(()=>({vault:{path:vault},embedding:{provider:'none'}}));
  registerAllWikiTools(t => tools.set(t.name,t));
  const report = {vault};
  if (cmd === 'build') {
    const {details:r} = await tools.get('wiki_build').execute({force:values.force === true});
    if (r.vectorIndex?.requests !== 0 || r.llmEnabled !== false) throw Error('Local build contract failed');
    report.build = {pages:r.keywords.pages,extracted:r.extracted,skipped:r.skipped,ms:r.ms,
      nodes:r.totalNodes,edges:r.totalEdges,vectorRequests:r.vectorIndex.requests};
  }
  const {details:h} = await tools.get('wiki_doctor').execute({});
  report.health = {healthy:h.healthy,missingFiles:h.missingFiles,brokenLinkCount:h.brokenLinkCount,
    graphStale:h.graphStale,graphStaleReason:h.graphStaleReason};
  console.log(JSON.stringify(report,null,2));
  if (!h.healthy) process.exitCode = 1;
}
run().catch(e=>{console.error(e.message);process.exitCode=2;});
