// Modified for Memory LanceDB Pro · Workspaces by tsist (2026). See NOTICE and MODIFICATIONS.md.
/** OpenClaw memory entry. Keep discovery free of database and worker startup. */
import { definePluginEntry } from "openclaw/plugin-sdk/plugin-entry";

import { resolveConfig } from './config/resolve-config.js';
import { resolveMemoryBackendConfig } from './config/resolve-backend-config.js';

// Tool registration
import { registerAllMemoryTools, initializeToolContext, getStore, getPluginConfig, getBackendConfig } from './tools/register.js';

// Interop imports
import { createMemoryCapabilityRuntime } from './interop/memory-capability.js';
import { createPublicArtifactsProvider } from './interop/public-artifacts.js';
import { createHostEventsManager } from './interop/host-events.js';

// Wiki supplement imports
import { createWikiCorpusSupplement, createWikiPromptSectionBuilder } from './wiki/wiki-supplement.js';

// Wiki CLI registration
import { bindWikiRoot } from './wiki/wiki-store.js';
import { registerWikiCli } from './wiki/wiki-command.js';

// Phase 3: Plugin state persistence (openKeyedStore)
import { initPluginState, setStats, isStateActive } from './state/plugin-state.js';

// M2: Auto-memory hooks (capture/recall)
import { registerAutoMemoryHooks } from './hooks/auto-memory.js';

// M4: Dreaming engine
import { createDreamingEngine } from './dreaming/engine.js';

// M5: Doctor CLI registration
import { registerDoctorCli } from './doctor/cli.js';

/**
 * Plugin metadata
 */
const id = 'memory-lancedb-pro';
const name = 'Memory LanceDB Pro · Workspaces';
const description = "Independent multi-host edition of Memory LanceDB Pro v4 with concurrent tasks, guarded memory edits and a local multimedia Wiki.";

/**
 * Internal state for capability runtime.
 */
let _capabilityRuntime = null;
let _eventsManager = null;
let _promptBuilder = null;
let _initialized = false;
let _activeBackend;
let _ready;
function registerCommands(api, config) {
    // Wiki CLI
    if (api.registerCli) {
        try {
            api.registerCli(({ program }) => {
                bindWikiRoot(config.vault.path);
                registerWikiCli(program, config, api.config);
            }, {
                descriptors: [{
                    name: 'wiki',
                    description: 'Inspect and initialize the memory wiki vault',
                    hasSubcommands: true,
                }],
            });
            api.logger.info('[memory-lancedb-pro] wiki CLI registered');
        } catch (error) {
            api.logger.error?.(`[memory-lancedb-pro] failed to register wiki CLI: ${error}`);
        }
    }

    // M5: Doctor CLI
    if (api.registerCli) {
        try {
            api.registerCli(({ program }) => {
                registerDoctorCli(program, config, api.config, 'memory-doctor');
            }, {
                descriptors: [{
                    name: 'memory-doctor',
                    description: 'Memory LanceDB Pro doctor — schema validation & contamination cleanup',
                    hasSubcommands: true,
                }],
            });
            api.logger.info('[memory-lancedb-pro] doctor CLI registered');
        } catch (error) {
            api.logger.error?.(`[memory-lancedb-pro] failed to register doctor CLI: ${error}`);
        }
    }
}
function prepare(config, backendConfig) {
    if (!_ready) {
        _ready = initializeToolContext({ config, backendConfig }).catch(error => {
            _ready = null;
            throw error;
        });
    }
    return _ready;
}
function registerTools(api, config, backendConfig) {
    // Factories can execute immediately, including before LanceDB finishes opening.
    const wrap = tool => {
        if (!tool || !tool.name.startsWith('memory_')) return tool;
        return { ...tool, async execute(...args) {
            await prepare(config, backendConfig);
            return tool.execute(...args);
        } };
    };
    registerAllMemoryTools((tool, options) => api.registerTool(
        typeof tool === 'function' ? ctx => wrap(tool(ctx)) : wrap(tool), options
    ), { enableManagementTools: true, enableAliases: true, getConfig: () => config });
}

