# 记忆修订和本地 Wiki

适用于 Memory LanceDB Pro · Workspaces 4.3 的 Codex、ZCode 与 Kimi 入口。示例使用 MCP 工具名。

## 日常使用

- **只要更新 Wiki**，运行 `wiki_build({})`。新版本第一次构建会读取现有正文，以后复用未变页面。需要重新检查每个页面时用 `wiki_build({"force":true})`。两者均只生成本地图谱、规则提取的摘要和关键词索引。旧参数 `semantic`、`model` 不再启动模型。
- **新建或改条目**，用 `wiki_new` 获得相对路径，编辑原文，再按顺序执行 `wiki_sync_links`、`wiki_index`、`wiki_build`。前两者分别维护反向链接和分类目录，可能修改 Markdown。只有正文或附件改动且不需要更新目录和反链时可单独构建。不要手改自动反向链接标记之间的文本。
- **找原文**，用 `wiki_query({"query":"体素蒙皮"})` 读取本地结果 `results`。指定 `mode:"keyword"` 时，正文结果在 `pages`，图节点在 `matchedNodes`。命中后用 `wiki_get({"lookup":"references/教程.md"})` 回读。关键词支持中文连续子串，按页做候选过滤再读正文核对，无语义推理。新增页面须构建后才进入索引。若 `graphWasStale` 为真或更换了 Wiki 目录，先运行构建。
- **排错**，用 `wiki_doctor({})` 查看断链、缺少目录和图谱过期原因。构建清单最后发布，产物丢失或被改动会触发重建。外部编辑器与插件同时保存时可能需要重试。遇到 `WIKI_BUSY` 或 `WIKI_CHANGED_DURING_BUILD`，等其他写入结束后再运行。日切时重新计算摘要排序，可能更新本地产物。
- **检索范围**，构建扫描普通 UTF-8 Markdown，忽略根 INDEX、以下划线开头的文件、隐藏目录、模板、归档、legacy、memory-vaults、_media 和生成目录。避免将待检索的正文放在这些位置。图谱中的文档重名时按相对路径区分。标签和旧页面到新页面的指向会在全局重新计算。摘要仍沿用原有精选页上限。

## 保存图片、视频、音频或 PDF

以下相对页须已存在。示例中的源文件须换成用户已授权加入共享 Wiki 的本地绝对路径。不要上传或传入 Base64。

```text
wiki_media({"action":"import","page":"references/教程.md","sourcePath":"F:/教学/演示.mp4","title":"关节弯曲","caption":"查看肘部蒙皮过渡","startSeconds":12.5,"endSeconds":19})
wiki_media({"action":"verify","page":"references/教程.md"})
wiki_media({"action":"list","page":"references/教程.md"})
wiki_media({"action":"search","query":"肘部"})
wiki_build({})
```

图片和 PDF 省略时间参数。支持 PNG、JPEG、WebP、GIF、BMP、WAV、MP3、FLAC、OGG、M4A、MP4、MOV、WebM、MKV、AVI、PDF、GLB、BLEND。TXT、SRT、VTT、CSV 作为文本原件保存，需放入库内 `_media/inbox` 或指定的来源目录。管理员可通过 Windows 环境变量 `WIKI_MEDIA_SOURCE_ROOTS` 设置分号分隔的绝对路径，以限制来源。拒绝远程地址、链接、额外硬链接、敏感目录和不符合文件头要求的内容。验证文件头不能证明可播放或安全。

- 原件按 SHA-256 流式写入 `_media/objects`，可传小写十六进制 `expectedSha256` 核对。返回 `record.path` 相对于 Wiki 根目录，常规阅读器可直接使用 Markdown 相对链接。图片内联，音视频链接可含 `#t=` 片段，能否按时间跳转取决于播放器。已有同名文件换了内容时生成另一条引用，保留旧证据。
- `_media/refs` 保留文件名、标题、说明、页面、哈希与时间段，不记录绝对源路径。相同页、相同内容和时间段重复导入会复用引用。若新说明与已有说明不同，查看 `retainedMetadata`，原说明会保留。搜索按这些元数据匹配，正文关键词索引不扫描二进制文件或字幕内容。要检索字幕原文，可将获准收录的字幕摘录写入正文。不会自动 OCR、转录或理解画面。
- `verify` 读回字节并核对元数据和原文链接。每次默认 20 条，最大 100 条，按 `offset` 递增读取到 `hasMore=false`。检查每页 `success`、`verified`、`missingReferenceCount` 和 `invalidReferences`，无附件的空结果不能视为校验成功。跨页引用不复制对象，迁移时一起带走整个 `_media` 和 Markdown 目录。改名、移动或删除关联页后需重新核验。
- 需要本地硬链接支持，建议 NTFS。中断时可能留下尚未关联的对象或临时文件。导入中途异常可核验后重试相同输入，损坏的同哈希对象和不明硬链接会被拒绝，不自动覆盖或清除。备份应覆盖整个 Wiki，图谱和检索缓存可重建。共享目录可见性沿用原文件系统权限。

