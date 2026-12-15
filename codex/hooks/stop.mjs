import { createRuntime, closeRuntime, reflectConversation } from '../runtime.mjs';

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
  const input = await readInput();
  if (input.stop_hook_active) {
    process.stdout.write('{}\n');
  } else {
    const runtime = await createRuntime();
    if (!runtime.config.reflection.enabled) {
      process.stdout.write('{}\n');
    } else {
      const messages = Array.isArray(input.messages) ? input.messages : [
        { role: 'assistant', content: String(input.last_assistant_message ?? '') },
      ];
      await reflectConversation(runtime, {
        messages,
        agentId: runtime.raw.defaultScope,
        sessionKey: input.turn_id ?? 'codex',
        sessionId: input.turn_id ?? 'codex-' + Date.now(),
      });
      process.stdout.write('{}\n');
    }
  }
} catch (error) {
  process.stderr.write('[memory-lancedb-pro] Stop reflection failed: ' + String(error) + '\n');
  process.stdout.write('{}\n');
} finally {
  await closeRuntime().catch(() => {});
}