/**
 * OpenClaw plugin registration.
 */
function register(api) {
    if (['setup-only', 'setup-runtime', 'memory-backend'].includes(api.registrationMode)) return;
    const rawConfig = api.pluginConfig ?? {};
    const config = resolveConfig(rawConfig);
    const backendConfig = resolveMemoryBackendConfig(config);
    if (api.registrationMode === 'cli-metadata') return registerCommands(api, config);
    const backendKey = JSON.stringify([backendConfig.dbPath, backendConfig.tableName,
        backendConfig.connectionMode, backendConfig.embeddingDimension, config.workingMemory, config.defaultScope]);
    if (_activeBackend && _activeBackend !== backendKey) throw Error('MEMORY_BACKEND_CHANGED_RELOAD_REQUIRED');
    bindWikiRoot(config.vault.path);
    _activeBackend = backendKey;
    registerCommands(api, config);
    registerTools(api, config, backendConfig);
    // Metadata and tool discovery must not start clients, workers or persistent stores.
    if (api.registrationMode === 'discovery' || api.registrationMode === 'tool-discovery') return;
    if (_initialized) {
        if (api.registerMemoryCapability && _capabilityRuntime) {
            const primaryWorkspaceRoot = api.config?.agents?.defaults?.workspace ?? process.cwd();
            const publicArtifactsProvider = createPublicArtifactsProvider(primaryWorkspaceRoot);
            api.registerMemoryCapability({
                runtime: _capabilityRuntime,
                publicArtifacts: publicArtifactsProvider,
                promptBuilder: _promptBuilder ?? undefined,
            });
        }
        return;
    }
    _initialized = true;

    api.logger.info('[memory-lancedb-pro] capability-ready (v4)');
    api.logger.info(`  dbPath: ${backendConfig.dbPath}`);
    api.logger.info(`  connectionMode: ${backendConfig.connectionMode}`);
    api.logger.info(`  tableName: ${backendConfig.tableName}`);
    api.logger.info(`  embeddingDimension: ${backendConfig.embeddingDimension}`);
    api.logger.info(`  retrieval.hybrid: ${config.retrieval.hybrid}`);
    api.logger.info(`  retrieval.rerank: ${config.retrieval.rerank}`);
    api.logger.info(`  hostInterop.enableArtifacts: ${config.hostInterop.enableArtifacts}`);
    api.logger.info(`  hostInterop.enableEvents: ${config.hostInterop.enableEvents}`);
    api.logger.info(`  vault.path: ${config.vault?.path ?? 'default'}`);

    api.logger.info('[memory-lancedb-pro] memory tools registered');

    if (rawConfig.autoRecall || rawConfig.reflection?.enabled || rawConfig.dreaming?.enabled) {
        void prepare(config, backendConfig).catch(error => api.logger.error?.('[memory-lancedb-pro] store initialization failed: ' + error.message));
    }
    const primaryWorkspaceRoot = api.config?.agents?.defaults?.workspace ?? process.cwd();
    api.logger.info(`[memory-lancedb-pro] workspace root resolved: ${primaryWorkspaceRoot}`);

    // Wiki supplements
    try {
        _promptBuilder = createWikiPromptSectionBuilder(config);
        if (api.registerMemoryPromptSupplement) {
            api.registerMemoryPromptSupplement(_promptBuilder);
            api.logger.info('[memory-lancedb-pro] wiki prompt supplement registered');
        }
        if (api.registerMemoryCorpusSupplement) {
            const corpusSupplement = createWikiCorpusSupplement({ config, appConfig: api.config });
            api.registerMemoryCorpusSupplement(corpusSupplement);
            api.logger.info('[memory-lancedb-pro] wiki corpus supplement registered');
        }
    } catch (error) {
        api.logger.error?.(`[memory-lancedb-pro] failed to register wiki supplements: ${error}`);
    }

    // Capability runtime
    try {
        _capabilityRuntime = createMemoryCapabilityRuntime({ config });
        api.logger.info('[memory-lancedb-pro] capability runtime created');
        if (api.registerMemoryCapability) {
            const publicArtifactsProvider = createPublicArtifactsProvider(primaryWorkspaceRoot);
            api.registerMemoryCapability({
                runtime: _capabilityRuntime,
                publicArtifacts: publicArtifactsProvider,
                promptBuilder: _promptBuilder ?? undefined,
            });
            api.logger.info('[memory-lancedb-pro] memory capability registered with host');
        }
    } catch (error) {
        api.logger.error?.(`[memory-lancedb-pro] failed to create capability runtime: ${error}`);
        _capabilityRuntime = null;
    }

    // Host events
    if (config.hostInterop.enableEvents) {
        try {
            _eventsManager = createHostEventsManager({ eventsDir: `${primaryWorkspaceRoot}/memory/events` });
            api.logger.info('[memory-lancedb-pro] host events manager created');
        } catch (error) {
            api.logger.error?.(`[memory-lancedb-pro] failed to create events manager: ${error}`);
            _eventsManager = null;
        }
    }

    api.logger.info(`[memory-lancedb-pro] interop status: ${JSON.stringify({
        capability: _capabilityRuntime !== null,
        events: _eventsManager !== null,
        vaultRoot: primaryWorkspaceRoot,
    })}`);

    // Phase 3: Initialize persistent state (fire-and-forget, non-blocking)
    void initPluginState(api).then((stateOk) => {
        if (stateOk) {
            api.logger.info('[memory-lancedb-pro] state store active (openKeyedStore)');
            void setStats({
                dbPath: backendConfig.dbPath,
                tableName: backendConfig.tableName,
                connectionMode: backendConfig.connectionMode,
                embeddingDimension: backendConfig.embeddingDimension,
                registeredAt: Date.now(),
            });
        }
    }).catch((error) => {
        api.logger.warn?.(`[memory-lancedb-pro] state store unavailable: ${error.message}`);
    });

    // M2: Register auto-memory hooks (capture/recall)
    // Probe api.on availability before registering (defensive)
    if (typeof api.on === 'function') {
        try {
            const embeddingConfig = config.embedding ?? {};
            const embeddingDimension = config.embeddingDimension ?? 2560;

            // Lazy embedder wrapper for hooks (embedMultimodal is sync-importable)
            const hookEmbedder = {
                async embed(text) {
                    const { embedMultimodal } = await import('./retrieval/embedder.js');
                    const result = await embedMultimodal({ text }, { ...embeddingConfig, dimension: embeddingDimension });
                    return result.embedding;
                },
            };

            // Lazy store getter — waits for tool context initialization
            const hookStoreGetter = () => getStore();
            const hookEmbedderGetter = () => hookEmbedder;

            registerAutoMemoryHooks(api, {
                getStore: hookStoreGetter,
                getEmbedder: hookEmbedderGetter,
                pluginConfig: rawConfig,
            });
        } catch (error) {
            api.logger.warn?.(`[memory-lancedb-pro] auto-memory hooks not registered: ${error}`);
        }
    } else {
        api.logger.info?.('[memory-lancedb-pro] api.on not available, auto-memory hooks skipped');
    }

    // M4: Initialize dreaming engine (lazy, zero overhead when disabled)
    try {
        const dreamingEngine = createDreamingEngine({
            store: {
                list: async (scopes, category, limit, offset) => {
                    const db = getStore();
                    if (!db) return [];
                    // Adapt to our store API
                    if (db.listEntries) return db.listEntries(scopes, category, limit, offset);
                    return [];
                },
                fetchForCompaction: async (beforeTimestamp, scopes, limit) => {
                    const db = getStore();
                    if (!db || !db.fetchForCompaction) return [];
                    return db.fetchForCompaction(beforeTimestamp, scopes, limit);
                },
                patchMetadata: async (id, patch, scopes) => {
                    const db = getStore();
                    if (!db) return null;
                    if (db.patchMetadata) return db.patchMetadata(id, patch, scopes);
                    return null;
                },
                update: async (id, updates, scopes) => {
                    const db = getStore();
                    if (!db) return null;
                    if (db.update) return db.update(id, updates, scopes);
                    return null;
                },
                store: async (entry) => {
                    const db = getStore();
                    if (!db) return null;
                    return db.store(entry.scope ?? 'default', entry);
                },
                stats: async (scopes) => {
                    const db = getStore();
                    if (!db || !db.stats) return { totalCount: 0, scopeCounts: {} };
                    return db.stats(scopes);
                },
            },
            embedder: {
                async embed(text) {
                    const { embedMultimodal } = await import('./retrieval/embedder.js');
                    const embConfig = config.embedding ?? {};
                    const result = await embedMultimodal({ text }, { ...embConfig, dimension: config.embeddingDimension ?? 2560 });
                    return result.embedding;
                },
            },
            config: rawConfig?.dreaming,
            logger: api.logger,
        });

        if (dreamingEngine.config.enabled) {
            dreamingEngine.start();
            api.logger.info?.(`[memory-lancedb-pro] dreaming engine started (frequency=${dreamingEngine.config.frequency}, timezone=${dreamingEngine.config.timezone})`);
        } else {
            api.logger.info?.('[memory-lancedb-pro] dreaming engine created (disabled, zero overhead)');
        }
    } catch (error) {
        api.logger.warn?.(`[memory-lancedb-pro] dreaming engine not initialized: ${error}`);
    }
}

