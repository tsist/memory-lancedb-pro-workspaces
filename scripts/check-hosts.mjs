import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
function check(file, ...args) {
  const result = spawnSync(process.execPath, ['--require', path.join(here, 'offline.cjs'), path.join(here, file), ...args],
    { cwd: root, stdio: 'inherit', timeout: 90000 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(file + ' failed for ' + (args[1] || 'shared data'));
}
for (const host of ['codex', 'zcode', 'kimi']) {
  check('wiki-smoke.mjs', root, host);
  check('wm-smoke.mjs', root, host);
}
check('cross-host.mjs');
