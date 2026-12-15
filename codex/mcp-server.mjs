import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import { createRuntime, closeRuntime, savePersistedConfig, reflectConversation, dream } from './runtime.mjs';

const runtime = await createRuntime();
const server = new McpServer({
  name: 'memory-lancedb-pro-v4',
  version: '4.3.0',
});

function zodForSchema(schema) {
  if (!schema || typeof schema !== 'object') return z.any();
  if (Array.isArray(schema.enum) && schema.enum.length > 0) return z.enum(schema.enum);
  if (schema.type === 'string') {
    let value = z.string();
    if (typeof schema.minLength === 'number') value = value.min(schema.minLength);
    return value;
  }
  if (schema.type === 'number' || schema.type === 'integer') {
    let value = z.number();
    if (typeof schema.minimum === 'number') value = value.min(schema.minimum);
    if (typeof schema.maximum === 'number') value = value.max(schema.maximum);
    return value;
  }
  if (schema.type === 'boolean') return z.boolean();
  if (schema.type === 'array') return z.array(zodForSchema(schema.items ?? {}));
  if (schema.type === 'object' || schema.properties) {
    const required = new Set(schema.required ?? []);
    const shape = {};
    for (const [key, child] of Object.entries(schema.properties ?? {})) {
      const childSchema = zodForSchema(child);
      shape[key] = required.has(key) ? childSchema : childSchema.optional();
    }
    return z.object(shape).passthrough();
  }
  return z.any();
}

function serializable(value) {
  if (value === undefined) return null;
  try { JSON.stringify(value); return value; } catch { return String(value); }
}

function toolResult(result) {
  const details = serializable(result?.details ?? result);
  return {
    content: [{ type: 'text', text: JSON.stringify(details, null, 2) }],
    structuredContent: details && typeof details === 'object' ? details : { value: details },
  };
}

const registered = new Map();
const { registerAllMemoryTools } = await import('../dist/tools/register.js');
// v4.1: memory_wm_* tools register as host-style factories (ctx) => tool.
// Invoke them with a synthetic ctx carrying the configured Codex agent lane.
const wmLaneCtx = { agentId: runtime.raw.agentId ?? 'codex', threadId: process.env.CODEX_THREAD_ID || undefined };
registerAllMemoryTools((toolOrFactory) => {
  const tool = typeof toolOrFactory === 'function' ? toolOrFactory(wmLaneCtx) : toolOrFactory;
  if (!tool || !tool.name) return; // factory returned null (e.g. workingMemory disabled)
  registered.set(tool.name, tool);
}, { enableManagementTools: true, enableAliases: true });

let wikiSupplement;
try {
  const { createWikiCorpusSupplement } = await import('../dist/wiki/wiki-supplement.js');
  wikiSupplement = createWikiCorpusSupplement({ config: runtime.config, store: runtime.store });
} catch (error) {
  console.error('[memory-lancedb-pro] Wiki supplement unavailable: ' + String(error));
}

for (const tool of registered.values()) {
  let inputSchema = zodForSchema(tool.parameters ?? { type: 'object', properties: {} });
  server.registerTool(tool.name, {
    description: tool.description,
    inputSchema,
    annotations: { readOnlyHint: !['memory_store', 'memory_update', 'memory_archive', 'memory_forget', 'memory_promote', 'memory_migrate_legacy', 'wiki_new', 'wiki_build', 'wiki_index', 'wiki_sync_links', 'wiki_media', 'wiki_vector_sync', 'memory_wm_create', 'memory_wm_update', 'memory_wm_append', 'memory_wm_archive', 'memory_wm_focus', 'memory_wm_organize', 'memory_wm_claim'].includes(tool.name) },
  }, async (args) => {
    try {
      const result = await tool.execute(args ?? {});
      if (tool.name === 'memory_recall' && result?.details?.success && wikiSupplement) {
        try {
          const wiki = await wikiSupplement.search({ query: args.query, maxResults: args.limit ?? 10 });
          result.details = { ...result.details, wiki, wikiTotal: wiki.length };
          result.content = [{ type: 'text', text: JSON.stringify(result.details, null, 2) }];
        } catch (error) {
          console.error('[memory-lancedb-pro] Wiki supplement search failed: ' + String(error));
        }
      }
      return toolResult(result);
    } catch (error) {
      return {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ error: error instanceof Error ? error.message : String(error) }) }],
      };
    }
  });
}

server.registerTool('memory_config_get', {
  description: 'Read the effective Codex memory configuration. API keys are represented only by their environment variable names.',
  inputSchema: z.object({}),
}, async () => toolResult({
  ...runtime.raw,
  embedding: { ...runtime.raw.embedding, apiKey: undefined },
  configPath: runtime.raw.configPath,
  restartRequiredForChanges: true,
}));

