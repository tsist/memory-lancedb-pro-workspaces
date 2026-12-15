# WM 多任务使用指南

同一车道可以同时有多个项目和多级子任务。每条任务继续使用自己的 `taskId`。父任务汇总子任务的最新状态，无须把子任务的每条试验记录复制给父任务。计划内写的状态只作历史描述，实际进度取自任务记录。

## 每次接手

1. 已知任务 ID 时调用 `memory_wm_get`，传入 `taskId` 与 `view="resume"`。它返回目标、上级、工作区、文档、前置、验收条件、近期决策、待办以及数组条数。当前依据优先看 `documents` 的 `current` 和 `acceptance`，原始 `source` 留作溯源。若未登记现行依据，先回读项目文档核实。
2. 不确定目标时调用 `memory_wm_board`，用 `filter="roots"` 查看活动主任务，再传 `rootId` 展开整棵树。可按 `search`、`group` 或绝对目录 `workspace` 筛选。未登记工作区的任务可按目标或 ID 查找。明确绑定前先对照目标，保留不相关任务。
3. 调用 `memory_wm_focus` 可把当前线程固定在某条任务上，传 `clear=true` 解除。宿主没提供稳定线程 ID 或多个子代理共用一个线程时，每条并行工作流显式指定不同的 `contextKey`，后续恢复、领取和写入都传入同一个值。不要把它当作身份凭据。绑定已失效会返回 `STALE_FOCUS`。无绑定且活动任务不唯一时返回 `AMBIGUOUS_TASK`。
4. `memory_wm_list` 默认返回摘要，传 `view="full"` 恢复原格式。查看第 101 至 120 条工件时使用 `memory_wm_get({taskId,field:"artifacts",offset:100,limit:20})`。完整单条记录可按 ID 调用 `memory_wm_get`。长数组还有 plan、decisions、learnings、risks、blockers 和 next_actions。
5. `memory_wm_update`、`memory_wm_append`、`memory_wm_archive` 均须明确传入 `taskId`。不要把绑定当作默认写目标。更新时可附带 `ifRevision`，整体替换数组时必填。收到 `REVISION_CONFLICT` 时重新读取、核对差异再提交。追加新条目优先用 append，旧请求超时后先核对是否已经写入。没有幂等键，盲目重试可能重复追加。

## 建立任务群

先用 `memory_wm_create` 创建主任务和先行任务。创建后续子任务的参数示例见下方。把示例目录替换为实际分配的工作区。

```json
{
  "taskId": "wm-2026-12-15-example-delivery",
  "goal": "完成交付包并通过回归验证",
  "structure": {
    "parentId": "wm-2026-12-15-example",
    "order": 2,
    "group": "交付",
    "participation": "required",
    "startAfter": ["wm-2026-12-15-example-design"],
    "acceptAfter": ["wm-2026-12-15-example-test"],
    "workspaces": [
      {"path": "F:/Example/delivery", "access": "write"},
      {"path": "F:/Example/reference", "access": "read"}
    ],
    "documents": [
      {"uri": "F:/Example/spec-v2.md", "role": "current", "version": "2", "supersedes": "F:/Example/spec-v1.md"},
      {"uri": "F:/Example/spec-v1.md", "role": "history"},
      {"uri": "F:/Example/criteria.md", "role": "acceptance"}
    ],
    "gates": [
      {"id": "review", "stage": "finish", "label": "用户确认该版本", "version": "v2"}
    ]
  }
}
```

