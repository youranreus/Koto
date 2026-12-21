# T3 Code 如何在工具穿插时保持正文连续

2026-12-21，基于 [ADR 0020](../adr/0020-realtime-session-sync.md) 引用的 T3 Code 版本 `3f4e5a2`。已确认的存储与同步决策见 [ADR 0024](../adr/0024-ordered-timeline-items.md)，展示行为见 [ADR 0023](../adr/0023-shared-session-timeline.md)。

## Koto 在哪里丢失信息

1. [Codex 通知](../../apps/machine/src/harness/codex-adapter.ts#L1561)只把文本交给回调。[客户端](../../packages/client-core/src/session.ts#L297)遇到新工具或思考后另起正文。即使没有子 Agent，也可能拆开同一条消息。截图本身不足以确认某次调用属于哪个线程。
2. [Machine](../../apps/machine/src/session-manager.ts#L3213)在收尾时将整轮累计正文写成一条消息。[草稿协议](../../packages/protocol/src/session.ts#L244)分别保存正文、思考和工具，缺少三者交错的位置。仅调整客户端排序无法恢复这些信息。

## T3 Code 的处理

| 环节 | 源码证据与作用 |
| --- | --- |
| 归属 | [Codex 适配器](https://github.com/pingdotgg/t3code/blob/3f4e5a218213c8885d9fe10f2c4478829385e5fc/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L4760-L4825)从原生条目生成消息与时间线条目的标识。[子任务](https://github.com/pingdotgg/t3code/blob/3f4e5a218213c8885d9fe10f2c4478829385e5fc/apps/server/src/orchestration-v2/Adapters/CodexAdapter.ts#L8318-L8378)有独立上下文和子线程关联。Koto 采用归属识别，另按产品要求隐藏子任务。 |
| 排序 | [位置分配](https://github.com/pingdotgg/t3code/blob/3f4e5a218213c8885d9fe10f2c4478829385e5fc/apps/server/src/orchestration-v2/TurnItemPositionStore.ts#L45-L106)按线程与条目标识查找已有位置。[持久化](https://github.com/pingdotgg/t3code/blob/3f4e5a218213c8885d9fe10f2c4478829385e5fc/apps/server/src/orchestration-v2/ProjectionStore.ts#L3860-L3910)保存条目标识、来源、父项、位置、状态和内容，更新可命中已有条目。 |
| 传输 | [服务端](https://github.com/pingdotgg/t3code/blob/3f4e5a218213c8885d9fe10f2c4478829385e5fc/apps/server/src/orchestration-v2/ThreadStream.ts#L304-L329)仅在同一消息、前缀延续且元数据兼容时把全文更新压成追加片段。[客户端](https://github.com/pingdotgg/t3code/blob/3f4e5a218213c8885d9fe10f2c4478829385e5fc/packages/client-runtime/src/state/orchestrationV2Projection.ts#L646-L683)校验目标与偏移，无法应用时触发重新同步。 |
| 恢复 | [订阅恢复](https://github.com/pingdotgg/t3code/blob/3f4e5a218213c8885d9fe10f2c4478829385e5fc/apps/server/src/ws.ts#L1749-L1769)按同步序号、可重放数量和字节预算选择回放或快照。[客户端](https://github.com/pingdotgg/t3code/blob/3f4e5a218213c8885d9fe10f2c4478829385e5fc/packages/client-runtime/src/state/environmentThreads.ts#L812-L850)只合并目标相同且偏移连续的增量。 |

## Koto 建议方案

沿用 Machine、Hub、Client 的同步链路。Machine 为每轮维护一组有序条目，正文、思考、工具共享排序规则。来源身份决定能否进入主时间线，条目标识决定更新谁，首次出现的位置决定显示在哪，同步序号决定重连补什么。分组和折叠只影响展示。

- 适配器先按会话、来源线程、轮次和原生条目标识定位内容。缺少标识时由适配器根据明确的消息起止信号分配标识，工具到达本身不结束正文。子线程的完成通知不能结束主轮次。必需审批独立路由。
- 复用现有事件存储，记录有序条目的创建、批量更新和结束。保留每项最新内容，快照和历史读取使用同一顺序。无需逐字写库或为每个客户端重建一套排序规则。
- 正文增量带条目标识和偏移量，跨 Swift 与 JavaScript 明确统一计量单位。重复事件去重，发现缺口先补齐，无法补齐时用权威快照校准。最终全文修订原条目，禁止再追加整轮正文。
- 当前没有需要保留的历史会话，直接切换新结构。切换时使旧缓存和旧同步游标失效，避免旧副本回流。

## 验收场景

输入依次为主消息 A「适配」、子线程输出、主工具 B、A「器」、B 完成、独立主消息 C。两端均应显示 A「适配器」、B、C。分别在 B 到达后切换设备、断线重连、结束后重开，并验证重复增量、中文与 emoji 偏移、最终全文纠正、子线程提前结束、停止生成和旧缓存失效。每种路径都要检查正文无重复或丢失、工具无移位、审批仍可处理。
