# Mind 跨机续写与执行的安全授权模型

Koto 围绕「**Mind** 默认全局只读消费 + 按 **Machine** / **Project** 分级授权跨机写入与续写」的基线，采用四档策略（`context-only` / `read-only` / `approve-required` / `auto-dispatch`）与「**Machine** 本地硬上限唯一权威、**Project** 仅可收紧不可放宽」的纵深防御模型；**Mind** 对远程 **Machine** 的一切写操作全部收口于 4 项受管 **Coding Session** 原语（严禁裸 Shell/文件写工具），与底层 **Harness** 权限严格两层解耦（严禁 **Mind** 代批 `RuntimeRequest`，以独立 `mindMaxRuntimeMode` 封顶并在审批卡片内一步定档），需审批动作统一走非阻塞异步 **Dispatch Proposal**，并配套 **Hub** + **Machine** 双侧只追加审计日志与两级紧急熔断（Kill Switch）。

## Considered Options

- **由 Hub 集中保存并下发所有 Machine 的最高权限策略**：允许用户在任意 **Client** 上随时随地为任意 **Machine** 远程提权，运维最省事。但 **Hub** 运行于公网自建 VPS 且承载 **Mind**，一旦 **Hub** 被攻破或 **Mind** 遭遇间接 Prompt Injection，受控公司机将缺少本机最后一道防线；故改为 **Machine** 本地配置文件持有不可被远程突破的 `localCeiling` 硬上限并执行最终强制校验，**Client**/**Hub** 仅可在上限内配置与临时收紧。
- **同步阻塞 Hub MCP 工具调用等待人工审批**：调用写工具时直接挂起 Hermes 当前 LLM 回合直到用户点同意或超时，**Mind** 可在同一回合直接拿到结果。但会长时间卡死 Hermes 会话与 WebSocket 连接、等待期间用户无法继续与 **Mind** 对话，且超时或网络抖动极易触发 Hermes `unknown` 崩溃回合；故改为立即返回 `pending_approval` 的持久化异步 **Dispatch Proposal**。
- **允许 Mind 在 `auto-dispatch` 下代用户自动批准底层 Harness `RuntimeRequest`**：试图借此消除多层审批弹窗。但会破坏本机工具级安全边界，使 **Mind** 侧 Prompt Injection 直接穿透到本机任意 Shell 执行；故坚持两层严格解耦——若用户确实需要特定沙盒 **Machine** 的全自动 YOLO 模式，应在该 **Machine** 本机显式配置 `localCeiling`（`auto-dispatch` + `mindMaxRuntimeMode = full-access`），而非放开 **Mind** 代批能力。
- **提供脱离 Coding Session 的裸 `exec_shell` / `write_file` 跨机 MCP 工具**：可让 **Mind** 直接对远程 **Machine** 执行轻量命令或改文件。但会绕过 **Harness** 的 `RuntimeMode`、Diff 审阅面板与会话级审计模型；故全部写操作统一经由受管 **Coding Session** 落地。
- **iOS 锁屏通知支持一键「批准」**：减少一次 Face ID 解锁点击，但在移动端极易误触或未核清目标 **Machine** 与指令全文即放行写操作；故 v1 推送通知仅提供「打开审阅」与「拒绝」，批准必须解锁进端确认。

## Consequences

- **策略档位与继承**：**Machine** 本地 `localCeiling` 设定最高策略档位（`context-only` / `read-only` / `approve-required` / `auto-dispatch`，全局默认 `read-only`）与 `maxRuntimeMode` / `mindMaxRuntimeMode` 上限；**Project** 级策略只允许等于或收紧，**Machine** 守护进程对所有入站 **Mind** 指令独立做本地最终校验。
- **写原语与 `auto-dispatch` 护栏**：**Hub** MCP 仅暴露 `create_coding_session`、`continue_coding_session`、`handoff_coding_session`、`interrupt_coding_session` 4 项写原语。在 `auto-dispatch` 下默认强制 4 条护栏（越界自动降级需审批或拒单）：新建/**Handoff** 优先创建受管 Worktree（除非 **Project** 显式放开主工作区直写）；仅可自动中断 `origin: mind` 会话、中断人工运行中会话必须审批；单次 **Mind** 回合自动派发频控（默认 ≤ 3）且远程完工回执仅沉淀为上下文事件、不自动唤醒 **Mind** 递归连环派发；目标 **Machine** 离线即拒，绝不静默排队。
- **Dispatch Proposal 审批闭环**：每张审批卡片展示目标 **Machine**/**Project**（含分支与 dirty 状态）、动作类型、目标 **Harness**、工作区目标、可批前微调编辑的完整指令正文，以及在 `mindMaxRuntimeMode` 内一步选定的 `RuntimeMode` × `InteractionMode`；多端遵循 First-Response-Wins 实时同步收起；默认 **15 分钟 TTL** 过期自动失效（`expired`），批准瞬间目标 **Machine** 离线则直接拒单；iOS APNs 仅推送阻塞人类决策事件（待审批 **Dispatch Proposal** 与活跃会话 `RuntimeRequest`）。
- **双侧审计与两级紧急熔断**：**Hub** 与目标 **Machine** 各自落盘只追加（append-only）审计日志（覆盖全部跨机写派发与在线源码只读 RPC），ADE 列表标注 `Mind 派发` 来源徽章并支持双向跳转回溯源 **Mind Session**；支持「单会话级强制中断」与「**Machine**/全局级 Panic Stop（一键降级锁定 `read-only`、作废全部 `pending` 提案、广播中断全部 **Mind** 发起的活跃会话，且 **Machine** 本机 CLI 可在断网状态下独立截断）」。
