# WM 并行任务

用当前宿主的 `memory_wm_*` 工具。先看实际参数。不要从别的实例自动迁移任务。每个任务由车道和 `taskId` 共同定位。

## 恢复正确的工作

- 已知 ID 时用 `memory_wm_get` 传 `taskId` 和 `view:"resume"`，检查目标、上级、工作区、当前文档、验收与前置。文档角色看 `current` 和 `acceptance`，另行打开原文核实。
- 未知 ID 时先查本线程绑定，或用 `memory_wm_board` 配合 `filter:"active"`、`search`、`workspace` 分页定位。`filter:"roots"` 只看主任务，选中后用 `rootId` 展开。出现 `AMBIGUOUS_TASK` 或 `STALE_FOCUS` 时逐个按 ID 查询 `view:"resume"` 和 `previewPlan:false`，核实现行文档及目录。仍不清楚时只暂停相关写入，请用户指定任务 ID 或目录。不要按更新时间选取。
- `memory_wm_focus` 的绑定用于读取。更新、追加、归档都传明确的 `taskId`。宿主没有稳定线程 ID 或多人共用线程时，给每位工作者设独立稳定的 `contextKey`，领取和后续写入沿用同一值。它不提供身份认证。
- 工具缺失时保留已有任务，说明未完成的读写。跨车道查询注明 `scope`，跨车道写入需要实际授权和配置许可。

## 组织与并发

用 `memory_wm_create` 建主任务和子任务。`structure.parentId` 只表示归属。父级汇总目标和交付，子任务各自保留工作区、文档版本、证据与验收记录。登记路径不会自动创建目录或授权访问。

只有在已获委派授权时才派发工作。写入前用 `memory_wm_claim` 领取协作任务，检查重叠目录。到期或遇到 `LEASE_HELD` 时先停止该处写入并核实。

## 更新与交接

1. 同一任务串行写。数组用 `memory_wm_append` 增补，超时先回读防止重复追加。`memory_wm_update` 的数组整体替换，须带当前 `ifRevision` 并保留仍需使用的项。遇到 `REVISION_CONFLICT` 先重读。
2. `memory_wm_list` 默认是摘要。长记录用 `memory_wm_get` 的 `field`、`offset`、`limit` 分页查看。交接时登记已验证产物、阻塞项、下一步和现行依据，并交还领取。
3. 独立核对前置、必要子项和当前版本的验收证据。归档前确保记录已有 `goal`、`decisions`、`learnings`、`artifacts`。向 `memory_wm_archive` 提供目标 ID 和真实 `outcome`。归档后按 ID 回读，确认其他任务状态未变。归档不级联。

## 示例 · 两个子任务共享参考资料

以下为隔离库工具调用示意。真实使用要换成唯一 ID、已核实的绝对路径、实际工作者标识和现行文档。示例工作区只用于登记。

### 建立任务树

```text
memory_wm_create({"taskId":"demo-release","goal":"交付示例音频和说明"})
memory_wm_create({"taskId":"demo-audio","goal":"验证音频","structure":{"parentId":"demo-release","participation":"required","workspaces":[{"path":"C:/Example/audio","access":"write"},{"path":"C:/Example/spec","access":"read"}],"documents":[{"uri":"C:/Example/spec/audio-v2.md","role":"current","version":"2"}]}})
memory_wm_create({"taskId":"demo-notes","goal":"撰写说明","structure":{"parentId":"demo-release","acceptAfter":["demo-audio"],"workspaces":[{"path":"C:/Example/notes","access":"write"},{"path":"C:/Example/spec","access":"read"}],"documents":[{"uri":"C:/Example/spec/review.md","role":"acceptance"}]}})
memory_wm_board({"rootId":"demo-release","previewPlan":false})
```

`acceptAfter` 允许提前准备，验收须等前置到位。连领取和开工也要等待时使用 `startAfter`。`required` 是默认必要子项。`support`、`optional`、`deferred` 只在被显式依赖时阻挡相应操作。

### 领取与交接

```text
memory_wm_focus({"taskId":"demo-audio","contextKey":"demo-worker-a"})
memory_wm_get({"taskId":"demo-audio","contextKey":"demo-worker-a","view":"resume"})
memory_wm_claim({"taskId":"demo-audio","contextKey":"demo-worker-a","action":"acquire","minutes":30})
memory_wm_claim({"taskId":"demo-notes","contextKey":"demo-worker-b","action":"acquire","minutes":30})
memory_wm_board({"filter":"leased"})
```

两个写目录互不包含，可共享只读规范。父任务不要同时占用共同上级写目录。工作区领取只协调遵守协议的写端，不能代替文件权限和备份。长任务用 `action:"renew"` 续期。

交接时按需追加 `artifacts`、`blockers` 和 `nextActions`。先回读记录，确认内容完整后释放，接手者用自己的 `contextKey` 领取。仅获本地操作授权时只留交接记录，不外发、不声称他人已接收。未完成任务保持活动。

```text
memory_wm_append({"taskId":"demo-audio","contextKey":"demo-worker-a","nextActions":["按第二版规范验证采样率"]})
memory_wm_get({"taskId":"demo-audio","field":"next_actions","offset":0,"limit":10})
memory_wm_claim({"taskId":"demo-audio","contextKey":"demo-worker-a","action":"release"})
memory_wm_claim({"taskId":"demo-notes","contextKey":"demo-worker-b","action":"release"})
```

## 整理已有计划

1. `memory_wm_board` 传 `rootId` 和 `propose:true`，只检查计划里有明确 ID 的关联。预览关系不会阻止误操作。不得凭任务名称推断父子关系。
2. 对照原计划和授权，检查每条 `changes` 的 `taskId`、`patch`、`ifRevision`，保留提案的 `ifPlan`。文档版本可用 `supersedes` 标明替代关系。门槛按 `gates` 中的 `start` 和 `finish` 区分，证据的 `evidenceVersion` 需匹配门槛的 `version`。验收结论须有真实依据。
3. 先用 `memory_wm_organize` 传 `changes` 和 `dryRun:true`。只有明确授权该批修改后才改成 `dryRun:false` 提交。收到 `PLAN_CHANGED` 或 `REVISION_CONFLICT` 就重新生成提案。发生中断先检查现状，主表和协调表没有跨表事务。
4. 回读 `memory_wm_board`，关闭 `previewPlan` 核对实际关系。计划内状态文字只能作历史参考。
