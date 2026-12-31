# 端到端线协议、分层定序同步引擎与移动端唤醒补帧机制

Koto 在 **Hub** ↔ **Machine**、**Hub** ↔ **Client** 与 macOS **Client** ↔ 本机 **Machine** 三条链路上统一采用同一套 UTF-8 JSON Text Frame 判别联合信封（仅交互式 PTY 原始字节流在同连接复用极薄 Binary Frame）与四类 `StreamMux` 逻辑通道；状态同步采用「`epochId` 实例纪元 + 全局 `machineSeq`/`hubSeq` + 单会话 `sessionSeq` + 瞬态流 `ephemeral` 不占持久化序号」的分层定序模型，辅以大载荷 HTTP(S) Blob 分离传输、有界增量补帧与快照降级、`clientActionId` 24 小时写幂等对账，以及 iOS「后台尽量复用连接 + 自建 **Hub** 直连 APNs + 锁屏 REST 快拒 + 解锁双阶段快速补帧」机制。

## Considered Options

- **全二进制线协议（CBOR / MessagePack / 自定义二进制帧封装全部业务消息）**：虽可节省约 15–25% 文本序列化体积，但会打断 ADR-0007 确立的「Zod v4 → JSON Schema → Swift 6 `Codable/Sendable`」零额外 IDL 生成链路并显著抬高抓包排障成本；改为控制面与业务事件全量采用 JSON Text Frame，仅对高吞吐交互式 PTY 终端 I/O 采用带 `streamId` 前缀头的 Binary Frame。
- **全局单一 `seq` 日志（将高频流式 token delta 一并持久化定序）**：看似只需维护单个游标，但高速输出会话会造成严重的 SQLite 写放大，并迅速将离线客户端冲出增量补帧窗口；改为全局目录状态（`machineSeq` / `hubSeq`）、会话规范化事件（`sessionSeq`）与未落盘瞬态流（`ephemeral`）三层解耦，瞬态草稿在回合或片段落盘时由带正式 `sessionSeq` 的权威事件覆盖收敛。
- **图片与大日志 Base64 内联进 WebSocket JSON 帧并存入 SQLite**：极易撞击传输层 `4 MiB` 单帧上限、造成控制面队头阻塞并导致 SQLite 体积膨胀；改为复用同端口与 Bearer 鉴权的独立 HTTP(S) Blob 上传/拉取端点，线协议仅传递 `attachmentId` 与元数据引用。
- **纯内存环形缓冲补帧或要求跨端版本号严格一致**：纯内存缓冲在守护进程重启后即丢失补帧能力，且无实例纪元保护时删库重建会导致 `seq` 归零错位；严格锁死版本号则会使单人多机（尤其公司电脑与 TestFlight 移动端）无法异步滚动升级。改为 SQLite 持久化事件表配合 `epochId` 校验，以及整型主版本 `protocolVersion` + `capabilities[]` 向前兼容协商。
- **跨 Hub 默认放行远端 Machine 交互式 PTY 终端**：若受控公司机默认接受经由 **Hub** 转发的 `pty:<id>` 请求，一旦公网自建 **Hub** 失陷，攻击者即可伪装人类 **Client** 直接获取本机交互式 Shell，击穿 ADR-0005 的 `localCeiling` 纵深防御边界；故限定本机回环默认开放 PTY，跨 **Hub** 远端 PTY 必须由目标 **Machine** 本机配置 `allowRemoteTerminal: true` 显式放行（默认关闭，且永不向 **Mind** MCP 暴露）。
- **iOS 后台伪保活常驻 WSS 或依赖中心化第三方推送中转服务**：后台挂起态强保活既耗电又易在回前台时卡死于半开僵尸 TCP 超时，中心化推送云则违背自建私密定位；iOS 在系统允许执行期间保留现有连接，回前台时核验连接是否可用。由自建 **Hub** 配置用户本人的 Apple Developer `.p8` 密钥直连 APNs，并配齐锁屏轻量 REST 快拒与进端双阶段补帧。

## Consequences

