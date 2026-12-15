# Memory LanceDB Pro · Workspaces

[中文](README.md) · [Provenance](UPSTREAM.md) · [Release notes](CHANGELOG.md) · [License notices](NOTICE)

A local memory store, a task board for parallel agents and a Markdown Wiki with attachments. Run the plugin in OpenClaw or connect Codex, ZCode and Kimi over stdio MCP.

**Original project** — [Memory LanceDB Pro v4 by canxia-hub and contributors](https://github.com/canxia-hub/memory-lancedb-pro-v4). This independent edition is maintained by [tsist](https://github.com/tsist). Its porting baseline is [v4.2.0 at 5ebf7ef](https://github.com/canxia-hub/memory-lancedb-pro-v4/tree/5ebf7efc06b5d078ac4ad2bd4973a6c48db7666a). The Workspaces release series starts at 4.3.0.

## Start with a local test

Use Node 24.16 or later in the 24.x series, or Node 26.1 or later. The MCP runtime alone also supports Node 22.20. The following smoke test uses a temporary database and Wiki, a generated audio fixture and a local-only memory write. No provider account is required.

```sh
git clone --branch v4.3.1 https://github.com/tsist/memory-lancedb-pro-workspaces.git
cd memory-lancedb-pro-workspaces
npm ci --omit=dev --omit=peer --ignore-scripts
node scripts/wiki-smoke.mjs
```

In the client's stdio MCP configuration, set the command to `node` and supply the absolute path to one entry as its only argument. The [Chinese README](README.md) includes a complete JSON example.

| Client | Entry | Default task scope |
| --- | --- | --- |
| Codex | `codex/mcp-server.mjs` | `agent:codex` |
| ZCode | `zcode/server.mjs` | `agent:zcode` |
| Kimi | `kimi/server.mjs` | `agent:kimi` |

Set `CODEX_MEMORY_ROOT` to the same absolute directory for trusted clients that share a store. Use separate directories for independent profiles. The default is `$CODEX_HOME/memory-lancedb-pro-v4`, with `$HOME/.codex` as the fallback Codex home. The database and vault default to `db/` and `wiki/` under that root. Override individual paths with `CODEX_MEMORY_DB_PATH` and `CODEX_MEMORY_WIKI_PATH`. Back up existing stores and stop older writers before migrating.

## One skill for memory, tasks and Wiki

[`$memory-lancedb-pro`](skills/memory-lancedb-pro/SKILL.md) has one entry point with three on-demand references in Chinese. It can combine a task handoff, a verified Wiki attachment and a correction to a durable fact in one request.

Codex and OpenClaw declare the same skills directory. In OpenClaw, check discovery with `openclaw skills info memory-lancedb-pro --json`. For clients configured only through MCP that also support local skills, extract the [standalone skill archive](https://github.com/tsist/memory-lancedb-pro-workspaces/releases/download/v4.3.1/memory-lancedb-pro-skill-4.3.1.zip) and place the complete `memory-lancedb-pro/` folder in the client's skills directory. Keep the references and UI metadata together and avoid duplicate installations. The skill still needs the plugin tools. Run `npm run test:skill` in the source checkout to exercise its examples using temporary data.

## Common tasks

- **Track a project.** Use `memory_wm_create` with explicit task IDs. Link children through `structure.parentId`. Add workspaces, documents, dependencies and acceptance gates as needed. Inspect the tree with `memory_wm_board`. A workspace claim is cooperative and does not control OS permissions.
- **Revise a fact.** Inspect a full memory ID and scope through `memory_update`. Preview the proposed edit, then submit the current `ifRevision` and a stable `requestId`. Re-read on conflict. For local-only storage set `localOnly:true` on `memory_store`.
- **Index the Wiki.** Use `wiki_new` for the first article. Edit its Markdown and run `wiki_build`. Verify with `wiki_doctor`. Query locally with `wiki_query` and read the page with `wiki_get`. Creating pages, syncing links and updating indexes can modify Markdown.
- **Keep evidence.** Import an authorized file with `wiki_media`, then use its `verify` action. Media objects are keyed by SHA-256. File metadata and optional time ranges live next to the vault. Restrict imports with `WIKI_MEDIA_SOURCE_ROOTS`.
- **Delete with care.** `memory_wm_archive` retains a task snapshot. `memory_archive` requires explicit `hard:true` for deletion. `memory_forget` is an explicit permanent-delete alias.

To build and check an existing vault from a shell, run `node codex/wiki-local.mjs build --vault "/absolute/path/to/wiki"`. This uses the local Wiki tools and avoids the OpenClaw CLI's dependency loading overhead.

## OpenClaw and development

Run the full install with a supported SDK runtime. Configure OpenClaw with the local repository path in `plugins.load.paths`, allow the plugin ID `memory-lancedb-pro` and select it for the memory slot. Set `dbPath` and `vault.path` under its plugin config. The upstream plugin uses the same ID, so enable only one version per host. The [OpenClaw documentation](https://docs.openclaw.ai/plugins) covers host policy. Conversation access requires separate approval for optional hooks.

```sh
npm ci --ignore-scripts
npm run typecheck
npm run build
npm test
npm run test:hosts
npm run test:skill
```

Runtime JavaScript is maintained in `dist/`. The TypeScript build runs with `noEmit` and strict declaration checking. Preserve the runtime directory. The host test uses three MCP processes with an isolated shared store and local fixtures.

## Privacy and license

Grant access only to trusted clients. Keep credentials and data outside the checkout. Wiki builds, including forced builds, run locally. `wiki_vector_sync` previews by default. Applying it may send text to an embedding provider. Other features such as ordinary memory writes, semantic recall and diagnostics may use provider APIs. Automatic recall, reflection and scheduled Dreaming are off by default.

Original additions are available under [Apache-2.0](LICENSE). The pinned upstream README specifies Apache-2.0 and its package manifest specifies MIT. Keep [NOTICE](NOTICE), [license texts](LICENSES) and [modification notices](MODIFICATIONS.md) with redistributions. Report issues [here](https://github.com/tsist/memory-lancedb-pro-workspaces/issues) using redacted examples only.
