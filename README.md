# Memory LanceDB Pro · Workspaces

[English](README.en.md) · [任务管理](WM-GUIDE.md) · [Wiki 与记忆修订](WIKI-GUIDE.md) · [发行说明](CHANGELOG.md) · [项目来源](UPSTREAM.md)

用同一份本地数据管理长期记忆、多个项目的并行任务和带附件的 Markdown 知识库。支持 OpenClaw，以及 Codex、ZCode、Kimi 的 stdio MCP 接入。

**原项目为 [canxia-hub/memory-lancedb-pro-v4](https://github.com/canxia-hub/memory-lancedb-pro-v4)。** 感谢原作者和贡献者。本仓库由 [tsist](https://github.com/tsist) 独立维护，以 [v4.2.0 · 5ebf7ef](https://github.com/canxia-hub/memory-lancedb-pro-v4/tree/5ebf7efc06b5d078ac4ad2bd4973a6c48db7666a) 为移植基线。Workspaces 从 4.3.0 开始独立编号。上游的两项许可声明、OpenClaw 署名与变更记录见 [NOTICE](NOTICE)、[来源说明](UPSTREAM.md) 和 [逐文件对照](MODIFICATIONS.md)。

## 可以做什么

| 场景 | 做法 |
| --- | --- |
| 同时推进多个项目 | 用 `memory_wm_board` 查看主任务和子树，按 `taskId` 或线程绑定恢复。多个候选时不按更新时间猜测 |
| 子任务独立交付 | 记录工作目录、现行文档、历史版本、前置条件和验收门槛。用 `memory_wm_claim` 领取任务、检查写目录是否重叠 |
| 多个客户端修订同一条记忆 | 先读版本，再用 `ifRevision` 和稳定的 `requestId` 提交。冲突时重读，重复请求可识别 |
| 搜索项目资料 | `wiki_build` 在本地增量构建图谱、摘要和关键词索引。用 `wiki_query` 定位，然后用 `wiki_get` 读原文 |
| 保留附件证据 | `wiki_media` 保存图片、音视频、PDF、模型和字幕等原件，按 SHA-256 去重，支持时间片段与完整性检查 |

## 快速上手

准备 Git、npm 和 Node.js。推荐使用 **Node 24.16 以上的 24.x**，也可以使用 26.1 以上版本。仅运行 MCP 时可用 Node 22.20。已在 Windows 上验证，其他平台需确认 LanceDB 对应的原生包可用。

```sh
git clone --branch v4.3.1 https://github.com/tsist/memory-lancedb-pro-workspaces.git
cd memory-lancedb-pro-workspaces
npm ci --omit=dev --omit=peer --ignore-scripts
node scripts/wiki-smoke.mjs
```

最后一条命令在临时目录启动、关闭并重新打开 MCP 服务，试写一页 Wiki 和一份音频附件，检查内容与修订记录。输出包含 `"mediaReadback":true` 和 `"providerAttempts":0` 即通过。这个流程不需要模型密钥。

### 连接 MCP 客户端

在客户端的 MCP 配置里添加一个 stdio 服务。把示例中的两个目录换成你的绝对路径。不同客户端连接同一份数据时，使用相同的 `CODEX_MEMORY_ROOT` 并按下表替换入口。

```json
{
  "mcpServers": {
    "memory-lancedb-pro": {
      "command": "node",
      "args": ["C:/Tools/memory-lancedb-pro-workspaces/codex/mcp-server.mjs"],
      "env": {
        "CODEX_MEMORY_ROOT": "C:/Data/agent-memory"
      }
    }
  }
}
```

| 客户端 | 相对项目根目录的入口 | 默认任务车道 |
| --- | --- | --- |
| Codex | `codex/mcp-server.mjs` | `agent:codex` |
| ZCode | `zcode/server.mjs` | `agent:zcode` |
| Kimi | `kimi/server.mjs` | `agent:kimi` |

Codex 插件清单位于 [plugin.json](.codex-plugin/plugin.json)，可直接查看 [MCP 入口](.mcp.json) 和 [技能文档](skills/memory-lancedb-pro/SKILL.md)。同一客户端只配置一次服务。升级前备份数据目录，停止旧版对同一车道的写入，再切换新进程。需要隔离时给不同客户端使用独立根目录。

未设置根目录时使用 `$CODEX_HOME/memory-lancedb-pro-v4`，未设置 `CODEX_HOME` 时使用用户主目录的 `.codex`。默认数据库和 Wiki 分别在根目录的 `db/` 与 `wiki/` 下。已有库可通过 `CODEX_MEMORY_DB_PATH` 和 `CODEX_MEMORY_WIKI_PATH` 指定。多个写入端需要使用兼容的表名、向量维度和插件版本。

### 一个技能处理三种工作

[`$memory-lancedb-pro`](skills/memory-lancedb-pro/SKILL.md) 只注册一个技能。它按当前问题选择长期记忆、WM 协作或 Wiki 操作说明。请求同时涉及多个目标时，可在同一流程里处理。比如“接续我的音频交付任务，把这段录音放进 Wiki，记住确认后的交付格式”。

- Codex 和 OpenClaw 的插件清单都指向 `skills/`。已经加载该插件时，先检查是否已发现同名技能。OpenClaw 可用 `openclaw skills info memory-lancedb-pro --json` 检查来源和可用状态。
- 如果客户端只配置了 MCP，且支持读取本地技能，可下载[独立技能包](https://github.com/tsist/memory-lancedb-pro-workspaces/releases/download/v4.3.1/memory-lancedb-pro-skill-4.3.1.zip)，将整个 `memory-lancedb-pro/` 放入客户端的技能目录。保留 `references/` 和 `agents/`。技能包提供用法说明，实际读写仍需要已连接的插件服务。同名技能只保留一份有效入口。
- 在源码目录运行 `npm run test:skill`，可用临时数据库、合成音频和本地 MCP 验证技能示例，无须提供模型密钥。

### 第一次使用

以下为 MCP 工具调用示例。在新测试库里创建两个任务，然后查看整棵任务树。

```text
memory_wm_create({"taskId":"demo-launch","goal":"发布一个版本"})
memory_wm_create({"taskId":"demo-check","goal":"验证安装","structure":{"parentId":"demo-launch","participation":"required"}})
memory_wm_board({"rootId":"demo-launch"})
```

创建页面后，把内容写入返回的 Markdown 路径，再构建并核查链接。

```text
wiki_new({"category":"reference","title":"release-notes"})
wiki_build({})
wiki_doctor({})
wiki_get({"lookup":"references/release-notes.md"})
```

已有 Wiki 也可从命令行直接构建。下面的入口复用相同的本地工具，并在完成后运行健康检查。

```sh
node codex/wiki-local.mjs build --vault "C:/Data/agent-memory/wiki"
node codex/wiki-local.mjs doctor --vault "C:/Data/agent-memory/wiki"
```

### OpenClaw 与开发环境

使用支持 SDK 的 Node 版本，从源码目录执行完整安装。该步骤会重建本项目的 `node_modules`。安装后按 [OpenClaw 插件文档](https://docs.openclaw.ai/plugins) 将本地项目目录加入 `plugins.load.paths`，在允许列表中加入 `memory-lancedb-pro`，并使用同名 memory slot。以下是独立测试配置片段，合并时保留已有设置。

```json
{
  "plugins": {
    "allow": ["memory-lancedb-pro"],
    "load": {"paths": ["C:/Tools/memory-lancedb-pro-workspaces"]},
    "slots": {"memory": "memory-lancedb-pro"},
    "entries": {
      "memory-lancedb-pro": {
        "enabled": true,
        "config": {
          "dbPath": "C:/Data/agent-memory/db",
          "vault": {"path": "C:/Data/agent-memory/wiki"}
        }
      }
    }
  }
}
```

```sh
npm ci --ignore-scripts
npm run typecheck
npm run build
npm test
npm run test:hosts
npm run test:skill
```

已验证 OpenClaw 2026.12.11 的 33 个工具和 MCP 端的 38 个工具。项目保留原插件 ID，避免与原版在同一宿主中同时激活。运行逻辑维护在 `dist/`，源码类型和声明参与严格检查，构建使用 `noEmit`。请勿清空 `dist/`。本仓库通过 GitHub 提供源码，没有发布 npm 包。

## 使用边界

- **本地与外部处理**　`wiki_build` 包括强制重建都不请求模型。`wiki_vector_sync` 默认预览。传入 `dryRun:false` 可能将正文交给外部嵌入服务并产生费用。仅本地保存长期记忆请用 `memory_store({"text":"示例","localOnly":true})`。自动召回、反思和 Dreaming 默认关闭。配置服务商后，普通记忆写入、召回、语义检索和诊断可能产生外部请求。
- **文件与隐私**　只向受信任的本地客户端开放 MCP。用 `WIKI_MEDIA_SOURCE_ROOTS` 限制可导入目录。不要将密钥、数据库、Wiki 原文或附件放进仓库。`wiki_new` 会同步反链和索引，`wiki_sync_links` 也会改写受管的 Markdown 区块。先备份已有库。
- **并发**　任务车道按代理划分。工作目录租约提供协作检查，不会改变系统文件权限。请勿把共享进程或共享磁盘当作不受信任租户间的安全边界。
- **删除**　`memory_wm_archive` 归档工作任务。`memory_archive` 仅在明确传入 `hard:true` 时永久删除记忆，`memory_forget` 是永久删除的快捷入口。
- **性能**　OpenClaw 独立 CLI 冷启动加载完整依赖时可能较慢并报告关闭超时。日常构建优先使用已连接的 `wiki_build` 或上面的本地命令。其他已知限制见 [发行说明](CHANGELOG.md)。

## 反馈与贡献

请在[本仓库的 Issues](https://github.com/tsist/memory-lancedb-pro-workspaces/issues) 提交可复现步骤、Node 与宿主版本和脱敏报错。请勿附带真实会话、数据库或凭据。贡献代码前请运行完整测试并保留原有署名。

**许可**　独立新增代码采用 [Apache-2.0](LICENSE)。上游 README 与包清单分别标注 Apache-2.0 和 MIT。请一并阅读 [NOTICE](NOTICE) 和 [许可原文](LICENSES)。
