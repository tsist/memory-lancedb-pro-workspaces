// Select a WM lane before reading runtime settings. Explicit environment overrides win.
process.env.CODEX_MEMORY_AGENT_ID ||= 'zcode';
await import('../codex/mcp-server.mjs');
