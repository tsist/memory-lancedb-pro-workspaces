# 长期记忆与冲突处理

## 查找与新增

1. 核对当前实例和可访问范围。长期记忆的 `scope` 与 WM 车道可以不同。不要因查不到就扩大范围或换库。
2. 在允许使用当前检索服务时，用 `memory_recall` 查主题和版本。混合召回、重排或诊断可能发送查询或正文。要求离线时，优先用 `memory_list` 按已知作用域和分类分页，或按完整 ID 检查记录。列表只是局部结果。
3. 对照原始依据去重。旧事实已变化时修订原条目，两个环境各自成立时保留各自的条件。新事实用 `memory_store`。事实、偏好和决定分别用 `fact`、`preference`、`decision`。未经外部处理授权时显式传 `localOnly:true`，先确认宿主支持该字段。旧版缺少此能力时暂停该写入。不要保存凭据或整段会话。
4. 检查返回的 `success`、`record.id` 和 `record.scope`，再用 `memory_update` 的 `inspect:true` 回读。超时先核对是否写入。遇到 `partial` 分开核实正文与附件。

## 准备更正

确认是同一对象、同一范围中的事实变更。`scopeFilter` 定位原作用域，`scope` 会变更归属。迁移归属需明确授权和原版本。普通记忆的 `assets` 只引用文件。保存原件时走 Wiki 附件流程。

以下为 Workspaces 4.3 的工具调用示意，仅在隔离库练习。实际使用替换作用域、ID、来源和版本。不要把示例写进真实记忆库。

## 新增与确认

```text
memory_store({"scope":"agent:codex","category":"fact","text":"示例项目交付格式为 WAV。","sourceRef":"docs/audio-v1.md","localOnly":true})
memory_list({"scope":"agent:codex","category":"fact","limit":10,"offset":0})
memory_update({"memoryId":"<id>","scopeFilter":"agent:codex","inspect":true})
```

取新记录的 `record.id` 作为 `<id>`，取检查返回的顶层 `revision` 作为 `<revision>`。已有记录从 `memory_list` 返回的 `memories[].memoryId` 定位，并从检查开始。核对 `found`、原作用域和 `sourceRef`。展示正文可能在 180 字符处截断，先回读完整依据再改。

## 修订与校验

```text
memory_update({"memoryId":"<id>","scopeFilter":"agent:codex","ifRevision":"<revision>","text":"示例项目交付格式为 FLAC。","reason":"已确认第二版交付规范","sourceRef":"docs/audio-v2.md","requestId":"demo-audio-v2","reembed":false,"dryRun":true})
```

依据不足就暂停更正。本地修订保留 `reembed:false`。预演应返回 `dryRun:true`。核对预期差异与授权后，用同一组参数改为 `dryRun:false` 提交。再次检查原 ID，确认版本、正文、来源和历史。仅在已知事实生效时间时传带时区的 `effectiveAt`。

| 返回结果 | 下一步 |
| --- | --- |
| `REVISION_CONFLICT` | 重读原记录和各方证据，再决定合并或保留。内容变更时用新的请求编号和最新版本重新预演 |
| `STALE_EFFECTIVE_TIME` 或 `EFFECTIVE_TIME_CONFLICT` | 核对生效时间和适用范围，避免用当前时间强行覆盖历史事实 |
| 提交响应丢失 | 先回读。重放同一次正文更正须保持 `requestId` 和原参数不变，检查 `replayed`。历史仅保留最近 12 次变更摘要，窗口外先人工核对 |
| `reindexRequired:true` | 先按 ID 读取。全文索引可用时可检索。仅获外部处理授权后才另行 `reembed:true` |

并行候选可分别保留在对应 WM 子任务，确认后只提交选定内容。修订历史没有完整旧正文快照。追加附件与正文分开核验，`appendAssets` 不与修订去重编号合用。

## 遗忘与维护

`memory_wm_archive` 留存任务快照。`memory_forget` 和 `memory_archive` 涉及永久删除，旧版省略 `hard` 也可能删除。对删除请求先确认目标仅匹配一个 ID，并核实原作用域、备份与授权。不要用删除来测试权限或替代更正。

自动召回、反思和 Dreaming 取决于实例配置。`memory_reflect` 可能发送对话，`memory_dream` 可改动记忆。先核对权限、费用和输入范围。维护时按需查看 `memory_stats` 或脱敏配置，不输出密钥。

Workspaces 4.3 的 `memory_archive` 要求显式 `hard:true`，`memory_forget` 直接请求永久删除。若只需标记提升，先核对完整 ID。`memory_promote` 在公开版只写 `promotionPending` 等标记，不能据此宣称已迁移或同步到外部文件。不要依靠模糊查询的第一条命中写入。

需要排查时先看当前工具列表。部分 MCP 入口才有 `memory_config_get`、`memory_config_update`、`memory_doctor`、`memory_reflect` 和 `memory_dream`。`memory_doctor` 可能请求外部嵌入服务。迁移先备份、隔离试验再验证，未经授权不改配置或重启服务。MCP 手动运行 Dreaming 与定时调度是两件事。
