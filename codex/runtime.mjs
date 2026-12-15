import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const dataRoot = process.env.CODEX_MEMORY_ROOT || path.join(codexHome, 'memory-lancedb-pro-v4');
const configPath = path.join(dataRoot, 'config.json');
let runtimePromise;

// Optional secrets file: <dataRoot>/secrets.json — { "ENV_NAME": "value" } pairs.
// The Codex plugin host does not reliably propagate user environment variables
// to MCP server / hook child processes, so API keys can be supplied this way.
// Existing environment variables always win; the file only fills gaps.
try {
  const secretsPath = path.join(dataRoot, 'secrets.json');
  if (fs.existsSync(secretsPath)) {
    const secrets = JSON.parse(fs.readFileSync(secretsPath, 'utf8'));
    for (const [key, value] of Object.entries(secrets ?? {})) {
      if (typeof value === 'string' && process.env[key] === undefined) process.env[key] = value;
    }
  }
} catch { /* a malformed secrets file must never break the runtime */ }

function asBool(value, fallback = false) {
  if (value === undefined || value === null || value === '') return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}
function asNumber(value, fallback) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}
function readPersistedConfig() {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    return raw && typeof raw === 'object' ? raw : {};
  } catch { return {}; }
}
function choose(persisted, envName, fallback) {
  return process.env[envName] ?? persisted ?? fallback;
}

export function getCodexConfig() {
  const persisted = readPersistedConfig();
  const pe = persisted.embedding && typeof persisted.embedding === 'object' ? persisted.embedding : {};
  const provider = choose(pe.provider, 'CODEX_MEMORY_EMBEDDING_PROVIDER', 'dashscope');
  const isCompatible = ['openai', 'openai-compatible', 'compatible'].includes(String(provider).toLowerCase());
  const defaultBaseUrl = isCompatible
    ? 'https://api.openai.com/v1'
    : 'https://dashscope.aliyuncs.com/api/v1/services/embeddings/multimodal-embedding/multimodal-embedding';
  const defaultModel = isCompatible ? 'text-embedding-3-small' : 'tongyi-embedding-vision-flash-2026-03-06';
  const vaultPath = choose(persisted.vaultPath, 'CODEX_MEMORY_WIKI_PATH', path.join(dataRoot, 'wiki'));
  const dbPath = choose(persisted.dbPath, 'CODEX_MEMORY_DB_PATH', path.join(dataRoot, 'db'));
  return {
    dbPath,
    tableName: choose(persisted.tableName, 'CODEX_MEMORY_TABLE', 'memories'),
    embeddingDimension: asNumber(process.env.CODEX_MEMORY_EMBEDDING_DIMENSION ?? persisted.embeddingDimension, 2560),
    defaultScope: choose(persisted.defaultScope, 'CODEX_MEMORY_SCOPE', 'default'),
    vaultPath,
    retrieval: {
      hybrid: asBool(process.env.CODEX_MEMORY_HYBRID ?? persisted.retrieval?.hybrid, true),
      fts: asBool(process.env.CODEX_MEMORY_FTS ?? persisted.retrieval?.fts, true),
      rerank: asBool(process.env.CODEX_MEMORY_RERANK ?? persisted.retrieval?.rerank, false),
      rerankProvider: persisted.retrieval?.rerankProvider ?? 'none',
      rerankModel: persisted.retrieval?.rerankModel ?? 'qwen3-vl-rerank',
      rerankBaseUrl: persisted.retrieval?.rerankBaseUrl,
      rerankApiKeyEnv: persisted.retrieval?.rerankApiKeyEnv ?? 'DASHSCOPE_API_KEY',
    },
    embedding: {
      provider,
      model: choose(pe.model, 'CODEX_MEMORY_EMBEDDING_MODEL', defaultModel),
      baseUrl: choose(pe.baseUrl, 'CODEX_MEMORY_EMBEDDING_BASE_URL', defaultBaseUrl),
      apiKeyEnv: choose(pe.apiKeyEnv, 'CODEX_MEMORY_EMBEDDING_API_KEY_ENV', isCompatible ? 'OPENAI_API_KEY' : 'DASHSCOPE_API_KEY'),
      nativeDimension: asNumber(pe.nativeDimension, 768),
      storageDimension: asNumber(pe.storageDimension, 2560),
      requestDimensions: pe.requestDimensions,
      organization: pe.organization,
    },
    hostInterop: { enableArtifacts: true, enableEvents: true },
    context: {
      includeCompiledDigestPrompt: asBool(process.env.CODEX_MEMORY_COMPILED_DIGEST ?? persisted.context?.includeCompiledDigestPrompt, false),
    },
    autoRecall: asBool(process.env.CODEX_MEMORY_AUTORECALL ?? persisted.autoRecall, false),
    recallMaxChars: asNumber(process.env.CODEX_MEMORY_RECALL_MAX_CHARS ?? persisted.recallMaxChars, 1000),
    recallMinScore: asNumber(process.env.CODEX_MEMORY_RECALL_MIN_SCORE ?? persisted.recallMinScore, 0.7),
    reflection: {
      enabled: asBool(process.env.CODEX_MEMORY_REFLECTION ?? persisted.reflection?.enabled, false),
      distillerModel: process.env.CODEX_MEMORY_REFLECTION_MODEL ?? persisted.reflection?.distillerModel ?? null,
      maxConcurrency: asNumber(persisted.reflection?.maxConcurrency, 2),
      derivedMaxAgeDays: asNumber(persisted.reflection?.derivedMaxAgeDays, 14),
      mappedMaxAgeDays: asNumber(persisted.reflection?.mappedMaxAgeDays, 60),
      admissionPreset: persisted.reflection?.admissionPreset ?? 'balanced',
    },
    dreaming: {
      enabled: asBool(process.env.CODEX_MEMORY_DREAMING ?? persisted.dreaming?.enabled, false),
      frequency: persisted.dreaming?.frequency ?? '0 3 * * *',
      timezone: persisted.dreaming?.timezone ?? 'Asia/Shanghai',
      phases: persisted.dreaming?.phases ?? { light: {}, deep: {}, rem: {} },
      verboseLogging: asBool(persisted.dreaming?.verboseLogging, false),
    },
    // v4.1: working-memory (工作任务) per-agent lanes
    workingMemory: {
      enabled: asBool(process.env.CODEX_MEMORY_WM_ENABLED ?? persisted.workingMemory?.enabled, true),
      tableName: persisted.workingMemory?.tableName ?? 'working_memory',
      crossAgentWriteAllowlist: persisted.workingMemory?.crossAgentWriteAllowlist ?? ['main'],
      yamlFormatDefault: asBool(persisted.workingMemory?.yamlFormatDefault, false),
    },
    agentId: process.env.CODEX_MEMORY_AGENT_ID ?? persisted.agentId ?? 'codex',
    chat: {
      provider: process.env.CODEX_MEMORY_CHAT_PROVIDER ?? persisted.chat?.provider ?? provider,
      model: process.env.CODEX_MEMORY_CHAT_MODEL ?? persisted.chat?.model ?? 'gpt-4o-mini',
      baseUrl: process.env.CODEX_MEMORY_CHAT_BASE_URL ?? persisted.chat?.baseUrl,
      apiKeyEnv: process.env.CODEX_MEMORY_CHAT_API_KEY_ENV ?? persisted.chat?.apiKeyEnv ?? (isCompatible ? 'OPENAI_API_KEY' : 'DASHSCOPE_API_KEY'),
    },
    dataRoot,
    configPath,
    pluginRoot,
  };
}

