# Hermes 全封装受管 Sidecar 集成、原生 Task 看板与 v1 Stream 切线

> [ADR 0036](0036-external-mind.md) 已取代本文的内置助理、渠道独占和镜像打包方案。现行部署与备份见 [Hub 运维说明](../../deploy/hub/README.md)。

Koto **Hub** 以「锁稳定 Release Tag + 同用户/同容器命名空间受管 Sidecar 子进程（独立 Python 3.14 环境、专属 `HERMES_HOME` 与只读 `HERMES_MANAGED_DIR`）+ 零 Fork 极薄扩展层」封装 Hermes Agent 作为单一主 Profile 的内部 **Mind** 内核，彻底关闭并隐藏所有外部 IM 通道与 Hermes 自身对外端口；**Client** 仅连接 **Hub**，**Hub** 对内通过 `hermes-gateway-v1` WebSocket 驱动 **Mind Session**、通过 `/api/plugins/kanban/*` 与事件 WebSocket 投影单一主 **Task** 看板，并以 **Hub** MCP Server + 极薄 `koto-context` 插件（`pre_llm_call` 态势注入）暴露跨机上下文；v1 明确切出 **Stream** 主动信息流与 `koto-channel` 平台插件。

## Considered Options

- **将 Hermes 以裸 `git submodule` 嵌入主仓或同进程 Python 依赖混编**：Hermes `v1.0.0` 硬锁定 Python 3.14 与全量精确依赖版本（`==X.Y.Z`）、不发布 `requirements.txt` 可用 wheel，且仓库为包含桌面端/Web/文档站的重型 Monorepo。直接混编或挂裸 submodule 会导致严重的依赖锁死与仓库膨胀，故改为仓内维护版本锁文件（`hermes-version.lock` 锁稳定 `vX.Y.Z` tag）与零 Fork 插件源码，由独立环境运行受管 Sidecar。
- **双容器分离部署 Hub 与 Hermes**：Hermes 本地控制套接字 `gateway.sock` 强制执行内核同 OS 用户校验（`SO_PEERCRED` / `getpeereid`）且 `/api/ws` 仅绑定 `127.0.0.1` 私有端口。拆分双容器会破坏同 UID 与 loopback 边界，故合并为同一 OS 用户/同一容器命名空间，由 **Hub** 直接调用 `hermes gateway ensure --json` 拉起并监管 `hermes gateway run` 子进程。
- **延续双 Profile（主脑 + 研究员）与外部通道共存**：多 Profile 会引入双库状态对齐与跨 Profile 交接复杂度，且 v1 定位不制作 Agent 团队也不对外暴露 Telegram 等通道；故收敛为单一主 Profile，通过 Cron / Kanban 级模型配置隔离研究成本，并在 `HERMES_MANAGED_DIR` 中强制禁用所有外部平台适配器与非 loopback 监听。
- **在 v1 同步实现 Stream 主动信息流、订阅采集与 `koto-channel` 平台插件**：订阅轮询、语义去重、偏好降权与分级 APNs 推送会显著扩张 v1 范围，且 `koto-channel` 必须以 `in_process` 平台插件运行、升级耦合度最高。因此 v1 切出 **Stream** 与 `koto-channel`，保留 Hermes 原生 Kanban 专职承载 **Mind** 的自主研究与个人待办/复查 **Task**，待后续版本建设 **Stream** 时再增量引入。

## Consequences

- **Client** 永不直连 Hermes，所有对话、审批、`unknown` 崩溃回合显式确认恢复（`prompt.resolve_unknown`）与 **Task** 看板视图均经 **Hub** 统一鉴权与转发；配置严格分为只读托管层（`HERMES_MANAGED_DIR` 锁死安全与通道基线、关闭不可控 `auto_decompose`/`review_dispatch`）与用户可配层（模型、API Key、`SOUL.md`、自定义 MCP/Skills）。
- 从 **Task** 卡片转入对话采用「新建/切入 **Mind Session** + 自动注入卡片结构化引用（`koto://kanban/<taskId>` 及摘要/评论）+ 双向关联」，不直接附着底层 Kanban Worker 执行会话；看板状态仅在端内实时刷新与红点提示，不单建看板级 APNs 推送；若 Hermes `v1.0.0` `kanban_schedule` 未内建到期自动唤醒，则由 **Hub** 内置 1 分钟轻量定时器驱动复查解锁。
- 每次升级 Hermes 稳定 Tag 前必须通过 `gateway-contract.openrpc.json` / `control-socket.vectors.json` 契约 diff 与 `hermes plugins validate` 守门；进入研发前需先做最小 PoC 验证 `gateway.sock` 的 `native-http` 票据对 `/api/plugins/kanban/events` WebSocket 的鉴权行为。
- 跨 **Machine** 代码任务仍严格归属 **Coding Session**，不混入单机本地执行的 Hermes Kanban；**Stream** 与外部 IM 通道正式记入 v1 `Out of scope`。