server.registerTool('memory_config_update', {
  description: 'Persist Codex memory configuration changes. The MCP process must be restarted for provider or database changes to take effect.',
  inputSchema: z.object({
    embedding: z.object({
      provider: z.string().optional(),
      model: z.string().optional(),
      baseUrl: z.string().optional(),
      apiKeyEnv: z.string().optional(),
      nativeDimension: z.number().optional(),
      storageDimension: z.number().optional(),
      requestDimensions: z.number().optional(),
    }).optional(),
    retrieval: z.object({
      hybrid: z.boolean().optional(),
      fts: z.boolean().optional(),
      rerank: z.boolean().optional(),
    }).optional(),
    autoRecall: z.boolean().optional(),
    recallMaxChars: z.number().optional(),
    recallMinScore: z.number().optional(),
    reflection: z.object({ enabled: z.boolean().optional(), distillerModel: z.string().optional() }).optional(),
    dreaming: z.object({ enabled: z.boolean().optional(), frequency: z.string().optional(), timezone: z.string().optional() }).optional(),
    workingMemory: z.object({
      enabled: z.boolean().optional(),
      tableName: z.string().optional(),
      crossAgentWriteAllowlist: z.array(z.string()).optional(),
      yamlFormatDefault: z.boolean().optional(),
    }).optional(),
    agentId: z.string().optional(),
    vaultPath: z.string().optional(),
  }).passthrough(),
}, async (args) => toolResult({
  saved: savePersistedConfig(args),
  configPath: runtime.raw.configPath,
  restartRequired: true,
}));

server.registerTool('memory_doctor', {
  description: 'Run an end-to-end health check for LanceDB, embeddings, retrieval, and the Wiki vault.',
  inputSchema: z.object({ includeWiki: z.boolean().optional() }),
}, async (args) => {
  const result = {
    status: await runtime.searchManager.status(),
    embedding: await runtime.searchManager.probeEmbeddingAvailability(),
    vector: await runtime.searchManager.probeVectorAvailability(),
  };
  if (args.includeWiki !== false) {
    try {
      const { checkWikiHealth } = await import('../dist/wiki/wiki-doctor.js');
      result.wiki = await checkWikiHealth();
    } catch (error) { result.wiki = { healthy: false, error: String(error) }; }
  }
  return toolResult(result);
});

server.registerTool('memory_reflect', {
  description: 'Distill a Codex conversation into durable reflection memories using the configured chat provider.',
  inputSchema: z.object({
    messages: z.array(z.object({ role: z.string(), content: z.any() }).passthrough()),
    agentId: z.string().optional(),
    sessionKey: z.string().optional(),
    sessionId: z.string().optional(),
    force: z.boolean().optional(),
  }),
}, async (args) => toolResult(await reflectConversation(runtime, args)));

server.registerTool('memory_dream', {
  description: 'Run a Dreaming light/deep/REM sweep over persistent memories.',
  inputSchema: z.object({ scopes: z.array(z.string()).optional(), force: z.boolean().optional() }),
}, async (args) => toolResult(await dream(runtime, args)));

server.registerResource('memory-status', 'memory://status', {
  title: 'Memory status',
  description: 'Live LanceDB and retrieval status.',
  mimeType: 'application/json',
}, async (uri) => ({
  contents: [{ uri: uri.href, mimeType: 'application/json', text: JSON.stringify(await runtime.searchManager.status(), null, 2) }],
}));

function safeDataFile(relativePath, folder) {
  const base = path.resolve(runtime.raw.dataRoot, folder);
  const target = path.resolve(base, relativePath);
  return target === base || target.startsWith(base + path.sep) ? target : null;
}

server.registerResource('memory-artifact', new ResourceTemplate('memory://artifacts/{path}', { list: undefined }), {
  title: 'Memory artifact',
  description: 'A persisted host-interop artifact emitted by the memory plugin.',
  mimeType: 'application/json',
}, async (uri, variables) => {
  const relativePath = String(variables.path ?? '');
  const target = safeDataFile(relativePath, 'artifacts');
  if (!target || !fs.existsSync(target)) throw new Error('Artifact not found');
  return { contents: [{ uri: uri.href, mimeType: 'application/json', text: fs.readFileSync(target, 'utf8') }] };
});

server.registerResource('memory-event', new ResourceTemplate('memory://events/{id}', { list: undefined }), {
  title: 'Memory event',
  description: 'A persisted reflection or host-interop event.',
  mimeType: 'application/json',
}, async (uri, variables) => {
  const target = safeDataFile(String(variables.id ?? '') + '.json', 'events');
  if (!target || !fs.existsSync(target)) throw new Error('Event not found');
  return { contents: [{ uri: uri.href, mimeType: 'application/json', text: fs.readFileSync(target, 'utf8') }] };
});

const transport = new StdioServerTransport();
await server.connect(transport);
