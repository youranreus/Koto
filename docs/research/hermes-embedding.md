# 调研报告：Hermes Agent 作为 Koto Hub 内嵌 Mind 内核的集成边界

- **关联 Ticket**：[#3 调研 Hermes Agent 作为内嵌 Mind 内核的集成边界](https://github.com/youranreus/Koto/issues/3)
- **调研基准版本**：[`NousResearch/hermes-agent`](https://github.com/NousResearch/hermes-agent)
  - 最新稳定发布：[`v1.0.0`（Hermes Agent v1.0.0 — The Olympus Release，2026-12-08）](https://github.com/NousResearch/hermes-agent/releases/tag/v1.0.0)
  - 源码核验提交：[`1c99559a57011d49b1e0558066de4b378f4ab93a`](https://github.com/NousResearch/hermes-agent/commit/1c99559a57011d49b1e0558066de4b378f4ab93a)（2026-12-09 `main`）
  - 官方文档站点：[`https://hermes-agent.nousresearch.com/docs/`](https://hermes-agent.nousresearch.com/docs/)（源码同步位于 `apps/docs/content/en/`）
- **术语对齐**：本文严格使用 Koto 领域词汇（**Mind**、**Hub**、**Machine**、**Harness**、**Project**、**Session**、**Coding Session**、**Mind Session**、**Stream**）；引用 Hermes 自身内部概念时均以代码字体或「Hermes 原生…」标明，避免混淆。

---

## 执行摘要（TL;DR）

**核心结论（架构判断）**：**可行，但应采用「独立受管 Sidecar Daemon + 零 Fork 扩展层」形态集成，而非直接作为 Python 依赖包同进程引入或裸 `git submodule` 混编。**

具体边界如下：
1. **运行时隔离是硬前提（已证实事实）**：Hermes `v1.0.0` 的 `pyproject.toml` 将所有核心依赖硬锁定在 **`Python 3.14`** 且全部精确钉死版本（`==X.Y.Z`），并通过自建包管理器 `pm/` + `uv.lock` 管理独立环境代际；官方明确声明**不发布用于 `requirements.txt` 安装的 wheel/sdist**。因此 Hermes 必须运行在自身独立的受管 Python 环境中，由 Koto **Hub** 通过独立 `HERMES_HOME` 与受管子进程方式拉起并监管。
2. **双通道互补接入最优（架构推断）**：
   - **交互式 Mind Session**：走 Hermes 共享网关的 **WebSocket 协议（`hermes-gateway-v1`，`/api/ws`）**，通过同用户本地控制套接字（`gateway.sock`）签发 30s 一次性票据接入，完整获得 token 流式、多端共享视图、审批/澄清双向 RPC、打断/转向（`steer`/`redirect`）与断线 `inflight` 重建能力（官方提供 TypeScript 客户端 `@hermes/shared/gateway-client` 与 OpenRPC 契约）。
   - **主动信息流（Stream）与离线投递**：实现零核心修改的 **自定义 Platform Adapter 插件**（`$HERMES_HOME/plugins/koto-channel/`，`ctx.register_platform()`），将 Koto 原生客户端注册为一等通道，与 Telegram 并行或彻底替代之，自动承接 Cron、Kanban Notifier、Webhook 推送及原生静默抑制（`[SILENT]`/`NO_REPLY`）。
3. **跨机工具与 KiokuNet 均有官方一等扩展缝隙（已证实事实）**：
   - **跨 Machine 的 Project / Coding Session / Harness 编排能力**：通过 Koto **Hub** 暴露 **MCP Server**（HTTP/stdio，支持 `tools/list_changed` 与 `reload.mcp`）提供给 **Mind**，必要时辅以轻量 Python Plugin 提供 `plugin.koto.*` 自定义 RPC 与生命周期 Hook。
   - **KiokuNet 长期记忆**：通过 Hermes 原生 **`MemoryProvider` 插件**接入（`memory.provider: kiokunet`），支持每轮 `prefetch()` 注入（不破坏 Prompt Cache）、`sync_turn()` 异步落盘、**Pre-Compress Checkpoint API v2（压缩前 fail-closed 强制归档）**，且支持 **Sidecar Wrapper 契约**避免污染 Hermes Python 环境。
4. **原生任务/调度状态读取边界（已证实事实）**：
   - **重要版本变更**：Hermes 的 `/heartbeat` 已退役并合并入 `/loop`（`/loop <interval> <prompt> --later --forever`），状态存于 `state.db` 的 `state_meta` 表。
   - **Kanban 与 Cron**：Kanban 使用每 Board 独立 WAL SQLite（`kanban.db`），并通过 Gateway 懒加载的 FastAPI 路由 `/api/plugins/kanban/*` 及 **`/api/plugins/kanban/events` WebSocket（0.3s 增量轮询推送）** 提供官方读写与监听接口；Cron 存 `cron/jobs.json` + SQLite 队列/账本，可通过 API Server `/api/jobs/*` 或 Gateway WS `cron.*` 管理。外部应通过官方 API/WS 读写，**禁止直接写入 Hermes SQLite 文件**。

---

## 1. 进程与 Gateway 生命周期、程序化协议与流式响应机制

### 1.1 统一守护进程模型（已证实事实）

在 Hermes `v1.0.0` 中，所有交互面（Ink TUI、Desktop、Web Dashboard、外部 IM 通道、Cron、Kanban Dispatcher）已收口到**单一长期运行的 Gateway 进程**（`hermes gateway run`，入口 [`gateway/run.py`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/gateway/run.py)）：

- **Session Authority（会话权威）**：网关维护每个 Profile 的 `SessionAuthority`（绑定对应 `HERMES_HOME/state.db`），负责持久化 FIFO 准入队列、并发写租约、崩溃恢复与多客户端事件广播（[`apps/docs/content/en/developer-guide/gateway-internals.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/gateway-internals.md)）。
- **Local Control Socket（本地控制套接字）**：每个网关在 `$HERMES_HOME/gateway.sock`（POSIX `0600`，或经 `gateway.sock.path` 指向私有临时目录；Windows 为带 SID DACL 的 Named Pipe）监听。通过内核同用户校验（Linux `SO_PEERCRED` / macOS `getpeereid`），公开三个稳定动词：`identify`、`resolve-profile`、`session-ticket`（[`gateway-internals.md` § Local control socket](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/gateway-internals.md#L515-L621)，契约测试向量固化于 [`apps/shared/src/node/control-socket.vectors.json`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/shared/src/node/control-socket.vectors.json)）。
- **Runtime HTTP/WS Listener（运行时本地 HTTP/WS 监听）**：[`gateway/run_api.py`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/gateway/run_api.py) 在启动时立即绑定私有随机 loopback 端口（或配置的 `webapp.host`/`port`），直接服务票据鉴权的 `/api/ws`；同时通过 `GatewayDashboardMount` 在收到首个 HTTP 请求时**懒加载挂载**完整的 Dashboard FastAPI 应用（`hermes_cli/web_server.py`，含插件 API 如 `/api/plugins/kanban/*`）。
- **内置后台常驻协程/线程**：
  - Cron 触发器线程（默认每 60s 扫描 `jobs.json`，支持可插拔 `cron.provider`）；
  - Loop / 遗留 Heartbeat 空闲唤醒监视器（每 5s 扫描活跃 `/loop`）；
  - Kanban Dispatcher（每 60s 扫描并派发 worker）与 Kanban Notifier（每 5s 轮询终态订阅并推送通知，[`gateway/kanban_watchers.py`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/gateway/kanban_watchers.py)）。
- **生命周期管理与崩溃恢复 CLI（机器可读 JSON）**：
  - `hermes gateway ensure --json --timeout 60`：发现或拉起已就绪网关，返回精确退出码（`0` 就绪、`2` 参数非法、`3` 协议不兼容、`4` 鉴权/Profile 不匹配、`5` 超时、`6` 排空或升级中、`7` 冲突/失败），不自动安装或篡改系统服务（[`gateway-internals.md` § `hermes gateway ensure`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/gateway-internals.md#L435-L514)）。
  - `hermes gateway attach --json [--start|--recover]`：一次性完成发现/拉起并签发一次性 WebSocket 连接票据与 `ws_url`（[`gateway-internals.md` § `hermes gateway attach`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/gateway-internals.md#L623-L634)）。
  - **优雅排空与 `unknown` 恢复**：`SIGTERM` 或 `restart` 触发 drain（拒绝新回合、等待在途回合结束）；若网关在已启动回合中途崩溃，重启后该回合标记为 `unknown` 并暂停该会话的 FIFO 队列，避免重放产生重复副作用，需调用 `prompt.resolve_unknown`（WS）或 `POST /v1/runs/{id}/resolve-unknown`（HTTP）显式确认后释放后续队列（[`gateway-internals.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/gateway-internals.md#L83-L101)）。

### 1.2 四种程序化集成协议横向对比（已证实事实）

来源：[`apps/docs/content/en/developer-guide/programmatic-integration.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/programmatic-integration.md)、[`apps/docs/content/en/user-guide/features/api-server.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/api-server.md)、[`apps/docs/content/en/guides/python-library.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/guides/python-library.md) 与 [`tui_gateway/AGENTS.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/tui_gateway/AGENTS.md)。

| 维度 | Shared Gateway WebSocket (`hermes-gateway-v1`) | HTTP API Server (`gateway/platforms/api_server.py`) | ACP (`hermes acp`) | Python 库直调 (`run_agent.AIAgent`) |
|---|---|---|---|---|
| **传输与端点** | JSON-RPC 2.0 over WebSocket `/api/ws`（亦支持 `tui_gateway/entry.py` stdio） | HTTP + SSE，默认 `127.0.0.1:8642`（作为网关平台运行，多 Profile 走 `/p/<profile>/...`） | JSON-RPC over stdio（Agent Client Protocol） | 同进程 Python import |
| **鉴权模型** | Local Control Socket 签发 256-bit 一次性票据（30s 过期），通过 WS Subprotocol `[ws_protocol, prefix+ticket]` 携带，要求 loopback 且无 `Origin` | Bearer Token (`API_SERVER_KEY`) | 子进程 stdio 信任边界 | 无（同进程） |
| **流式响应机制** | 推送 `message.delta`、`message.complete`、`tool.start`/`generating`/`complete`、`session.info`、`request.cancel` 等；支持**多观察者同时订阅同一活会话** | SSE：Chat Completions (`chat.completion.chunk` + `hermes.tool.progress`)、Responses API、`/v1/runs/{id}/events`、`/api/sessions/{id}/chat/stream`；10s `: keepalive` | ACP `agent_message_chunk` / `ToolCall` / `Diff` 块 | 同步返回（需自接回调） |
| **交互式控制与审批** | **最完整**：双向 server→client JSON-RPC 请求（`approval`、`clarify`、`sudo`、`secret`、`vault.*`、`connection`）；支持 `session.steer`、`session.redirect`、`session.interrupt`（含 `hold_queue`）、`prompt.submit` 历史回卷（`truncate_before_row_id`） | `/v1/runs/{id}/approval`、`/clarify`、`/steer`、`/stop`、`/resolve-unknown`；支持 `Idempotency-Key` 幂等重放 | ACP 权限请求、cancel、fork | 无内建异步审批路由 |
| **跨界面会话共享** | **支持**：可直接 `session.resume` / `session.list` / `session.transcript` 浏览与附着网关会话；重连时回放 `inflight` 与 `open_requests` | **严格隔离**：`session_id` / `X-Hermes-Session-Id` 仅能操作 API Server 自建会话，访问 TUI/Desktop/IM 会话返回 **`409 permission_denied`** | 经共享网关接入受控会话 | 绕过 Gateway SessionAuthority |
| **扩展方法/事件** | 支持插件注册 `plugin.<id>.<name>` RPC 与 `plugin.<id>.<event>` 会话事件（能力标记 `plugin-rpc-v1`） | 固定 REST 路由（`/v1/skills`、`/v1/toolsets`、`/api/jobs/*`、`/api/sessions/*`、`/api/model/options`、`/health/detailed`） | 受限于 ACP 规范 | 直接调用 Python |
| **官方 SDK / 契约** | TypeScript 客户端 `@hermes/shared/gateway-client` + 自动生成 `gateway-contract.generated.ts` & `gateway-contract.openrpc.json` | OpenAI SDK 兼容 + `/v1/capabilities` 能力探测 | 通用 ACP 客户端 | 无官方 PyPI wheel |
| **对 Koto Hub 适用性** | **首选主控制面**（驱动 **Mind Session** 实时交互与多端同步） | 适合无状态调用、健康检查（`/health/detailed`）、外部 OpenAI 兼容或简单 Jobs REST | 不适合做 Hub 内部核心总线（面向 IDE） | **不推荐**（缺乏网关权威、锁冲突、3.14 依赖冲突） |

### 1.3 `hermes-gateway-v1` 集成必知细节与陷阱（已证实事实）

1. **必须显式声明 `server_requests` 能力**：连接收到 `gateway.ready` 后，Koto Hub 客户端**必须**立即调用 `client.capabilities({"server_requests": true})`。文档明确标注为破环性要求：未声明该能力的 WebSocket 客户端会被视为旧版客户端，网关将**立即拒绝**所有 `approval`/`clarify`/`sudo`/`secret` 请求而不等待用户响应（[`programmatic-integration.md` L154](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/programmatic-integration.md#L154)）。
2. **仅依赖 120 个 Canonical 方法，避免依赖 162 个 Legacy Handler**：`/api/ws` 路由表将方法分为四类——Gateway 规范服务（120 个）与 `plugin.*` 命名空间为稳定面；另 162 个由旧 `tui_gateway/server.py` 兜底的方法在 `tests/hermes_cli/serve_handler_ledger.json` 中处于 `decision: undecided` 状态，官方建议将 `-32601` 视为不可用；且 16 个单机方法（如 `session.activate`、`session.close`、`session.branch`）在共享网关上**直接拒绝（`-32601`）**，须改用 `session.resume`、`session.detach`、`session.mutate`（[`programmatic-integration.md` L84-L109](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/programmatic-integration.md#L84-L109)）。
3. **私有 Native HTTP 鉴权**：若 Koto Hub（同 OS 用户进程）需要调用挂载在 Gateway Runtime Listener 上的 Dashboard HTTP 接口（如 `/api/plugins/kanban/*`），无需抓取网页 token——可直接经 `gateway.sock` 申请 `purpose: "native-http"` 的 30s 一次性票据，通过请求头 `X-Hermes-Gateway-Ticket` 调用（必须来自 loopback 且无 `Origin` 头，[`gateway-internals.md` L282-L306](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/gateway-internals.md#L282-L306)）。注：文档同时标注 `purpose != "interactive"` 属于 Hermes 内部契约，升级时需做回归测试（见 §5）。

---

## 2. 自定义 Channel / Platform Adapter 扩展机制（一等通道、主动推送与静默抑制）

### 2.1 零修改核心代码的 Platform Plugin 机制（已证实事实）

Hermes 将消息通道抽象为继承 `BasePlatformAdapter`（[`gateway/platforms/base.py`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/gateway/platforms/base.py)）的插件，官方推荐通过 `$HERMES_HOME/plugins/<name>/` 提供 `plugin.yaml`（`kind: platform`）与 `adapter.py`，在 `register(ctx)` 中调用 `ctx.register_platform(...)`（[`apps/docs/content/en/developer-guide/adding-platform-adapters.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/adding-platform-adapters.md)、[`gateway/platform_registry.py`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/gateway/platform_registry.py)）：

- **零核心改动自动接入的 20+ 集成点**：调用 `ctx.register_platform()` 后，网关自动接管配置解析（`Platform._missing_()` 接受任意自定义平台名）、用户鉴权（`allowed_users_env` / `allow_all_env` 或面向服务事件的 `trusted_inbound=True`）、`config.yaml` 映射（`apply_yaml_config_fn`）、环境变量自动激活（`env_enablement_fn`）、**Cron 投递目标（`deliver=koto`、`cron_deliver_env_var`）**、离线进程外投递（`standalone_sender_fn`）、`hermes send --to koto:...`、Webhook 跨通道投递、System Prompt 平台提示（`platform_hint`）、按平台独立配置工具集（`platform_toolsets.koto`）以及状态巡检（[`adding-platform-adapters.md` L206-L248](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/adding-platform-adapters.md#L206-L248)）。
- **与 Telegram 并行或替代**：平台按注册名独立运行在 `GatewayRunner` 中，每个适配器独立维护连接、锁与会话路由键（`self._event_session_key(event)`）。Koto 原生通道插件可与内置 Telegram 插件（`plugins/platforms/telegram/`）**同时开启**（例如：Koto 桌面/移动端走 `koto` 通道，外部应急通知并行发 Telegram），也可关闭 Telegram 仅启用 `koto`。
- **流式草稿与原生交互卡片支持**：`BasePlatformAdapter` 除必需的 `connect()`、`disconnect()`、`send()` 外，原生提供：
  - **流式更新钩子**：`supports_draft_streaming()`、`send_draft()`、`edit_message()`、`delete_message()`、`render_message_event()`、`format_tool_event()`（[`gateway/platforms/base.py` L1772+](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/gateway/platforms/base.py#L1772)）；
  - **原生交互卡片钩子**：`_send_exec_approval_prompt()`、`send_clarify()`、`send_slash_confirm()`、`send_model_picker()`、`send_choice_picker()`，并通过公开 API `tools.approval.resolve_gateway_approval_card`、`tools.clarify_gateway.resolve_gateway_clarify` 与 `approval.slash_confirm.resolve` 回传点击结果（[`adding-platform-adapters.md` L310-L353](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/adding-platform-adapters.md#L310-L353)）。
- **关键限制（已证实事实）**：
  - `register_platform` **不支持** out-of-process 插件隔离模式（`plugins.isolation: host`），必须以默认的 `in_process` 模式运行（[`apps/docs/content/en/user-guide/features/plugins.md` L943-L947](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/plugins.md#L943-L947)）。
  - 用户安装的平台插件位于 `$HERMES_HOME/plugins/`，默认受 `plugins.enabled` 白名单门控，需显式启用。

### 2.2 主动推送（Stream）与静默抑制机制（已证实事实）

1. **主动推送链路**：
   - **Cron / Webhook / Kanban 通知 / `/loop`**：只要配置了 `deliver=koto`（或 `deliver=koto:<channel_id>`）及 `KOTO_HOME_CHANNEL`，所有后台自主任务结果都会经过网关投递队列（`cron/deliveries.db`）调用 `KotoAdapter.send()` 推送至 Koto **Hub**，由 **Hub** 统一落库并分发到用户的 **Stream**。离线单次进程通过 `standalone_sender_fn` 经 HTTP/Unix Socket 回调 Koto **Hub** 完成投递（[`adding-platform-adapters.md` L605-L649](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/adding-platform-adapters.md#L605-L649)）。
   - **插件主动注入与展示卡片**：
     - `ctx.post_card()`（实验性，需 `conversation.cards` 能力授权）：可在不触发模型推理的前提下向指定会话时间线写入持久化展示卡片（模型仅见不透明占位符，不污染上下文与记忆），适合外部事件卡片（[`plugins.md` L1072-L1154](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/plugins.md#L1072-L1154)）。
     - `ctx.inject_message()`（需 `allow_gateway_injection: true`）：可将外部事件注入现有会话排队触发 **Mind** 回合。**重要边界**：在网关 Session Authority 模式下，用 `origin` 创建新消息通道会话时，若该 chat 从未接收过平台交付的人工消息，Hermes 会**拒绝注入**（`"has no human message admitted yet"`，防止伪造平台来源，[`plugins.md` L1219](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/plugins.md#L1219)）。
   - **注意**：Hermes 刻意不提供让模型自主发起跨通道外发的 `send_message` 工具，并在文档中明确约束插件不应注册等价的自主外发模型工具（[`adding-platform-adapters.md` L465-L467](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/adding-platform-adapters.md#L465-L467)）。
2. **原生静默抑制机制**：
   - **模型级静默标记（[`gateway/response_filters.py`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/gateway/response_filters.py)）**：网关内置 `LIVE_GATEWAY_SILENT_MARKERS`，原生支持英文与中文静默哨兵（`[SILENT]`、`SILENT`、`NO_REPLY`、`NO REPLY`、`[静默]`、`静默`、`[沉默]`、`沉默`、`[审核]`、`审核`），并自动剥离 Unicode 零宽格式字符（`Cf` 类）及方括号内多余空格。对于无用户等待的自主通道（Cron、Webhook），`is_autonomous_silence_response()` 允许整段前缀匹配（如 `[SILENT] nothing new`）并完全抑制投递（账本标记为 `suppressed`，`last_status = "ok"`）；且被 `[SILENT]` 抑制的 Cron 回合也不会污染记忆插件的 `sync_turn`（[`memory-provider-plugin.md` L134](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/memory-provider-plugin.md#L134)）。
   - **会话级确定性静音（[`gateway/chat_mute.py`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/gateway/chat_mute.py)）**：`/mute [duration]` 由网关直接拦截普通输入（零 token 消耗），状态持久化在 `.chat_mutes.json`，重启保留；斜杠命令始终穿透。
   - **多端在线感知免打扰（[`plugins.md` L1252](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/plugins.md#L1252)）**：插件可通过 `ctx.session_viewers()` 和 `ctx.active_clients()` 读取当前已连入网关客户端的 `name`、`kind`、`idle_seconds`、`basis` 与 `can_alert`，据此在用户正活跃于 Koto 桌面端时抑制重复的移动端推送或 Telegram 告警。
   - **静默裁决权边界**：官方明确要求平台适配器**不要自行依据 `is_intentional_silence_response()` 丢弃网关交由 `send()` 发送的文本**——是否静默由网关核心裁决（[`adding-platform-adapters.md` L315](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/adding-platform-adapters.md#L315)）。

### 2.3 对 Koto 的通道架构建议（架构推断）

- **推荐采用「双面协同」而非单一渠道硬扛**：
  1. **Mind Session 交互面 → Shared Gateway WebSocket (`hermes-gateway-v1`)**：直接承载 Koto 原生客户端与 **Mind** 的实时对话、原生 token 流、工具进度条、审批弹窗、中途打断/改向（`steer`）、历史编辑重放（`rewind`）与跨设备同会话视图同步。
  2. **Stream 主动推送与外部事件桥接面 → `koto` Platform Adapter 插件**：让 Hermes 原生 Cron、Kanban Notifier、Webhook 路由与 `/loop` 能够一等 `deliver=koto:<stream_topic>`，并无缝兼容 Telegram 并行通道及原生 `[SILENT]` 静默抑制。
- **待实测项**：需验证在 `koto` Platform Adapter 收到 Cron/Webhook 主动推送后，若用户在 Koto 客户端里就某条 **Stream** 条目点击「展开深入讨论」，是直接通过 `hermes-gateway-v1` 创建新的 **Mind Session**（带入该条目作为上下文），还是继续复用到同一 `koto` 通道会话。前者可保持 **Stream** 与 **Mind Session** 职责解耦，推荐优先验证。

---

## 3. Heartbeat、Loop、Cron 与原生 Kanban 状态存储、访问接口与监听能力

### 3.1 关键版本事实更正：`/heartbeat` 已退役并合并入 `/loop`（已证实事实）

在 `v1.0.0` 中，Hermes 已将旧版 `/heartbeat`（别名 `/hb`）与 `/proactive` **正式退役并整合为 `/loop`**（[`apps/docs/content/en/user-guide/features/heartbeat.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/heartbeat.md)、[`loops.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/loops.md)）：
- `/heartbeat every 10m <prompt>` 现等价于 `/loop 10m <prompt> --later --forever`（首轮延后一个周期、无次数上限、且静默投递——不显示 typing 与中间工具进度）。
- `/loop` 支持**固定间隔**（最低 `30s`）与**自适应退避（self-paced）**（从 `60s` 按无变化摘要指数退避至 `900s`，结果变化立即回落到 `60s`），支持 `--times N`、`--until <cond>`（复用 `/goal` 的 `goal_judge` 辅助模型裁决）以及模型输出 `LOOP_COMPLETE` 自终止。
- `/loop` 绑定于单个会话内（与 `/goal` 互斥优先级：活跃 `/goal` 优先，用户实时输入永远优先）；而跨会话长期无人值守调度由 **Cron** 承担。

### 3.2 四类状态数据的存储格式与访问/监听边界全景（已证实事实）

| 子系统 | 持久化存储路径与格式 | 核心结构 / 表 | 官方读写 API | 外部实时监听 / 推送能力 | 直接读写风险 |
|---|---|---|---|---|---|
| **Sessions & Messages** | `$HERMES_HOME/state.db`（SQLite **WAL 模式**，[`persistence/sqlite/_schema_ddl.py`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/persistence/sqlite/_schema_ddl.py)） | `sessions`、`messages`（含稳定逻辑键 `message_uid`）、`session_admissions`、`session_turn_leases`、`async_delegations`、`resumable_subagents`、`gateway_routing`、`state_meta` | WS：`session.list`/`resume`/`transcript`/`mutate`；REST：`/api/sessions/*` | WS 订阅活会话实时事件流；`session.transcript` 支持 oldest-order 游标增量轮询 | **只读可行，严禁外部直写**（破坏 `SessionAuthority` 租约与 FIFO 准入不变量） |
| **Loop / Legacy Heartbeat / Goal** | 同上 `state.db` 的 **`state_meta` KV 表**（JSON 值） | 键前缀：`loop:<session_id>`（[`hermes_cli/loops.py` L205](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/hermes_cli/loops.py#L205)）、`heartbeat:<session_id>`（[`hermes_cli/heartbeat.py` L108](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/hermes_cli/heartbeat.py#L108)） | WS 只读投影：`session.control.read`（不唤醒冷会话，返回带 revision hash 的允许字段快照）；写入：`slash.exec` / `session.control` | 网关每 5s 扫描到期 `/loop` 并作为普通 user 回合注入会话，附着客户端经 WS 实时收到回合流 | 同上；且 `loops.py` 写入依赖 JSON CAS，外部直写易被覆盖 |
| **Cron** | `$HERMES_HOME/cron/jobs.json`（原子 rename + `flock`/`msvcrt` 文件锁）+ SQLite：`cron/deliveries.db`、执行账本（[`cron/executions.py`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/cron/executions.py)）、`cron_notepad`、`cron_incidents` | `jobs.json` 含 `id`/`schedule`/`timezone`/`grace_minutes`/`skills`/`script`/`deliver`/`state`/`last_status`（`ok`/`delivery_queued`/`error`/`delivery_failed`/`blocked_config`）；`deliveries` 队列支持 at-most-once 与 `unknown` 隔离 | API Server REST：`/api/jobs` CRUD + `/pause`/`/resume`/`/run`；WS：`cron.status`/`submit`/`cancel`/`recover`；CLI：`hermes cron`；模型工具：`cronjob_manage` | 1) 通过 `deliver=koto` 推送结果至 Koto Platform Adapter；2) 支持自定义 `cron.provider` 插件（`plugins/cron_providers/`）接管触发调度（参考托管 `chronos` 模式） | 不可绕过文件锁直改 `jobs.json`（会与 `pending_slot` 和 `fire_claim` 租约竞态） |
| **Kanban** | 默认 `$HERMES_HOME/kanban.db`；多 Board 位于 `$HERMES_HOME/kanban/boards/<slug>/kanban.db`（SQLite **WAL 模式**，`synchronous=FULL`，`busy_timeout=120s`，[`hermes_cli/kanban_db.py`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/hermes_cli/kanban_db.py) & [`kanban_db_connect.py`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/hermes_cli/kanban_db_connect.py)） | 7 张核心表：`tasks`（状态机 `triage\|todo\|ready\|running\|blocked\|review\|done\|archived`，含 `project_id`、`goal_mode`、`worker_pid`+指纹）、`task_links`、`task_comments`、`task_events`、`task_runs`、`task_attachments`、`kanban_notify_subs` | 1) **Dashboard Plugin REST API**（`/api/plugins/kanban/*`，[`plugins/kanban/dashboard/plugin_api.py`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/plugins/kanban/dashboard/plugin_api.py) 含完整 CRUD/Board/Diagnostics/Run 控制）；2) CLI `hermes kanban ... --json`；3) 模型工具 `kanban_*` | 1) **实时 WebSocket**：`WS /api/plugins/kanban/events?board=<slug>&since=<cursor>`（后端 `_EventTail` 每 **`0.3s`** 轮询 `task_events` 增量推送，[`plugin_api.py` L1703, L1805-L1850](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/plugins/kanban/dashboard/plugin_api.py#L1805-L1850)）；2) Gateway Notifier 每 5s 轮询 `kanban_notify_subs` 推送终态至平台；3) Observer Hooks：`kanban_task_claimed` / `completed` / `blocked` | **只读查询可行，严禁外部直写**：直写会绕过锁、依赖门控、重阻塞熔断（`BLOCK_RECURRENCE_LIMIT`）及 PR 完成契约校验 |

### 3.3 Kanban 多网关 / 嵌入式集成注意点（已证实事实）

- **单 Dispatcher 铁律**：多个网关不可同时对同一份 `kanban.db` 开启 Dispatcher，必须仅在一个主控 Profile 保持 `kanban.dispatch_in_gateway: true`，其余设为 `false`（或通过 `kanban.dispatch_profiles` 显式划定认领范围，[`apps/docs/content/en/user-guide/features/kanban.md` L320-L390](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/kanban.md#L320-L390)）。
- **单机本地执行假设**：Hermes 原生 Kanban Worker 是**在 Hub 同机派生的本地 OS 进程**（工作区 `scratch` / `dir:<abs>` / `worktree` 均为本机路径；[`kanban.md` L136](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/kanban.md#L136) 明确标注 *"kanban is single-host by design"*）。
- **架构推断（对 Koto 的关键边界）**：Hermes Kanban 适合承载 **Mind 自身在 Hub 上的后台研究/运维/多步骤任务队列**，但**不能直接替代 Koto 的跨 Machine Coding Session 调度**（跨设备代码执行仍应由 Koto **Hub** 路由至目标 **Machine** 的 **Harness**）。Koto 前端可以通过 `/api/plugins/kanban/*` 与 `/api/plugins/kanban/events` WS 无缝投影并操作 Mind 的原生看板。

---

## 4. MCP 接入、自定义 Toolset/Plugin 与动态上下文注入（跨机工具与 KiokuNet）

### 4.1 向 Mind 暴露跨机 Project / Coding Session / Harness 工具（已证实事实 + 架构推断）

Hermes 提供两种互补的工具注入途径：

1. **MCP 客户端（推荐作为 Koto Hub 工具总线）**（[`apps/docs/content/en/user-guide/features/mcp.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/mcp.md)、[`tools/mcp/`](https://github.com/NousResearch/hermes-agent/tree/1c99559a57011d49b1e0558066de4b378f4ab93a/tools/mcp)）：
   - **已证实能力**：内置支持本地 `stdio` 与远程 `HTTP/SSE`（含 OAuth 2.1 PKCE/CIMD/DCR/Device-Code 及 `${ENV_VAR}` / `${workspaceFolder}` 动态插值）；支持按 Server 粒度 `tools.include`/`exclude` 过滤；支持 `trust: untrusted` 将写工具自动转入人工审批流（与 WS/HTTP `approval` 一致）；支持服务端 `tools/list_changed` 通知（[`tools/mcp/connection.py` L266](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/tools/mcp/connection.py#L266)）以及网关 RPC `reload.mcp` / 斜杠命令 `/reload mcp` 动态重载配置。
   - **关键边界（已证实事实）**：为保护模型 Prompt Cache，**正在进行的会话会冻结其已发现的工具清单**（[`gateway/session_local_mcp.py` L349](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/gateway/session_local_mcp.py#L349)）；当新 **Machine** 上线导致工具变更时，需避免频繁变动工具名集合——最佳实践是让 Koto **Hub** 暴露**稳定、参数化的 MCP 工具面**（如 `list_machines`、`list_projects(machine_id)`、`open_coding_session(project_id, harness)`、`read_coding_session(session_id)`、`send_to_coding_session(...)`），而非每台 **Machine** 动态增删工具名。
   - **实验性 MCP Events**：[`tools/mcp/events.py`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/tools/mcp/events.py) 与 [`gateway/platforms/webhook_mcp_events.py`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/gateway/platforms/webhook_mcp_events.py) 实现了实验性 `mcp_servers.<name>.events: true`（仅支持 Standard Webhooks 回调，要求配置公网/可达 HTTPS `public_url`；`poll` 与 `push` 未实现），目前成熟度不如直接由 Koto **Hub** 驱动 Webhook Adapter 或 `koto` Platform Adapter。
2. **自定义 Python Plugin（适合深度网关耦合能力）**（[`apps/docs/content/en/user-guide/features/plugins.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/plugins.md)）：
   - 通过 `ctx.register_tool()`、`ctx.register_command()`（斜杠命令）、`ctx.register_skill()`、`ctx.register_rpc()`（自动挂载为 WS 方法 `plugin.<id>.<name>`，见 [`gateway/session_plugin_rpc.py`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/gateway/session_plugin_rpc.py)）、`ctx.emit_to_session()`（推送 `plugin.<id>.<event>`）以及 **51 个生命周期 Hook**（含控制型 `pre_llm_call`、`pre_tool_call`、`pre_gateway_dispatch` 与观测型 `post_tool_call`、`on_session_prompt`、`kanban_task_*` 等，详见 [`observer-hooks.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/observer-hooks.md)）深度接入。
   - **重要部署约束**：Gateway **明确不加载**工作目录级 `./.hermes/plugins/`（[`plugins.md` L97-L101](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/plugins.md#L97-L101)），插件必须安装至 `$HERMES_HOME/plugins/` 或声明为 `hermes_agent.plugins` entry point，并列入 `plugins.enabled`。
   - **插件安全扫描与能力授权**：通过 `hermes plugins install` 安装会触发静态安全扫描与交互式能力授权（非交互模式默认 fail-closed）；在 Koto 托管的 `$HERMES_HOME` 中，以受控目录部署并在 `config.yaml` 显式声明 `plugins.enabled` 及所需 `plugins.entries.<id>` 权限（如 `allow_gateway_injection`、`mcp_allowlist`）可实现确定性配置。

### 4.2 KiokuNet 作为一等 `MemoryProvider` 接入（已证实事实）

Hermes 的记忆插件体系（[`apps/docs/content/en/developer-guide/memory-provider-plugin.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/memory-provider-plugin.md)）几乎是为 KiokuNet 量身定制的：

- **单选互斥架构**：`memory.provider: kiokunet` 激活 `$HERMES_HOME/plugins/kiokunet/`（或 `hermes_agent.memory_providers` entry point），与内置 `MEMORY.md`/`USER.md` 协同工作（同一时刻仅允许一个外部 `MemoryProvider` 激活）。
- **全生命周期回调**：
  - `system_prompt_block()`：注入 KiokuNet 静态说明至 System Prompt 的 volatile 层；
  - `prefetch(query, *, session_id)` & `queue_prefetch(...)`：每轮 LLM 调用前动态召回相关记忆并追加到当轮用户消息，**默认完整注入不截断**（安全上限 `100,000` 字符，不破坏 System Prompt 缓存前缀）；
  - `sync_turn(user, assistant, *, session_id, messages)`：每轮结束后非阻塞异步同步（**硬性规范**：后台线程必须使用 `agent.memory_provider.spawn_context_thread`，绝不可用裸 `threading.Thread`，否则会丢失 `contextvars` 里的 Profile/Secret 作用域）；
  - `on_memory_write(action, target, content, metadata)`：镜像捕获内置 `MEMORY.md`/`USER.md` 写入（含 `metadata["previous_content"]`）；
  - `get_tool_schemas()` / `handle_tool_call()`：向 **Mind** 直接暴露主动记忆检索/图谱查询/写入工具；
  - **Pre-Compress Checkpoint API v2（核心亮点）**：声明 `pre_compress_checkpoint_api_version = 2` 并开启 `compression.checkpoint_required: true` 后，在任何自动/手动压缩、micro-compaction 或 Context Engine 压缩执行有损重写之前，Hermes 会**强门控（fail-closed）**调用 `on_pre_compress(messages, require_checkpoint=True)`（传入已剥离噪音与历史摘要的规范化对话证据）；若 KiokuNet 归档失败，压缩直接以 `BLOCKED_MISSING_PREREQUISITE` 中止并保留原始上下文，彻底杜绝长对话压缩丢记忆（[`memory-provider-plugin.md` L251-L359](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/memory-provider-plugin.md#L251-L359)）。
- **Sidecar Wrapper 零依赖污染契约**：官方明确保证（[`memory-provider-plugin.md` L623-L631](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/memory-provider-plugin.md#L623-L631)）——只要 `$HERMES_HOME/plugins/kiokunet/` 根目录**不声明** `pyproject.toml` / `python_dependencies`，仅用标准库/核心已装 `httpx` 调用独立的 KiokuNet 服务或 sidecar，它就不会被卷入 Hermes `pm/` 的 Python 依赖并集求解，且在 Hermes 常规版本升级与 venv 重建中**保证完整保留**。

### 4.3 动态上下文注入机制与 Prompt Cache 保护（已证实事实）

Hermes 将提示词严格拆分为**缓存三段式 System Prompt**（`stable` → `context` → `volatile`）与**每轮 API 调用期临时层**（[`apps/docs/content/en/developer-guide/prompt-assembly.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/prompt-assembly.md)）：

| 注入需求（Koto 场景） | 推荐 Hermes 机制 | 落点位置 | Prompt Cache 影响 |
|---|---|---|---|
| **Mind 人格与全局工作契约** | `$HERMES_HOME/SOUL.md` + `platform_hints.koto` | `stable` / `context` | **零影响**（会话级冻结） |
| **当前活跃 Machine / Project / Coding Session 实时态势快照** | 插件注册 **`pre_llm_call` Hook**，返回 `{"context": "..."}`（支持超时保护 `hook_callback_timeout: 30s`） | 追加到当轮 **user message** | **极小**（不破坏已有前缀缓存） |
| **KiokuNet 语义召回** | `MemoryProvider.prefetch()` | 追加到当轮 **user message** | **极小**（不破坏前缀缓存） |
| **按主题/分支彻底重排历史消息列表** | `ContextEngine` 插件的 `select_context()`（[`context-engine-plugin.md` L113-L253](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/context-engine-plugin.md#L113-L253)） | 仅替换当次 provider 请求消息列表（不改写持久化历史） | **会击穿缓存前缀**（仅在确实改变路由时使用） |

---

## 5. 上游集成形态、Python 运行时依赖、配置隔离与维护风险

### 5.1 为什么不建议「Python 依赖包混装」或「裸 git submodule 源码混编」（已证实事实）

直接核验 [`pyproject.toml`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/pyproject.toml)、[`apps/docs/content/en/reference/package-management.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/reference/package-management.md) 与 [`stable-releases.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/stable-releases.md) 发现四个硬约束：

1. **Python 3.14 独占 + 全量精确钉死（Exact Pins）**：
   - `pyproject.toml` 虽写 `requires-python = ">=3.11,<3.15"`（仅为旧版升级过渡），但注释明确说明 *"we *only* support 3.14"*，且**全部核心依赖均带 `; python_version >= '3.14'` 条件并采用 `==X.Y.Z` 精确锁定**（如 `openai==2.54.0`、`pydantic==2.14.1`、`cryptography==50.0.2`、`aiohttp==3.14.5`、`websockets==15.0.1`、`Pillow==13.0.0`、`nemo-relay>=0.11,<0.12`）。
   - `main` 分支 `version` 永久为 `"0.0.0"`，版本号仅在发布流水线注入；官方明确声明**不提供可用于 `requirements.txt` 安装的 wheel/sdist**（[`python-library.md` L26](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/guides/python-library.md#L26)）。
   - 若将 Hermes 与 Koto **Hub** 装入同一个 Python 环境，极易触发依赖锁死或跨 Python 大版本冲突。
2. **自建包管理器 `pm/` 与独立环境代际**：
   - Hermes 自带 `pm/`（`pm/lock.json`、`pm/pyproject.toml`、`pm/uv.lock`），在 `$HERMES_HOME/installs/<INSTALL_KEY>/environments/` 下构建按源码路径隔离的 Python 环境代际，并在启动器层（`hermes_bootstrap.py` / `activate`）预切换解释器。同时支持通过 `security.allow_lazy_installs: false` 关闭运行期按需下载（Docker 镜像默认关闭，[`package-management.md` L241-L255](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/reference/package-management.md#L241-L255)）。
3. **重型多语言 Monorepo**：
   - 仓库包含 Electron Desktop（`apps/desktop`）、React Dashboard（`web/`）、Ink TUI（`ui-tui/`）、Next.js 文档站（`apps/docs`）、Nix 推导（`nix/`）与 2,900+ `plugin-catalog/` 清单（浅克隆仍有 ~31k git objects）。若作为 `git submodule` 直接挂入 Koto 主仓，会显著拖慢 clone/CI，且仍需走 `pm` 或独立 `uv` 准备 Python 3.14 环境。
4. **高频迭代与内部 API 弃用风险**：
   - 上游提交密度极高（`v1.0.0` 次日即有大量重构提交），且内部接口仍在收口：`hermes_state.SessionDB` 已标为 deprecated（计划移除，转向 `persistence_assembly.Persistence`，[`context-engine-plugin.md` L111](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/context-engine-plugin.md#L111)）；`tui_gateway` 中 162 个历史 RPC 方法未定案；`ctx.post_card` 标注为 Experimental；`plugins/platforms/` 仅公开文档列明的白名单导入受跨版本稳定性保证（[`adding-platform-adapters.md` L296-L315](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/adding-platform-adapters.md#L296-L315)）。

### 5.2 配置与运行态隔离方案（已证实事实）

Hermes 对多实例/嵌入式部署提供了非常成熟的三层隔离原语：

1. **独立 `HERMES_HOME`（首要隔离边界）**：[`hermes_constants.py`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/hermes_constants.py#L210-L218) 严格按 `context-local override → HERMES_HOME env → 默认 ~/.hermes` 解析所有状态路径（`config.yaml`、`.env`、`state.db`、`kanban.db`、`cron/`、`plugins/`、`skills/`、`gateway.sock`、`installs/`）。Koto **Hub** 拉起内嵌 Hermes 时只需注入专属 `HERMES_HOME`（例如 `$KOTO_HOME/mind/hermes`），即可与用户宿主机可能已安装的个人 `~/.hermes` **100% 物理隔离**（零端口/锁/数据库冲突）。
2. **Profile 与 Multiplexing Gateway**：单个网关进程默认开启 `gateway.multiplex_profiles: true`，可通过 `$HERMES_HOME/profiles/<name>/` 隔离多个角色，底层通过单一不可变 `hermes_scope.ScopeState` contextvar 强制隔离 `home`、`secret_scope` 与 `terminal_scope`，并在未绑定作用域时 fail-closed 抛出 `UnscopedSecretError`（[`multiplexing-gateway.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/multiplexing-gateway.md)）。**约束**：Koto 所有自研插件必须严格使用 `get_scoped_secret()` / `extra_or_secret()` / `get_hermes_home()` / `spawn_context_thread()`，绝不直接读写 `os.environ`。
3. **Managed Scope 不可变基线**：通过拉起环境注入 `HERMES_MANAGED_DIR`（只读目录，内含 `config.yaml`），Koto **Hub** 可在叶级强制钉死托管策略（如 `security.allow_lazy_installs: false`、固定插件白名单或模型基线），防止用户在对话中误改关键内嵌参数（[`managed-scope.md`](https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/managed-scope.md)）。

### 5.3 集成形态对比与推荐方案（架构推断）

| 集成形态 | 耦合度 | 升级跟进成本 | Python 依赖冲突风险 | 适用判断 |
|---|---|---|---|---|
| **A. 受管 Sidecar Runtime（锁定 Release Tag 的独立安装/容器 + 专属 `HERMES_HOME` + 零 Fork 插件/MCP）** | **最低**（仅耦合公开协议与插件白名单 API） | **低**（按 `vX.Y.Z` 升级并跑契约回归） | **零**（独立 PM/Python 3.14 环境或独立容器） | **强烈推荐** |
| **B. `git submodule` 源码内嵌 + 独立 PM 环境（不修改核心代码）** | 低–中 | 中（仓体偏大，需同步 `pm` / `uv.lock`；但离线构建与版本锁死直观） | 低（前提是不共享 venv） | **次选**（若强要求单仓库离线可复现打包，建议配合 sparse-checkout 或仅在构建阶段按固定 release tag/commit 拉取） |
| **C. Fork 修改核心源码 / 同进程 `AIAgent` 依赖混装** | 极高 | 极高（每次上游升级大量冲突，且丢失 Gateway 权威体系） | 极高（Python 3.14 + 全量 `==` 精确锁死） | **明确排除** |

---

## 6. 面向 Koto Hub 的推荐集成蓝图（架构推断）

```mermaid
flowchart TB
    subgraph Clients["Koto 客户端 (Desktop / Web / Mobile)"]
        UI["Mind Session UI / Stream / Kanban 视图"]
    end

    subgraph Hub["Koto Hub (控制面与跨机路由)"]
        GWClient["Hermes Gateway Client\n(hermes-gateway-v1 WS + Control Socket)"]
        ChannelBridge["Koto Channel Bridge\n(Stream 接收 / 投递 / 在线状态)"]
        KanbanProxy["Kanban Read/Write & WS 代理\n(/api/plugins/kanban/*)"]
        HubMCP["Koto Hub MCP Server\n(跨 Machine Project / Coding Session / Harness 工具)"]
        KiokuSvc["KiokuNet 记忆服务"]
    end

    subgraph Hermes["内嵌 Hermes Runtime (独立 HERMES_HOME + Python 3.14 PM/容器)"]
        Gateway["hermes gateway run\n(SessionAuthority + Cron + Loop + Kanban Dispatcher)"]
        KotoPlugin["koto-channel Platform Plugin\n(in_process, register_platform)"]
        KiokuPlugin["kiokunet MemoryProvider Plugin\n(Sidecar Wrapper + Pre-Compress v2)"]
        ContextPlugin["koto-context Plugin\n(pre_llm_call 动态注入 + Observer Hooks)"]
        TG["Telegram Plugin (可选并行)"]
    end

    UI <--> Hub
    GWClient <-->|"gateway.sock (ticket)\n+ WS /api/ws (流式/审批/steer)"| Gateway
    KanbanProxy <-->|"native-http ticket\n+ WS /api/plugins/kanban/events"| Gateway
    Gateway <--> KotoPlugin
    KotoPlugin <-->|"主动推送 Stream / 静默抑制"| ChannelBridge
    Gateway <-->|"HTTP/stdio MCP"| HubMCP
    Gateway <--> KiokuPlugin
    KiokuPlugin <-->|"HTTP/RPC"| KiokuSvc
    Gateway <--> ContextPlugin
    Gateway <--> TG
```

### 升级防回归守门清单（建议纳入 Koto CI）

1. **锁定稳定发布标签**：仅跟进经过 Hermes `Stable Release` 门控的 `vX.Y.Z` tag（不直接追踪 `main`），严禁修改 Hermes 核心文件。
2. **契约自动化校验**：每次升级 Hermes 版本时，自动 diff `apps/shared/src/gateway-contract.openrpc.json` 与 `control-socket.vectors.json`，并对 Koto 的 3 个插件运行 `hermes plugins validate`（确保零私密模块导入告警）。
3. **能力探测降级**：所有可选扩展字段（如 `PlatformEntry` 新增字段、`GET /v1/capabilities`、`runtime.describe`）均做运行时 feature-detect，不硬编码假定版本行为。

---

## 7. 待实测验证项（Next Verification Spikes）

以下事项尚未在真实运行态实测，建议在架构落地前通过最小 PoC 验证：

1. **Control Socket `native-http` 票据稳定性与 Kanban WS 鉴权**：核实 Koto **Hub** 在不启动独立 `hermes dashboard`、仅运行 `hermes gateway run` 时，能否通过 `gateway.sock` 签发的票据稳定访问懒加载的 `/api/plugins/kanban/*` REST 与 `/api/plugins/kanban/events` WebSocket（需确认 WS 路由 `_ws_upgrade_authorized` 是否接受 `native-http` 票据或要求 dashboard session token）。
2. **`koto` Platform Adapter 与 `hermes-gateway-v1` 的会话互通验证**：验证一条由 Cron / Kanban 推送到 `koto` 平台通道的 **Stream** 消息，在 Koto 客户端中发起跟进对话时，能否通过 `hermes-gateway-v1` 的 `session.resume` 直接附着该通道的持久化会话（或者更优的是新建独立 **Mind Session** 并将 Stream 条目作为首轮上下文）。
3. **`pre_llm_call` 动态注入与多机态势刷新延迟**：验证 Koto **Hub** 将实时 **Machine** 在线状态、活跃 **Coding Session** 摘要通过 `pre_llm_call` 注入当轮 user message 时，对首 token 延迟与 Anthropic/OpenAI Prompt Cache 命中率的实际影响。
4. **`compression.checkpoint_required: true` 配合 KiokuNet 容错演练**：实测 KiokuNet 短暂不可用时 fail-closed 阻断压缩与恢复后幂等重试的完整体验。
5. **macOS / Linux 跨平台运行态打包**：对比「Hub 按需调用 `hermes` PM 托管源码安装」与「Hub 拉起官方版本化 Docker 镜像（固定 `HERMES_HOME` 卷挂载 + 关闭 `allow_lazy_installs`）」两种分发路径的冷启动时间与维护成本。

---

## 8. 一手信源索引

- 仓库与发布：
  - `NousResearch/hermes-agent` (`v1.0.0`): <https://github.com/NousResearch/hermes-agent/releases/tag/v1.0.0>
  - 核验提交 `1c99559a57011d49b1e0558066de4b378f4ab93a`: <https://github.com/NousResearch/hermes-agent/commit/1c99559a57011d49b1e0558066de4b378f4ab93a>
- 协议、Gateway 与控制套接字：
  - `apps/docs/content/en/developer-guide/programmatic-integration.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/programmatic-integration.md>
  - `apps/docs/content/en/developer-guide/gateway-internals.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/gateway-internals.md>
  - `apps/docs/content/en/user-guide/features/api-server.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/api-server.md>
  - `apps/docs/content/en/guides/python-library.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/guides/python-library.md>
  - `tui_gateway/AGENTS.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/tui_gateway/AGENTS.md>
  - `gateway/run_api.py`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/gateway/run_api.py>
- 自定义平台、主动推送与静默抑制：
  - `apps/docs/content/en/developer-guide/adding-platform-adapters.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/adding-platform-adapters.md>
  - `gateway/platform_registry.py`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/gateway/platform_registry.py>
  - `gateway/platforms/base.py`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/gateway/platforms/base.py>
  - `gateway/response_filters.py`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/gateway/response_filters.py>
  - `gateway/chat_mute.py`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/gateway/chat_mute.py>
- Heartbeat / Loop / Cron / Kanban：
  - `apps/docs/content/en/user-guide/features/heartbeat.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/heartbeat.md>
  - `apps/docs/content/en/user-guide/features/loops.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/loops.md>
  - `apps/docs/content/en/developer-guide/cron-internals.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/cron-internals.md>
  - `apps/docs/content/en/user-guide/features/kanban.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/kanban.md>
  - `hermes_cli/loops.py`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/hermes_cli/loops.py>
  - `hermes_cli/kanban_db.py`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/hermes_cli/kanban_db.py>
  - `plugins/kanban/dashboard/plugin_api.py`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/plugins/kanban/dashboard/plugin_api.py>
  - `persistence/sqlite/_schema_ddl.py`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/persistence/sqlite/_schema_ddl.py>
- MCP、插件、记忆与提示词装配：
  - `apps/docs/content/en/user-guide/features/mcp.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/mcp.md>
  - `apps/docs/content/en/user-guide/features/plugins.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/features/plugins.md>
  - `apps/docs/content/en/developer-guide/memory-provider-plugin.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/memory-provider-plugin.md>
  - `apps/docs/content/en/developer-guide/context-engine-plugin.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/context-engine-plugin.md>
  - `apps/docs/content/en/developer-guide/observer-hooks.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/observer-hooks.md>
  - `apps/docs/content/en/developer-guide/prompt-assembly.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/prompt-assembly.md>
  - `tools/mcp/events.py`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/tools/mcp/events.py>
- 依赖管理、发布与配置隔离：
  - `pyproject.toml`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/pyproject.toml>
  - `apps/docs/content/en/reference/package-management.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/reference/package-management.md>
  - `apps/docs/content/en/developer-guide/stable-releases.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/stable-releases.md>
  - `apps/docs/content/en/developer-guide/multiplexing-gateway.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/developer-guide/multiplexing-gateway.md>
  - `apps/docs/content/en/user-guide/managed-scope.md`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/apps/docs/content/en/user-guide/managed-scope.md>
  - `hermes_constants.py`: <https://github.com/NousResearch/hermes-agent/blob/1c99559a57011d49b1e0558066de4b378f4ab93a/hermes_constants.py>
