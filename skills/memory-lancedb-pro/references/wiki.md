# Wiki 与多媒体

## 查资料

先核对已配置的实例和目录，用 `wiki_status` 查看库状态。图谱过期或链接可疑时先用 `wiki_doctor` 定位。查资料只读原文和现有索引，不能因为搜索无结果就擅自改库。

```text
wiki_query({"query":"音频验收规范","mode":"keyword"})
wiki_get({"lookup":"references/audio-check.md"})
```

`keyword` 模式看 `pages` 和 `matchedNodes`，省略模式时看 `results`。以查询返回的相对路径代替示例。遇到同名页，先核对分类、标题与语境，再用完整相对路径回读。核实原文的版本、条件和来源后引用。扩展关系用 `wiki_traverse`，查最短路径用 `wiki_path`。

## 写正文和本地构建

示例仅用于空白测试库。已有页面先回读并保护原件，避免重复创建。需要新增时执行下列调用。

```text
wiki_new({"category":"reference","title":"audio-check"})
```

核对返回的 `path`，用获准的文件编辑工具在这份 Markdown 中填入已验证的“音频验收规范”、证据和适用版本。保留页首元数据、人工内容和受管区块。没有正文写入权限时不能把空模板当作完成。外部已有改动时先重读并合并。

- 仅要求构建时运行 `wiki_build({})`，复用未变页面。确需全量重新提取时才加 `force:true`。两者均在本地生成图谱、摘要与关键词索引，不请求正文向量。
- 成批改动正文、分类或链接后，按需执行下面的维护流程。`wiki_new` 本身会维护链接和目录。`wiki_sync_links` 与 `wiki_index` 会改写受管的 Markdown，先确认修改范围并备份。中断后核对受影响页面再重试。
- 写入后检查构建结果，回读原文并用特有短语复查搜索。`skipped:true` 可表示命中缓存。诊断有旧问题时分别报告新增与原有问题。

```text
wiki_sync_links({})
wiki_index({})
wiki_build({})
wiki_doctor({})
```

## 保存并验证原件

已有页面可直接走这一步。使用获准的本地绝对路径替换 `<audio>`，用页面在 Wiki 内的相对路径替换示例页。时间单位是秒，整段录音、图片和 PDF 省略时间参数。已有核验哈希时传 `expectedSha256`，值为 64 位小写十六进制。遇到 `CHECKSUM_MISMATCH` 先停下核对原件。仅保存原件时不需要发送文件给模型。

```text
wiki_media({"action":"import","page":"references/audio-check.md","sourcePath":"<audio>","title":"验收录音","caption":"核验示例片段","startSeconds":0,"endSeconds":0.05})
wiki_media({"action":"verify","page":"references/audio-check.md","offset":0,"limit":20})
wiki_get({"lookup":"references/audio-check.md"})
wiki_build({})
```

1. 可通过 `WIKI_MEDIA_SOURCE_ROOTS` 限定来源。文本附件应放在库内 `_media/inbox` 或已授权的来源目录。不要用远程地址、Base64 或链接绕过导入限制。
2. 核对 `record.id`、`record.sha256` 和 Markdown 中的相对链接。相同原件按内容去重，`alreadyLinked` 表示已有链接。重复导入若返回 `retainedMetadata`，检查保留的原说明。查附件用 `wiki_media` 的 `list` 或 `search`，后者按元数据匹配。
3. 逐页校验 `success`、每项的 `verified`、`invalidReferences`、`missingReferenceCount` 和 `unreadablePages`。有 `hasMore` 时按返回数量增加 `offset`。空结果不能证明附件已保存。完整性校验不证明可播放、可跳转或内容正确。
4. 导入会改变正文链接，完成后再更新本地索引。迁移时一起复制整个 Markdown 库及 `_media/objects` 和 `_media/refs`，恢复到隔离目录后再复查。

## 向量同步单独处理

```text
wiki_vector_sync({"dryRun":true})
```

预览待处理的页面和错误。只有用户明确要求同步且已许可发送正文与相关费用后，才设置 `dryRun:false` 并通过 `paths` 和 `limit` 限定范围。失败后重新预览，勿自动清理历史向量。外部服务可能读取正文中手写的路径或敏感文字。

默认本地构建不包含向量更新、OCR 或音视频转录。`wiki_search` 和显式 `wiki_query` 的 `vector` 或 `hybrid` 模式可能向服务商发送查询词。