export async function createRuntime({ configOverride } = {}) {
  if (runtimePromise && !configOverride) return runtimePromise;
  const raw = configOverride ?? getCodexConfig();
  fs.mkdirSync(raw.dataRoot ?? dataRoot, { recursive: true });
  fs.mkdirSync(raw.dbPath, { recursive: true });
  fs.mkdirSync(raw.vaultPath, { recursive: true });
  process.env.WIKI_ROOT = raw.vaultPath;
  const promise = (async () => {
    const [{ resolveConfig }, { resolveMemoryBackendConfig }, registerModule, embedderModule] = await Promise.all([
      import('../dist/config/resolve-config.js'),
      import('../dist/config/resolve-backend-config.js'),
      import('../dist/tools/register.js'),
      import('../dist/retrieval/embedder.js'),
    ]);
    const config = resolveConfig({
      dbPath: raw.dbPath,
      tableName: raw.tableName,
      embeddingDimension: raw.embeddingDimension,
      defaultScope: raw.defaultScope,
      retrieval: raw.retrieval,
      hostInterop: raw.hostInterop,
      vault: { path: raw.vaultPath },
      context: raw.context,
      embedding: raw.embedding,
    });
    Object.assign(config, {
      autoRecall: raw.autoRecall,
      recallMaxChars: raw.recallMaxChars,
      recallMinScore: raw.recallMinScore,
      reflection: raw.reflection,
      dreaming: raw.dreaming,
      workingMemory: raw.workingMemory,
      chat: raw.chat,
      codex: raw,
    });
    const backendConfig = resolveMemoryBackendConfig(config);
    await registerModule.initializeToolContext({ config, backendConfig });
    return {
      raw,
      config,
      backendConfig,
      store: registerModule.getStore(),
      searchManager: registerModule.getSearchManager(),
      embedder: embedderModule,
      close: async () => { await registerModule.closeToolContext(); },
    };
  })();
  if (!configOverride) runtimePromise = promise;
  try { return await promise; } catch (error) { if (!configOverride) runtimePromise = undefined; throw error; }
}

export async function closeRuntime() {
  if (!runtimePromise) return;
  const runtime = await runtimePromise.catch(() => null);
  runtimePromise = undefined;
  await runtime?.close?.();
}