function getCapability() { return _capabilityRuntime; }
function getEvents() { return _eventsManager; }

export default definePluginEntry({ id, name, description, register });

// ── Exports (preserved from v2) ──
export { DEFAULT_CONFIG } from './config/schema.js';
export { resolveConfig } from './config/resolve-config.js';
export { resolveMemoryBackendConfig } from './config/resolve-backend-config.js';
export { resolveAssetStoreConfig, createAssetStore, initializeAssetStore, getAssetStore, closeAssetStore } from './store/asset-store.js';
export { CURRENT_SCHEMA_VERSION, LATEST_SCHEMA_VERSION, MIGRATION_CAPABILITIES, createMigrationManager, createLegacyMigrationManager, createLegacyMigrator } from './store/migrations.js';
export { LegacyMigrator, findLegacyDatabase, readLegacyEntries, mapLegacyToV2, migrateFromLegacy } from './migration/index.js';
export { createMemoryCapabilityRuntime, getMemoryCapabilityRuntime, getMemorySearchManager, resolveBackendConfigForCapability, createAndInitializeMemoryCapability } from './interop/memory-capability.js';
export { ARTIFACT_PATHS, listPublicArtifacts, hasStandardArtifacts, getArtifactContent, createPublicArtifactsProvider } from './interop/public-artifacts.js';
export { ALLOWED_EVENT_TYPES, isValidEventType, createHostEventsManager, createRecallRecordedEvent, createPromotionAppliedEvent } from './interop/host-events.js';
export { getCapability, getEvents };

// M2: Policy/Prompt-Defense exports (capture removed 2026-08-04)
export { looksLikeEnvelopeSludge, dropMediaNoteLines } from './capture/sanitization.js';
export { normalizeRecallQuery, extractLatestUserText, DEFAULT_RECALL_MAX_CHARS } from './capture/policy.js';
export { looksLikePromptInjection, escapeMemoryForPrompt, formatRelevantMemoriesContext, cleanMemorySearchResults } from './capture/prompt-defense.js';
export { registerAutoMemoryHooks, resolveHookConfig, isMemorySubSession } from './hooks/auto-memory.js';

// M4: Dreaming engine exports
export { createDreamingEngine, normalizeDreamingConfig, parseDailyCron, computeNextDreamingDelayMs, DEFAULT_DREAMING_CONFIG } from './dreaming/engine.js';
export { DREAMING_SOURCE_ALIASES, STORED_MEMORY_SOURCES, VALID_DREAMING_SOURCE_FILTERS } from './dreaming/config.js';

export * from './wiki/index.js';
