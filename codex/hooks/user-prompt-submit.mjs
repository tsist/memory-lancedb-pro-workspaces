import { createRuntime, closeRuntime, embedText } from '../runtime.mjs';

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
function clean(value, maxChars) {
  return String(value ?? '')
    .replace(/<memory>[\s\S]*?<\/memory>/gi, '')
    .replace(/[\r\n]+/g, ' ')
    .trim()
    .slice(0, maxChars);
}

try {
  const input = await readInput();
  const runtime = await createRuntime();
  if (!runtime.config.autoRecall) {
    process.stdout.write('{}\n');
  } else {
    const prompt = String(input.prompt ?? '').trim();
    const skip = !prompt || prompt.length < 8 || /^(记住|忘记|memory_|wiki_)/i.test(prompt);
    if (skip) {
      process.stdout.write('{}\n');
    } else {
      const vector = await embedText(runtime, prompt);
      const hits = await runtime.store.search(runtime.raw.defaultScope, vector, 10, runtime.config.recallMinScore);
      const lines = hits.slice(0, 3).map((hit) => '- ' + clean(hit.text ?? hit.content, Math.max(120, Math.floor(runtime.config.recallMaxChars / 3))));
      const context = lines.length ? '<memory>\n' + lines.join('\n') + '\n</memory>' : '';
      process.stdout.write(context ? JSON.stringify({
        hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: context },
      }) + '\n' : '{}\n');
    }
  }
} catch (error) {
  process.stderr.write('[memory-lancedb-pro] UserPromptSubmit failed: ' + String(error) + '\n');
  process.stdout.write('{}\n');
} finally {
  await closeRuntime().catch(() => {});
}
