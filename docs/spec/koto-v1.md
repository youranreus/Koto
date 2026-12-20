# Koto v1 产品与架构规格总览（v1.0 / v1.1 切线与纵向切片实施基线）

> 本文保留 v1 立项时的技术方案与里程碑。macOS 客户端、材质、终端和交付方式已由 [ADR 0016](../adr/0016-electron-macos-client.md) 更新。当前桌面端使用 Electron、React 和 xterm，Xcode 仅构建 KotoIOS。

> 状态：已锁定（Wayfinder 收口基线）  
> 适用范围：Koto v1（含 **v1.0 MVP 首版必达切线** 与 **v1.1 紧随增强切线**）  
> 领域术语：全文严格遵循仓库根目录 [`GLOSSARY.md`](../../GLOSSARY.md)  
> 架构决策依据：[`docs/adr/0001`](../adr/0001-hybrid-topology-and-outbound-wss-transport.md) 至 [`docs/adr/0009`](../adr/0009-self-hosted-deployment-and-multi-machine-operations.md)，以及双端交互原型定案（[`prototype/macos-layout`](https://github.com/youranreus/Koto/tree/prototype/macos-layout/prototypes/macos-layout)、[`prototype/ios-liquid-glass`](https://github.com/youranreus/Koto/tree/prototype/ios-liquid-glass/prototypes/ios-liquid-glass)）

---

## 1. 产品定位与核心价值闭环

Koto 是一个面向**单人多机**场景的一体化个人智能体与开发工作台系统（**"One mind across all your machines"**）：

1. **统一大脑（Mind）常驻自建中枢（Hub）**：以受管内嵌 Hermes Sidecar 作为单一用户的 **Mind** 内核，跨所有设备持有长期记忆、自主研究与个人待办 **Task** 看板，以及汇聚自各台计算设备的全局开发态势。
2. **多机开发上下文成为一等公民**：分布在家用 Mac、受控公司电脑与云主机等各台 **Machine** 上的 **Project** 与 **Coding Session** 实时增量索引至 **Hub**，供 **Mind** 只读检索、聚焦引用（`koto://` URI），并在分级安全策略与本机硬上限（`localCeiling`）保护下发起跨机创建、续写、**Handoff** 或中断。
3. **原生双端体验融合 PA 与 ADE**：
   - **macOS Client** 融合极简 **Mind** 对话与对标 T3 Code 的多 **Harness** ADE 工作台，本机 **Machine** 走回环直连保证离线可用与零公网 RTT，远端 **Machine** 与 **Mind** 经由 **Hub** 无缝协同；
   - **iOS Client** 基于 iOS 26 Liquid Glass 提供随身 **Mind** 对话、**Task** 看板流转、跨机 **Coding Session** 实时监看与异步审批（**Dispatch Proposal** / **Runtime Request**）闭环。

---

## 2. 架构全景与全局不变量（Architectural Invariants）

后续拆解的所有研发工单与代码实现必须严守以下 10 条全局不变量（详细推导见对应 ADR）：

1. **混合拓扑与本机双路互斥分流（[ADR-0001](../adr/0001-hybrid-topology-and-outbound-wss-transport.md)）**：每台 **Machine** 是自身 **Project** 与 **Coding Session** 的**唯一写入权威**；所有 **Machine** 主动向自建灰云 443 **Hub** 维持单条出站 WSS 多路复用长连接（`WssOutboundAdapter`）；macOS **Client** 操作本机 **Machine** 走回环直连（`LocalLoopbackAdapter`，读取 `~/.koto/userdata/daemon.json`），向 **Hub** 订阅全局事件时必须传 `excludeMachineIds: [localMachineId]`，且本机回环断开时绝不绕行 **Hub** 回退。
2. **跨机索引不镜像源码、不扫外部 CLI 历史（[ADR-0002](../adr/0002-cross-machine-context-model-and-kiokunet-boundary.md)、[ADR-0004](../adr/0004-harness-dual-track-adapter-and-ade-v1-cutline.md)）**：v1 仅纳管 Koto 显式登记的 **Project**（绑定 `(machineId, rootPath)`，跨机同仓按派生 `repoIdentity` 软聚合）与 Koto 内创建/接管的 **Coding Session**；**Hub**（SQLite + FTS5）仅持久化元数据、规范化转录与紧凑 Diff 摘要，现场读取未提及源码或最新 `git status` 走目标 **Machine** 在线只读 RPC；**Machine** 离线时一切写指令与在线 RPC 直接报错，绝不静默排队。
3. **Hermes 全封装受管 Sidecar（[ADR-0003](../adr/0003-hermes-encapsulated-sidecar-and-v1-scope.md)）**：**Client** 永不直连 Hermes；**Hub** 在同一非 root OS 用户/容器命名空间内以只读 `HERMES_MANAGED_DIR` + 专属 `HERMES_HOME` + 零 Fork `koto-context` 插件监管单一主 Profile 的 Hermes（锁死稳定 Release Tag，彻底禁用外部 IM 通道与非回环端口），复用其原生 Kanban 承载 **Task** 看板，并在 v1 彻底切出主动订阅信息流。
4. **单会话固定绑定单一 Harness，跨界统一走 Handoff（[ADR-0002](../adr/0002-cross-machine-context-model-and-kiokunet-boundary.md)、[ADR-0004](../adr/0004-harness-dual-track-adapter-and-ade-v1-cutline.md)）**：`1 Coding Session ↔ 1 Harness` 生命周期不变；无论是跨 **Machine** 接力还是同机切换 **Harness**，统一基于前序规范化转录与变更摘要生成结构化交接简报开启新 **Coding Session** 并挂接 `handoffFromSessionId` 血缘指针（跨机 **Handoff** 必须显式标注原机未 commit / 未 push 状态）。
5. **受管 Git Worktree 统一由 Machine 编排（[ADR-0004](../adr/0004-harness-dual-track-adapter-and-ade-v1-cutline.md)）**：统一创建于 `~/.koto/worktrees/<project-id>/<slug>` 并作为标准 `cwd` 注入 **Harness**（严禁透传各 **Harness** 私有 `-w/--worktree` 参数），支持可选 `worktreeSetupCommand` 与显式安全回收。
6. **两层权限解耦与本机 `localCeiling` 最终权威（[ADR-0005](../adr/0005-mind-cross-machine-authorization-model.md)）**：**Machine** 本地 `~/.koto/userdata/config.json` 中的 `localCeiling`（默认 `read-only`）与 `maxRuntimeMode` / `mindMaxRuntimeMode` 对网络及回环 RPC 严格只读，**Project** 级配置只可收紧不可放宽；**Mind** 跨机写动作严格收口于 4 项 **Coding Session** 原语（无裸 Shell/文件写），严禁代批底层 **Harness** 的 **Runtime Request**；需人工确认的派发统一走非阻塞异步 **Dispatch Proposal**（15 分钟 TTL）。
7. **单仓 Zod v4 协议单一事实源与零 Node 依赖 Apple 构建（[ADR-0006](../adr/0006-native-swiftui-client-and-shared-apple-core.md)、[ADR-0007](../adr/0007-typescript-hub-and-monorepo-codegen-pipeline.md)）**：`@koto/protocol`（Zod v4 → `z.toJSONSchema()`）经仓内确定性脚本生成 Swift 6 `Codable/Sendable` 模型（含开放枚举 `.unknown(String)` 降级）提交入库，与 `@koto/diff-web` 离线静态包一同由 CI 校验零漂移；`apple/` 保持零 Node 工具链依赖即可直接编译。
8. **分层定序、无乐观写与有界补帧/快照降级（[ADR-0006](../adr/0006-native-swiftui-client-and-shared-apple-core.md)、[ADR-0008](../adr/0008-wire-protocol-and-realtime-sync-engine.md)）**：采用 `epochId` + 全局 `machineSeq`/`hubSeq` + 单会话 `sessionSeq` + 不占序号的瞬态 `ephemeral` 流；客户端 Store 按「快照 + `seq` 增量归约」更新，除本人发送消息凭 `clientActionId`（24h 幂等）做 pending 气泡原地升格外不做乐观写；**Dispatch Proposal** 与 **Runtime Request** 多端审批统一走服务端原子 CAS（First-Response-Wins）。
9. **远程交互终端默认封锁与移动端锁屏禁一键放行（[ADR-0005](../adr/0005-mind-cross-machine-authorization-model.md)、[ADR-0008](../adr/0008-wire-protocol-and-realtime-sync-engine.md)）**：本机回环默认开放 PTY，跨 **Hub** 远端 PTY 受目标 **Machine** 本机 `allowRemoteTerminal: false` 默认封锁（且永不暴露给 **Mind**）；iOS 锁屏 APNs 通知仅提供「打开审阅」与「拒绝（1-RTT REST）」，批准写操作必须解锁进入端内审批 Sheet 完成。
10. **零公网静态口令、禁远程自升级与恢复强制轮换纪元（[ADR-0009](../adr/0009-self-hosted-deployment-and-multi-machine-operations.md)）**：取消一切公网静态管理员口令，新增 `client` 配对码仅限 VPS 本机 `koto-hub` CLI 签发（已配对 **Client** 仅可代签 `machine` 配对码）；严禁经 **Hub** 远程触发 **Machine** 自升级；`koto-hub restore` 恢复备份重拉起前强制轮换全新 `epochId` 以杜绝游标倒退脑裂。

---

## 3. 单仓工程结构、技术栈与 CI 门禁基线

### 3.1 运行时与工具链基线
- **服务端与守护进程**：TypeScript + **Node.js 26 Active LTS（`>=26.0.0`，复用内置 `node:sqlite` 与 `http2`）** + **pnpm 12.x**；内部共享包全部 `private: true`，构建 `hub` / `machine` 产物时内联打包。
- **双端客户端**：原生 Swift 6 / SwiftUI，最低部署目标锁定 **macOS 26 / iOS 26**（不写旧系统 `#available` 降级分支）；流式 Markdown 采用 `Textual`，macOS 终端采用 `SwiftTerm`，多文件 Diff 采用原生 SwiftUI `WebView` / `WebPage` 局部挂载离线 `@pierre/diffs`，本地只读缓存采用 `GRDB`，设备独立凭证存 Keychain（关闭 iCloud 同步）。
- **内嵌 Mind 内核**：Hermes Agent（由 `hermes/hermes-version.lock` 锁定稳定 Release Tag，运行于独立预构建 Python 3.14 环境）。

### 3.2 顶层目录契约（[ADR-0007](../adr/0007-typescript-hub-and-monorepo-codegen-pipeline.md)）
- `packages/protocol/`（`@koto/protocol`）：Zod v4 线协议与领域实体 schema、标准错误码 `KotoError`、`koto://` URI 解析器及 JSON Schema / Swift 6 生成脚本（零 I/O 依赖）。
- `packages/transport/`（`@koto/transport`）：`StreamMux` 四通道帧编解码、回环与出站 WSS 传输契约、心跳/`seq` 游标管理及安全装饰器扩展位（仅依赖 `@koto/protocol`）。
- `packages/diff-web/`（`@koto/diff-web`）：离线打包的 `@pierre/diffs` 审阅微前端（支持 Split / Unified 切换与行级选区事件桥接），构建产物输出至 `apple/Packages/KotoDiffWeb/Resources/`。
- `apps/machine/`（`@koto/machine`）：`~/.koto/` 用户态守护进程、`userdata/` 单实例锁与登录 Shell 环境缓存、`Project` 与受管 Worktree 编排、`HarnessAdapter` 双轨运行时、`localCeiling` 硬上限校验与双路会话事件生产。
- `apps/hub/`（`@koto/hub`）：单容器常驻服务、分级一次性配对 `enroll`、SQLite + FTS5 跨机索引、Hermes Sidecar 生命周期监管与 WS/Kanban 桥接、**Hub** MCP Server、**Dispatch Proposal** 状态机、附件存储、APNs `.p8` 推送与 `backup/restore` CLI。
- `apple/`：单一 Xcode workspace + 本地 SwiftPM 模块（`KotoProtocol` ← `KotoCore` ← `KotoDesign` + `KotoDiffWeb`）+ `KotoMac` / `KotoIOS` 双端 App target。
- `hermes/`：`hermes-version.lock`、`HERMES_MANAGED_DIR` 只读安全基线配置模板与零 Fork `koto-context` 插件（`pre_llm_call` 全局态势注入）。

### 3.3 三路 CI 门禁
1. **TS & Codegen（Linux，每次变更必跑）**：`pnpm install --frozen-lockfile` → `typecheck` / `lint` / `test` → 执行 `pnpm protocol:codegen` 与 `pnpm diff-web:build` → `git diff --exit-code` 强制校验生成物零漂移。
2. **Apple（macOS，路径触发 `apple/`、`packages/protocol/`、`packages/diff-web/`）**：零 Node 依赖执行 `swift test` 与 macOS / iOS 双 target 编译校验。
3. **Hermes（Linux，路径触发 `hermes/`）**：执行 `hermes plugins validate` 与上游 `gateway-contract.openrpc.json` / `control-socket.vectors.json` 契约 diff 守门。

---

## 4. 核心子系统与协议契约汇总

### 4.1 统一寻址、线协议与分层同步（[ADR-0002](../adr/0002-cross-machine-context-model-and-kiokunet-boundary.md)、[ADR-0008](../adr/0008-wire-protocol-and-realtime-sync-engine.md)）
- **统一 `koto://` URI**：
  - 跨机工程对象：`koto://machine/<machineId>/project/<projectId>[/session/<sessionId>]`
  - **Mind** 看板对象：`koto://kanban/<taskId>`
  - 设备配对引导：`koto://enroll?hub=<url>&code=<oneTimeCode>&role=<client|machine>`
- **信封与多路复用**：三条链路统一采用 7 类 UTF-8 JSON Text Frame（`hello`/`hello_ack`、`req`/`res`、`sub`/`unsub`、`event`、`ephemeral`）+ 极薄 Binary Frame（仅 `pty:<ptyId>` 原始字节流）；`StreamMux` 划分 `control`、`events`、`session:<sessionId>`、`pty:<ptyId>` 四类逻辑通道；首帧协商整型 `protocolVersion`（v1 为 `1`）与 `capabilities[]`。
- **补帧窗口、节流与背压**：
  - 全局 `events` 保留 **7 天或 10,000 条**，重连落后 **≤ 2,000 条**增量补发，超限或 `epochId` 变更返回 `resync_required` 下发目录紧凑快照并将本地会话明细标为 `stale`；
  - 单会话明细落后 **≤ 500 条** `sessionSeq` 增量补发，活跃回合紧跟 `turn_draft_snapshot` 后无缝续接 `ephemeral` 流；**Machine** 断网恢复按每批 **≤ 100 条 / ≤ 1 MiB** 低优先级向 **Hub** 幂等回填；
  - Token/Thinking 流按 **50ms 或 2 KiB** 合并推送；Diff 事件仅推变更文件清单与 `diffHash`，具体补丁按需 RPC 拉取并按 `diffHash` 缓存；机器性能指标仅在客户端开启订阅时按 **2–3s** `ephemeral` 推送；
  - 权威 `events`/`session` 流禁丢帧，单连接缓冲超水位（`8 MiB`）主动以 `slow_consumer` 断连触发重连补帧。
- **附件与超时**：同域 HTTP(S) `POST/GET /api/v1/attachments`（单文件 **≤ 10 MiB**、单消息 **≤ 5 个**、粘贴 **> 32 KiB** 文本自动转 `text/plain` 附件；前置反代锁定 **`12 MiB`** 请求体上限；**Hub** 30 天 + 2 GiB LRU / **Machine** 7 天回收，过期保留元数据占位）。跨机代理 RPC 默认 **15s 超时**（含 Worktree 初始化的建会话放宽至 **60s**）。

### 4.2 Harness 适配层与 ADE 会话状态机（[ADR-0004](../adr/0004-harness-dual-track-adapter-and-ade-v1-cutline.md) + 主力优先级校准）
- **执行器适配矩阵（见 [ADR-0012](../adr/0012-antigravity-harness-adapter.md)）**：
  1. **`AntigravityHarnessAdapter`** 对接 `agy acp`，负责原生模式、逐轮审批、系统指令、MCP 和命令发现。与通用适配器共享 ACP 通信、会话恢复和事件解析。
  2. **`CodexHarnessAdapter`（M2 交付，v1.0 必达）**：对接 `codex app-server`（由 `generate-ts` 锁定类型），支持原生 `turn/steer`、`turn/diff/updated`、`turn/plan/updated` 与 `requestApproval`；
  3. **`ClaudeHarnessAdapter`（M2 交付，v1.0 必达）**：对接 `@anthropic-ai/claude-agent-sdk`，支持 `canUseTool`、`interrupt()`、`resume` 与原生流式事件。
  4. **`AcpHarnessAdapter`** 对接通用 ACP 执行器，不加载 Antigravity 专属配置。
- **统一控制面语义**：
  - 正交双轴策略：`RuntimeMode`（`approval-required` / `auto-accept-edits` / `auto` / `full-access`，受 `maxRuntimeMode` 硬封顶）× `InteractionMode`（`default` / `plan`）；
  - 所有工具权限确认与结构化追问（`elicitation`）归一化为 **Runtime Request**（`accept` / `acceptForSession` / `acceptAlways` / `decline`）；
  - 能力声明驱动优雅降级：无原生 `steerTurn` 时自动降级为「排队为下一轮」；会话内 Todo/Plan 与上下文窗口/配额遥测按适配器能力位实时投射，底层协议未暴露时在 UI 优雅隐藏；
  - 生命周期：活跃回合由 **Machine** 后台保活，空闲 **20 分钟**卸载子进程、下次发消息透明 `resume`；异常崩溃落为 `interrupted`/`failed`，严禁静默重放未完成回合。

### 4.3 Mind 内核、跨机消费原语与四档安全授权（[ADR-0002](../adr/0002-cross-machine-context-model-and-kiokunet-boundary.md)、[ADR-0003](../adr/0003-hermes-encapsulated-sidecar-and-v1-scope.md)、[ADR-0005](../adr/0005-mind-cross-machine-authorization-model.md)）
- **Hermes 桥接与 Task 看板**：**Hub** 经 `hermes gateway ensure --json` 拉起并监管子进程，通过 `hermes-gateway-v1` WS 驱动 **Mind Session**（含 `prompt.resolve_unknown` 崩溃回合显式确认恢复），通过 `/api/plugins/kanban/*` 与事件 WS 投影单一主 **Task** 看板（含 1 分钟复查到期解锁兜底；从 **Task** 转入对话走新建/切入 **Mind Session** 并注入 `koto://kanban/<taskId>` 结构化引用与双向关联）。
- **跨机上下文三层消费**：① `koto-context` 插件在每轮 `pre_llm_call` 注入极简全局态势快照（在线/离线 **Machine**、活跃/待审批 **Coding Session**、待复查 **Task** 计数）；② **Hub** MCP 只读工具集（离线可查 **Hub** FTS5 历史会话/转录/Diff 摘要；在线代理查询目标 **Machine** 指定文件片段或 `git status`）；③ 用户消息 `@koto://...` 引用与会话级 Pin 聚焦。
- **四档授权与 `auto-dispatch` 护栏（v1.0 全量落地）**：
  - 四档策略：`context-only` < `read-only`（全局默认） < `approve-required` < `auto-dispatch`，受目标 **Machine** 本地 `localCeiling` 硬封顶；
  - 4 项跨机写原语：`create_coding_session`、`continue_coding_session`、`handoff_coding_session`、`interrupt_coding_session`；
  - `approve-required` 生成持久化 **Dispatch Proposal**（15 分钟 TTL、离线禁批即拒、支持批前微调指令并在 `mindMaxRuntimeMode` 内一步定档 `RuntimeMode × InteractionMode`）；
  - `auto-dispatch` 强制 4 条护栏（越界自动降级为 **Dispatch Proposal** 或拒单）：① 新建/**Handoff** 默认强制落入受管 Worktree（除非 **Project** 显式放开主工作区直写）；② 仅允许自动中断 `origin: mind` 会话（中断人工活跃会话必须审批）；③ 单次 **Mind** 回合自动派发上限 `≤ 3` 且远端完工仅记入上下文事件、不自动唤醒 **Mind** 递归连环派发；④ 目标 **Machine** 离线即拒；
  - 双侧只追加（append-only）审计日志（**Hub** `/data/hub/audit/` + **Machine** `~/.koto/userdata/audit/`）与两级紧急熔断（单会话强制中断 + 全局/单机 **Panic Stop** 一键锁回 `read-only`、作废待批提案、中断全部 `origin: mind` 活跃会话，支持本机断网 `koto-machine panic`）。

### 4.4 部署、单实例守护与备份运维（[ADR-0009](../adr/0009-self-hosted-deployment-and-multi-machine-operations.md)）
- **Hub 单容器三层布局**：只读 `/opt/koto`（Node 26 + 预构建 Python 3.14 Hermes + `HERMES_MANAGED_DIR`）、`0700` `tmpfs` `/run/koto`（`gateway.sock`）、单一 `/data` 持久化卷（`/data/hub/` + `/data/hermes/`）；默认 Compose 附带预调优 Caddy 2 终结灰云 443 TLS（兼容宿主机 Nginx/Caddy 旁路，强制 `12 MiB` body、零缓冲、`300s` 超时、禁 `perMessageDeflate` 与 `KOTO_TRUSTED_PROXIES` 校验）；免鉴权 `GET /healthz` 严格零指纹。
- **Machine 用户态自包含守护（双入口统一状态模型）**：免 `sudo` 部署于 `~/.koto/`（`worktrees/`、`service.env` 与独立 CLI 的私有 Node 26 `runtime/`）与 `0700` `~/.koto/userdata/`（`config.json`、`secrets/`、`daemon.json`、`machine.db`、`shell-env-cache.json`）；基于 `node:sqlite` `daemon-owner.sqlite` `BEGIN EXCLUSIVE` 内核锁防多实例（配合 `< 64 MiB` 磁盘写保护与退出码 `78`）；macOS 26+ 默认由 `KotoMac.app` 在 Release 包内嵌私有 Node 26 与 `koto-machine` 并通过原生 `SMAppService.agent`（`KotoMac.app/Contents/Library/LaunchAgents/dev.koto.machine.plist`）常驻托管（退出 `KotoMac` 不停机、支持纯远程 **Client** 模式与外部 CLI 温和复用/一键接管、本地优先启动并支持登录 **Hub** 后端内一键 `enroll`、关闭开关或拖入废纸篓卸载仅注销服务并保留 `~/.koto/userdata/`、可选安装 `~/.local/bin/koto-machine` 软链）；同时保留 Linux（`systemd --user`，`OOMPolicy=continue`、`KillMode=mixed`）与旧版/无头 macOS（`~/Library/LaunchAgents/dev.koto.machine.service.plist`）的独立 CLI 部署为一等公民；秒启加载环境缓存并后台以 `<shell> -ilc` 补齐 PATH、企业代理、自定义 CA 与 `SSH_AUTH_SOCK`，内置 Node 26 出站三项稳定性补丁。
- **升级排空与在线热备**：收到 `SIGTERM` 执行 **60s** 活跃回合优雅排空；SQLite 迁移前自动生成 `.pre-vX.Y.Z.bak` 本地快照；`koto-hub backup` 通过在线备份 / `VACUUM INTO` 热导出 `hub.db` 与 `HERMES_HOME` 全量 SQLite 打包 `.tar.zst`，`koto-hub restore` 离线校验恢复并**强制生成全新 `epochId`**。

---

## 5. 双端交互基线与「UI 原型非像素定稿」演进契约

### 5.1 macOS Client 交互骨架（[探索 macOS 桌面端 ADE 与 Mind 融合布局及核心交互](https://github.com/youranreus/Koto/issues/12)）
- **左侧实色导航栏（Grok Bot 风格）**：顶部 `52pt` 栏在红绿灯右侧摆放圆形「搜索（`⌘K` 唤出命令面板弹窗，当前支持搜索会话）」与「新建会话」按钮（暂不提供侧栏收起）；其下为居中 **Mind** 头像砖块锚点（带待批 **Dispatch Proposal** 角标，点击直入单一主对话流）；其下按状态分组（`需要关注` / `进行中` + 底端可折叠 `已完成`（**Settled**））展示无会话头像的扁平两行紧凑跨机 **Coding Session** 列表（第 1 行标题与相对时间、第 2 行 `Project · 设备` 与单色轻量 **Harness** 图标；仅运行中/待审批/异常显式着色，空闲态无绿点；hover 快捷「标记完成 / 重新打开」，右键菜单支持重命名、Handoff、复制路径/分支与带二次确认的永久删除，Settle 提供 5 秒 Undo Toast）；底栏收口添加项目、本机设备名（无常驻绿点，仅离线时弱态提示）、刷新与齿轮「设置（`⌘,`）」入口。
- **Mind 单线程对话页与右侧抽屉**：高留白实色画布，顶部居中紧凑 Liquid Glass 胶囊仅展示 `[24pt 头像 + <助理名>]`，右上独立胶囊按钮切换右侧抽屉；顶栏与底栏通过 macOS 26 原生 `.safeAreaBar` + `.scrollEdgeEffectStyle(.soft)` 实现滚动边缘柔和模糊；助手与用户消息气泡均随文字内容自适应宽度（上限 `min(80%, 560pt)`），流式草稿与历史消息统一气泡形态；思考过程与工具调用按轮次聚合为 `WorkGroup + StepGroup`（历史轮次默认收起）；右侧抽屉顶部与窗口自然对齐，仅承接轻量的拟人化基础设置（名称、头像）、紧急停止、待审批派发、设备状态与 **Task** 看板（不再提供多会话列表/新建），并提供直达全局设置「助理」Tab 的入口；底部极简 Liquid Glass 输入框将固定上下文入口收敛至 `@引用` 菜单（仅存在固定项时显示轻量 chip），且用户气泡绝不裸露内部上下文注入文本。
- **ADE 工作台、Draft-First 创建、信息浮层与设置浮窗**：
  - **Draft-First 新建画布**：新建 **Coding Session** 直接进入本地草稿，主画布垂直居中展示 `在 [Project 选择器 ▾] 中开始` + Composer 两层卡片 + 紧贴卡片下方的无边框单行 `ContextStrip`（工作区模式 / 受管 Worktree / 分支 Popover，新建 Worktree 支持分支名留空自动生成）；切 **Project** 保留草稿文本，发首条消息无缝切入对话流并本地提取首句自动标题；
  - **ADE 对话画布与 Composer**：左上圆角 Liquid Glass `Project / 会话标题` 胶囊（无项目字母图标，双击可就地重命名），右上统一高度的 Liquid Glass 3 键控制条（`信息浮层` / `终端` / `右侧栏`，图标 `16pt`）；画布顶栏与底栏统一采用 macOS 26 原生 `.safeAreaBar` + `.scrollEdgeEffectStyle(.soft)` 渐隐模糊，Liquid Glass 表面不叠加额外 `1pt` 描边（仅在「降低透明度」实色回退模式保留）；正文采用透明底轻单行（`24–28pt`）展示思考与工具调用、展开限高防刷屏，支持仅贴底跟随的智能滚动与回底按钮；底部悬浮 Liquid Glass Composer（圆角 `22pt`）为上下两层编辑器卡片，卡片正下方常驻 `ContextStrip`；
  - **精简自适应项目与会话信息浮层（参考 T3 Code `ThreadDetailsCard`）**：`~280–288pt` 窄栏、去嵌套 32pt 平铺行与单行紧凑横条，统一 `1pt` 细边与标准字号/原生 `.regular` 开关，聚焦 4 组（① 环境、Finder 打开目录、默认编辑器 Split Row 与跨 Harness Handoff；② 分支/Worktree 切换、按需展开的提交表单、可直跳 Diff 的改动统计；③ 能力驱动的上下文进度条；④ 本机 CPU/内存/磁盘单行性能条）；宽屏自动右侧让位不遮正文（安静实色轻浮卡），窄屏或右侧 Diff 栏打开时退化为点外即关的系统克制磨砂 Popover；
  - **Grok Bot 风格大尺寸浮窗设置与沉浸式 5 步首次引导**：`⌘,` 或侧栏齿轮在主窗口内唤起居中大圆角浮窗（半透明暗色遮罩、自适应大尺寸约 `940×730`、左侧 `216pt` 无标题分栏导航 + 右侧 `52pt` 吸顶栏与严格对齐的 `32pt` 圆形刷新/关闭按钮 + `24pt` 细边白卡与 `60pt` 行高，涵盖「通用 / 助理 / 智能体 / 项目 / Hub 与多机」5 栏；「助理」Tab 承载模型服务商、模型、思考深度、API Key 与人格及长期原则；「智能体」Tab 参照 T3 Code 交互按智能体清晰分区展示启用开关、默认模型、默认思考深度、CLI 路径、启动参数与可折叠只读模型清单；「Hub 与多机」去重本机策略；全弹窗统一使用 `KotoDesign` 共享胶囊按钮、胶囊分段、标准下拉与 macOS 原生 `.regular` 开关）；首次冷启动直接进入全窗口沉浸式 5 步首次引导（首屏居中品牌 Hero + 模式选择；配置步骤采用 Raycast 启发式左文右物非对称宽舞台 + 顶部净空 + 底部 4pt 蓝色微光胶囊进度条；依次完成「系统环境与权限（后台运行 / 完全磁盘访问，回焦自动复检）→ 钥匙串授权指引（前置微缩弹窗示意，高亮「始终允许」，主动点击后才延迟触发首次探测，且 Koto 自身正式签名包升级 Data Protection Keychain）→ 智能体并行探测（等待 login-shell `PATH` 就绪，单卡容错重试、允许零就绪跳过并持久化不再反复打扰）→ 添加项目与可选连接 Hub」；选择「仅连接远程 Hub」则自动跳过第 2–4 步直达 Hub 配对）；Cmd+Q 真正退出 UI 进程（不默认常驻菜单栏，首次退出或有活跃会话时轻提示本机 **Machine** 将继续在后台运行）。
  - **macOS 轻量 ADE 工作台**（[ADR 0011](../adr/0011-session-scoped-ade-workbench.md)，[分期任务与验收](ade-workbench.md)，分期不对应具体发布版本）
    - **自由页签**。首期提供文件、差异、终端。右侧页签栏末尾的 `+` 和空面板均提供工具入口与快捷键。页签支持拖动排序、固定和关闭。工作台可收起、与对话并排并拖动调宽，或最大化占据主内容区并保留左侧会话导航。退出最大化恢复原宽度。首期仅设右侧工作台与底部终端区域。
    - **统一文件页签**。未选择文件时，文件树占满页签。首次选中文件后，原页签就地展示文件内容，文件树缩至侧边。文件树是文件页签内的导航，不占用独立页签。单击复用临时预览，双击固定，可同时保留多个固定文件。同一会话内同一路径复用已有页签。支持搜索、从对话按路径和行号跳转、只读预览、选行引用、返回上一位置及交给外部编辑器打开。
    - **文件导航**。再次从 `+` 打开文件时新建或激活空文件页签。每条会话最多一个空文件页签和一个临时预览，拖动临时页签排序即固定。从对话单击默认临时预览，⌘ 单击固定打开，已有相同文件则直接定位，保留其固定状态。高亮目标行或行范围，目录链接定位并展开对应目录。支持前进和后退。
    - **只读文件操作**。支持文件名快搜、文件内查找和项目全文搜索。全文结果按文件分组，可跳转或引用。支持复制文件名、绝对或相对路径，添加到对话，查看差异，在本机 Finder 显示，交给外部编辑器打开，以及在授权范围内从所在目录打开终端。首期不提供文件增删、重命名或移动。
    - **预览格式**。首期支持带行号与高亮的代码、JSON、YAML、文本和日志，Markdown 与 SVG 可切换渲染和源码，图片可缩放与适应窗口，PDF 支持原生预览。第二期增加 CSV 表格、HTML 源码与轻量预览、Mermaid 图表与源码。音视频与 Office 留待后续。优先复用[现有预览库与系统组件](../research/ade-file-preview.md)。
    - **选区引用**。选中代码后可添加到对话、复制代码或复制带行号的路径。整文件和目录沿用 **Workspace Reference**。**Code Selection** 展示路径与行范围，保留选取时的代码快照，即使发送前文件已变化。
    - **目录外链接**。本机由用户主动点击触发受控读取，跨机遵守目标机器授权。只预览获准的单个文件，不通过文件树、相对资源或目录操作扩大授权。不可用时区分文件不存在与无权限。
    - **实例与状态**。每条 **Coding Session** 独立保留页签与顺序、当前选择、目录展开状态、文件滚动位置和终端实例。设备保存工作台宽度与终端停靠偏好。差异单例，终端允许多实例，第二期 GitHub PR 面板为单例。
    - **终端生命周期**。每个 **User Terminal** 归属一条 **Coding Session**，默认从 **Session Workspace** 启动。同一会话可新建、重命名和切换多个终端，不支持终端分屏。收起面板、切换页签或会话、移动停靠位置均保留进程。关闭终端页签即结束该终端，其他终端不受影响，不保留已关页签的后台终端列表。会话归档沿用既有资源回收规则。目标是客户端退出或断线时由仍存活的 **Machine** 保留未关闭的终端，重连可恢复。**Machine** 重启后旧实例失效，须重新启动。
    - **终端联动**。首期仅由用户手动引用输出快照，支持从选区请求修复、点击文件路径定位代码、将对话中的命令填入终端并等待用户执行。Agent 不主动读取或操作用户终端。规划支持复制上一条命令及其输出、查看当前目录与命令状态，识别终端中的网页链接，交给外部浏览器打开。
    - **项目运行**。从 `package.json` scripts 等项目配置发现 **Run Action**，也允许用户在项目设置中自定义名称、命令和工作目录。用户从工作台启动操作，在当前会话工作目录上下文创建终端并跟踪运行状态。第二期增加端口与服务管理，包括地址、状态、日志、用外部浏览器打开服务、停止和重启。第二期支持经 Machine 与 Hub 授权转发远程开发服务，在本机外部浏览器访问。远程 localhost 属于目标机器，不可直接当作客户端本机地址。
    - **Agent 联动**。普通文件引用提供可点击链接，普通修改只更新差异。用户明确要求预览时可直接打开对应内容，Agent 主动建议验收时提供可点击的预览卡片。用户在其他面板操作时保留当前焦点。
    - **审阅范围**。首期提供工作区与分支。工作区展示未提交改动，可筛选全部、已暂存、未暂存。分支默认与仓库主分支比较，可切换基线。第二期增加当前会话累计改动与指定轮次改动，在差异面板内切换，不在每轮回复底部追加改动摘要。历史范围须明确来源，不能用当前工作区差异代替。
    - **审阅反馈**。选区统一通过「添加到对话」进入当前草稿。允许跨文件多次追加引用、穿插意见后一次发送，不另建评论队列。差异正文只读，不增加按行或区块暂存、取消暂存和丢弃。现有文件级 Git 操作限工作区，分支、会话和轮次视图只读。
    - **已审阅**。允许手动勾选文件、查看已审阅数与总数、筛选未审阅文件，并跳至上一个或下一个未审阅文件。标记只对相应审阅范围内的文件差异有效，差异变化后自动取消该文件的标记。
    - **Git 与交付**。保持现有 Git 操作范围，不增加提交历史浏览。第二期仅支持 GitHub。用户或 Agent 可为一条 **Coding Session** 关联多个 Issue 和 PR。轻量 PR 面板展示关联项、PR 状态、待处理审阅意见、CI 状态和失败任务，支持打开 GitHub 原页及将失败信息添加到对话草稿。创建、回复与合并交由用户在外部平台或通过 Agent 完成。面板不自动修复、重试或合并。
    - **检查点恢复延期**。本期不提供恢复入口。未来如支持，须将文件、对话记录和 Agent 执行上下文一起回退至同一轮次，不能只恢复文件或仅隐藏消息。不单独识别或保留手动修改，执行前须明确提示覆盖范围并确认。
    - 保留 `@pierre/diffs` 的 Split/Unified、行级引用追问与文件级 Stage/Unstage/Discard。标题栏与画布顶栏对齐，沿用共享圆形 ghost 图标按钮与胶囊分段控件。`SwiftTerm` 终端可在右侧和底部之间移动并记忆停靠位置，停靠底部时可同时查看右侧文件或差异。
    - 本机及跨机访问均以 **Session Workspace** 为准，保留远程 PTY 授权限制。首期不引入完整代码编辑器、LSP 或断点调试。
    - **外部浏览器**。首期支持跟随系统默认浏览器或选择已安装的浏览器。终端网页链接和开发服务入口沿用该设置。开发站点交互、登录状态、页面调试与 Agent 浏览器自动化交由外部浏览器处理，例如 Aside、Ego Lite。Koto 不设独立浏览器面板。
    - **HTML 产物**。第二期统一在右侧文件页签内切换源码与预览。对话中的 HTML 代码块仅提供预览入口，点击后以临时内容打开，无需先保存文件。预览允许内联 CSS 和 JavaScript，隔离登录状态，不开放 Koto 原生接口，限制本地文件访问与外部网络请求。

### 5.2 iOS Client 交互骨架（[探索 iOS 移动端 Liquid Glass 下的 Mind、Task 看板与远程监看交互](https://github.com/youranreus/Koto/issues/13)）

> **iOS 改版以 [方案 A · #146](https://github.com/youranreus/Koto/issues/146) 为准。** 下文 §5.2 和 §5.3 中的旧三标签顺序、常驻审批球与旧原型导航仅作历史对照。保留审批能力及推送安全边界。拆票和实现前先看新规格的原始依据表。

- **全局导航**：居左 Liquid Glass 顶栏标题胶囊（右侧配 **Panic Stop** 等轻量入口）+ 底部 iOS 26 悬浮 Liquid Glass 三标签胶囊（`Mind` / `Task` / `会话`）+ 右侧常驻独立圆形 Liquid Glass **审批球**（汇总待决 **Dispatch Proposal** 与 **Runtime Request** 角标，点击直呼审批堆叠 Sheet）。
- **极简 Coding Session 对话页**：顶栏仅保留返回键、两行标题（会话标题 / `Project · Machine`）与右侧单一简化 Diff 按钮（切换按文件展开的紧凑只读 Unified Diff，无终端/文件树）；正文为标准对话流 + 嵌套可折叠工具调用条 + 内联 **Runtime Request** 审批卡；底部悬浮 Liquid Glass 输入框含 `+`、**Harness** 图标 `▾`（点击弹出「会话设置」Sheet 调整模型、`Thinking Level`、`RuntimeMode`/`InteractionMode`、交回 **Mind** 或发起 **Handoff**）与智能发送/中断键。
- **移动端唤醒与锁屏审批**：切后台 10s 排空主动断连；APNs 设 `apns-collapse-id` 跨端联动撤回，锁屏仅允许「拒绝（直调 `POST /api/v1/approvals/quick-decline`）」或「打开审阅（解锁后先 1-RTT 拉目标审批快照秒开 Sheet，后台并行追平 `lastHubSeq`）」。

### 5.3 UI 原型定位与原生实现期视觉精修契约（强制研发准则）
- **原型仅锁定骨架与契约，绝非像素级视觉定稿**：归档在 `prototype/macos-layout` 与 `prototype/ios-liquid-glass` 分支中的 HTML 原型属于一次性结构验证草图（Throwaway Prototypes）。
- **必须坚守的红线不变量**：① 上述空间导航拓扑与跨界流转闭环；② 材质分层纪律（遵循 macOS 26 HIG）——**强折射 Liquid Glass 严格收敛于顶栏胶囊、紧凑控制组与底部悬浮 Composer 外壳等紧凑功能控件；大面积多行信息浮层采用克制系统标准磨砂（弹出态）或安静实色轻浮卡（宽屏常驻让位态），居中设置浮窗采用实色大圆角卡片，消息流、Diff、代码与侧栏列表等内容层一律保持实色**；③ 视觉克制硬约束——**消除多层半透明卡片套娃，分组间仅用留白或极轻 0.5pt 分隔线，严禁在同一视图重复摆放相同高频动作按钮**。
- **开放并鼓励在原生 SwiftUI 实现期持续细化打磨的范围**：在 `KotoDesign` 及双端视图开发与自举过程中，具体字号与行距比例、Grok 实色表面在深/浅色模式下的精细对比度、macOS 26 / iOS 26 原生系统玻璃折射参数与过渡弹性动画、气泡/折叠工具条/信息浮层内部微观排版、图标选型与键盘快捷键/手势阻尼，均应在真实 macOS 窗口与 iOS 真机上迭代精修，**严禁实现工单机械照搬原型 HTML 的临时 CSS 数值**。

---

## 6. v1.0 MVP / v1.1 紧随迭代 / Out of Scope 切线总表

| 领域维度 | v1.0 MVP（首版个人主力必达切线） | v1.1（紧随增强迭代项） | Out of Scope（超出 v1 边界，不排期） |
|---|---|---|---|
| **目标端与分发** | Linux **Hub**（单容器 Compose + Caddy 2）、macOS/Linux **Machine**（`~/.koto/` 独立 CLI 用户态服务）、macOS 26 **Client**（Developer ID 签名公证归档包，内嵌私有 Node 26 + `koto-machine` 并通过 `SMAppService.agent` 托管本机后台常驻服务，支持纯远程 **Client** 模式与外部 CLI 温和共存）、iOS 26 **Client**（TestFlight/真机签名 + 可选 `.p8` APNs 闭环） | macOS **Client** Sparkle appcast 更新发布管线（用户显式确认 + 60s 优雅排空同步更新内嵌 **Machine**） | Windows / Android 客户端；独立公网 Web 客户端；Mac App Store 沙盒上架 |
| **Harness 适配矩阵** | **三大核心全覆盖**：① `AntigravityHarnessAdapter`（**M1 首发一等适配一号主力 Antigravity `agy acp`**）；② `Codex` 原生（`codex app-server`）；③ `Claude Code` 原生（Agent SDK）；支持同机/跨机跨 **Harness** **Handoff** | Cursor ACP（`cursor-agent acp`）、OpenCode（`opencode acp`）及自定义第三方 ACP CLI 的专项兼容矩阵、终端登录引导与边缘适配；Pi / OpenCode HTTP 等深度原生适配器按需评估 | 自研底层编码 Agent 循环；单条 **Coding Session** 内逐轮热切 **Harness**；本机外部终端 CLI 历史会话自动扫描导入或只读镜像 |
| **ADE 工作台与桌面端能力** | **Project** 登记（`repoIdentity` 软聚合）；受管 Git Worktree 与 `worktreeSetupCommand`；Draft-First 居中极简新建画布与 `ContextStrip`；流式对话（轻单行思考/工具流、智能滚动跟随）、双轴策略、动态探测三轨 **Harness** 目录与模型/Thinking 档位切换、**Runtime Request** 先到先得审批、`steer`/排队降级、附件上传（含 `>32 KiB` 文本转附件）；会话 **Settled**（可逆已完成 + 5s Undo）/重命名/永久删除流转；`@pierre/diffs` Split/Unified + 行级引用追问 + 文件级 Stage/Unstage/Discard；本机回环 `SwiftTerm` PTY 终端；精简 4 组自适应项目信息浮层（外部编辑器 Split Row、分支/Worktree、按需 Commit & Push、改动统计、上下文与本机 CPU/内存/磁盘单行监控）；Grok Bot 风格居中浮窗设置（Harness 探测/开关/默认模型、通用、Project）与 2 步初始化引导 | 左侧栏底端扩展读取栏（`PR 列表`、`Issue 列表`、`用量跟踪`）、项目快捷脚本 UI 与左侧栏分组/展示字段自定义；只读文件树与未改动代码预览面板；跨 **Hub** 远端交互式 PTY 终端（`allowRemoteTerminal: true`）；轮次级文件检查点回滚（`rewindCheckpoint`） | 完整代码编辑器（不替代 VS Code / Cursor）；多 Agent 编排画布 / Swarm 调度器；iOS 端重型工作区写操作与移动端交互式终端 |
| **Mind、Task 看板与跨机上下文** | 受管 Hermes Sidecar（**Mind Session**、`unknown` 回合恢复、单一主 **Task** 看板及 `koto://kanban/<taskId>` 转入追问）；**Hub** SQLite + FTS5 实时增量索引；`koto-context` `pre_llm_call` 态势快照；**Hub** MCP 分层只读深读原语；`@koto://` 引用与会话 Pin 聚焦；Hermes 原生长期记忆 | 看板筛选与快捷流转细节体验打磨 | 外部 KiokuNet 长期记忆插件集成（v1 仅保留单向提炼边界与 `koto://` URI）；**Stream** 主动订阅信息流与 `koto-channel` 插件；对外暴露 Telegram 等外部 IM 通道或 Hermes 原生端口；多 Profile Agent 团队 |
| **跨机安全授权与运维灾备** | **完整四档授权策略（含 `auto-dispatch` 及 4 条护栏）**；本机 `localCeiling` 硬上限校验；4 项写原语与 15m TTL **Dispatch Proposal**（批前微调 + 一步定档）；双侧 append-only 审计；两级 **Panic Stop**（含断网 `koto-machine panic`）；分级一次性配对码 `enroll`；`60s` 优雅排空；SQLite 迁移前自动 `.bak` 快照；**`koto-hub backup / restore`（含强制轮换 `epochId`）**；零指纹 `/healthz` 与双端基础 **`doctor` 自检** | CLI 自动化 `koto-machine rollback` 一键回退命令；全量掩码脱敏 `bug-report` 诊断压缩包导出器；可插拔 SSH 隧道 / Noise NK 安全装饰器扩展实现 | 公网静态管理员口令；经 **Hub** 远程触发 **Machine** 自升级；多用户注册、团队权限体系与商业化计费 |

---

## 7. 纵向切片（Vertical Slices）里程碑路线图与拆单指引

### 7.1 `/to-tickets` 分阶段消费约定
Koto v1.0 横跨协议生成、双守护进程、Hermes Sidecar 与双端原生 SwiftUI，完整体量约对应 **30–40 张纵向切片工单**。为避免一次性倾倒全量工单造成上下文稀释与前置假设漂移，**后续执行 `/to-tickets` 时推荐按以下 M0 → M2 → M2.5 → M3 → M4 六个里程碑分批拆解与推进**（每一批工单均需切穿「协议 schema → 守护进程逻辑 → 客户端归约/UI → 自动化测试」形成独立可演示闭环）。

---

### M0 — 单仓底座、协议代码生成管线与 Hermes 契约预检（Foundation & PoC Gate）
- **里程碑目标**：建好全栈单仓骨架与三路 CI 零漂移门禁，跑通「Zod v4 → JSON Schema → Swift 6 `KotoProtocol`」与 `StreamMux` 四通道传输底座，并用最小 PoC 排清 Hermes `v1.0.0` 本地套接字与看板事件流鉴权细节。
- **核心切片范围**：
  1. 单仓初始化（Node 26 + pnpm 12 workspace、`apps/{hub,machine}`、`packages/{protocol,transport,diff-web}`、`apple/` SwiftPM 多模块空壳与双端 App target、`hermes/hermes-version.lock`）及三路 CI 校验流水线；
  2. `@koto/protocol` 核心帧信封（7 类帧、`KotoError`、`koto://` URI 解析、`protocolVersion` + `capabilities[]`）与确定性 Swift 6 `Codable/Sendable`（含 `.unknown` 开放枚举）代码生成器；
  3. `@koto/transport` `StreamMux`（4 类逻辑通道 + Binary PTY 帧头 + Ping/Pong 保活 + 三级背压水位控制）与 `LocalLoopbackAdapter` / `WssOutboundAdapter` 传输层契约测试；
  4. Hermes `v1.0.0` 受管 Sidecar 最小契约预检（验证 `hermes gateway ensure --json`、`gateway.sock` 同 UID `native-http` 票据对 `hermes-gateway-v1` WS 及 `/api/plugins/kanban/events` WS 的握手行为，固化契约向量）。
- **验证接缝（Verification Seams）**：
  - 协议双端往返黄金向量测试（TS Zod parse ↔ JSON fixture ↔ Swift `JSONDecoder`/`JSONEncoder` 无损往返，未知枚举值安全落入 `.unknown`）；
  - `StreamMux` 内存双工流集成测试（验证高频 `ephemeral` 与 `pty` 二进制流不阻塞 `control` RPC，且 `slow_consumer` 超阈值准确断连）；
  - CI `git diff --exit-code` 零漂移门禁绿灯及 Hermes 预检脚本通过。

---

### M1 — 本机回环单机 ADE 最小贯通切片（最早主力自举节点 / Local Self-Hosting Tracer Bullet）
- **里程碑目标**：**不依赖公网 VPS**，在 macOS 本机跑通 `koto-machine` ↔ `KotoMac` 回环直连与一号主力 **Antigravity（`agy acp`）** 完整对话与审批闭环，达成「首日即可用 Koto + Antigravity 自举开发后续里程碑」。
- **核心切片范围**：
  1. `koto-machine` 用户态内核（`~/.koto/userdata/` `0700` 目录初始化、`daemon-owner.sqlite` `BEGIN EXCLUSIVE` 单实例锁、`shell-env-cache.json` 秒启与登录 Shell 代理/CA/PATH 抓取、`userdata/daemon.json` 回环发现发布、`epochId` + `machineSeq`/`sessionSeq` SQLite 事件表）；
  2. **Project** 本机登记管理与 `AntigravityHarnessAdapter` 首发落地（一等适配 `agy acp`：会话创建/恢复、流式文本/思考/工具调用归一化、50ms/2KiB 节流、20m 空闲卸载与崩溃恢复边界、正交 `RuntimeMode × InteractionMode` 与 **Runtime Request** 挂起/响应）；
  3. `KotoCore` 本机 `ConnectionRouter`（读取 `userdata/daemon.json` 建立回环 WS、快照 + `seq` 归约 Store、`clientActionId` pending 气泡升格、GRDB 只读缓存）与 `KotoDesign` 基础 Grok 实色 token + 功能层 Liquid Glass 原子控件；
  4. `KotoMac` 单机 ADE 最小可用工作台（左侧栏状态分组列表、**Project** 登记与新建会话、流式 Markdown 消息流与工具折叠条、内联 **Runtime Request** 审批卡、运行中中断与排队输入）。
- **验证接缝（Verification Seams）**：
  - 驱动 Fake ACP 子进程与真实本机 `agy acp` 的端到端回环集成测试（建会话 → 流式回合 → 触发 `session/request_permission` → 客户端批准 → 回合落盘 → 模拟断线重连按 `machineSeq`/`sessionSeq` 补帧零丢事件）；
  - 单实例锁抢占与 `SIGTERM` 60s 优雅排空集成测试；
  - 本机真窗口自举验收：使用 `KotoMac` 驱动 Antigravity 完成一次对 Koto 自身代码库的真实修改提交。

---

### M2 — 完整本地 ADE 工作台、双原生 Harness 与同机 Handoff（Full Local ADE Workbench）
- **里程碑目标**：补齐 `Codex` 与 `Claude Code` 两条原生适配器轨道、受管 Git Worktree、`@pierre/diffs` 审阅岛、本机 PTY 终端、附件链路、同机跨 **Harness** **Handoff** 以及上移至 v1.0 的**悬浮项目信息浮层完整动作与监控**，使本机桌面 ADE 体验全面成形。
- **核心切片范围**：
  1. `CodexHarnessAdapter`（`codex app-server`，含原生 `steerTurn`、Diff/Plan 流与审批）与 `ClaudeHarnessAdapter`（`@anthropic-ai/claude-agent-sdk`），统一对齐 `HarnessAdapter` 能力声明矩阵；
  2. 受管 Git Worktree 编排（`~/.koto/worktrees/<project-id>/<slug>` 创建、分支检出、`worktreeSetupCommand` 执行与 dirty 检查显式回收）及同机跨 **Harness** 结构化 **Handoff**（带 `handoffFromSessionId` 血缘跳转）；
  3. `@koto/diff-web` + `KotoDiffWeb` 审阅岛（按 `diffHash` 按需拉取补丁、Split/Unified 切换、选区行级引用追问注入输入框、文件级 Stage/Unstage/Discard）与 macOS `SwiftTerm` 本机回环 `pty:<ptyId>` 交互式终端抽屉；
  4. 同域 HTTP Blob 附件上传/拉取（截图粘贴、`> 32 KiB` 大文本自动转附件、7 天本地 TTL 清理）；
  5. macOS 右侧悬浮 Liquid Glass **项目与会话信息浮层**完整落地（外部编辑器一键打开、项目自定义快捷脚本、GUI 一键「提交并推送 Commit & Push」、按 **Harness** 能力优雅展示的会话 Todo 与上下文/配额进度指示，以及可开关的本机 CPU/内存/磁盘 2–3s `ephemeral` 性能监控流）。
- **验证接缝（Verification Seams）**：
  - `HarnessAdapter` 跨适配器契约一致性测试套件（同一组标准场景跑过 Fake ACP / Fake Codex app-server / Fake Claude SDK，验证状态转换、`Runtime Request` CAS 与 `steer` 排队降级行为一致）；
  - 受管 Worktree 生命周期与 Git 文件级 Stage/Unstage/Discard / Commit & Push 在临时真实 Git 仓库上的集成测试；
  - 同机从 Antigravity 会话一键 **Handoff** 至 Codex / Claude Code 会话的端到端血缘与上下文注入测试。

---

### M2.5 — 本地 ADE 基础体验精修、会话生命周期、动态模型配置与设置引导（Local ADE Polish, Lifecycle & Settings）
- **里程碑目标**：在进入跨机 **Hub** 与 **Mind**（M3）之前，以 T3 Code 交互体验、Apple macOS 26 HIG 材质纪律与 Grok Bot 设置浮窗美学为基准，全面补齐本地 ADE 的基础短板——打通会话 **Settled** / 重命名 / 永久删除闭环，重构 Draft-First 会话创建与动态 Model/Thinking 能力，落位设置浮窗与初始化引导，并彻底精修信息浮层、Composer 与对话流视觉细节及现网 Bug。
- **核心切片范围**：
  1. **会话生命周期闭环（Settled / Delete / Rename / 自动标题）**：
     - `@koto/protocol` 增量新增 `CodingSessionStatus` 枚举值 `"settled"`（保留 `"archived"` 向前兼容映射），新增幂等 RPC `session.settle`、`session.reopen`、`session.delete`、`session.rename` 及 `session.deleted` 事件，同步生成 Swift 6 `KotoProtocol`；
     - `koto-machine` 实现 Settle（运行中或含待审批 `Runtime Request` 时拒绝；卸载空闲 **Harness** 与关联终端；发新消息自动恢复活跃）、Delete（支持中止运行中会话、硬删 SQLite 关联记录并广播 `session.deleted`；独占受管 Worktree 支持可选勾选回收并复用 dirty 保护）与本地确定性首句自动标题（`≤ 40` 字符）；
     - `KotoMac` 左侧栏行内 hover 快捷「设为完成 / 重新打开」+ 5 秒 Undo Toast + 右键上下文菜单（设为完成/重开、重命名、跨 **Harness** **Handoff**、复制路径/分支、永久删除），顶栏标题支持双击就地重命名；修复搜索支持匹配 `branch` 及 `KotoStore` 切策略丢失 `branch`/`worktree` 字段的 Bug。
  2. **动态 Harness 探测、Model / Thinking 能力矩阵与设置浮窗 / 初始化引导**：
     - `koto-machine` 新增本机 **Harness** 探测与目录缓存（随快照下发 + 支持刷新，返回各轨启用开关、安装/登录就绪态、自定义 CLI 路径、默认模型、可用模型列表及各模型离散 Thinking/Effort 档位）；各适配器补齐模型与思考档位接口（`AcpHarnessAdapter` 优先 `configOptions` + `session/set_config_option` 兼容 `session/set_model`，`CodexHarnessAdapter` 对接 `model/list` + `thread/start`/`turn/start` `model`/`effort`，`ClaudeHarnessAdapter` 对接 `supportedModels()` + `model`/`thinking`/`effort` + `setModel()`/`applyFlagSettings({ effortLevel })`）；扩展 `session.strategy.update` 支持已有会话内同 **Harness** 切换模型与 Thinking 档位（遵守 ADR-0004 `1 Coding Session ↔ 1 Harness`）；
     - `KotoMac` 新增 **Grok Bot 风格居中大圆角浮窗设置**（侧栏齿轮 + `⌘,`，半透明遮罩 + 左侧分栏导航 + 右侧细边分组白卡，含「Harness 与模型 / 通用（默认编辑器、只读安全上限与打开 `config.json`、重进引导）/ Project」3 栏）；首次启动或无就绪 **Harness** 时展示 **2 步极简初始化引导**（自动探测并启用 **Harness**，缺失项提供一键复制命令或打开终端 + 可选登记首个 **Project**，支持跳过）。
  3. **Draft-First 居中极简新建画布与受管 Worktree 零阻塞创建**：
     - 废弃顶部大表单 `KotoNewSessionSurfaceView`，重构为垂直居中极简 Hero（`在 [Project 选择器 ▾] 中开始`，0 Project 时内联「登记本地目录」CTA，下拉底端常驻「+ 登记新 Project…」）+ Composer 本体 + 下方单行 `ContextStrip`（`[主工作区 / 新建 Worktree / 复用 Worktree ▾]` + `[分支 ▾]` Popover）；
     - 切换 **Project** 保留草稿文本与待传附件；新建 Worktree 分支名可留空由 **Machine** 自动生成安全分支名（如 `koto/<slug>`），且 **Harness** 启动失败时自动回滚刚创建的 Worktree；修复 `KotoComposerGateState` 校验与 Draft 提交平滑过渡。
  4. **精简自适应项目信息浮层（对齐 T3 Code 截图 & macOS 26 HIG）**：
     - 重构 `KotoProjectInfoPopoverView` 为 `~280–288pt` 窄栏、去除三层嵌套灰卡片，改为单层容器内 32pt 透明底平铺行与单行细横条，精简聚焦 4 组（环境 + Finder + 编辑器 Split Row + Handoff / 分支 Worktree + 按需 Commit & Push + 改动统计直跳 Diff / 能力驱动上下文进度条 / 本机 CPU·内存·磁盘单行性能条；UI 移出项目脚本、智能体列表与用量，后端 `quickScripts` 保持兼容不拆）；
     - 按 macOS 26 HIG 收敛材质：宽屏自动右侧让位不遮正文（安静实色轻浮卡 + 0.5pt 细边），窄屏或 Diff 栏打开时退化为点外及 `Esc` 自动关闭的系统克制磨砂（`.regularMaterial`）Popover；同步修复 Toast 与右上角 3 键重叠、小窗高度越界压盖 Composer、`ScrollView` 空尾巴及 `NSWorkspace` 同步重绘扫描 Bug。
  5. **ADE Composer 两层卡片与对话流（Timeline）视觉交互精修**：
     - Composer 重构为上下两层 Liquid Glass 编辑器卡片（上：多行编辑区 + 附件条；下：无灰底轻底栏含 `+`、合并的 `[Harness/模型 · Thinking ▾]` 选择器与双轴策略控制、右侧停止/发送圆形按钮；浅色模式补 0.5pt 极细描边防发虚），卡片正下方常驻 `ContextStrip`；统一 `Enter` 发送 / `Shift+Enter` 换行（带 IME 防误发，兼容 `⌘+Enter`）并增加底部渐变淡出遮罩；
     - 对话流中 `KotoThinkingDisclosure` / `KotoToolCallGroupDisclosure` / `KotoToolCallDisclosure` 重构为透明底 `24–28pt` 轻单行（展开详情 `maxHeight: 260pt` 内部滚动 + 复制按钮，移除折叠态同步 JSON 格式化）；修复流式滚动强制回底劫持，改为贴底自动跟随 + 上滚解锁并浮现「回到底部」轻按钮；补齐用户/助手消息 hover 复制、失败消息重试、顶栏胶囊高度圆角统一与 `KotoRuntimeRequestCardView` 窄宽选项自动换行。
- **验证接缝（Verification Seams）**：
  - 协议与 Daemon 集成测试：验证 `session.settle` / `session.reopen`（含运行中/待审批保护、发新消息自动恢复活跃）、`session.delete`（含 SQLite 级联硬删、`session.deleted` 广播与可选 Worktree 回收）、`session.rename` 及新建 Worktree 启动失败自动回滚；
  - 三轨适配器模型/Thinking 契约测试：验证 Fake ACP（含切模型联动刷新 `thought_level`）、Fake Codex app-server（`model/list` + `turn/start` `model`/`effort`）与 Fake Claude SDK（`supportedModels()` + `setModel()`/`applyFlagSettings`）的目录探测、缓存降级与会话内切换；
  - `KotoCore` / `KotoDesign` 单元测试与真窗口 UI 验收：验证切策略保留 `branch`/`worktree`、切 **Project** 保留草稿、窄/宽窗信息浮层切换与点外/`Esc` 关闭无重叠、流式输出时上滚不被拽回底部、以及 Grok Bot 风格设置浮窗与初始化引导完整走通。

---

### M3 — 自建 Hub、内嵌 Mind 与跨机只读上下文汇聚（Self-Hosted Hub, Mind & Cross-Machine Context）
- **里程碑目标**：点亮自建单容器 **Hub** 与内嵌 Hermes **Mind**，接入多台 macOS / Linux **Machine** 出站 WSS 长连接，打通全局 FTS5 上下文检索、**Task** 看板、`@koto://` 引用、双路互斥分流及跨机 **Handoff**。
- **核心切片范围**：
  1. `koto-hub` 单容器服务与 Compose 交付物（`/opt/koto` + `/run/koto` tmpfs + `/data` 三层结构、内置 Caddy 2 与旁路 Nginx 配置模板、零指纹 `/healthz`、VPS CLI 与端内分级一次性配对 `enroll`、源 IP 限流与 `KOTO_TRUSTED_PROXIES`）；
  2. **Machine** ↔ **Hub** `WssOutboundAdapter` 接入、三态在线感知、断网重连低优先级批量幂等回填（`≤ 100 条 / ≤ 1 MiB`）、附件异步同步至 **Hub**（30 天 + 2 GiB LRU）与 `koto-hub backup / restore`（含恢复强制轮换 `epochId`）及双端基础 `doctor` CLI；
  3. **Hub** SQLite + FTS5 跨机索引（`repoIdentity` 软聚合、转录与紧凑 Diff 摘要索引）、受管 Hermes Sidecar 桥接（**Mind Session** 对话、`prompt.resolve_unknown`、单一主 **Task** 看板投影与 `koto://kanban/<taskId>` 转入对话）、`koto-context` `pre_llm_call` 态势快照插件与 **Hub** MCP 分层只读工具集（离线查 **Hub** / 在线代理读目标 **Machine** 文件片段与 `git status`）；
  4. `KotoCore` 双路 `ConnectionRouter`（本机回环 + **Hub** WSS `excludeMachineIds: [localMachineId]` 互斥归约）与 `KotoMac` **Mind** 对话页、右侧 **Mind** 抽屉（含 **Task** 看板分页与全屏三栏展开、已连接 **Machine** 状态卡）、`@koto://` 跨机引用芯片与跨 **Machine** **Handoff**（含原机未提交/未推送状态显式提示）。
- **验证接缝（Verification Seams）**：
  - 双 **Machine** + **Hub** + `KotoMac` 拓扑集成测试（验证本机事件仅经回环消费无双路重复、远端 **Machine** 断线期间历史转录 FTS5 可查而在线源码 RPC 立即返回 `machine_disconnected`、重连后缺口事件幂等补齐）；
  - `koto-hub backup` → 写入新事件 → `koto-hub restore` 全链路演练测试（验证 `epochId` 轮换触发客户端 `resync_required` 快照重置与在线 **Machine** 自动补齐差额事件）；
  - 容器内真实 Hermes Sidecar 集成测试（验证 **Mind** 通过 `pre_llm_call` 与 **Hub** MCP 准确回答跨机 **Coding Session** 进展，且所有外部端口/IM 通道均处于封锁态）。

---

### M4 — Mind 跨机授权派发、安全熔断与 iOS Liquid Glass 随身闭环（Cross-Machine Dispatch & iOS Client）
- **里程碑目标**：完成 **Mind** 四档跨机写授权（含 `auto-dispatch` 护栏）、异步 **Dispatch Proposal** 审批、双侧审计与两级 **Panic Stop**，并在共享 `KotoCore` / `KotoDesign` 之上交付原生 iOS 26 **Client** 与 APNs 锁屏/唤醒快速审阅闭环，正式达成 Koto v1.0 MVP。
- **核心切片范围**：
  1. **Mind** 跨机四档策略与本机 `localCeiling` 硬上限双侧校验器（4 项写原语 MCP 工具、`approve-required` 15m TTL **Dispatch Proposal** 状态机与原子 CAS、`auto-dispatch` 4 条强制护栏、**Hub** + **Machine** 双侧 append-only 审计日志、`Mind 派发` 来源徽章与双向溯源跳转）；
  2. 两级紧急熔断（单会话级中断 + 全局/单机 **Panic Stop** 一键降级锁死 `read-only`、批量作废待批提案、广播中断全部 `origin: mind` 活跃会话，以及本机断网 CLI `koto-machine panic`）；
  3. `KotoIOS` 原生 Liquid Glass 客户端（悬浮三标签 `Mind` / `Task` / `会话` + 右侧常驻独立圆形审批球、**Task** 快捷完成与一键带 `koto://kanban/<taskId>` 转入 **Mind**、跨机 **Coding Session** 极简对话页 + 按文件展开只读 Unified Diff + 底部「会话设置」Sheet、后台 10s 排空主动断连与回前台 `NWPathMonitor` 秒重连）；
  4. 自建 **Hub** `.p8` 直连 APNs 推送与快速审批链路（仅推阻塞人类决策的 **Dispatch Proposal** 与 **Runtime Request**，`apns-collapse-id` 他端批复/过期联动撤回，锁屏 `POST /api/v1/approvals/quick-decline` 1-RTT 快拒，解锁「打开审阅」1-RTT 直拉目标审批快照秒开 Sheet + 后台异步追平游标）；
  5. v1.0 双端原生视觉与微交互收尾精修、`KotoMac` 内嵌 `koto-machine`（Node 26 payload + `SMAppService.agent` 托管、端内一键 `enroll`、外部 CLI 温和复用与一键接管）及 Developer ID 公证归档 / TestFlight 交付验收。
- **验证接缝（Verification Seams）**：
  - 安全红线对抗测试（模拟被攻破的 **Hub** 向 `localCeiling = read-only` 或 `approve-required` 的 **Machine** 强推免批写指令、越过 `mindMaxRuntimeMode` 提权、尝试跨机代批 **Runtime Request** 或调未开启 `allowRemoteTerminal` 的远端 PTY，验证 **Machine** 本机 100% 拒止并写审计日志）；
  - `auto-dispatch` 四护栏边界测试（非受管 Worktree 降级审批、禁止自动中断人工会话、单回合第 4 次派发限流拦截、完工回执不触发 **Mind** 递归自动派发、目标离线即拒）与 **Panic Stop** 秒级截断测试；
  - 多端并发审批竞态测试（macOS 与 iOS 同时点击同一 **Dispatch Proposal** / **Runtime Request**，验证 CAS First-Response-Wins、晚到端 `already_resolved` 静默收起及 APNs collapse 撤回）与 iOS 唤醒双阶段补帧延迟验证。