- **统一信封、逻辑通道与向前兼容**：`@koto/protocol` 顶层按 `frame` 判别 7 类帧（`hello`/`hello_ack`、`req`/`res`、`sub`/`unsub`、`event`、`ephemeral`），RPC 方法按域命名并统一返回结构化 `KotoError { code, message, retryable, details? }`；`StreamMux` 划分为 `control`、`events`、`session:<sessionId>` 与 `pty:<ptyId>` 四类逻辑通道。首帧握手协商 `protocolVersion`（v1 为 `1`）与 `capabilities[]`，同主版本只增不破，Swift `KotoProtocol` 生成开放枚举 `.unknown(String)` 安全降级分支；主版本失配时返回 `protocol_incompatible` 并按不可重试 `protocol_error` 停连提示升级。
- **分层定序、补帧阈值与离线回填**：**Hub** 与 **Machine** 初始化 SQLite 时生成持久化 `epochId` 随游标校验。全局 `events` 保留 **7 天或 10,000 条**，重连落后 **≤ 2,000 条**走增量流式补发，超出、过期或 `epochId` 变更则返回 `resync_required` 下发全局目录紧凑快照并将本地已缓存会话明细标为 `stale`；单条 Session 明细落后 **≤ 500 条** `sessionSeq` 走增量补发，若正处活跃 Turn 则紧跟一帧 `turn_draft_snapshot`（已累计未落盘全文 + `chunkIndex`）再无缝续接 `ephemeral` 流。本机 **Machine** 断网恢复后按每批 **≤ 100 条 / ≤ 1 MiB** 低优先级向 **Hub** 幂等回填。支持分片的 Hub 在握手响应中声明 `syncPartVersion: 1`。单条会话事件超过批次预算时，Machine 通过 `hub.machine.sync.part` 依次发送每片最多 512 KiB 的 UTF-8 字节（Base64 编码），分片之间优先发送目录更新。每条连接只暂存一个请求，最多 32 片、合计 16 MiB、60 秒超时。全部到齐且校验通过后才写入并推进游标，断开时丢弃残片。超过重组预算的事件和该会话的后续记录留在本机等待重连重试，其他会话继续传输。客户端快照、历史页或实时事件超过 4 MiB 时省略工具的可选原始输入输出，保留摘要和序号。为兼容旧版 Machine，单条超过 1 MiB 的 `session.tool_call` 或 `session.tool_call.updated` 可独立发送。该帧不得附带机器、项目或会话目录，事件外开销最多 4 KiB，整帧仍受 4 MiB 上限约束。macOS **Client** 原先订阅 **Hub** `events` 时固定传 `excludeMachineIds: [localMachineId]`，现由 [ADR 0042](0042-unified-remote-machine-hub-path.md) 修订为全量订阅并在客户端本地按 `localMachineId` 忽略本机路由，本机回环断开时绝不绕行 **Hub** 回退。
- **差异化节流、按需 Diff 与三级背压**：Token/Thinking 流在生产端按 **50ms 或 2 KiB** 合并成帧，客户端按帧率批量刷新；Diff 不做逐字节推送，仅随事件推送变更文件清单摘要与 `diffHash`，具体文件 Unified/Split Diff 按需 RPC 拉取并按 `diffHash` 本地缓存；机器性能指标仅在客户端开启开关订阅时以 **2–3s** 低频瞬态推送。背压分三级：瞬态流高水位合并/丢弃中间块由权威事件兜底；`pty:<id>` 独立信用窗口流控、超限仅断单路终端流；权威事件流严禁丢帧，超单连接有界缓冲（如 `8 MiB`）时以 `slow_consumer` 主动断连触发客户端重连补帧。
- **写幂等对账与多端并发收敛**：所有带副作用的写 RPC 必带客户端 UUID `clientActionId`（服务端保留 **24 小时**幂等记录），权威用户消息事件回推该 ID 驱动本地唯一允许的 pending 消息气泡原地升格；**Dispatch Proposal** 与 `RuntimeRequest` 审批走服务端原子 CAS，晚到端收到 `already_resolved` 后静默收起弹窗并轻提示「已在另一台设备处理」；经 **Hub** 代理的跨机 RPC 默认 **15s 超时**（含 Worktree 初始化的建会话放宽至 **60s**），目标 **Machine** 中途断线立即返回 `machine_disconnected`。
- **附件分流与 iOS 唤醒快速补帧**：附件走同域 `POST/GET /api/v1/attachments`（跨机会话由目标 **Machine** 在轮次执行阶段异步出站拉取至 `~/.koto/tmp/attachments/` 供 **Harness** 消费，见 [ADR 0042](0042-unified-remote-machine-hub-path.md)；macOS 本机回环直传后后台异步备份至 **Hub**）；限制单附件 **≤ 10 MiB**、每条消息 **≤ 5 个**、粘贴超 **32 KiB** 文本自动转 `text/plain` 附件，按 **Hub 30 天 + 2 GiB LRU / Machine 7 天** 回收并在过期后保留转录元数据占位。iOS 连接恢复策略见下文。APNs 仅推待决审批并设 `apns-collapse-id` 在他端批复或 TTL 过期时联动撤回锁屏横幅，锁屏「拒绝」直调 `POST /api/v1/approvals/quick-decline`（1-RTT），解锁「打开审阅」先 1-RTT 直拉目标审批快照立即呈现 Sheet、再后台并行追平 `lastHubSeq` 与会话流。

## iOS 后台连接与恢复

2026-12-28 确认调整，替代切后台排空在途请求后主动断开的策略。短暂切换应用或锁屏时，即使没有在途请求也保留现有 Hub 连接。遵守系统后台执行限制，不为保活持续唤醒应用，也不假定挂起期间连接仍然有效。

回到前台或网络路径切换时立即核验连接，健康时复用，失效时在网络可用后立即发起重连。弱网断线和 Hub 重启后同样按 [ADR 0020](0020-realtime-session-sync.md) 恢复列表与会话内容。

2026-12-30 补充。连接核验成功且 Hub 纪元一致时，目录持续推进就保留连接，避免较长的事件回放触发重复拨号。目录连续 1 秒没有推进时，先在原连接上从本地序号重新订阅。重新订阅后连续 5 秒没有推进才重连。恢复期间仍按 ADR 0020 保留原画面。
