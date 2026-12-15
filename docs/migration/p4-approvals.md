# P4 跨端审批与丢回执恢复

对应 [#105](https://github.com/youranreus/Koto/issues/105)、[#97](https://github.com/youranreus/Koto/issues/97) 与 [#89 清单](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 的会话审批和派发裁决。2026-12-15 在 macOS 27.2.1 arm64、Node 26.15.0、pnpm 12.29.0、Vitest 5.1.2 上运行，基于 `f9eb180` 及本次修改。

## 样本和范围

[旧版样本 L45](p0-samples.md) 记录了模拟 Mac 与 iOS 竞争时仅一次裁决生效。新版[双路集成测试](../../tests/client-hub.integration.test.ts)在临时目录启动真实 HubDaemon 和 MachineDaemon，随机回环端口，分别使用直连和经 Hub 代理的两个独立客户端。第二端预置同一项目和会话选择，再单独订阅。两端各自使用独立文件存储。延长 Hub 后台采样间隔以区分主动核对和定时刷新。

[测试适配器](../../tests/fixtures/runtime-ui.ts)收到 `edit this project` 后发起一次权限请求，允许后独占新建 `result.txt`。每例核对客户端状态、适配器答复、文件和设备快照。提示与卡片断言取自桌面 Main 的 LocalDesktop 输出。真实窗口的本机审批另见 [P3 回放](p3-recovery.md)。本组没有操作日常桌面、旧版 Release 或实体 iOS 设备，隔离桌面复验仍待进行。

## 操作和实测

| 操作 | 预期 | 新版实测 |
| --- | --- | --- |
| 两端同时提交，暂缓 Hub 路径的拒绝，使直连批准先到 | 等待裁决时均保留卡片，只批准一次 | 两端收起并显示「权限请求 · 允许本次」，拒绝端提示「权限请求已在另一台设备处理。」文件内容为原指令 |
| 同样提交，暂缓直连批准，让经 Hub 代理的拒绝先到 | 只拒绝一次 | 两端收起并显示「权限请求 · 拒绝」，批准端收到另一台设备已处理提示，未创建文件 |
| 断开代理连接，尝试批准，重连后由直连端停止，代理端提交旧操作并再次点击 | 离线不排队，重连仍待审批，取消后旧操作失效 | 重连时仍有一张卡，随后提示「权限请求已取消。」重复操作未产生 RPC，适配器只收到一次取消，未创建文件 |
| 设备处理批准后在代理客户端丢弃回执，尝试拒绝，再断线重连 | 主动读取权威结果，禁止旧决定，不重放 | 修复前丢回执后仍有一张可操作卡。修复后原调用报告回执丢失，已收起卡片，拒绝在本地被拦截。含重连在内仅一次审批代理写入，文件只创建一次 |

四例均通过。每例的设备快照仅有一条用户消息和一次请求裁决，最终无活跃回合和待处理请求。

[会话请求协议](../../packages/protocol/src/session.ts)只有待处理、已裁决和已取消三种状态，旧操作按请求及所属回合失效。派发请求由 Hub 负责 15 分钟到期。[派发集成](../../apps/hub/src/dispatch/dispatch-e2e.integration.test.ts)和[通知审批集成](../../apps/hub/src/apns/apns-approvals.integration.test.ts)复测了到期、目标离线、并发批准与拒绝、迟到决定及撤回通知。派发卡窗口交互归 [#109](https://github.com/youranreus/Koto/issues/109)。

## 复现及日志

在仓库根目录执行，类型检查通过，聚焦回归输出如下。

```sh
pnpm --filter @koto/client-core typecheck
pnpm exec tsc --noEmit -p tsconfig.json
pnpm exec vitest run tests/client-hub.integration.test.ts tests/client-runtime.integration.test.ts \
  packages/client-core/src/shared-replay.test.ts apps/hub/src/dispatch/dispatch-e2e.integration.test.ts \
  apps/hub/src/apns/apns-approvals.integration.test.ts apps/desktop/src/local.test.ts --maxWorkers=2
```

```text
 Test Files  6 passed (6)
      Tests  62 passed (62)
   Start at  21:14:35
   Duration  5.65s (tests 94%, import 5%, transform 1%)
```
