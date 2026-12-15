# 本机首轮会话的隔离回放

[任务 #101](https://github.com/youranreus/Koto/issues/101) · [规格 #97](https://github.com/youranreus/Koto/issues/97) · [旧端对照项 #89](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391)

2026-12-15 在 macOS 27.2.1 arm64、Node 26.15.0、Electron 45.7.0 首次验证应用版本 `40e2b14`，审查修复后用干净检出的 `2cae427` 复测。以下结果对应后者。本记录仅覆盖开发版 Electron 与临时 Machine 的交互。旧端实测范围见[对照记录](p0-samples.md)，不能据此判定 P3 可自用。

## 复现

在有图形会话的 Mac 上，从仓库根目录执行。聚焦测试和真实窗口分开执行，避免在普通测试中打开应用。

```sh
pnpm install --frozen-lockfile
pnpm --filter @koto/desktop package:mac
pnpm --filter @koto/desktop smoke:package
pnpm exec vitest run tests/client-loopback.integration.test.ts packages/client-core/src apps/desktop/src --maxWorkers=2
node tests/desktop-local.ts
```

[测试入口](../../tests/desktop-local.ts) 在私有临时目录创建 Machine、回环随机端口和已登记的 project。关闭 Hub 自动连接、外部工具自动探测和 shell 环境读取。Codex 使用测试适配器，模型为 Test model。[窗口驱动](../../apps/desktop/scripts/local-ui.cjs) 使用原版 Electron，重定向该进程的用户目录与配置目录，加载已构建的 Main、Preload 和 Renderer。保留真实 IPC、沙盒、目录检查、传输与持久化。每次启动限时 30 秒，结束后释放临时实例和目录。

## 操作与证据

| 入口和操作 | 预期 | 本次结果 |
| --- | --- | --- |
| 首次进入，点击「稍后设置」再「继续设置」 | 允许跳过并重新进入 | 通过，显示「连接本机」 |
| 点击「连接本机」并选择 project | 仅显示本临时服务的项目，工作目录与实际项目一致 | 通过，界面目录和适配器收到的目录均为临时 project |
| 选择 Codex、Test model，发送 edit this project | 创建会话并传递选中的模型及原文 | 通过，适配器收到 fixture，文件内容与首条消息一致 |
| 等待回复分片与写入步骤 | 正式回复之前即能读到 writing 和 write file | 通过，只有窗口确认两者已显示后，适配器才继续输出 |
| 工具结束后继续收到分片 | 工具前后的两段文字分别保留原位 | 通过，逐项核对用户原文、`writing`、`已完成 · write file`、` done`，再允许测试工具结束回合 |
| 完成首轮 | 保留一条用户消息、一条已完成步骤、一条完整答复 | 通过，逐项比对消息顺序和正文，最终答复为 writing done |
| 关闭进程，以同一临时目录重启，再点击「重新连接」 | 恢复原目录和会话，不重发 | 通过，两次启动合计一次调用，result.txt 独占创建一次 |
| 回环验证失败、未知创建回执、重复分片、已建会话订阅失败 | 写入失败关闭，保留未知状态，分片去重，已建会话只重取 | [客户端测试](../../packages/client-core/src/local.test.ts)及[回环集成](../../tests/client-loopback.integration.test.ts)通过，含发出前持久化操作标识 |

在 `06ee971` 首次启动时，完整答复错误地排在工具步骤之前，窗口断言失败。修复后，流式阶段按工具边界分段，正式消息到达后以权威记录为准。首次完成和重启后均按用户消息、工具步骤、完整答复的顺序逐条核对。

本次输出摘录如下。

```text
Test Files  10 passed (10)
Tests  67 passed (67)
Local desktop UI verified: first
Local desktop UI verified: reopen
Desktop local first turn passed, one edit across two launches
```

## 审查后全仓复测

在 `2cae427` 的干净副本执行冻结安装、`pnpm typecheck`、`pnpm lint` 和 `pnpm exec vitest run --maxWorkers=2`。全仓 560 项通过、1 项跳过。重新运行 `pnpm protocol:codegen`、`pnpm design-tokens:codegen` 和 `pnpm diff-web:build` 后，无跟踪文件差异或未跟踪文件。

原版 Electron 加载包内 ASAR 的沙盒检查通过，Main 拒绝非法请求。ASAR 的 SHA-256 为 `f09bc702f57960d497a0aed57b47bcf0ca70740e914f78141694e8b51e96b9e5`。本机的 `~/Library/Application Support/KotoMigration/P3/20261215-2cae427/` 保留了命令退出码、上次失败和本轮通过的窗口日志、聚焦和全仓回归记录。进入该目录运行 `shasum -a 256 -c SHA256SUMS` 可复核全部 16 项。

## 待隔离系统复验

本次选择预先登记的项目，未操作系统原生目录选择器。仍须在隔离测试 Mac 上实测 Developer ID 安装、启用内嵌服务、等待批准与授权、选择实际目录、使用真实编码工具并核对文件变化。需另按 #102 和 #103 记录审批、停止、断线和丢回执场景。测试适配器没有使用真实模型或个人凭证。
