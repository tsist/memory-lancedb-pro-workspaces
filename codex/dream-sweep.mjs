// One-shot Dreaming sweep (light/deep/REM) for scheduled runs, e.g. a Codex
// automation calling: node "%PLUGIN_ROOT%\codex\dream-sweep.mjs" [--force]
// Runs even when dreaming.enabled=false only with --force; otherwise honors config.
import { createRuntime, closeRuntime, dream } from './runtime.mjs';

const force = process.argv.includes('--force');
const scopesArg = process.argv.find((a) => a.startsWith('--scopes='));
const scopes = scopesArg ? scopesArg.slice('--scopes='.length).split(',').map((s) => s.trim()).filter(Boolean) : undefined;

try {
  const runtime = await createRuntime();
  const result = await dream(runtime, { scopes, force });
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} catch (error) {
  process.stderr.write('[memory-lancedb-pro] dream sweep failed: ' + String(error) + '\n');
  process.exitCode = 1;
} finally {
  await closeRuntime().catch(() => {});
}
