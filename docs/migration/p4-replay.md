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

## Apple 独立复验（2026-12-15）

在 `ee77fa2` 上，原有 20 步共享回放通过，但额外的两组输入暴露了问题。用两版编译出的 KotoCore 分别回放相同输入。

| 输入 | `ee77fa2` | `b5e1163` |
| --- | --- | --- |
| 跳过第 9 片，将第 10 片的完整草稿延到正式回复 7 与轮次结束 8 之间 | 正式回复和草稿正文同时出现 | 只显示一条正式回复，迟到草稿未恢复 |
| 序号 6 后收到回复 7，频道为 `session:sess-01`，正文所属会话为 `sess-02` | 回复写入 `sess-01`，游标推进至 7 | 无新回复，游标停在 6，原草稿不变 |

`b5e1163` 的共享回放扩展到 27 步，另验证了拒绝跨会话帧后仍能接收同序号的合法回复，下一轮可正常追加文本。内存连接测试验证了序号从 5 跳到 7 时从 5 重新订阅，补齐 6、7 时不重发写请求。活动连接和缓存恢复时的纪元切换测试也通过了。

两版分别用 `git archive` 导出，按 [P0 构建步骤](p0-build.md) 在不含 Node 的 PATH 下测试，不共享 `.build` 或 DerivedData。使用 Xcode 27.3、Swift 6.4.4，Swift 编译并发设为 3，SQLiteLib 复用本机锁定的 `69395d1`。每版均通过 342 项测试，其中 KotoProtocol 22 项、KotoCore 182 项、KotoDesign 131 项、KotoDiffWeb 7 项。

两版 KotoIOS 模拟器构建均包含 arm64 和 x86_64。Xcode 提示 CoreSimulator 1174.21.0 低于 1215.3.0。本次只构建通用模拟器目标，未启动模拟器或更改系统组件。

两版 TestFlight 归档干跑均通过，脚本确认 `dev.koto.ios`、`koto://`、远程通知和 AppIcon 配置。归档内 KotoDiffWeb 离线资源与源码逐项一致。未验证真实签名、上传或推送送达。

本机 `~/Library/Application Support/KotoMigration/P4/` 下的 `20261215-ee77fa2-apple` 和 `20261215-b5e1163-apple` 分别保留回放程序、输入、测试和构建日志。进入对应目录执行 `shasum -a 256 -c SHA256SUMS` 可校验文件。
