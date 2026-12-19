# M9 桌面替换复核（#145）

2026-12-19，基线 `b564bf4`，macOS 27.2、Xcode 27.3、Node 26.15.1、pnpm 12.29.0、Electron 45.7.0 arm64。按 [#136](https://github.com/youranreus/Koto/issues/136) 对 [#100](https://github.com/youranreus/Koto/issues/100) 的顺序调整，**暂缓切换，保留 KotoMac**。本次未安装、发布或更换日常服务，未取得移除授权。

## 证据与缺口

| 项目 | 可以确认的范围 | 尚需补齐 |
| --- | --- | --- |
| [M6](koto-desktop-m6.md) 与 [M8](koto-desktop-m8.md) | 已记录日常自用签收、两轮新机亲验及 11 项整改，包括初次注册、权限和智能体探测 | 本轮未新增用户实操反馈。沿用上述版本记录，不能推定新候选包已签收 |
| 发布 | M8 有 Developer ID、时间戳、沙盒和两版本地恢复事务记录 | 按[签名流程](../release/desktop-signing.md)在获授权的发布机对应用和镜像公证、装订、验证 Gatekeeper，再用两版公证包在隔离账户验证安装、手动升级、恢复、PID 与数据连续性。按 [#117](https://github.com/youranreus/Koto/issues/117) 更新判定 |
| 旧版对照 | [2eb57c5 构建](p0-build.md)和[样本](p0-samples.md)可定位 | [逐项对照](p5-comparison.md)仍缺同机签名版记录。按 #89 补录两端结果、附件和例外审批，不能用模拟数据替代 |
| CI | `gh workflow list --all` 显示 Desktop、Apple、TS & Codegen 均为手动停用，基线 SHA 无运行记录 | [旧工作流结果](p2-ci.md)只覆盖历史版本。候选提交仍需 CI 结果，本轮未改动仓库开关 |

## 待独立确认的移除范围

1. 从 `apple/Koto.xcodeproj/project.pbxproj` 移除 KotoMac 目标、产品、构建阶段、配置和专属引用，删除共享的 `KotoMac.xcscheme`。移除 `apple/Apps/KotoMac/` 下 29 个 Swift 文件、资源目录、Info.plist 和 entitlements。届时当前检出将无法再构建 Swift 桌面端，对照复测需使用冻结版本。
2. 移除仅该目标链接的 SwiftTerm 1.11.2，重新解析工作区 Package.resolved，逐项审核传递依赖变化。保留 KotoIOS、工作区、四个 Swift 包、共享素材（含引导吉祥物）、协议和令牌产物、离线 Diff、iOS 签名与 TestFlight 导出配置。
3. 移除 `deploy/scripts/archive-macos.sh`、`deploy/apple/ExportOptions-macOS-DeveloperID.plist.template` 和 Apple CI 中的旧构建及归档步骤。同步调整 `tests/v1-e2e-acceptance.integration.test.ts`、[交付文档](../release/apple-delivery.md)及 ADR 0006、0009、0016 的生效说明，保留 0008、0011 和原 iOS 条款。
4. 保留 Electron 的 `KotoMac.app`、可执行文件、`dev.koto.mac`、深链、签名脚本、Node 和 Machine 载荷、启动项及相关 entitlements。不得按名称批量清理。旧安装、钥匙串、草稿和服务数据不在移除范围内。

以上证据齐全后，将最终差异和影响单独交用户确认。获准后才执行移除，从新提交干净检出、重解依赖并复跑下列检查，核验打包程序直接启动和 iOS 运行，记录最终版本及实机结果。失败则暂停合入。

## 本轮复验

用 `git archive b564bf4` 解出不含本地构建产物的源码，在真实路径下用 `pnpm install --frozen-lockfile` 安装。临时目录若为符号链接，先用 `cd -P` 进入，避免 TypeScript 把同一份 transport 识别为两份。以下区分本机自动化和发布实操。

### Electron 与回归

- 原先打包脚本和六处界面直接依赖 Swift 桌面资源。现由 `apps/desktop/assets/app-icon/` 提供七个尺寸的同版 PNG。可用 `git archive HEAD -- . ':!apple/Apps/KotoMac' | tar -x -C "$empty"` 在空目录复验资源独立性。本次从暂存树导出并同步了后续改动，没有在工作区删除原目录。该试验只验证 Electron，不代表 Xcode 目标已退出。
- 在隔离副本运行 `pnpm protocol:codegen`、`pnpm design-tokens:codegen`、`pnpm diff-web:build`，对比 TS 与 Swift 的协议、令牌生成目录和离线 Diff 资源，无差异。
- 组件和桌面浏览器回放使用夹具。修正了设置桥接状态、模型选择、预览滚动容器、通知定位、图标清单与目录显示断言。32 KiB 粘贴检查实际插入的正文，超限时验证原文保留且只触发一次长文本操作。
- 历史 `node tests/desktop-local.ts --measure` 已能点击新版引导并确认退出，接下来仍等待旧界面的「稍后设置」。该驱动还依赖旧版会话结构，本轮无有效性能数据。M8 的签名包测量记录仅适用于原版本。

### Apple

在源码副本设置 `PATH=/usr/bin:/bin:/usr/sbin:/sbin`，逐包执行 `swift test --package-path apple/Packages/<包名>`。KotoProtocol 24、KotoDesign 131、KotoDiffWeb 7 项通过。KotoCore 首轮和串行重跑均在 `phase1DispatchProposalHonorsMachineOnlineBeforeAndDuringWssConnect` 崩溃，单测可复现。崩溃栈指向 `isDispatchProposalExpired` 中的 `Date.>=`。改用时间差判断，到期瞬间仍判过期，复跑 182 项通过。以下 iOS 验证使用该修复。

本机 SwiftPM 缓存缺失 SwiftTerm 1.11.2，首次构建和归档解析失败。禁用仓库缓存后按锁文件重新获取，工作区锁文件保持不变。模拟器通用目标编译通过。CoreSimulator 版本过旧且 CoreDevice 插件有加载告警，未启动模拟器。归档演练复用重新取得的 SourcePackages。复现时用同一个全新 DerivedData 目录依次执行。

```bash
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
export KOTO_DERIVED_DATA="$(mktemp -d)"
xcodebuild -workspace apple/Koto.xcworkspace -scheme KotoIOS \
  -disablePackageRepositoryCache -onlyUsePackageVersionsFromResolvedFile \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath "$KOTO_DERIVED_DATA" \
  CODE_SIGNING_ALLOWED=NO build
bash deploy/scripts/archive-ios-testflight.sh --dry-run
```

模拟器编译及 `archive-ios-testflight.sh --dry-run` 均退出 0。归档脚本核验 `dev.koto.ios` 1.0.0、koto://、remote-notification 和 AppIcon。两份日志中均无 KotoMac 或 SwiftTerm 构建目标。本次未签发 IPA、上传或验证设备推送。

### 检查结果

| 入口 | 本机结果 |
| --- | --- |
| `pnpm test:smoke`、`pnpm --filter @koto/desktop package:mac`、`codesign --verify --deep --strict apps/desktop/dist/KotoMac.app`、`pnpm --filter @koto/desktop smoke:package` | 缺少旧桌面目录的副本通过。临时签名，使用 Electron 加载 ASAR，验证 IPC、凭证与沙盒，未直接启动安装版 |
| `pnpm typecheck`、`pnpm lint` | 通过，Biome 报告 102 个警告和 2 条提示 |
| `pnpm --filter @koto/desktop test:browser --workers=3 --timeout=45000`、`pnpm --filter @koto/design test:browser` | 152/152、20/20 通过 |
| `pnpm test --maxWorkers=3` | 1,207 通过、17 超时、1 跳过。并行运行 Xcode 和浏览器期间三个文件超时，结束后按下方命令串行复跑 69/69 通过。未修改仓库超时配置 |

```bash
pnpm exec vitest run apps/hub/src/dispatch/auto-dispatch-panic.integration.test.ts \
  tests/client-hub.integration.test.ts apps/machine/src/git-diff.integration.test.ts \
  --maxWorkers=1 --testTimeout=30000
```
