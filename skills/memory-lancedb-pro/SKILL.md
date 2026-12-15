---
name: memory-lancedb-pro
description: Use the persistent LanceDB memory, working-memory (工作任务), and Wiki tools exposed by the memory-lancedb-pro-v4 Codex plugin for recall, storage, task-state tracking, migration, reflection, and Dreaming.
---

# Memory LanceDB Pro · Workspaces for Codex

## Session start (replaces OpenClaw auto-recall hooks)

1. Call `memory_wm_get` with view=resume and a known taskId or thread binding. If ambiguous, match the goal using `memory_wm_board` in your lane. Empty result means nothing is pending.
2. When the user's request may depend on prior preferences, facts, or decisions, call `memory_recall` with a focused query before answering.

## During the task

- Use `memory_store` for durable facts, preferences, and decisions that should survive the current task (categories: preference, fact, decision, entity, reflection, other).
- Track concurrent roots and nested tasks with `memory_wm_create` (taskId wm-YYYY-MM-DD-topic). Keep each child’s plan, evidence, owner and next actions on that child. Use structure.parentId, order, startAfter, acceptAfter, participation, workspaces, documents and gates.
- Use `memory_wm_board` with filter=roots, a rootId, or filter=ready/blocked/leased. A preview from a legacy plan is a proposal only. Never infer links from names. Inspect the current documents and the matching version of each approval before proceeding.
- `memory_wm_focus` binds a task for reads. If the host has no reliable thread ID or shares it across workers, use a distinct contextKey per worker and reuse it on every call. Never put secrets in this key.
- Claim each parallel task with `memory_wm_claim` before writing. Declare disjoint write directories, share references read-only, renew before expiry and release at handoff. These are cooperative leases, not filesystem permissions.
- Always supply taskId for update, append and archive. Serialize writes to the same task. Prefer `memory_wm_append` for array additions. `memory_wm_update` replaces entire arrays and requires ifRevision for that. Re-read and reconcile any version conflict.
- `memory_wm_organize` validates a changes array by default. Only apply reviewed changes with dryRun=false and each task’s ifRevision. Preserve ifPlan from plan previews. Never auto-adopt historical links or manufacture approval evidence.
- `memory_wm_list` defaults to summaries. Use view=full for full records or `memory_wm_get` with field, limit and offset to page through evidence. Only close the named task after checking prerequisites and required children.
- Lane isolation: writes bind to your own lane automatically. Cross-lane reads are allowed via `scope="agent:<id>"`; cross-lane writes require the lane to be in `workingMemory.crossAgentWriteAllowlist`.

## Task wrap-up (replaces the reflection distiller hook)

- Close out the working-memory task with `memory_wm_archive` (required fields: goal, outcome, decisions, learnings, artifacts; missing ones are reported).
- Distill durable lessons into long-term memory with `memory_store` using `category="reflection"`.
- For a full pipeline distillation of a conversation, call `memory_reflect` (requires a configured chat provider key).

## Wiki knowledge base

- Use `wiki_query` for local search or explicitly requested semantic searches or `wiki_get` for source-backed project notes; `wiki_new` to create entries with front matter.
- Explore the knowledge graph with `wiki_traverse` (N-hop BFS expansion with depth/direction/edge-type filters), `wiki_path` (shortest path between two entries), and `wiki_search` (pure semantic vector search).
- Run `wiki_build` after substantial Wiki edits (incremental by default, `force: true` for a full local rebuild); `wiki_doctor` lints the vault and reports graph quality (isolated docs / tag coverage / hub centrality); `wiki_sync_links` fixes backlinks.

## Data and providers

Use the configured runtime paths for the memory DB and Wiki. The Codex configuration root may differ from the shared data root. Embeddings use DashScope multimodal by default; the key is read from DASHSCOPE_API_KEY or the variable named by CODEX_MEMORY_EMBEDDING_API_KEY_ENV. Without a working embedding key, retrieval degrades gracefully to FTS + lexical search (use wiki_query without a mode for local ranking).

## Opt-in automatic behavior

Automatic prompt recall and Stop-hook reflection are opt-in (hooks are disabled by default):

    $env:CODEX_MEMORY_AUTORECALL = "true"
    $env:CODEX_MEMORY_REFLECTION = "true"

Dreaming sweeps (light archive + deep promote + REM insight) can be run explicitly with `memory_dream`, or scheduled via a Codex automation running `node "%PLUGIN_ROOT%\codex\dream-sweep.mjs"`. Enable the in-process scheduler with `CODEX_MEMORY_DREAMING=true`.

## Management tools

`memory_doctor` (health check), `memory_config_get` / `memory_config_update` (persisted config, restart required), `memory_stats`, `memory_debug` (retrieval trace), `memory_migrate_legacy`, and `memory_forget` are available for diagnostics and maintenance.

## Local Wiki files and guarded corrections

- Use wiki_build for the local graph, digest and keyword index, including force=true. After an edit, run wiki_sync_links and wiki_index as needed. Use wiki_query without a mode for local results or mode=keyword for pages and matchedNodes, then wiki_get for Markdown. A stale graph needs wiki_build.
- wiki_media imports an authorized local original into an existing shared page. Use action=import, page (category/name.md), an absolute sourcePath, optional title, caption and startSeconds/endSeconds. Verify with action=verify and check hasMore. Use action=list or search with query to recover paths. Never upload originals. Text attachments require _media/inbox or an approved source root.
- wiki_vector_sync previews locally by default. Only after the user explicitly requests remote text indexing and authorizes costs, submit dryRun=false for a bounded batch. Do not assume a request to build the Wiki includes this. Explicit hybrid/vector mode or wiki_search can send query text to a provider.
- For durable facts use memory_store with localOnly=true when provider access is not authorized. Do not send attached images unless the user authorizes image embedding. Save actual Wiki files through wiki_media.
- For memory_update inspect=true with the full memoryId and known scopeFilter first. Preview with dryRun=true, then submit the approved content with ifRevision, a stable requestId, reason and sourceRef. Supply effectiveAt only if known. On conflict inspect again and reconcile. Keep parallel proposals in their own WM tasks. Only reembed=true with explicit external processing approval.