## 仅在明确要求时处理向量

`wiki_vector_sync({})` 只在本地预览。查看 `pending`、`next`、`remainingSample`、`legacyUnverified`、`obsolete` 和 `issues`。该命令独立于 `wiki_build`。初次预览会读取正文进行对照。旧向量表和原来的相对路径 ID 不迁移。

仅在用户明确授权远程文本处理及可能费用后使用 `wiki_vector_sync({"dryRun":false,"paths":["references/教程.md"],"limit":1})`。不传路径时默认每批 20 页，最多 100 页，默认并发 2，最大 4。标准分类下具备标题与类别的正文可做向量，发送标题与正文合计前 8000 个字符，自动生成的媒体链接行被剔除。不会传送附件原件或读取其说明文件。正文及人工写入的路径仍按正文处理，敏感内容勿授权发送。

成功页按 ID 单独提交。服务错误或返回期间原文变化时，保留旧行，检索排除已删页和正文过时结果。重试前重新预览。持续失败的页面可暂时跳过，使用 `paths` 选择其他页。无模型标识的旧记录无法证明模型一致，默认保留，另获授权后可设 `refreshLegacy:true`。维度不符、重复 ID 或其他已标识库的记录会阻止同步。默认不清旧行。清理须另行授权，`purgeRemoved:true` 只限本版本记录来源、确认页面已删除且仍有重合页的当前库，空库和旧数据不会批量清空。

`wiki_search` 和显式 `wiki_query` 的 `vector`、`hybrid` 模式可能把查询词交给向量服务。它们不更新正文向量。默认 Wiki 查询、`mode:"keyword"` 和自动附加的 Wiki 结果走本地。原有长期记忆检索、反思等功能的外部服务配置未改变。

## 多智能体更正同一条记忆

先读当前记录和来源，核对目标，再预演与提交。把示例的占位 ID、版本和时间换成真实值。并发任务可以在各自 WM 里保留候选内容、来源与基准版本，确认采用哪一条后只提交那条。对其他任务的改动不要自动重试覆盖。

```text
memory_store({"text":"已确认的事实","scope":"agent:codex","category":"fact","localOnly":true})
memory_update({"memoryId":"记录ID","scopeFilter":"agent:codex","inspect":true})
memory_update({"memoryId":"记录ID","scopeFilter":"agent:codex","ifRevision":"读取到的版本","text":"更新后的事实","reason":"复核原始文件","sourceRef":"references/教程.md","effectiveAt":"2026-12-15T10:00:00+08:00","requestId":"correction-001","dryRun":true})
```

预演后用同样参数去掉 `dryRun:true` 提交。提交后再次 `inspect` 核对。若 `REVISION_CONFLICT`，重新读取并对比当前内容和新证据。对 `STALE_EFFECTIVE_TIME` 或 `EFFECTIVE_TIME_CONFLICT` 核对事实发生的时间和来源。不要把当前时间当作历史事实时间强行写入。同一请求重试复用同一 `requestId`，不同内容不得复用编号。

- 记录只保留最近 12 次修订的字段、来源、原因、时间、版本和正文指纹。幂等重试也受此窗口限制。没有完整旧正文快照、语义自动裁决或数据库分支。只读检查的展示文本最多 180 字符。仅当提交带有效时间时才会依据已有时间水位拒绝迟到的事实。
- `scopeFilter` 必须匹配原作用域。更换作用域须同时给原作用域和 `ifRevision`，不会授予额外访问权。兼容旧调用省略版本，但无法识别旧意图。保护适用于更新后的插件写入路径，旧进程直接改库及第三方写入不受其约束。
- `memory_store` 提供 `localOnly:true`。默认新建文字仍按现有配置处理，首图只有明确授权并传 `embedImage:true` 才会交给服务。普通记忆附件仅是本机文件指针。要保存原件请使用 `wiki_media`。正文更正使旧向量失效，检查 `reindexRequired`，此时可使用可用的全文检索或按 ID 读取。得到授权后可单独 `memory_update` 传 `reembed:true`。追加普通记忆附件和主记录更新是两个步骤，留意 `partial`，不能把附件追加与请求去重编号合用。
