# M1 本机自举与端到端验收报告

> 本文记录当时的验证结果。Swift 桌面目标及归档入口已移除，当前工程状态见 [M9 切换记录](https://github.com/youranreus/Koto/blob/a9fd9b752ea1edb9f1b0b939af397da44ccccd2e/docs/migration/koto-desktop-m9.md)。

> 关联 Issue：#28（KotoMac 会话内审批、运行控制与本机 `agy acp` 真机自举验收）
> 验收日期：2026-12-11
> 目标仓库：`/Users/reuszeng/Code/Projects/Koto`

## 1. 验收环境

- **OS / 架构**：macOS（Apple Silicon `arm64`）
- **Node.js**：`v26.15.0`（pnpm monorepo）
- **Swift / Xcode**：Swift 6 / macOS 26 SDK（Apple 侧验证均在零 Node PATH `PATH="/usr/bin:/bin:/usr/sbin:/sbin"` 下执行）
- **Antigravity CLI**：`/Users/reuszeng/.local/bin/agy`（version `1.5.28`）

## 2. 端到端自动化验收（Fake ACP 全闭环 + Apple 测试）

### 2.1 `koto-machine` 全链路端到端集成测试

命令：
```bash
pnpm test apps/machine/src/runtime-request.integration.test.ts
```

核心验收用例（全部通过，8/8）：
- **完整 M1 闭环**：`project.register` → `session.create` → `session.prompt` → 流式输出 → 触发 `session/request_permission` 挂起（`status = awaiting_approval`、`pendingRuntimeRequestCount = 1`） → `session.runtime_request.respond (accept)` 原子 CAS 批准 → 回合恢复并完成落盘 → 模拟在审批挂起期间断线并在重连后以 `sessionSeq` 增量补帧 → 验证零丢事件、零重复事件、快照中零幽灵待审批单。
- **双端并发原子 CAS**：两客户端并发审批同一 **Runtime Request**，仅先到者成功，后到者收到 `already_resolved`，所有订阅端收到 `session.runtime_request.resolved` 收起卡片。
- **权限上限硬约束**：`machineConfig.maxRuntimeMode` 与 `project.maxRuntimeMode` 最小值约束（只收紧不放宽），覆盖建会话、发消息、策略切换及已排队回合派发前二次校验。
- **结构化追问（`elicitation`）与授权记忆**：`accept` / `acceptForSession` / `acceptAlways` / `decline` 决策闭环。

### 2.2 Apple 包与 `KotoMac` / `KotoIOS` 构建验证

在零 Node PATH（`PATH="/usr/bin:/bin:/usr/sbin:/sbin"`）下验证：
- `swift test --package-path apple/Packages/KotoProtocol`
- `swift test --package-path apple/Packages/KotoCore`（21/21，新增跨端 `session.runtime_request.resolved` 轻提示、历史快照重放不误报、活跃回合/排队回合断线重连 `turn_draft_snapshot` 无损续接与零重复气泡测试）
- `swift test --package-path apple/Packages/KotoDesign`（10/10，新增 `KotoStrategyPolicy` 双轴上限约束与 `KotoComposerGateState` 执行中排队态门控测试）
- `swift test --package-path apple/Packages/KotoDiffWeb`
- `xcodebuild -project apple/Koto.xcodeproj -scheme KotoMac -destination 'platform=macOS,arch=arm64' build CODE_SIGNING_ALLOWED=NO`（**BUILD SUCCEEDED**）
- `xcodebuild -project apple/Koto.xcodeproj -scheme KotoIOS -destination 'generic/platform=iOS Simulator' build CODE_SIGNING_ALLOWED=NO`

## 3. 本机真窗口回环连接验收（`koto-machine` + `KotoMac.app`）

使用隔离 `KOTO_HOME` 启动真实本机 `koto-machine` 与编译产物 `KotoMac.app`，验证真实回环发现、握手与常驻 WebSocket 链路：

1. 启动 `koto-machine`（`node apps/machine/src/cli.ts`，`KOTO_MACHINE_PORT=0`），在 `$KOTO_HOME/userdata/daemon.json` 写出回环发现信息（`host: 127.0.0.1`、`port: 51008`、`protocolVersion: 1`、`epochId`、`loopbackToken`）。
2. 启动真实 `KotoMac.app`（`/tmp/koto-derived-data/Build/Products/Debug/KotoMac.app/Contents/MacOS/KotoMac`），读取 `daemon.json` 并通过 `ConnectionRouter` 完成 `hello` / `hello_ack` 握手与 `events` 订阅。
3. 通过 `lsof -nP -iTCP:51008 -sTCP:ESTABLISHED` 实测确认双端 `127.0.0.1` TCP 回环连接已建立：
   ```text
   COMMAND   PID     USER   FD   TYPE             DEVICE SIZE/OFF NODE NAME
   node    78179 reuszeng   21u  IPv4 0xed85f1afba8cdced      0t0  TCP 127.0.0.1:51008->127.0.0.1:51009 (ESTABLISHED)
   KotoMac 78192 reuszeng   11u  IPv4 0x68371adea8185110      0t0  TCP 127.0.0.1:51009->127.0.0.1:51008 (ESTABLISHED)
   ```
4. 验收完成后向 `KotoMac` 与 `koto-machine` 发送终止信号并清理临时目录，确认零残留进程。

## 4. 本机真实 `agy acp` 端到端验证结果

命令：
```bash
KOTO_REAL_AGY_E2E=1 pnpm test apps/machine/src/agy-acp.e2e.test.ts
```

实测结果：
- `koto-machine` 成功定位并拉起本机 `/Users/reuszeng/.local/bin/agy`（`agy acp` v1.5.28），完成 stdio JSON-RPC `initialize` 协议握手。
- 调用 ACP `session/new` 时，`agy acp` 返回结构化鉴权错误：
  ```text
  KotoTransportError: Failed to start harness "antigravity": Authentication required
  ```
- **原因说明**：当前本机默认 `antigravity-cli` 配置目录尚未执行交互式 `agy login` 登录（自动化验收环境不绕过也不代签 Google OAuth 交互登录）。
- **人工完成实时真模型自举修改步骤**：
  1. 在终端运行 `agy login` 完成本机 Antigravity CLI 账号授权；
  2. 运行 `KOTO_REAL_AGY_E2E=1 pnpm test apps/machine/src/agy-acp.e2e.test.ts` 验证真实 `agy acp` 建会话与流式回复；
  3. 启动本机 `koto-machine` 与 `KotoMac.app`，登记 `/Users/reuszeng/Code/Projects/Koto` 为 **Project**，新建 **Coding Session**（Harness 选择 `Antigravity`）即可直接对 Koto 仓库进行实时代码修改与会话内 **Runtime Request** 审批。
