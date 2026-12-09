# 跨机一等上下文索引模型、Mind 消费原语与 KiokuNet v1 边界

Koto 将各台 **Machine** 上显式登记的 **Project** 与通过 Koto 创建/接管的 **Coding Session** 实时增量同步至 **Hub**（SQLite + FTS5），仅持久化元数据、规范化对话转录与紧凑 Diff 摘要而不镜像源码仓库；**Mind** 通过「每轮 `pre_llm_call` 极简态势快照 + **Hub** MCP 分层深读原语 + 统一资源 URI 引用/聚焦」消费跨机上下文，跨机接续走结构化 **Handoff** 而非迁移私有 **Harness** 状态；v1 暂不接入外部 KiokuNet，长期记忆先复用 Hermes 原生机制，仅保留解耦边界与稳定 URI 指针供后续版本接入。

## Considered Options

- **默认自动扫描导入外部终端 CLI 的历史会话**：通过扫描各 **Machine** 上 `~/.claude`、`~/.codex` 等目录把终端直接启动的历史会话自动纳入 **Hub**。虽能覆盖 Koto 之外的零散对话，但会引入大量临时/测试目录噪音，且对各 **Harness** 私有本地存储格式的演进高度脆弱，因此 v1 明确仅纳管 Koto ADE 显式登记的 **Project** 与 Koto 内创建/接管的 **Coding Session**（保留后续按需手动导入扩展位）。
- **将代码仓库源码全量镜像或索引至 Hub**：允许目标 **Machine** 离线时 **Mind** 仍可现场阅读任意源码文件。但会导致公司敏感源码大面积落盘 VPS、同步带宽与存储膨胀且难以追踪未提交工作区，因此严格将源码读取留在目标 **Machine** 在线 RPC，**Hub** 仅缓存规范化转录与 Diff 摘要。
- **跨机同仓库合并为单一 Project 实体**：将多台 **Machine** 上相同 Git remote 的目录合并成同一个 **Project**。会破坏「每台 **Machine** 为唯一写入权威」模型，且无法自然兼容无 Git remote 的普通工作目录与本机未提交状态；改为 **Project** 严格绑定 `(machineId, rootPath)`（Worktree 隶属其下），跨机同仓通过派生 `repoIdentity` 做软聚合。
- **v1 同步集成 KiokuNet 作为长期记忆后端**：在首期直接实现 Hermes `MemoryProvider` 插件对接 KiokuNet（Node / Space / Shared）。会显著放大 v1 范围与跨系统联调复杂度，因此先在架构上锁定「工作态事实归 **Hub**、沉淀态认知归 KiokuNet、单向提炼 + URI 溯源」的分工边界，并将实际接入延后至 v1 之后。

## Consequences

- **Machine** 离线期间，**Mind** 与 **Client** 仍可对所有历史 **Coding Session** 做全文检索、分页阅读转录与 Diff 摘要，但读取未被会话提及的源码文件、查看最新 `git status` 或同机 `resume` 将明确报错提示离线。
- **Mind Session** 保持全局自由（不强制归属单一 **Project**），所有跨机对象统一以 `koto://machine/<id>/project/<id>/session/<id>` 寻址，支持单条消息 `@引用` 与会话级 Pin 聚焦。
- 跨机 **Handoff** 不自动同步原 **Machine** 上未 commit / 未 push 的本地文件改动，生成交接简报时必须显式标注原机未提交/未推送状态以提醒用户或 **Mind**。
- v1 不再为 KiokuNet 维护双向同步逻辑；未来接入 KiokuNet 时只需基于 Hermes 原生 `MemoryProvider` 插件与 Koto URI 溯源指针增量挂接，不破坏 **Hub** 上下文索引结构。