export function savePersistedConfig(patch) {
  const current = readPersistedConfig();
  const next = { ...current, ...patch };
  if (patch.embedding) next.embedding = { ...(current.embedding ?? {}), ...patch.embedding };
  if (patch.retrieval) next.retrieval = { ...(current.retrieval ?? {}), ...patch.retrieval };
  if (patch.reflection) next.reflection = { ...(current.reflection ?? {}), ...patch.reflection };
  if (patch.dreaming) next.dreaming = { ...(current.dreaming ?? {}), ...patch.dreaming };
  if (patch.workingMemory) next.workingMemory = { ...(current.workingMemory ?? {}), ...patch.workingMemory };
  if (patch.chat) next.chat = { ...(current.chat ?? {}), ...patch.chat };
  fs.mkdirSync(dataRoot, { recursive: true });
  fs.writeFileSync(configPath, JSON.stringify(next, null, 2) + '\n', 'utf8');
  return next;
}

export async function embedText(runtime, text) {
  const result = await runtime.embedder.embedMultimodal({ text }, { ...runtime.config.embedding, dimension: runtime.config.embeddingDimension });
  return result.embedding;
}

function chatEndpoint(chat) {
  const base = chat.baseUrl || (String(chat.provider).toLowerCase() === 'dashscope'
    ? 'https://dashscope.aliyuncs.com/compatible-mode/v1'
    : 'https://api.openai.com/v1');
  const normalized = String(base).replace(/\/+$/, '');
  return normalized.endsWith('/chat/completions') ? normalized : normalized + '/chat/completions';
}

export async function runChatCompletion(runtime, messages, { model } = {}) {
  const chat = runtime.config.chat;
  const apiKey = process.env[chat.apiKeyEnv];
  if (!apiKey) throw new Error('Chat API key not found in ' + chat.apiKeyEnv);
  const response = await fetch(chatEndpoint(chat), {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: model || chat.model, messages, temperature: 0.1 }),
  });
  const bodyText = await response.text();
  let body;
  try { body = JSON.parse(bodyText); } catch { body = { message: bodyText.slice(0, 300) }; }
  if (!response.ok) throw new Error('Chat completion failed: HTTP ' + response.status + ' ' + (body.error?.message ?? body.message ?? ''));
  return body.choices?.[0]?.message?.content ?? body.choices?.[0]?.text ?? '';
}

export async function reflectConversation(runtime, { messages, agentId = runtime.raw.defaultScope, sessionKey = 'codex', sessionId = 'codex-' + Date.now(), force = false } = {}) {
  if (!runtime.config.reflection.enabled && !force) return { stored: 0, skipped: true, reason: 'reflection_disabled' };
  const [{ runReflectionPipeline, normalizeReflectionConfig }, { normalizeAdmissionControlConfig }] = await Promise.all([
    import('../dist/reflection/distiller.js'),
    import('../dist/reflection/admission.js'),
  ]);
  const reflectionConfig = normalizeReflectionConfig(runtime.config);
  const admissionConfig = normalizeAdmissionControlConfig({ enabled: true, preset: reflectionConfig.admissionPreset });
  return runReflectionPipeline({
    api: {},
    agentId,
    sessionKey,
    sessionId,
    messages,
    reflectionConfig,
    admissionConfig,
    getStore: () => runtime.store,
    getEmbedder: () => ({ dimension: runtime.config.embeddingDimension, embed: (value) => embedText(runtime, value) }),
    mockRunner: async ({ prompt, model }) => ({ text: await runChatCompletion(runtime, [{ role: 'user', content: prompt }], { model }) }),
    onLog: (level, message) => { if (level === 'warn') console.error('[memory-lancedb-pro] ' + message); },
    timeoutMs: 120000,
  });
}

export async function dream(runtime, { scopes, force = false } = {}) {
  const [{ createDreamingEngine }] = await Promise.all([import('../dist/dreaming/engine.js')]);
  const embedder = { dimension: runtime.config.embeddingDimension, embed: (value) => embedText(runtime, value) };
  const store = runtime.store;
  const adaptedStore = {
    list: (scopeList, category, limit, offset) => store.listEntries(scopeList, category, limit, offset),
    fetchForCompaction: (...args) => store.fetchForCompaction(...args),
    patchMetadata: (id, patch, scopeList) => store.patchMetadata(id, patch, scopeList),
    update: (id, updates, scopeList) => store.update(id, updates, Array.isArray(scopeList) ? scopeList[0] : scopeList),
    store: (payload) => store.store(payload.scope ?? runtime.raw.defaultScope, payload),
    stats: (...args) => store.stats(...args),
  };
  const engine = createDreamingEngine({
    store: adaptedStore,
    embedder,
    config: { ...runtime.config.dreaming, enabled: force ? true : runtime.config.dreaming.enabled },
    getScopes: async () => Object.keys((await store.stats()).scopeCounts ?? {}),
    logger: { debug: console.error, info: console.error, warn: console.error },
  });
  return engine.runSweep(scopes);
}

process.once('SIGTERM', () => { closeRuntime().catch(() => {}); });
process.once('SIGINT', () => { closeRuntime().catch(() => {}); });
