import { expect, it } from 'vitest';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { readLegacyEntries } from '../dist/migration/legacy-migrator.js';

it('reads a legacy-shaped table using the regular LanceDB dependency', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'legacy-reader-'));
  try {
    const db = await createRequire(import.meta.url)('@lancedb/lancedb').connect(root);
    try {
      const table = await db.createTable('memories', [
        { id: 'legacy-a', text: 'local test', vector: [1, 0, 0], timestamp: 1700000000000 },
      ]);
      table.close();
    } finally { db.close(); }
    const {entries,vectorDimension} = await readLegacyEntries(root);
    expect(vectorDimension).toBe(3);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({id:'legacy-a',text:'local test',vector:[1,0,0],importance:0.7,timestamp:1700000000000});
  } finally { rmSync(root,{recursive:true,force:true,maxRetries:4}); }
});

it('keeps published entry versions in sync with the lockfile', () => {
  const read = name => JSON.parse(readFileSync(path.resolve(__dirname,'..',name),'utf8'));
  const pkg = read('package.json');
  expect(pkg.version).toBe(read('.codex-plugin/plugin.json').version);
  expect(pkg.version).toBe(read('openclaw.plugin.json').version);
  expect(pkg.version).toBe(read('package-lock.json').packages[''].version);
  expect(read('.mcp.json').mcpServers['memory-lancedb-pro'].args).toEqual(['./codex/mcp-server.mjs']);
});
