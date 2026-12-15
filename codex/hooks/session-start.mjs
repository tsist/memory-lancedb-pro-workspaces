import { createRuntime, closeRuntime } from '../runtime.mjs';

function readInput() {
  return new Promise((resolve) => {
    let text = '';
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk) => { text += chunk; });
    process.stdin.on('end', () => {
      try { resolve(JSON.parse(text || '{}')); } catch { resolve({}); }
    });
  });
}

try {
  await readInput();
  const runtime = await createRuntime();
  const status = await runtime.searchManager.status();
  const context = [
    'memory-lancedb-pro-v4 Codex memory is available.',
    'Database: ' + runtime.raw.dbPath,
    'Records: ' + String(status.store?.totalRecords ?? 0),
    'Hybrid retrieval: ' + String(status.config?.hybrid ?? runtime.config.retrieval.hybrid),
    'Automatic recall: ' + String(runtime.config.autoRecall),
    'Wiki vault: ' + runtime.raw.vaultPath,
  ].join('\n');
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: context },
  }) + '\n');
} catch (error) {
  process.stderr.write('[memory-lancedb-pro] SessionStart failed: ' + String(error) + '\n');
  process.stdout.write('{}\n');
} finally {
  await closeRuntime().catch(() => {});
}
