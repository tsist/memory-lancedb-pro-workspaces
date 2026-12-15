# Release notes

## 4.3.1 · 2026-12-15

- 单一 [memory-lancedb-pro 技能](skills/memory-lancedb-pro/SKILL.md) 按需加载记忆修订、WM 任务管理和 Wiki 多媒体三个章节。补充同名任务、修订冲突、交接、删除风险和附件校验的操作说明。
- OpenClaw 原生清单声明技能目录，Codex 沿用同一目录。提供独立技能 ZIP。技能依赖宿主已接入的工具。
- 新增 `npm run test:skill`。在隔离临时库里运行文档示例，检查版本冲突、并行领取、交接、附件原件和向量预览。没有数据库格式变更。

## 4.3.0 · 2026-12-15

First independent Workspaces release maintained by [tsist](https://github.com/tsist), based on [canxia-hub/memory-lancedb-pro-v4 v4.2.0](https://github.com/canxia-hub/memory-lancedb-pro-v4/tree/v4.2.0). See [provenance and acknowledgments](UPSTREAM.md).

### 主要变化

- 同一车道可并行多个主任务，支持多层子任务、前置条件、文档版本、工作区租约和独立验收。写入与归档明确指定任务 ID。
- 记忆修订支持预演、版本冲突检查、幂等重试、历史与生效时间校验。删除长期记忆需谨慎使用永久删除操作。
- Wiki 增量构建在本地处理图谱、摘要和关键词。向量同步独立执行，默认只预览。保留多媒体原件和时间片段，可在搬迁后校验。
- 修复同名链接歧义、旧模板和混合行尾下的自动反链处理。提供轻量命令行入口。
- 统一三种 MCP 入口，移除机器专属路径和自动启用的付费钩子。迁移读取器复用项目声明的 LanceDB 依赖。统一使用不会额外写入外部 MEMORY.md 的提升实现。
- 更新 OpenClaw SDK 的类型解析，支持按配置选择 Wiki 目录。插件诊断命令改为 `openclaw memory-doctor`，保留宿主的 `openclaw doctor`。

### Upgrade notes

Back up the database, Wiki and configuration. Stop old writers before connecting upgraded clients to shared data. A first Wiki build can re-extract local articles. Existing task hierarchies are never inferred from titles. Review task relationships before applying changes.

### Verification and known limits

- Windows tests cover type checking, local builds, attachment relocation, first use of a legacy-shaped test table and real MCP stdio round trips. The pinned SDK is OpenClaw 2026.12.11. Live paid services, every historical database format and other operating systems are outside the tested scope.
- Cold starts of the standalone OpenClaw CLI can spend significant time loading dependencies and can log cleanup timeouts. The behavior also appeared with an empty command declaring the same dependencies. Use the connected `wiki_build` tool or `node codex/wiki-local.mjs build --vault <absolute-path>` for local builds.
- Task claims coordinate cooperating processes on one machine. Task records and coordination metadata live in separate tables without a cross-table transaction. Inspect interrupted operations before retrying. Wiki backlink updates validate content before writing and publish individual files atomically. They do not provide a multi-file rollback transaction.