- `parentId` 决定归属，`order` 决定同级顺序，`group` 是项目自定义分类。一个子任务只有一个直接上级，但可以依赖同车道其他任务。父子关系和前置关系均检查缺失与环路。必要子项依赖其父项完成也会被拒绝。
- `startAfter` 阻止领取、进入执行和完成。只设 `acceptAfter` 时可提前准备，正式完成仍须前置通过。待办叶子符合开工条件时进入 `filter="ready"`。处于阻塞状态、已被领取、按需和后置任务不会进入此列表。看板同时列出 pending 条件，仍需核查实际输入与授权。
- `required` 为默认，影响父级完成。`support` 为配套，可列入准备队列。`optional` 和 `deferred` 分别是按需、后置。后三类不自动阻挡父级，若被显式设为依赖则仍须满足。重开已通过的前置时，先从依赖它的已完成上级开始重开。成功归档记录只读，返修需独立开新任务，原证据保留。
- 工作区未指定时向上继承为只读，空数组明确取消继承。文档可选 current、design、acceptance、handoff、evidence、history，同一份文件可被多条任务引用。子项可查看上级的现行依据、设计和验收文件。路径只作登记，工具不创建目录、不读取正文、不改变文件系统权限。
- `gates` 按 `stage` 区分 start 或 finish。只有取得实际证据后才填写 `evidence` 及对应的 `evidenceVersion`。更改某个条件的 `version` 后，旧版本证据不再满足该项。工具只核对引用和版本，不能鉴别证据真伪，也不会替用户授权。技术复核、用户确认和正式发布应分开登记。

## 并行、交接与收尾

- 工作者开始前使用 `memory_wm_claim` 传入 taskId、contextKey。默认领取 30 分钟，可设 1 至 480 分钟。`action="renew"` 续期，`action="release"` 交还。关闭任务会释放占用。委派不同子任务时分配不同的写目录，父任务避免独占整棵子目录。可用 `memory_wm_board({filter:"leased"})` 核对。
- 有效领取期间，其他上下文不能修改同一任务。已领取任务的写目录与其他已领取任务的写目录相同或互为上级时会冲突，跨车道也检查。只读参考可共享。它只协调遵守协议的本机写端，无法拦截直接写文件、路径别名、旧进程或其他设备。长任务须及时续期，领取失败或过期时先停写再核对。
- 同一数据库的 WM 写入在本机短时串行化。工作本身可并行。检查版本使用记录内容与关联版本的摘要，不依赖秒级更新时间。任何跨车道写入仍受原有白名单约束，焦点仅允许在本车道设置。跨车道可读沿用原规则，目录和文档引用中不要保存密钥或受限内容。
- 收尾仅归档明确的任务 ID。保留 goal、outcome、decisions、learnings、artifacts，并核对必要子项和前置条件。归档不级联，不会自动完成或放弃子任务。

## 接入旧计划

1. `memory_wm_board({rootId,propose:true})` 只预览计划中明确的 taskId 顺序和 dependsOn 引用。默认按验收前置建议，原 gate 文本标为待复核。可用 groupRoles 把具体项目的 phase 值映射为 required、support、optional、deferred。没有映射时按 required 预览。未明确引用、冲突、缺失或无法解析的关系留给人工核对，禁止根据任务名称编造从属关系。
2. 核实 changes 中每条任务的父级、前置、工作区、文档和条件版本，补齐 start 和 finish 区分。带 `preview` 的关系只用于展示，不会拦截操作。需要只看已经登记的关系时传 `previewPlan=false`。
3. 使用 `memory_wm_organize({changes})` 预演。单条项格式为 `{taskId, ifRevision, patch}`，patch 与创建时的 structure 同形。提交时须保留提案中的 ifPlan 以检测主计划变更。设置 parentId 为空字符串可解除关联。数组整体替换，编辑前先保留仍需使用的条目。
4. 只有获得该批关联调整授权后才传 `dryRun=false`，每批最多 128 条且必须包含每条的 ifRevision。若返回 PLAN_CHANGED 或 REVISION_CONFLICT，重新生成提案。提交后关闭预览回读核对。任务主表未改格式，协调数据在同库的 `<WM表名>_coordination` 表，首次写入关联、绑定或领取时按需创建。主表和协调表没有跨表事务，建子任务会先写关联再发布任务，异常情况下可能留下不可见的孤立关联。旧客户端不遵守新锁，避免与新版同时写入同一车道。
