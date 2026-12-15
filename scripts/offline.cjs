// Block provider calls for test processes. All test embeddings must supply their own mock.
for (const name of Object.keys(process.env)) {
    if (/API_KEY|^DASHSCOPE_|^CODEX_MEMORY_.*KEY|^OPENAI_|^QWEN_/.test(name)) delete process.env[name];
}
globalThis.fetch = async () => { throw new Error('Offline test: outbound fetch disabled'); };
