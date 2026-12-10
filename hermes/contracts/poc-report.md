# Hermes v1.0.0 受管 Sidecar 契约预检报告（PoC Gate）

- **关联工单**：[#21 Hermes v1.0.0 受管 Sidecar 本地套接字与看板事件流契约预检（PoC Gate）](https://github.com/youranreus/Koto/issues/21)
- **架构依据**：[`docs/adr/0003-hermes-encapsulated-sidecar-and-v1-scope.md`](../../docs/adr/0003-hermes-encapsulated-sidecar-and-v1-scope.md)、[`docs/spec/koto-v1.md`](../../docs/spec/koto-v1.md)（§2 不变量 3、§3.3、§4.3、§7 M0）
- **实测版本**：`NousResearch/hermes-agent` 稳定标签 `v1.0.0`（commit `2e0157dd930767521e3f9ed1a7f61a7b59a0576d`，annotated tag `c53eb4ed1981d8343aa7f64dbdf2444b3628a7a1`，Python `3.14.6`）
- **复现命令**：`python3 hermes/scripts/preflight_sidecar.py --hermes-bin <path/to/hermes>`
- **脱敏交互向量**：[`preflight-vectors.json`](./preflight-vectors.json)

---

## 1. 实测结论总览

| 预检项 | 实测结果 | 对 M3 **Hub** 实现的直接输入 |
|---|---|---|
| `HERMES_MANAGED_DIR` 托管格式与生效边界 | **已证实**：Hermes `v1.0.0` 从 `$HERMES_MANAGED_DIR/config.yaml`（及可选 `.env`）按叶级覆盖用户配置与环境变量；显式 `platforms.<name>.enabled: false` 优先级高于环境变量凭证，且 `hermes config set` 拒绝修改托管键。 | 容器与本地托管目录直接挂载 [`hermes/managed/`](../managed/config.yaml) 为只读 `HERMES_MANAGED_DIR`（`0755`/`0644`），不可放 `managed-config.json`。 |
| `hermes gateway ensure --json` 发现契约 | **已证实**：就绪退出码 `0`，返回 `state: "ready"`、`endpoint.api_origin`（`http://127.0.0.1:<port>`）、`endpoint.instance_id`、`endpoint.profile_id`；`ws_url`、`ws_protocol`、`ticket_protocol_prefix` 由 `gateway.sock` 的 `resolve-profile` 给出。 | **Hub** 启动 Sidecar 先调 `hermes gateway ensure --json`，再经 `gateway.sock` 调 `resolve-profile` 与 `session-ticket`。 |
| `gateway.sock` 票据与双 WebSocket 握手鉴权 | **已证实（严格按 `purpose` 隔离）**：`interactive` 票据经子协议仅能打开 `/api/ws`（`hermes-gateway-v1`）；`native-http` 票据经 `X-Hermes-Gateway-Ticket` 头（回环 + 无 `Origin`）可同时调用懒加载的 `/api/plugins/kanban/*` REST 与 `/api/plugins/kanban/events` WS，但会被 `/api/ws` 拒绝（`HTTP 403`）。 | **Hub** 无需另起 `hermes dashboard`，仅靠 `hermes gateway run` 即可同时驱动 **Mind Session**（`interactive` 票据）与原生 **Task** 看板 REST/WS（`native-http` 票据）。 |
| `kanban_schedule` 到期自动唤醒能力 | **已证实（内建原生自动唤醒）**：Hermes `v1.0.0` 在 `kanban_db_schedule.py` 中内建了 `scheduled_until` 列与 `wake_due_scheduled(conn, now)`，由常驻网关内置 Dispatcher（`kanban.dispatch_in_gateway: true`，默认每 60s）在每个 tick 自动唤醒到期 **Task** 并经 `/api/plugins/kanban/events` 推送 `unblocked` 事件。 | **M3 无需启用 Hub 1 分钟复查解锁兜底定时器**（前提：保持 `kanban.dispatch_in_gateway: true` 且定时复查均写入 `--until` 或 `SCHEDULED_UNTIL=<ISO8601>`）；无截止时间的事件挂起（event-park）需人工/显式 `unblock`。 |
| 插件校验与上游契约守门 | **已证实**：`hermes/plugins/koto-context` 改用原生 `plugin.yaml` + `register(ctx)` 后，通过 `hermes plugins validate` 全部 15 项检查、0 告警、`host_ready: true`；两份上游契约已按 SHA-256 固化并接入 `Hermes` CI。 | 后续升级 `hermes/hermes-version.lock` 必须先跑契约 diff 与插件校验门禁。 |

---

## 2. `HERMES_MANAGED_DIR` 只读托管安全基线实证

核验上游 `hermes_cli/managed_scope.py`、`gateway/config_loader.py`、`gateway/config_env.py` 与 `hermes_cli/gateway_multiplex_mode.py` 后确认以下关键事实：

1. **文件名硬约定**：`load_managed_config()` 仅读取 `$HERMES_MANAGED_DIR/config.yaml`（YAML 映射），不读取 JSON 文件。
2. **彻底封禁外部 IM 与非回环端口（双层防线）**：
   - `platforms.<name>.enabled: false` 覆盖全部 21 个内置外部 IM 平台以及 `api_server`、`webhook`、`msgraph_webhook`、`relay` 4 个核心网络/中继平台。实测向网关进程注入 `TELEGRAM_BOT_TOKEN`、`API_SERVER_KEY`、`WEBHOOK_ENABLED=true` 后，网关日志明确拒绝按环境变量拉起适配器，`gateway_state.json` 中 `platforms` 保持空对象 `{}`。
   - `plugins.disabled` 同步拉黑全部 21 个内置外部平台插件（`a2a-platform` 至 `whatsapp_cloud-platform`），防止插件代码被加载进 **Mind** 进程。
   - `webapp.enabled: false`、`webapp.host: "127.0.0.1"`、`webapp.public_url: ""`、`dashboard.public_url: ""`、`dashboard.trusted_proxies: []` 锁死零公网 HTTP 监听。
3. **单一主 Profile 收敛细节**：Hermes `v1.0.0` 已退役 `gateway.multiplex_profiles: false`（写入会被网关警告并自动改写为 `true`）。单 Profile 托管正确写法为不设置退役键，而是锁定 `gateway.auto_multiplex_migration: false`、`gateway.profile_routes: []` 与 `kanban.dispatch_profiles: ["default"]`；实测 `identify` 返回的 `served_profiles` 仅包含单一默认主 Profile。
4. **不可控自动化与运行期自变更封禁**：
   - `kanban.auto_decompose: false`（实测 `triage` 状态 **Task** 在多轮 Dispatcher tick 后仍停留在 `triage`，未触发后台分解）；
   - `kanban.review_dispatch: false`（禁止自动派发评审子进程）；
   - `kanban.notify_in_gateway: false`（v1 仅通过 `/api/plugins/kanban/events` 端内投影，不经外部通道发通知）；
   - `security.allow_lazy_installs: false`、`updates.check: false`、`plugins.auto_apply: false`（禁止运行期拉取 PyPI 包或轮询自更新）；
   - 实测 `hermes config set kanban.auto_decompose true` 被拒绝并报错指向只读 `HERMES_MANAGED_DIR/config.yaml`。

---

## 3. `gateway.sock` 同 UID 票据与双 WebSocket 握手鉴权矩阵

在同 OS 用户环境下调用 `hermes gateway ensure --json` 拉起受管网关，通过 POSIX 本地控制套接字 `$HERMES_HOME/gateway.sock`（内核 `SO_PEERCRED` / `getpeereid` 同 UID 校验）分别申请 `purpose: "interactive"` 与 `purpose: "native-http"` 的 30 秒一次性票据，实测结果如下（全部向量见 [`preflight-vectors.json`](./preflight-vectors.json)）：

| 场景 | 目标端点 | 票据 `purpose` | 携带方式与请求头 | 实测 HTTP / 握手结果 | 结论 |
|---|---|---|---|---|---|
| 1 | `WS /api/ws`（`hermes-gateway-v1`） | `interactive` | 子协议 `["hermes-gateway-v1", "hermes-gateway-ticket.<ticket>"]`，无 `Origin` | **HTTP 101**，协商子协议 `hermes-gateway-v1`；首帧收到 `{"jsonrpc":"2.0","method":"event","params":{"type":"gateway.ready",...}}`；发送 `client.capabilities({"server_requests": true})` 成功返回 20 项 `server_requests` 能力列表 | **通过**（**Mind Session** 主通道） |
| 2 | `WS /api/ws`（`hermes-gateway-v1`） | `native-http` | 子协议 `["hermes-gateway-v1", "hermes-gateway-ticket.<ticket>"]` | **HTTP 403 Forbidden** | **拒绝**（严格 `purpose` 隔离） |
| 3 | `WS /api/ws`（`hermes-gateway-v1`） | `native-http` | 请求头 `X-Hermes-Gateway-Ticket: <ticket>` | **HTTP 403 Forbidden** | **拒绝**（核心 WS 不接受 `native-http` 头） |
| 4 | `GET /api/plugins/kanban/board` | `native-http` | 请求头 `X-Hermes-Gateway-Ticket: <ticket>`，回环无 `Origin` | **HTTP 200 OK**（返回 `assignees`、`columns`、`latest_event_id`、`now`、`tenants`） | **通过**（证实 `GatewayDashboardMount` 懒加载生效，无需独立 `hermes dashboard`） |
| 5 | `WS /api/plugins/kanban/events` | `native-http` | 请求头 `X-Hermes-Gateway-Ticket: <ticket>`，回环无 `Origin` | **HTTP 101 Switching Protocols**；建连后实时收到 `created`、`dependency_wait`、`scheduled`、`commented`、`unblocked` 共 10 条增量事件推送 | **通过**（原生 **Task** 看板事件流通道） |
| 6 | `WS /api/plugins/kanban/events` | `native-http` | 请求头 `X-Hermes-Gateway-Ticket` + 伪造 `Origin: https://evil.example` | **HTTP 403 Forbidden** | **拒绝**（`Origin` 防跨站劫持守门生效） |
| 7 | `WS /api/plugins/kanban/events` | `interactive` | 请求头 `X-Hermes-Gateway-Ticket: <ticket>` | **HTTP 403 Forbidden** | **拒绝**（插件 WS 拒绝 `interactive` 票据） |
| 8 | `WS /api/plugins/kanban/events` | 无票据 | 无鉴权头/参数 | **HTTP 403 Forbidden** | **拒绝**（未鉴权连接 fail-closed） |

### 对 M3 **Hub** 桥接层的重要工程备忘

1. **双票据分离申请**：**Hub** 建连 **Mind Session**（`/api/ws`）必须向 `gateway.sock` 申请 `purpose: "interactive"` 并经 WS Subprotocol 传递；每次调用 `/api/plugins/kanban/*` REST 或建立 `/api/plugins/kanban/events` WS 必须单独申请一次性 `purpose: "native-http"` 票据并经 `X-Hermes-Gateway-Ticket` 请求头传递（且绝不附带 `Origin` 头）。
2. **`hermes-gateway-v1` 推送事件信封格式**：服务端推送采用 JSON-RPC 2.0 通知 `method: "event"` + `params: { type: "gateway.ready", payload: {...} }`（非顶层 `method: "gateway.ready"`）。
3. **必填能力声明**：收到 `gateway.ready` 后立即发送 `client.capabilities({"server_requests": true})`，否则网关会将该连接视为旧版客户端并直接拒绝所有 `approval`/`clarify` 等双向请求。

---

## 4. `kanban_schedule` 到期自动唤醒能力实证结论（M3 输入）

### 4.1 源码调用链核验（Hermes `v1.0.0`）

1. **写入截止时间**（`hermes_cli/kanban_db_schedule.py` `schedule_task` / `resolve_deadline`）：
   - 当调用 `kanban_schedule` 工具或 `hermes kanban schedule <id> --until <ISO8601>` 时，优先解析显式 `until` 参数，其次解析 `reason` 中的 `SCHEDULED_UNTIL=<ISO8601>` 标记，并将 Unix Epoch 秒写入 `tasks.scheduled_until`（若格式非法则在写库前直接抛出 `ValueError` fail-closed）。
   - 若两者皆未提供，`scheduled_until` 为 `NULL`，形成无计时器的事件挂起（event-park），仅能通过显式 `unblock` 解除。
2. **到期唤醒逻辑**（`hermes_cli/kanban_db_schedule.py` `wake_due_scheduled`）：
   - 查询 `SELECT id, scheduled_until FROM tasks WHERE status = 'scheduled' AND scheduled_until <= ?`。
   - 对每条到期 **Task**，计算父依赖满足后的落点状态（无未完成父节点落入 `ready`，仍有未完成父节点落入 `todo`），清空 `scheduled_until = NULL`，并在 `task_events` 追加 `kind = "unblocked"` 事件，payload 为 `{"reason": "scheduled deadline elapsed", "status": <landing>, "deadline": <epoch>}`。
3. **常驻网关自动触发链**：
   - `GatewayRunner._kanban_dispatcher_watcher`（`gateway/kanban_watchers.py`，受 `kanban.dispatch_in_gateway: true` 门控，默认每 `kanban.dispatch_interval_seconds = 60` 秒执行一次）
   - → `_KanbanDispatcher.tick_once`
   - → `kanban_db_dispatch._run_reclaim_phase`
   - → `kanban_db.recompute_ready(conn)`（`hermes_cli/kanban_db.py:2018`）
   - → `wake_due_scheduled(conn, int(time.time()))`

### 4.2 实时运行态复现证据

在 `preflight_sidecar.py` 中使用真实 `hermes gateway run`（托管配置保持只读未改，临时用户层将 `kanban.dispatch_interval_seconds` 设为 `2` 秒加速观测）：

1. 创建 `triage` 父 **Task**（由于托管基线关闭了 `auto_decompose`，该父任务保持未完成，保证唤醒后不触发真实 LLM Worker 派生），并在其下创建两条子 **Task**：
   - **定时复查项（`$TASK_ID_TIMED`）**：执行 `hermes kanban schedule <id> --until <now+5s> "wait for review window"` → 状态变为 `scheduled` 且 `scheduled_until` 非空。
   - **无期限挂起项（`$TASK_ID_EVENT_PARK`）**：执行 `hermes kanban schedule <id> "waiting for external event only"`（无 `--until` 且无 `SCHEDULED_UNTIL=`）→ 状态变为 `scheduled` 且 `scheduled_until` 为 `NULL`。
2. 持续监听已鉴权的 `WS /api/plugins/kanban/events`：
   - 无需任何外部人工/定时器干预，网关内置 Dispatcher tick 在到期后自动将 `$TASK_ID_TIMED` 从 `scheduled` 唤醒为 `todo`（清空 `scheduled_until`），并实时通过 `/api/plugins/kanban/events` 推送：
     ```json
     {
       "task_id": "$TASK_ID_TIMED",
       "kind": "unblocked",
       "payload": {
         "reason": "scheduled deadline elapsed",
         "status": "todo",
         "deadline": "$EPOCH"
       }
     }
     ```
   - 同期 `$TASK_ID_EVENT_PARK` 保持 `status: "scheduled"` 不变。

### 4.3 对 M3 看板投影实现的最终裁决

- **不需要在 M3 的 Hub 中自建 1 分钟复查解锁兜底定时器**。Hermes `v1.0.0` 已内建与目标等价的 60 秒级到期自动唤醒机制（`kanban.dispatch_in_gateway: true` + 默认 `dispatch_interval_seconds: 60`）。
- **M3 必须遵守的两项约束**：
  1. `HERMES_MANAGED_DIR/config.yaml` 保持 `kanban.dispatch_in_gateway: true`（已固化并纳入基线校验）；
  2. 所有由 **Mind** 或 **Client** 创建的定时复查挂起必须携带合法 ISO-8601 `until`（或 `SCHEDULED_UNTIL=<ISO8601>`），避免误落入永不自动唤醒的无期限 event-park（若 UI 展示 `scheduled` 且 `scheduled_until == null`，需显式提供「手动解锁」动作）。

---

## 5. 插件校验与上游契约 CI 守门

- `hermes/plugins/koto-context/` 已从 M0 占位 `plugin.json` 迁移为 Hermes `v1.0.0` 原生 Python 插件清单 [`plugin.yaml`](../plugins/koto-context/plugin.yaml) + [`__init__.py`](../plugins/koto-context/__init__.py)（`register(ctx)` 注册 `pre_llm_call` Hook），实测 `hermes plugins validate` 全部 15 项检查绿灯、0 告警、`isolation.host_ready: true`。
- 上游契约快照 [`gateway-contract.openrpc.json`](./gateway-contract.openrpc.json)（268 个 OpenRPC 方法）与 [`control-socket.vectors.json`](./control-socket.vectors.json) 已按字节与 SHA-256 固化入库，由 [`hermes/scripts/check_contracts.py`](../scripts/check_contracts.py) 与 [`.github/workflows/hermes.yml`](../../.github/workflows/hermes.yml) 强制校验零漂移。
