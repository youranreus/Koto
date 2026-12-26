# iOS 灵动岛实时活动与单轮完成/失败推送通知

2026-12-25 确认方案，对应 [#179](https://github.com/youranreus/Koto/issues/179)。在保留既有锁屏审批推送红线（[ADR-0005](0005-mind-cross-machine-authorization-model.md)）的前提下，为 iOS 26.0 引入单张全局聚合灵动岛（Live Activity）与单轮回复完成/失败 APNs 推送通知。

## 核心决策与权衡

- **Push-to-Start 与前台本地拉起双轨**：借助 iOS 26.0 原生 APNs `liveactivity` Push-to-Start，在 macOS 发起任务时手机锁屏可自动弹出灵动岛；同时保留 iOS 客户端在前台或发消息时查询只读活动快照（`apns.activity.snapshot` / `GET /api/v1/apns/activity`）并在本地兜底拉起灵动岛的能力，以应对远程启动被系统限流或客户端首次授权的边界情况。
- **单张全局聚合卡片**：将所有 Machine 上活跃与近期终态的 Coding Session 及待审批 Dispatch Proposal 聚合到单张全局灵动岛卡片（按「等待审批/等待回复 > 失败 > 运行中/连接中 > 已完成/状态过期」排序，最多展示 5 条），而非按会话创建多张 Live Activity，避免锁屏刷屏及触达 iOS 并发 Live Activity 上限。
- **审批推送与灵动岛防双响分工**：Dispatch Proposal 与 Runtime Request 继续沿用现有高优先级 APNs Alert，保留锁屏「打开审阅 / 拒绝」快捷按钮与 `apns-collapse-id` 跨端撤回能力，绝不在锁屏提供一键批准；灵动岛对审批事件仅发送静默 `update`（不带 `alert`，`apns-priority: 5`）。对于单轮完成/失败事件，若目标设备存在活跃灵动岛且触发 `update`，提醒附着在 Live Activity 的 `aps.alert` 上实现单次响铃；若灵动岛触发 `end` 且设备开启常规通知，则由常规 APNs Alert 响铃、`end` 帧保持静默，避免双重响铃。
- **Mind Session 归属边界**：Mind Session 的单轮完成（`complete`）与失败（`error`）纳入常规 APNs 推送通知，使用动态助理显示名（默认「助理」，不暴露内部词 `Mind`）与隐私中文文案，但不占用灵动岛中的编码会话槽位；仅 Mind 发起的待审批跨机 Dispatch Proposal 进入灵动岛高优先级行。
- **单轮通知跳转（2026-12-26 确认）**：点击指向单个会话的完成或失败通知时，iOS 应唤起 Koto，直接进入对应的 Coding Session 或 Mind Session，并滚动到打开时的最新消息。即使用户正在浏览其他会话，也按本次点击切换。冷启动、后台恢复或网络重连期间保留跳转请求，待数据就绪后自动进入，无需再次点击。多个会话合并为一条提醒时打开会话列表。若已确认目标会话不存在，打开对应列表并提示「该会话已不存在」。
- **灵动岛点击目标**：卡片的排序反映待处理事项的优先级，首行可能与发出提醒的会话不同。Hub 在带提醒的实时活动更新或结束时通过 `content-state.alertURL` 指定整张卡片的跳转目标，遵循上述单条与合并规则。静默更新沿用原有首行与默认链接逻辑。展开后点击某行始终打开该行对应的内容。
- **单轮完成与 Settled 严格解耦**：单轮完成通知仅在实时同步批次（非 `backfill`）中主 Agent 产出非空可见回复、非手动停止、非 Subagent 子轮次、非已 Settled 会话且终态距今不超过 2 分钟时触发，且不改变会话的 Settled 状态；用户将会话标记为 Settled 后立即从灵动岛移除，取消 Settled 不会重推旧结果。
- **锁屏隐私与偏好粒度**：完成/失败推送正文固定为「已完成 · <项目名>」「执行失败 · <项目名>」（助理会话为「已完成」「执行失败」），绝不暴露回复原文。客户端按设备维度向 Hub 同步三项开关：`notificationsEnabled`（设备通知）、`onlyWhenNeeded`（仅在需要我时通知：静默完成通知，保留审批/提问/失败）与 `liveActivitiesEnabled`（灵动岛实时更新）。

## 范围边界

本次不包含 iOS 主屏/锁屏静态小组件与 App Group 共享存储、不引入跨端 macOS 桌面焦点静音（仅保留 iOS 前台同会话静默抑制），也不支持锁屏正文预览或锁屏快捷回复。
