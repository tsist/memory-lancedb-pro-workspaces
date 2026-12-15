import { it, expect } from 'vitest';
import { readFileSync, mkdtempSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { definePluginEntry } from 'openclaw/plugin-sdk/plugin-entry';
import plugin, {registerAutoMemoryHooks} from '../dist/index.js';

it('matches the host contract, handles non-default vaults and isolates discovery from persistent state', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'openclaw-runtime-'));
  try {
    const manifest = JSON.parse(readFileSync(path.resolve(__dirname,'../openclaw.plugin.json'),'utf8'));
    expect(typeof definePluginEntry).toBe('function');
    expect(plugin.id).toBe(manifest.id);
    const tools = new Map();
    const commands: string[] = [];
    const hooks: string[] = [];
    const dbPath = path.join(dir,'db'), vault = path.join(dir,'wiki');
    for (const category of ['concepts','procedures','decisions','snippets','references']) {
      mkdirSync(path.join(vault,category),{recursive:true});
      writeFileSync(path.join(vault,category,'_INDEX.md'),'# Category');
    }
    writeFileSync(path.join(vault,'INDEX.md'),'# Index');
    writeFileSync(path.join(vault,'concepts','one.md'),'# SDK smoke');
    const api = {
      pluginConfig: {dbPath, vault:{path:vault}, workingMemory:{enabled:false}},
      logger: {info(){}}, registrationMode:'tool-discovery', config:{},
      registerTool(tool,opts){tools.set(tool.name || opts.name,tool)},
      registerCli(_,opts){commands.push(...opts.descriptors.map(d=>d.name))},
      on(name){hooks.push(name)}
    };
    plugin.register(api);
    expect([...tools.keys()].sort()).toEqual([...manifest.contracts.tools].sort());
    expect(commands.sort()).toEqual(manifest.cliCommands.map(d=>d.name).sort());
    expect(commands).not.toContain('doctor');
    expect(tools.get('memory_wm_get')({agentId:'test'})).toBeNull();
    expect((await tools.get('wiki_build').execute('call',{})).details.keywords.pages).toBe(1);
    expect((await tools.get('wiki_doctor').execute('call',{})).details.healthy).toBe(true);
    expect((await tools.get('wiki_get').execute('call',{lookup:'concepts/one.md'})).details.entry.rawContent).toContain('SDK smoke');
    expect(existsSync(dbPath)).toBe(false);
    expect(() => plugin.register({...api,pluginConfig:{...api.pluginConfig,dbPath:dir}})).toThrow('BACKEND_CHANGED');
    expect(() => plugin.register({...api,pluginConfig:{...api.pluginConfig,vault:{path:dir}}})).toThrow('WIKI_ROOT_CHANGED');
    expect(hooks).toEqual([]);
  } finally {
    rmSync(dir,{recursive:true,force:true});
  }
});

it('uses supported events only for explicitly enabled features', () => {
  const names: string[] = [];
  const api = {on(name){names.push(name)},logger:{info(){}}};
  const register = pluginConfig => registerAutoMemoryHooks(api, {pluginConfig,getStore:()=>null,getEmbedder:()=>null});
  register({});
  expect(names).toEqual([]);
  register({autoRecall:true});
  expect(names.splice(0)).toEqual(['before_prompt_build']);
  register({reflection:{enabled:true}});
  expect(names.sort()).toEqual(['after_tool_call','agent_end','before_prompt_build']);
});
