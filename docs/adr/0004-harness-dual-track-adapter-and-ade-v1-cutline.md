# Harness 双轨适配架构、单会话绑定与 ADE v1 功能切线

> [ADR-0012](0012-antigravity-harness-adapter.md) 已调整 Antigravity 的归属（独立适配器，继续共享 ACP 底层）；[ADR-0031](0031-grok-build-sdk-harness-adapter.md) 已调整 Grok Build（Cursor）的归属（改为基于 `@cursor/sdk` 的独立原生适配器）。

Koto **Machine** 守护进程采用 TypeScript（Node.js / Bun）运行，并以「借鉴 T3 Code 核心契约 + Paseo 务实裁剪」的双轨架构屏蔽外部 **Harness** 差异：首批实现 Claude Code 原生适配器（`@anthropic-ai/claude-agent-sdk`）、Codex 原生适配器（`codex app-server`）与通用 ACP v1/v2 底座（统一覆盖 Cursor ACP、Antigravity、OpenCode 及自定义 ACP **Harness**）；每条 **Coding Session** 在整个生命周期内固定绑定单一 **Harness**（跨 **Harness** 接力统一走带血缘指针的 **Handoff**），Git Worktree 由 **Machine** 统一编排至受管目录，v1 彻底不做外部终端 CLI 历史会话的导入或只读镜像。

## Considered Options

- **纯 ACP 单轨架构（Zed 模式，Machine 采用 Rust/Go 单文件部署）**：全部外部 **Harness** 均走 ACP（Claude 走 `claude-agent-acp`、Codex 走 `codex-acp`），可保持单一协议栈与语言无关。但 Claude Code 与 Codex 的原生控制面能力（运行中 `steer`、细粒度 diff/plan 流、文件检查点回滚、权限策略细节）显著强于 ACP v1，纯 ACP 路线会长期受制于第三方桥接层的维护节奏，故放弃。
- **全量照搬 T3 Code 适配层（含 `@cursor/sdk` 独立 worker、`Effect` 框架与 50+ 细粒度能力开关）**：虽能获得最完整的上游特性，但会引入 `@cursor/sdk` 闭源分发依赖、重型框架耦合以及多 Agent Swarm / MCP Apps 等超出 Koto v1 定位的复杂度；改为 Cursor 走通用 ACP（同 Paseo）、保留 T3 Code 最核心的正交双轴权限模型（`RuntimeMode` + `maxRuntimeMode` × `InteractionMode`）与 `RuntimeRequest` 审批契约，并将能力位裁剪至 ~10–12 项 v1 刚需开关。
- **单条 Coding Session 内逐轮热切 Harness（T3 Code / Paseo 多 Provider 线程模式）**：允许在同一条会话中混跑多家 **Harness** 并由中间层重放历史。这会导致跨 **Harness** Prompt Cache 失效、工具历史语义错位及极高的状态机复杂度；改为固定 `1 Coding Session ↔ 1 Harness`，跨 **Harness** 接续统一复用结构化 **Handoff**，大幅简化状态模型。
- **v1 在已登记 Project 内按需导入或只读镜像本机外部 CLI 历史会话**：虽可承接用户在终端里启动到一半的对话，但会引入各 **Harness** 私有写锁冲突（如 Claude 后台运行拒绝 `resume`）、协议列表差异与状态对齐负担；衔接 ADR-0002 原则，v1 明确完全不做外部 CLI 会话导入或镜像，仅纳管在 Koto 内创建的 **Coding Session**。

## Consequences

- **Machine** 守护进程需随 Node.js / Bun 运行时部署（具体封装由部署运维决策卡落实），但换取了官方 TypeScript SDK 与 `codex app-server generate-ts` 的零桥接原生接入。
- 统一 `HarnessAdapter` 对外暴露正交双轴策略——`RuntimeMode` 4 档（`approval-required` / `auto-accept-edits` / `auto` / `full-access`，受 **Machine**/**Project** 级 `maxRuntimeMode` 硬上限约束）× `InteractionMode`（`default` / `plan`），并将所有反向审批与结构化追问（`elicitation`）收口为 `RuntimeRequest`（支持 `accept` / `acceptForSession` / `acceptAlways` / `decline`）；缺失原生 `steerTurn` 时自动降级为「排队为下一轮」，缺失 `rewindCheckpoint` 时隐藏轮次级回滚入口。
- 活跃 **Coding Session** 由 **Machine** 守护进程后台保活直至当前轮次结束，空闲超时（默认 20 分钟）自动卸载底层子进程并在下次发送时透明 `resume`；多端同时查看同一会话触发审批时采用先到先得（First-Response-Wins）并广播收起其余端弹窗；守护进程或子进程意外崩溃后，运行中轮次落为 `interrupted`/`failed`，严禁静默重放未完成轮次。
- Git Worktree 由 **Machine** 统一创建于 `~/.koto/worktrees/<project-id>/<slug>` 并作为 `cwd` 透传给各 **Harness**（严禁透传各家私有 `-w` 参数），采用显式安全回收机制并支持 **Project** 级可选 `worktreeSetupCommand` 初始化命令。
- ADE v1 功能切线在双端明确分层：macOS 聚焦「双视角 Diff 审阅 + 行级引用追问 + 文件级 Stage/Unstage/Discard、纯只读文件树与代码预览、轻量交互式 PTY 终端抽屉及 Worktree 管理」；iOS 聚焦「跨机监看、审批、追问/中断与按文件展开的紧凑 Unified Diff」，不承载重型工作区写操作与交互式远程终端。
