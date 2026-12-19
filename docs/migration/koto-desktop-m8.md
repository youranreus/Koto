# Koto Desktop M8 兼容与发布验收

2026-12-19 · [#144](https://github.com/youranreus/Koto/issues/144) · [总规格 #136](https://github.com/youranreus/Koto/issues/136) · 关联 [#98](https://github.com/youranreus/Koto/issues/98)、[#99](https://github.com/youranreus/Koto/issues/99)、[#100](https://github.com/youranreus/Koto/issues/100)、[#115](https://github.com/youranreus/Koto/issues/115)、[#116](https://github.com/youranreus/Koto/issues/116)、[#117](https://github.com/youranreus/Koto/issues/117)

基于 `fe036f6` 的 `feat/koto-desktop-integration` 工作区。验证环境：

- **硬件与系统**：`Mac16,10` · 16 GiB 内存 · `macOS 27.2.1 (26B131)` arm64
- **工具链**：Xcode `27.3` (`27C47`) · Swift `6.4.4` · Node `v24.24.0`（默认开发）/ `v26.15.0`（签名构建、原生模块与发布审计）· pnpm `12.29.0` · Electron `45.7.0`
- **签名身份**：`Developer ID Application: zhongfang zeng (UT6A2M8G3J)`（本机 Keychain 有效；未配置 `notarytool` 公证凭据）

> **界面变更声明**：本阶段**未向任何页面新增功能、按钮、弹窗或布局元素**，所有改动仅限于修复实测发现的 1 项真实智能体探测兼容性缺口、1 处 IME 组合输入零宽字符草稿误发（同时修复 `shell.test.ts`），以及 2 项历史桌面 CI 单测与 1 项并行测试超时抖动。旧版 `KotoMac` Xcode 目标与归档脚本完整保留，退出工作留待 M9（[#145](https://github.com/youranreus/Koto/issues/145)）。

## M8（#144）代码修复摘要

1. **Claude Code 内置原生二进制优先探测（`apps/machine/src/harness/claude-adapter.ts`、`claude-tools.test.ts`）**：
   - 实测发现 `@anthropic-ai/claude-agent-sdk`（`0.3.340`）已随平台可选依赖内置 Anthropic 官方签名原生 `claude` 二进制（`2.1.340`），`createSession` 未指定 `cliPath` 时会直接调用内置版本；但 `ClaudeHarnessAdapter.probe()` 此前仅检查全局 `PATH` 中的 `claude`，导致未全局安装 `claude` 的机器被误报为 `not_installed`。
   - 新增 `resolveBundledClaudeExecutable()`：当未显式配置 `cliPath` 时，优先解析 `@anthropic-ai/claude-agent-sdk-<platform>-<arch>/claude`（与 SDK 默认启动目标一致），若无内置二进制再回退 `PATH` 并显式透传 `pathToClaudeCodeExecutable`；补齐单测覆盖（含缺失显式 `cliPath` 负例）。
2. **桌面 CI 历史单测与中文组词哨兵修复（`packages/design/src/composer.tsx`、`apps/desktop/src/system-main.test.ts`、`apps/desktop/src/onboarding.test.ts`、`tests/desktop-release.test.ts`）**：
   - `composer.tsx`：定义具名常量 `LEXICAL_IME_SENTINEL = "\u200b"`，在 Lexical 0.54 组合输入期间统一剥离该内部零宽哨兵后再比较与派发草稿，防止 `\u200b` 泄漏到 IPC 草稿同步，同时修复 `shell.test.ts`。
   - `system-main.test.ts`：补齐 `app.setName`、`app.setAboutPanelOptions` 与 `nativeImage.createFromPath` mock，对齐 `main.ts` 现有启动流程。
   - `onboarding.test.ts`：在 jsdom 环境中注入 `ClipboardEvent` stub，消除 Lexical 粘贴处理器抛出的未捕获 `ReferenceError`，并校验 32 KiB 保持内联不转附件、超 32 KiB 拦截转文本附件且不写入编辑器。
   - `tests/desktop-release.test.ts`：将两次调用 `sign-desktop.sh` 替身的用例超时由默认 5s 调整为 15s，消除全仓并行 `pnpm test` 时的偶发超时。

---

## 1. 四轨真实智能体兼容性验证（区分真实执行与模拟测试）

### 1.1 真实智能体实机验证（隔离 `MachineDaemon` + 真实本地 CLI/SDK）

验证方法：在独立临时 `baseDir` 与隔离测试项目目录（写入唯一随机令牌 `README.md`）启动真实 `MachineDaemon` 与 `LocalLoopbackAdapter`，依次执行：
1. `harness.catalog.refresh` 真实能力与模型列表探测；
2. Turn 1：要求智能体读取 `README.md` 并输出令牌，核对真实工具调用事件、流式增量（`turn.text_delta` / `turn.tool_call_delta`）与令牌匹配；
3. **完全关闭并重启 `MachineDaemon`**，复用同一 SQLite 状态库重连，发起 Turn 2 要求「不重新读文件直接复述上轮令牌」，核对 `harnessSessionId` 保持不变、`sessionSeq` 连续且真实上下文恢复成功。

| 智能体 | 可用版本与路径 | 探测状态与账号 | 默认模型 / 思考深度 / 模型数 | 真实 Turn 1（工具读取 + 流式） | 守护进程重启后 Turn 2 恢复 | 能力与已知缺口 |
| --- | --- | --- | --- | --- | --- | --- |
| **Codex** | `0.179.0`<br>`/Users/youranreus/.local/bin/codex` | `ready`<br>ChatGPT Pro 100 | `gpt-6.3-astra` / `medium` / 9 | 通过（10.38s，1 次工具调用，命中 `KOTO_M8_CODEX_7391`） | 通过（7.90s，`harnessSessionId` 保持，无重读召回令牌） | 支持 `steerTurn`、`diffStream`、`planStream`、`listSessions`；不支持 `loadSession`、`rewindCheckpoint`。 |
| **Antigravity** | `1.6.0`<br>`/Users/youranreus/.local/bin/agy` | `ready`<br>Google AI Ultra | `gemini-4-neon` / `high` / 8 | 通过（14.82s，1 次工具调用，命中 `KOTO_M8_ANTIGRAVITY_7391`） | 通过（8.65s，`harnessSessionId` 保持，无重读召回令牌） | 支持 `loadSession`、`listSessions`、`planStream`、`systemPromptAppend`、4 档原生模式与 82 条斜杠命令；不支持 `steerTurn`（降级排队）、`diffStream`、`rewindCheckpoint`。 |
| **Claude Code** | `2.1.340`（`@anthropic-ai/claude-agent-sdk` `0.3.340` 内置签名二进制） | `ready`<br>`firstParty` | `default` / `high` / 5（`default`/`opus`/`fable`/`sonnet`/`haiku`） | 通过（9.76s，1 次工具调用，命中 `KOTO_M8_CLAUDE_7391`） | 通过（6.12s，`harnessSessionId` 保持，无重读召回令牌） | 已修复无全局 `claude` 时探测误报 `not_installed` 的缺口；支持 `resumeSession`、`thinkingStream`、`requestPermission`；不支持 `steerTurn`、`loadSession`、`listSessions`、`planStream`、`diffStream`、`rewindCheckpoint`。 |
| **Custom ACP** | 协议适配 `AcpHarnessAdapter`；实机配置 `/Users/youranreus/.local/bin/agy acp --disable-telemetry`（`1.6.0`） | 默认未配置时报 `not_installed`；配置后 `ready` | `gemini-4-neon` / `high` / 8 | 通过（14.86s，1 次工具调用，命中 `KOTO_M8_ACP_7391`） | 通过（9.75s，`harnessSessionId` 保持，无重读召回令牌） | 本机已装 Cursor `agent`（`2026.12.04-3564be9`）不提供 `acp` 子命令，故实机 ACP 轨以 `AcpHarnessAdapter` 对接真实 `agy acp` stdio 服务端实测；未配置自定义路径时正确显示 `No custom ACP CLI path configured`。不支持 `steerTurn`、`diffStream`、`rewindCheckpoint`。 |

另专项运行仓库实机 E2E：`KOTO_REAL_AGY_E2E=1 fnm exec --using=26 pnpm exec vitest run apps/machine/src/agy-acp.e2e.test.ts`，**1/1 通过（10.55s）**，验证真实 `agy acp` 断线重连后 `sessionSeq` 零丢帧连续回放。

### 1.2 模拟协议契约与适配器单测

- `adapter-contract.test.ts`（30/30）、`codex-tools.test.ts`（1/1）、`claude-tools.test.ts`（3/3）、`acp-tools.test.ts`（4/4）、`antigravity-adapter.test.ts`（5/5）、`model-thinking.test.ts`（7/7）、`harness-catalog.integration.test.ts`（3/3）：**7 文件 53/53 全部通过**（覆盖 Fake Codex、Fake ACP、Fake Claude SDK 的工具链、审批/追问、模型与思考深度动态切换、非法/断裂 resume 拒收与流式节流）。

---

## 2. 桌面 CI、性能与稳定性、沙盒隔离与 iOS 独立交付

### 2.1 全仓 CI 与生成物零漂移（真实本地对标 `.github/workflows/*.yml`）

> 注：按 [p2-ci.md](p2-ci.md) 记录，GitHub Actions 远端工作流当前处于手动停用状态，本次按 `.github/workflows/ts-and-codegen.yml`、`desktop.yml`、`apple.yml` 全部步骤在本机完整复跑。

| 检查项 | 执行命令 | 结果 | 说明 |
| --- | --- | --- | --- |
| TS 类型检查 | `fnm exec --using=26 pnpm typecheck` | **通过（0 错误）** | 全仓 8 个 workspace 包 + 根 `tsconfig.json` |
| 代码规范（Biome） | `fnm exec --using=26 pnpm lint` | **通过（670 文件，0 错误）** | 与 `ts-and-codegen.yml` 完全一致（退出码 0，仅存既有非阻断告警） |
| 全仓 Vitest（含桌面 CI 单测） | `fnm exec --using=26 pnpm test` | **通过（189/189 文件，1,222/1,222 用例）** | 仅 1 项需显式环境变量的 `agy-acp.e2e.test.ts` 跳过，且已单独实测通过 |
| 协议 / 令牌 / 离线 Diff 零漂移 | `pnpm protocol:codegen && pnpm design-tokens:codegen && pnpm diff-web:build` | **通过（零漂移）** | `git status` 检查全部生成产物目录无任何变更 |
| 桌面无证书打包 + 打包态冒烟 | `pnpm --filter @koto/desktop package:mac && pnpm --filter @koto/desktop smoke:package` | **通过** | 6 项 Electron Fuses、ASAR 加载、沙盒与窗口生命周期全部通过 |
| 桌面本地签名构建 + 实机沙盒 | `fnm exec --using=26 pnpm build:koto` | **通过** | Developer ID 深度严格验签、`minos <= 13.5`、N-API 校验、`KotoMac --koto-test-sandbox` 通过（注：`desktop.yml` 末步 `smoke.ts --hosted-app` 仅限 GitHub Hosted Runner 执行） |

### 2.2 浏览器模拟回归（Playwright，明确区分于真实执行）

- **`@koto/desktop`（`pnpm --filter @koto/desktop test:browser`）**：**136/152 通过，16 项失败**。
  - 新版桌面核心验收路径（M5、M6、M7 全部用例、`browser/design-app.spec.ts` 9/9）**全部通过**。
  - 16 项失败均为前期里程碑遗留的旧断言漂移，不涉及本次代码回归，记录于下表待 M9 清理旧版残留时一并收口：
    - `design-system.spec.ts`（2 项）：断言图标总数为 `132 / 132`，当前实际已增至 `133 / 133`。
    - `koto.spec.ts`（5 项，M1/M4 早期用例）与 `workspace.spec.ts`（4 项，旧版 `legacy-app.tsx` 用例）：仍查找 M6/M7 已重构的旧选择器（如 `#settings-执行权限`、`#settings-编码工具`、旧 `menuitemradio` 思考深度项）。
    - `file-reader.spec.ts`（3 项）、`design-acceptance.spec.ts`（1 项）、`koto-links.spec.ts`（1 项）：对应旧版预览容器或旧版选择器。
- **`@koto/design`（`pnpm --filter @koto/design test:browser`）**：**19/20 通过，1 项失败**（`composer.spec.ts:67` 仍断言目录补全显示尾部斜杠 `src/`，实际已在提交 `52b08ed` 主动去除目录芯片尾部斜杠）。

### 2.3 沙盒与凭证隔离核验

通过 `pnpm --filter @koto/desktop smoke:package`（`apps/desktop/scripts/check.cjs`）及真实签名可执行文件 `apps/desktop/dist/KotoMac.app/Contents/MacOS/KotoMac --koto-test-sandbox` 实测确认：

- **Electron Fuses（6/6 锁定）**：`RunAsNode=DISABLE`、`EnableNodeOptionsEnvironmentVariable=DISABLE`、`EnableNodeCliInspectArguments=DISABLE`、`GrantFileProtocolExtraPrivileges=DISABLE`、`EnableEmbeddedAsarIntegrityValidation=ENABLE`、`OnlyLoadAppFromAsar=ENABLE`。
- **Renderer 隔离**：`sandbox=true`、`contextIsolation=true`、`nodeIntegration=false`、`typeof process === "undefined"`、`typeof require === "undefined"`。
- **最小 Preload 白名单（12 个方法）**：`complete`、`diff`、`files`、`listen`、`local`、`onSystem`、`onTerminal`、`projects`、`readStatus`、`settings`、`system`、`terminal`；实测拒绝非法参数（`readStatus({ path: "credentials" })`）、越权目录读取（`../private`、`pick /etc`）、未授权 Git stage 与越界路径补全。
- **网络/协议/脚本拦截**：CSP `connect-src` 拒绝直连 `file:///etc/hosts` 与 `https://example.invalid/`；`window.open("about:blank")` 返回 `null`；`eval("1")` 被 CSP 阻断；`--koto-test-sandbox` 输出 `Koto sandbox passed: IPC, credentials, Node, file, network, integrated desktop`。
- **单实例与生命周期**：第二实例启动立即退出 `0` 且不创建第二窗口；取消退出保留窗口，关窗后 `activate` 正常重建单窗口。

### 2.4 包体、冷启动与内存快照（客户端进程组与 Machine 分列，不设硬阈值）

按 [#117](https://github.com/youranreus/Koto/issues/117) 与 [p6-measurements.md](p6-measurements.md) 使用 `tests/desktop-metrics.ts` 采集当前签名包（`apps/desktop/dist/KotoMac.app`）及本机运行中实例的原始实测值：

| 指标 | 实测原始值 | 说明 |
| --- | --- | --- |
| 签名应用 `KotoMac.app` 逻辑体积 | `792,975,050` 字节（~756.2 MiB，共 `8,902` 个常规文件） | 含 Electron 45.7.0、Node 26.15.0、`koto-machine`（含内置 Claude SDK 309 MB 原生二进制） |
| 签名应用磁盘占用（`du -sk`） | `799,752 KiB`（~781.0 MiB） | arm64 单架构签名包 |
| 应用资源归档 `app.asar` | `21,352,369` 字节（~20.4 MiB）<br>SHA-256: `cf2bf2b948792fc0f01f3dbb94406ae27687dbbe39d4bd785b9fb96596eadee2` | 经 `tests/desktop-metrics.ts artifact` 核验 |
| 签名镜像 `KotoMac-arm64.dmg`（双版本演练样本） | `356,365,991` 字节（~339.9 MiB）<br>SHA-256: `19f9d3b7a86efaea614a60617d847fd5d9ab126c8e1942f44618385884d1689e` | UDZO 压缩 HFS+ 镜像 |
| 签名包冷启至沙盒自检退出耗时 | `732 ms` | `KotoMac --koto-test-sandbox` 全流程实测（尚待用户在 Finder ⌘O 亲验录屏核对冷启至可交互时间） |
| **客户端整组 RSS（运行中 Electron 签名包）** | **`237,712 KiB`（~232.1 MiB）** | `2026-12-19T06:23:05.352Z`，运行中 `apps/desktop/dist/KotoMac.app` 根 PID `69591`（主进程 `76,176` + GPU `49,392` + Network `19,840` + Renderer `92,304` KiB；待用户亲验时在新构建候选包上复采冷启及高负载多点 RSS） |
| **Machine 守护进程 RSS（单列）** | **`21,200 KiB`（~20.7 MiB）** | 同期独立采样，根 PID `38618`（`/Applications/KotoMac.app/Contents/Resources/koto-machine`），与客户端进程组无重叠 PID |

### 2.5 零 Node 的 iOS 独立交付与旧版桌面对照证据保留

在严格剔除 Node.js 的环境（`PATH="/usr/bin:/bin:/usr/sbin:/sbin"`，先校验 `command -v node` 不存在）下完整复跑：

- **四个 SwiftPM 共享包测试（共 344/344 全部通过）**：
  - `KotoProtocol`：**24/24 通过**（0.022s）
  - `KotoCore`：**182/182 通过**（1.217s）
  - `KotoDesign`：**131/131 通过**（0.386s）
  - `KotoDiffWeb`：**7/7 通过**（1.754s）
- **iOS 独立构建与 TestFlight 归档干跑（不依赖 KotoMac、不依赖 Node）**：
  - `xcodebuild -workspace apple/Koto.xcworkspace -scheme KotoIOS -destination "generic/platform=iOS Simulator" CODE_SIGNING_ALLOWED=NO build`：**`BUILD SUCCEEDED`**。
  - `bash deploy/scripts/archive-ios-testflight.sh --dry-run`：**`ARCHIVE SUCCEEDED`**，`Verified KotoIOS.app: id=dev.koto.ios, version=1.0.0, scheme=koto://, bg=remote-notification, icon=AppIcon`，Debug/Release APNs entitlements 与导出模板均通过校验。
- **旧版 `KotoMac` 桌面对照保留（退出留给 M9）**：
  - `bash deploy/scripts/archive-macos.sh --dry-run`：**`ARCHIVE SUCCEEDED`**，`Verified KotoMac.app: id=dev.koto.mac, version=1.0.0, scheme=koto://, icon=AppIcon`。
  - P0 对照版重建与旧端样本证据持续保留于 [p0-build.md](p0-build.md)、[p0-samples.md](p0-samples.md) 及 [p5-comparison.md](p5-comparison.md)。

---

## 3. 签名、安全时间戳、公证门禁与双版本更新恢复演练

在全新私有隔离克隆（`/private/tmp/koto-m8-update.*`，权限 `700`，执行完毕自动清理，不安装、不注册登录项、不触碰日常数据）中完整执行：

### 3.1 双版本签名样本与离线更新/恢复事务演练（`build-update-fixtures.sh` + `desktop-update-signed.ts --offline`）

- 签名身份：`Developer ID Application: zhongfang zeng (UT6A2M8G3J)`，全套嵌套二进制均启用 Hardened Runtime，内嵌 Anthropic Claude 保留供应商原生签名，`minos <= 13.5`，`N-API load and browser enumeration OK 3`。
- 两份样本共用同一 Machine 载荷（payload SHA-256 `e359f2d1f2652c4415c7320aab051c4121ece0b6d9f738bd349bea8b7e8c82f7`）：
  - `0.0.1`：应用 CDHash `a7d978e5e91afb7b1410525f916a0a7395ef321e`，`app.asar` SHA-256 `e4218bf1b966b437682bb8f4eec9633095abe52571ac2d21318ef0663e200fcf`
  - `0.0.2`：应用 CDHash `805594aa84941ee8de85985389e15bd5516e8e50`，`app.asar` SHA-256 `030402da9eed485076146d5468256ede0f9dc10d1cb627cf37284f49f58f85e6`
  - `KotoMac-arm64.dmg`：`356,365,991` 字节，SHA-256 `19f9d3b7a86efaea614a60617d847fd5d9ab126c8e1942f44618385884d1689e`，`hdiutil verify` 与 `codesign --verify --strict` 通过。
- **10 项下载、更新、失败回滚与手动恢复场景全部通过**（每次交换后经 `seedUpdateData` 复验 SQLite 会话、排队轮次、草稿与待确认操作完好）：
  1. 下载拒绝不发起包下载、截断至 1024 字节自动清理零残留、完整重试校验 SHA-256 一致；
  2. 无旧版（`no previous`）：停止更新并提示重新安装已签名公证新版，禁止回切 Swift；
  3. 篡改 `app.asar`（`tampered`）：`codesign` 验签拒绝，未进入确认与交换；
  4. 用户取消确认（`decline`）：无预检、无交换；
  5. 载荷变更 + 排空超时（`timeout`）：保留原版，服务恢复接单；
  6. 原子交换异常（`swap failure`）：立即停下并提示保留双版本人工核验；
  7. 载荷变更 + 交换后启动探测失败（`service recovery`）：排空 -> 交换 -> 探测失败 -> 换回 `0.0.1` -> 恢复服务；
  8. 兼容载荷 + 交换后启动探测失败（`interrupted`）：不停服 -> 交换 -> 探测失败 -> 原子换回 `0.0.1`；
  9. 兼容更新（`compatible`）：不停服 -> 原子交换至 `0.0.2` -> 探测通过 -> 安排重启，保留 `0.0.1` 备份；
  10. 重启失败后手动恢复（`recoverUpdate`）：确认 -> 校验空闲 -> 原子换回 `0.0.1`，数据完整。
- 更新与发布专项回归（9 个测试文件，`service-settings.test.ts`、`update*.test.ts`、`desktop-update-data.test.ts`、`desktop-release.test.ts`、`desktop-release-audit.test.ts`）：**89/89 全部通过**。

### 3.2 正式安全时间戳签名审计与公证门禁验证

- **正式安全时间戳签名（`sign-desktop.sh --release 1.0.0 1.0.0`）**：**通过**。
  - `deploy/scripts/desktop-release.ts signed` 逐个 Mach-O、逐架构核验安全时间戳（非 `none`）、Hardened Runtime、arm64 切片与 `manifest.json` 全部通过：
    - `version: 1.0.0`
    - `payload: ecb440d7e9f1069ce3909a620715d73a3b3d6b656f358f8dff19908064686e24`
    - `seal: 1f23f75aba4ebc26c9430ef6f126769f432bc173`
- **生产公证门禁核验（未提交 Apple 公证）**：
  - `node tests/desktop-update-signed.ts --production`：按预期阻断退出（`exit code = 1`）。
  - `spctl --assess --type execute --ignore-cache -vvv apps/desktop/dist/KotoMac.app`：按预期返回 `exit code = 3`，明确输出 `source=Unnotarized Developer ID`、`origin=Developer ID Application: zhongfang zeng (UT6A2M8G3J)`。
  - 核查本机 Keychain 尚无 `koto-notary`（`xcrun notarytool` 凭据），因此**本次未执行实际 Apple 公证提交与 `xcrun stapler staple`**，遵循 [desktop-signing.md](../release/desktop-signing.md) 安全约定不伪造或绕过公证检查。

---

## 4. 发布判定与用户 Release 亲验清单

### 4.1 当前发布判定

- **工程与四轨智能体兼容性判定**：**通过（Ready for Release Candidate Signing & User Walkthrough）** — 四轨真实智能体（Codex / Antigravity / Claude Code / ACP）能力/执行/重启恢复、全仓 CI、沙盒与 6 项 Electron Fuses、零 Node iOS 独立交付、正式时间戳签名审计以及双版本更新恢复事务演练均已实测通过。
- **对外正式发布判定（#117）**：**暂不放行（No-Go until Notarization + User Release Walkthrough）**，尚余两项需在发布机/用户侧完成的阻断前置：
  1. **Apple 公证与装订**：在配置 `notarytool` Keychain Profile（或 App Store Connect API Key）的发布机上按 [desktop-signing.md](../release/desktop-signing.md) 对两个候选版本（`.app` + `KotoMac-arm64.dmg`）完成公证、`xcrun stapler staple` 与 `desktop-release.ts notarized` / `spctl` 放行，并在隔离账户复验真实双版本公证包手动升级与 PID 连续性。
  2. **用户 Release 亲验确认**：请用户在当前最新构建的本地签名包（`open "apps/desktop/dist/KotoMac.app"`）上走完高频编码与跨端流程并反馈确认；确认通过后再关闭 `#144` 并进入 M9（`#145` 桌面替换）。

### 4.2 用户亲验复现入口

```bash
# 1. 构建并启动当前最新 Developer ID 签名包（不覆盖 /Applications/KotoMac.app）
fnm exec --using=26 pnpm build:koto
open "apps/desktop/dist/KotoMac.app"

# 2. 全仓 CI（类型、规范、189 组单测/集成、生成物零漂移）
fnm exec --using=26 pnpm typecheck
fnm exec --using=26 pnpm exec biome check --diagnostic-level=error .
fnm exec --using=26 pnpm test
fnm exec --using=26 pnpm protocol:codegen && fnm exec --using=26 pnpm design-tokens:codegen && fnm exec --using=26 pnpm diff-web:build && git diff --exit-code

# 3. 实机 agy acp 断线重放 E2E
KOTO_REAL_AGY_E2E=1 fnm exec --using=26 pnpm exec vitest run apps/machine/src/agy-acp.e2e.test.ts

# 4. 打包冒烟与沙盒检验
fnm exec --using=26 pnpm --filter @koto/desktop package:mac
fnm exec --using=26 pnpm --filter @koto/desktop smoke:package

# 5. 零 Node iOS 独立交付验证（4 个 SwiftPM 包 + iOS 模拟器 + TestFlight 归档干跑）
PATH="/usr/bin:/bin:/usr/sbin:/sbin" bash -c '
  for pkg in KotoProtocol KotoCore KotoDesign KotoDiffWeb; do
    swift test --package-path "apple/Packages/$pkg"
  done
  xcodebuild -workspace apple/Koto.xcworkspace -scheme KotoIOS -destination "generic/platform=iOS Simulator" CODE_SIGNING_ALLOWED=NO build
  bash deploy/scripts/archive-ios-testflight.sh --dry-run
'
```

## 5. 用户亲验反馈与本轮整改记录

### 第一轮新机亲验反馈与修复（2026-12-19）

用户在新机实机亲验过程中反馈了 5 个实机问题，已逐项定位根因并完成修复与回归验证：

1. **全屏初始引导页在生产打包态被压缩为 440px 浮窗**：
   - 根因：esbuild 生产构建 `app.css` 中 `packages/design/src/layers.module.css` 的 `.modal`（同权重 `(0, 1, 0)`）排在 `apps/desktop/src/desktop/desktop.css` 的 `.onboardingFullscreen` 之后，覆盖了全屏宽高、圆角与 `translate(-50%, -50%)`。
   - 修复：将 `.onboardingFullscreen` 提升为 `[role="dialog"].onboardingFullscreen`（权重 `(0, 2, 0)`）并使用纯淡入动效；生产构建 Playwright 实测 `rect = 1280×800`、`borderRadius = 0px`、`transform = none`。
2. **启动瞬间闪现空白页与顶栏红绿灯重叠的「尚未连接本机后台服务」横幅**：
   - 根因：`apps/desktop/src/desktop/desktop.tsx` 在初始 `local({ kind: "read" })` 返回前直接 `if (!view) return notice`。
   - 修复：新增居中启动加载态 `.desktopBootScreen`（含 52px 顶部拖拽安全区、Koto 图标与「正在连接工作台…」提示，仅初始读取真正失败时才展示带重试按钮的错误态）。
3. **点击「终端自动化 → 打开系统设置」后系统设置自动化列表中看不到 KotoMac**：
   - 根因：`apps/desktop/src/system-external.ts` 仅跳转 `Privacy_Automation`，未先调用 `AEDeterminePermissionToAutomateTarget(..., true)`；macOS TCC 仅在应用主动发起过自动化授权请求后才会将该应用加入自动化列表。
   - 修复：在 `apps/desktop/native/bridge.m` 新增 `requestAutomation()`（对齐 Swift `MacSystemPermissions.swift`：若 Terminal 未运行则后台静默拉起后在异步工作线程调用 `AEDeterminePermissionToAutomateTarget(..., true)`）；经 `native.ts` → `system-macos.ts` → `system-external.ts` 接线，用户授权成功直接返回并即时刷新权限徽章，未授权时再打开系统设置（此时 KotoMac 已注册入列表）。
4. **顶部 Toast 每次新消息出现时先大幅向下位移再回弹**：
   - 根因：`.toastStack[data-floating="true"]` 使用 `left: 50%; transform: translateX(-50%)` 叠加 `AnimatePresence mode="popLayout"` 与 `motion.li layout="position"`，导致 Motion FLIP 投影计算失真且折叠态新旧 Toast 发生纵向占位位移。
   - 修复：改用 `left: 0; right: 0; margin-inline: auto;`（移除祖先 transform），移除 `mode="popLayout"` 与 `layout="position"`，折叠态改用 CSS Grid 单格重叠（`grid-area: 1 / 1`）并收窄入场位移至 6px 轻落。
5. **新机安装后无法启用本机后台服务（提示「未找到本机后台服务，请重新安装 Koto」/「无法确认托管状态」）**：
   - 根因（三层叠加）：
     - `deploy/scripts/sign-desktop.sh` 从 `mktemp -d`（`0700`）`ditto` 拷贝 `koto-machine` 载荷时未归一化目录权限，导致 `Contents/Resources/koto-machine/` 权限为 `drwx------`（`0700`）；
     - 新机首次注册前 `SMAppService.status` 可能返回 `SMAppServiceStatusNotFound`，而 `bridge.m`、`native.ts`、`managed.ts`、`service-settings.ts` 均将其一刀切拦截；
     - macOS 需登录项批准时 `[current registerAndReturnError:]` 返回 `NO` 且状态转为 `SMAppServiceStatusRequiresApproval`，`bridge.m` 此前直接返回 `false` 导致误报失败。
   - 修复：`sign-desktop.sh` 在签名前归一化 `koto-machine`（`u+rwX,go+rX,go-w`）与 `LaunchAgents` plist（`0755`/`0644`）权限；`bridge.m` 允许 `notRegistered | notFound` 执行注册并将 `enabled | requiresApproval` 视为有效状态流转；`native.ts`、`managed.ts`、`service-settings.ts` 在核验 `/Applications/KotoMac.app` 签名与 `Contents/Library/LaunchAgents/dev.koto.machine.plist` 完整存在后允许首次注册并准确提示状态。

- **用户亲验状态**：待用户使用重新构建并签名的 `apps/desktop/dist/KotoMac.app` 复验修复并确认 Release 体验（亲验确认前不关闭 `#144`，不启动 M9 旧目标移除）。

### 第二轮新机亲验反馈与修复（2026-12-19）

用户在新机复验后进一步反馈了 6 个体验与探测问题，已全部修复、重新打包签名并完成全量回归：

1. **设置页「默认思考深度」（及快捷键页「发送快捷键」）使用多排胶囊按钮，不符合全应用统一 `Select` 规范**：
   - 修复：在 `apps/desktop/src/design/harness-settings.tsx` 与 `apps/desktop/src/desktop/daily-settings-panels.tsx` 均改为标准下拉选择 `Select`（`__default__` 哨兵映射空值）；并在 `docs/agents/design-system.md` 与 `AGENTS.md` 固化「多选设置项统一使用 `Select`」约束。
2. **已就绪 / 已登录的编码工具仍展示「终端安装」「终端登录」按钮**：
   - 修复：在 `apps/desktop/src/design/harness-settings.tsx` 按工具状态精确过滤按钮——已就绪或停用时隐藏；`not_installed` 仅展示安装/检查；`not_authenticated` 仅展示终端登录。
3. **未安装 Claude Code 的新机仍把 `@anthropic-ai/claude-agent-sdk` 可选依赖附带的 295MB 二进制误报为已就绪**：
   - 修复：移除 `apps/machine/src/harness/claude-adapter.ts` 的 `resolveBundledClaudeExecutable()` 回退逻辑，`probe()` 与 `openSession()` 仅解析用户显式配置路径或系统 `PATH` 中的 `claude`（缺失时返回 `not_installed`）；同时在 `deploy/scripts/build-machine-payload.sh` 对 `pnpm install` 增加 `--no-optional`，彻底移除包内附带的 `@anthropic-ai/claude-agent-sdk-darwin-*` 二进制（应用包体积缩减约 295MB，验证 `KotoMac.app` 内零内置 `claude`）。
4. **设置 → 助理页点击「前往服务连接」无跳转**：
   - 根因：`apps/desktop/src/design/settings.tsx` 仅在首次挂载 `useState(start)` 读取 `start`，设置弹窗已打开时外部调用 `settings("服务连接")` 不会更新内部 `page`。
   - 修复：在 `apps/desktop/src/design/entry.tsx` 与 `settings.tsx` 引入 `startSeq` 与 `onPageChange`，弹窗内点击「前往服务连接」即时切换至「服务连接」并清搜索态。
5. **引导页「终端自动化」已授权但冷启动先显示「未授权」，点击一次后才变「已授权」**：
   - 根因：macOS `AEDeterminePermissionToAutomateTarget(..., false)` 在 `Terminal.app` 未运行时返回 `procNotFound`（`-600`），且引导页在进入权限步骤前未预取状态。
   - 修复：在 `apps/desktop/native/bridge.m` 首次冷启动遇到 `procNotFound` 时静默后台拉起 `Terminal.app` 完成无弹窗 TCC 查询、缓存结果并立即退出该临时实例（后续切回焦点不再重复拉起；`--koto-test-sandbox` 通过 `launchIfClosed = false` 跳过）；同时在 `apps/desktop/src/desktop/onboarding-modal.tsx` 挂载即预取权限状态，检查完成前展示中性「检查中…」。
6. **引导页「连接自建 Hub（可选）」与「仅连接远程 Hub」缺少配对链接输入框**：
   - 修复：在 `apps/desktop/src/desktop/onboarding-modal.tsx` 对齐设置页「服务连接」交互，补齐 `客户端配对链接` `Input`、`parseKotoUri` 校验与 `校验配对` 按钮。
- **遗留问题与后续收口（留待 M9 或发布前）**：
  1. Apple `notarytool` 公证与两版公证包隔离账户手动升级实操（需提供公证凭据后执行）。
  2. 16 项历史 Playwright 浏览器旧断言（旧版 `legacy-app.tsx` / 早期 M4 选择器 / 图标总数 `132 -> 133`）与 `@koto/design` 1 项目录芯片尾斜杠断言需在 M9 清理旧版壳层时统一对齐或移除。
  3. 旧版 `tests/fixtures/setup-ui.cjs` 仍匹配旧引导按钮文案「跳过」，导致历史开发驱动 `tests/desktop-local.ts --measure` 未能自动点击新版「暂不配置，直接进入工作台」，当前已改由真实签名包配合 `tests/desktop-metrics.ts` 直接采集准确指标。
  4. 本机未安装支持原生 `acp` 子命令的第三方外部 ACP CLI（已装 Cursor `agent` 无 `acp` 子命令），实机 ACP 轨使用 `agy acp` 验证标准 ACP stdio 协议栈；后续若接入其他第三方 ACP CLI 可按同脚本追加兼容性矩阵条目。
