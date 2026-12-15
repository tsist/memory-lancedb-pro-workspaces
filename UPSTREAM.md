# 项目来源与署名 · Provenance

本仓库是由 [tsist](https://github.com/tsist) 维护的独立衍生版本。感谢 [canxia-hub](https://github.com/canxia-hub) 和原项目贡献者提供记忆存储、检索、任务车道、Wiki、反思与 Dreaming 的实现基础。这里的版本号、变更和测试结果仅对应本仓库。上游与 OpenClaw 团队没有为本发行版背书。

| 来源 | 可核验的版本 | 本仓库中的用途 |
| --- | --- | --- |
| [canxia-hub/memory-lancedb-pro-v4](https://github.com/canxia-hub/memory-lancedb-pro-v4) | [v4.2.0](https://github.com/canxia-hub/memory-lancedb-pro-v4/tree/v4.2.0) · [5ebf7efc06b5d078ac4ad2bd4973a6c48db7666a](https://github.com/canxia-hub/memory-lancedb-pro-v4/commit/5ebf7efc06b5d078ac4ad2bd4973a6c48db7666a) | 直接上游。以本地 Codex 移植记录中的提交为比较基线，已对照公开标签和文件树 |
| [OpenClaw](https://github.com/openclaw/openclaw) | [2026.5.6](https://github.com/openclaw/openclaw/tree/v2026.5.6) · [2026.12.11](https://github.com/openclaw/openclaw/tree/v2026.12.11) | 插件 SDK 与宿主。上游源码还标注了对 memory-lancedb、memory-wiki 的移植或参考 |
| [LanceDB](https://github.com/lancedb/lancedb) | [锁文件](package-lock.json) | 本地存储与检索依赖 |

[上游原始 README](https://github.com/canxia-hub/memory-lancedb-pro-v4/blob/5ebf7efc06b5d078ac4ad2bd4973a6c48db7666a/README.md) · [上游版本历史](https://github.com/canxia-hub/memory-lancedb-pro-v4/commits/5ebf7efc06b5d078ac4ad2bd4973a6c48db7666a/) · [上游问题追踪](https://github.com/canxia-hub/memory-lancedb-pro-v4/issues) · [本版改动清单](MODIFICATIONS.md)

## 许可说明

固定版本的 [README 许可段](https://github.com/canxia-hub/memory-lancedb-pro-v4/blob/5ebf7efc06b5d078ac4ad2bd4973a6c48db7666a/README.md#license) 写明 Apache-2.0，[package.json](https://github.com/canxia-hub/memory-lancedb-pro-v4/blob/5ebf7efc06b5d078ac4ad2bd4973a6c48db7666a/package.json#L15) 写明 MIT。该提交未单列许可证文件。此处同时保留两项声明、许可全文与适用的署名，未将其解释为可以任选的双许可。独立新增代码采用 Apache-2.0。再分发请保留 [NOTICE](NOTICE)、[LICENSE](LICENSE)、[LICENSES](LICENSES) 及源码中的修改说明和来源注释。

## English

This independent edition builds on [Memory LanceDB Pro v4 by canxia-hub](https://github.com/canxia-hub/memory-lancedb-pro-v4). The port records tag v4.2.0 at the commit linked above as its baseline. This repository starts with a reviewed source snapshot. The original history remains accessible through the upstream links. Issues specific to this edition belong [here](https://github.com/tsist/memory-lancedb-pro-workspaces/issues).

The pinned README specifies Apache-2.0 and the package manifest specifies MIT. This distribution preserves both declarations and supplies both texts. It makes no claim that upstream offered a choice between the two. Original additions to this edition are licensed under Apache-2.0. See [NOTICE](NOTICE) for attributions and [MODIFICATIONS.md](MODIFICATIONS.md) for the file-level comparison.
