# P4 会话共享回放

对应 [#104](https://github.com/youranreus/Koto/issues/104)、[#97](https://github.com/youranreus/Koto/issues/97) 的共享回放和 [ADR 0008](../adr/0008-wire-protocol-and-realtime-sync-engine.md)。2026-12-15 在 e8381c8 的独立副本上使用 Node 26.15.0、pnpm 12.29.0 和 Swift 6.4.4。回放使用内存连接，没有安装应用、注册服务或访问真实账户。签名包、Hub 双路断线和离线冷启须分别验收。

两端从 [golden-vectors.json](../../packages/protocol/fixtures/golden-vectors.json) 的 `coding_session_active_turn_with_draft` 开始，逐步比对 `clientReplay.steps[].expect` 的连续序号、草稿正文、待审批数和正式回复列表。Swift 使用 KotoStore 和 ConnectionRouter，TS 使用 LocalClient 和 transport 握手。下表的旧行为指修复前的共享 Swift 库，没有实测冻结桌面应用。

| 输入与操作 | 修复前观察 | 预期与本次两端实测 |
| --- | --- | --- |
| 序号 4 的活动轮次收到新分片、重复分片、跨会话和跨轮次分片、较旧草稿 | Swift 串入无关正文或回退草稿 | 只追加一次，持久游标仍为 4 |
| 同轮从分片 8 跳到 10，再收到分片 10 的完整草稿及冲突副本 | 两端都忽略首份完整快照，正文缺少第 9 片的 ` here` | 只在有缺口时用同序号全文补齐，冲突副本不回退正文。持久游标仍为 4，轮次结束后不能复活草稿 |
| 本端选择允许一次，模拟请求超时，另一端拒绝的权威事件 5 到达两次 | 未单独复测旧版超时 | 超时后保留审批，事件到达后消失。仅发送一次用户发起的请求，后续补帧禁止自动审批、创建、发送或取消 |
| 先到 7，再补 6、7，重复 7 | Swift 提前显示回复并跳过 6 | 从 5 订阅，按序收取 6、7，正式回复仅一条并清空草稿 |
| 轮次结束 8 后迟到文本 | Swift 重新显示草稿 | 不恢复已结束的草稿 |
| 用快照 12 替代历史，再投递旧 7 和不同纪元的事件 | 未单独复测旧版 | 只保留快照回复，不推进游标。TS 检查重订阅，Swift 另由 KotoStoreTests 覆盖已连接时换纪元恢复 |
| 事件含附加字段，工具状态和审批决定使用未知值 | 沿用现有解码约定 | 两端均接受附加字段。TS 的 Zod 枚举拒绝未知值，Swift 保留为 `.unknown`。这里只验证解码，没有用未知值发起审批 |
| 握手返回主版本 99 | 沿用现有握手约定 | 连接关闭，错误不可重试，只发送 hello，无业务 RPC |

## 本地复验

从仓库根目录运行。Swift 步骤的 PATH 中无需 Node。

```sh
pnpm exec vitest run packages/client-core/src/shared-replay.test.ts --maxWorkers=2
swift test --package-path apple/Packages/KotoCore -j 2 --filter SharedReplayTests
swift test --package-path apple/Packages/KotoProtocol -j 2
```

本次 TS 回放 3 项、Swift 回放 4 项通过。完整 KotoCore 182 项、KotoProtocol 22 项通过。断言失败时使用输出中的步骤序号和帧名定位对应样本。
