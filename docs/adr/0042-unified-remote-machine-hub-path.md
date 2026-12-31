# 桌面端与移动端统一远端 Machine 访问链路

2026-12-31 确认设计，[Spec #200](https://github.com/youranreus/Koto/issues/200) 已发布，尚未实施。覆盖 macOS 桌面 **Client**、iOS 移动 **Client**、**Hub** 与 **Machine**，修订 [ADR 0001](0001-hybrid-topology-and-outbound-wss-transport.md) 与 [ADR 0008](0008-wire-protocol-and-realtime-sync-engine.md) 中桌面端按 `excludeMachineIds` 过滤 **Hub** 事件流及跨机附件同步拉取的旧约定。此前桌面端为每台远端 **Machine** 额外封装虚拟单机连接，并配合 `excludeMachineIds`、`2.5s × 2` 心跳、同步刷新与待确认阻塞订阅，导致弱网下频繁自断、本机活动触发目录重拉并本地拒写，以及未确认消息冻结整条 **Session Timeline**。为让桌面端与移动端对远端 **Machine** 保持同构、轻快且抗抖动的访问路径，统一收敛如下。

## 远端直通 Hub 与全量目录订阅

- **取消桌面端远端虚拟单机连接**：本机 **Machine** 继续通过回环 **Machine Connection** 独占读写，本机回环断开时绝不绕行 **Hub** 回退（沿用 [ADR 0001](0001-hybrid-topology-and-outbound-wss-transport.md)）。访问远端 **Machine** 则与 iOS 完全同构——不再维护每台远端设备的独立握手、关闭重连与「正在连接远端」中间态；只要 **Client** ↔ **Hub** 已连接且 **Machine Presence** 为在线，目录直接消费 **Hub** 快照，读写请求直通 `hub.machine.proxy`。单次只读 RPC 或快照失败仅局部报错重试，绝不拆毁整台远端设备或整条 **Hub** 连接。
- **桌面端改用全量 Hub 事件流并本地分流**：桌面 **Client** 不再在订阅 **Hub** `events` 时传 `excludeMachineIds: [localMachineId]`，改为像 iOS 一样接收连续的全局目录事件流，并在客户端本地忽略 `localMachineId` 的项目/会话路由（同时直接从实时事件读取本机在 **Hub** 上的在线状态，移除 15 秒轮询）。目录刷新完全异步，绝不拦截写请求；任何请求尚未发出线协议前的本地门禁错误一律视为明确失败，绝不落入「结果未知」待确认横幅。

## 双端统一 Hub 保活与切网探活

- **空闲心跳与 15 秒无帧断连**：**Hub** 在 `hello_ack` 中显式下发心跳参数，macOS 与 iOS **Client** 统一采用空闲探活语义——仅在链路空闲时探测，连续 **15 秒** 未收到任何入站帧才判心跳超时（期间收到任意数据帧即重置计数），替代桌面端此前 `2.5s × 2` 的激进断连与 iOS 端因未下发参数导致客户端心跳未启动的分裂状态。
- **切网与唤醒主动探活**：macOS **Client** 监听到网络接口变化或系统唤醒时，复用 [ADR 0008](0008-wire-protocol-and-realtime-sync-engine.md) 的 iOS 恢复语义，立即对现存 **Hub** 连接发起轻量 `hub.status` 探活——连接健康则复用，失效则立刻重连，不再仅在已离线状态才触发重连。

## 发送确认、待确认时间线与跨机附件异步化

- **回执即时确认与时间线不冻结**：远端 `session.prompt` 收到成功回执后立即确认上屏并解除发送态，将 `session.snapshot` 同步放到后台异步追平（与 iOS 一致）。出现真正在途的超时或断连时，沿用 [ADR 0008](0008-wire-protocol-and-realtime-sync-engine.md) / [ADR 0027](0027-unified-message-send-and-working-states.md) 的不自动重发与回执核对规则，但**绝不因待确认记录跳过会话实时订阅**，以保证其他 **Client** 的新进展照常呈现；待确认气泡展示真实 `createdAt` 时间戳。在 `epochId` 一致且目标 **Machine** 支持 `session.prompt.get`（24 小时幂等窗口内）时，直接采信其明确未命中结果，不再被 [ADR 0020](0020-realtime-session-sync.md) 的快照截断预算阻塞「退回编辑」。
- **跨机附件改为轮次执行阶段异步拉取**：远端 **Machine** 处理带 **Attachment** 的 `session.prompt` 时，校验附件元数据后立即落库并返回 RPC 回执（守住 [ADR 0008](0008-wire-protocol-and-realtime-sync-engine.md) 的 15 秒跨机代理超时边界），将从 **Hub** HTTP 拉取附件字节移入异步轮次执行阶段（与 **Harness** 冷启动一致）。若异步下载失败，则明确中止该轮执行并在时间线报错供用户重试或退回编辑，绝不将缺失附件的残缺提示词交给 **Harness**。

## Considered Options

- **保留桌面端远端虚拟 `LocalConnection` 仅做局部补丁**：继续为每台远端 **Machine** 维持 `openMachine` 与独立连接态，只移除目录写门禁和快照拆连。虽改动面略小，但仍会在桌面端保留与 iOS 迥异的远端连接状态机、额外握手 RTT 与假离线心智，故放弃。
- **保留 `excludeMachineIds` 并由 Hub 补发跳过游标**：可在不推送本机目录元数据的前提下修补 `hubSeq` 空洞，但仍需维护两端不同的订阅协议分支与 15 秒本机在线态轮询。全局目录事件不含流式正文与工具载荷，单条仅数百字节，取消过滤后本地分流即可让双端订阅帧完全一致，性价比更高。
- **将含附件的跨机 `session.prompt` 代理超时拉长至 45–60 秒**：与 Worktree 创建类似地放宽超时虽可减少同步下载撞墙，但会破坏控制面快速确认体验（违背远程请求确认 P95 ≤ 1 秒的目标），且弱网下仍会把下载失败放大为长时间未知等待，故改为异步拉取并在失败时显式中止该轮。
- **同步引入 T3 Code 风格的唤醒 150ms 并行竞速替换与请求 1s 无帧探测**：可进一步压缩极端半开连接的恢复尾延迟，但会显著增加双端连接状态机复杂度。先以「15 秒空闲无帧心跳 + 切网/唤醒主动探活」对齐双端，后续视实测数据再按需叠加。

## Consequences

- `GLOSSARY.md` 中 **Machine Connection** 收口为桌面 **Client** 到本机 **Machine** 的本地直连通道；远端可达性仅由「**Client** ↔ **Hub** 连接」与「**Machine Presence**」两项真实事实决定。
- 桌面端与移动端对远端 **Machine** 的目录、发送、保活与待确认时间线行为完全同构；本机 **Machine** 的读写权威、回环直连与禁回退红线不变。
- 带 **Attachment** 的远端 `session.prompt` 确认延迟不再受附件下载耗时拖累，但客户端与时间线需明确呈现轮次启动阶段「附件拉取失败」的失败态与重试入口。
