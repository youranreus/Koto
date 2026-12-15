# 本机审批、停止与异常恢复回放

[任务 #102](https://github.com/youranreus/Koto/issues/102) · [规格 #97](https://github.com/youranreus/Koto/issues/97) · [旧端对照 #89](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391)

2026-12-15 在 macOS arm64、Node 26.15.0、Electron 45.7.0 上验证桌面代码 `9c7845b`。窗口崩溃恢复来自 `7c65146`。本次使用[首轮测试](p3-local.md)的独立临时目录、已登记项目、真实 Machine 与沙盒窗口。模型由测试适配器代替。旧端实测范围见[旧端记录](p0-samples.md)。

## 复现

在有图形会话的 Mac 上，从仓库根目录执行。每个场景会启动新的测试窗口，使用临时 HOME、独立 Electron 配置和随机回环端口。每次启动限时 30 秒，随后关闭临时服务和连接并删除样本目录。测试不会安装应用或注册系统服务。

```sh
set -e
pnpm install --frozen-lockfile
pnpm --filter @koto/desktop build
for mode in allow session always decline stop peer ask text multi; do
  node tests/desktop-local.ts --runtime "$mode"
done
node tests/desktop-local.ts --crash
node tests/desktop-local.ts
pnpm exec vitest run tests/client-runtime.integration.test.ts tests/client-loopback.integration.test.ts --maxWorkers=2
```

## 审批与停止

[窗口驱动](../../apps/desktop/scripts/runtime-ui.cjs)在用户消息出现后等待审批卡，通过界面操作，核对卡片收起、停止按钮消失和会话内的处理结果。[测试适配器](../../tests/fixtures/runtime-ui.ts)记录每次调用和答复，通过另一条回环连接核对会话快照。初次八种场景通过。审查修复后增加多题样本，九种场景复测均通过。每次仅收到一次原始指令 `edit this project`，正式历史只有一条用户消息和一次请求裁决，结束后无活跃回合或待处理请求。

| 样本与操作 | 预期及实测 |
| --- | --- |
| allow · 允许本次 | 收到 accept，result.txt 新建一次，内容与原始指令一致 |
| session · 本会话允许 | 收到 acceptForSession，写入一次 |
| always · 始终允许 | 收到 acceptAlways，写入一次 |
| decline · 拒绝 | 收到 decline，没有写入 |
| stop · 审批期间停止 | 请求取消，适配器收到一次取消，没有写入或追加指令 |
| peer · 卡片可见后由另一条连接拒绝 | 本窗口同步收起卡片并显示拒绝，没有写入 |
| ask · 选 Test only 并提交补充说明 | 收到 env 和 selectedOptionId 均为 test，text 为 review only，没有写入 |
| text · 无选项时自由回答 | 收到 mode 和 text 均为 review only，没有写入 |
| multi · 首题选 Test only 并附言，第二题自由回答 | env 收到 Test only 和 review only，reason 收到 confirm，没有写入 |

[回环集成](../../tests/client-runtime.integration.test.ts)另用实际 Codex 适配器连接测试 app-server。首题的 `env.answers` 收到 `["staging", "review only"]`，次题的 `reason.answers` 收到 `["run tests"]`。这组样本验证了逐题编码和附言传输，表中的 multi 另用测试适配器验证窗口交互。缺题、重复回答同一题和虚构选项均未提交。ACP 权限样本覆盖始终拒绝、两种单次拒绝标识及选项并存时优先单次拒绝。

授权范围测试只验证本次答复传递和执行次数。另一条回环连接模拟第二个客户端，跨设备实测仍待开展。

## 崩溃和恢复

[窗口脚本](../../apps/desktop/scripts/local-ui.cjs)在同一临时服务下强制终止四次 Renderer。草稿阶段首次自动重建，随后在待确认、流式输出和正式回复阶段分别触发连续崩溃保护。测试代答原生警示框，前两次选择重试，最后一次选择关闭。每次重建检查新进程、单窗口和退出菜单。已恢复草稿与模型、待确认状态和流式片段，关闭后窗口数为零。重新启动 Main 并重连，正式内容仍在，前后只执行一次文件写入。普通重启对照也通过。

## 退回编辑与回执核对

审查修复后，在 `e8381c8` 复验[本机状态](../../packages/client-core/src/local.test.ts)、[编辑与确认界面](../../apps/desktop/src/local-recovery.test.ts)及[真实临时 Machine 回环](../../tests/client-loopback.integration.test.ts)。审批窗口与丢回执测试分别执行。

| 前置状态和操作 | 预期及实测 |
| --- | --- |
| 服务明确拒绝首发，切换项目并重启 | 回到原项目仍能编辑正文、模型和粘贴附件，未自动发送 |
| 已写入文件但首发回执丢失，新建客户端重连 | 只读查询目录和会话历史，按操作标识、项目、正文和附件核对，文件只写入一次 |
| 上次完整核对没有找到回执，选择退回编辑 | 先警告可能重复执行。取消后保留待确认状态。确认后再次核对，仍无匹配才恢复草稿，不触发发送 |
| 警告期间收到权威回执 | 保留已确认会话，不重新发送。旧回执不能确认新的手动发送 |
| 历史请求两次失败、只读到部分会话或旧查询晚到 | 保留原操作标识和待确认记录，不能据此退回编辑或授权重发 |

## 干净检出复测

2026-12-15 在本机独立检出 `e8381c8`。冻结安装、类型检查、lint、桌面打包、临时签名严格深度校验、原版 Electron 加载 ASAR 及沙盒检查均通过。九种审批与停止场景、普通重启和崩溃恢复各跑一轮。强制结束渲染进程时 Chromium 报告 GPU `Invalid mailbox`，窗口恢复、菜单重建和文件只写一次的断言仍通过。

112 项聚焦用例通过，含上述两组回环集成的 20 项。全仓 609 项通过，跳过 1 项[真实 agy ACP 测试](../../apps/machine/src/agy-acp.e2e.test.ts)。重新生成协议、令牌和离线 Diff 后工作区干净。构建机保留 `~/Library/Application Support/KotoMigration/P3/20261215-e8381c8/`，在该目录执行 `shasum -a 256 -c SHA256SUMS` 可核对 25 项记录。

Developer ID 签名安装、真实模型、系统授权与警示框人工交互仍待隔离实测，不能据此判定 P3 可自用。
