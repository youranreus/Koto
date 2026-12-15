# P0 · Swift 桌面对照版与 iOS 独立构建

2026-12-15，按 [#98](https://github.com/youranreus/Koto/issues/98) 从 [2eb57c52](https://github.com/youranreus/Koto/tree/2eb57c52f2fd6b3fe6d575185f27c9776bd315fe) 分别导出两份源码。复测范围仅限构建、包测试和产物核对。[#89 对照清单](https://github.com/youranreus/Koto/issues/89#issuecomment-7726370391) 所引历史主程序摘要不作为本次结果。签名时间、构建路径及载荷生成时间可改变产物摘要。

## 复测环境

Apple Silicon arm64，macOS 27.2.1 (26B131)，Xcode 27.3 (27C47)，macOS 与 iOS SDK 27.3，Apple Swift 6.4.4，Node 26.15.0，pnpm 12.29.0。仅准备 Mac 载荷需要 Node。两份导出不共享 DerivedData、node_modules 或 .build，仍可使用本机缓存与钥匙串。

| 冻结源码中的锁文件 | SHA-256 |
| --- | --- |
| `pnpm-lock.yaml` | `4dab6f9982bfdbc50b1e5c9ca1ecd1b86d86984d4fbfdfbba5800521de84869f` |
| `apple/Koto.xcworkspace/xcshareddata/swiftpm/Package.resolved` | `d031c1c342b67878c37bff6cef712c87e78b2c832c116afa08aa270d8f686581` |
| `apple/Packages/KotoCore/Package.resolved` | `2324bf0cdf9fd122b814919104b9ddf8541c070fc266dfd12dddf21e5c4bdae6` |
| `apple/Packages/KotoDesign/Package.resolved` | `00f03a7e3a0e7dffd37caf3de72ae3156afaf89a8462dcd75bd57abe8d41fd65` |

## 重建命令

在仓库根用 Bash 运行。先按 [Apple 交付指南](../release/apple-delivery.md) 在本机提供 APPLE_TEAM_ID、DEVELOPER_ID_APPLICATION。确保该身份来自原团队且私钥可用。下列操作不安装应用、不注册服务、不上传或公证。

```bash
set -euo pipefail
d=$(mktemp -d /private/tmp/koto98.XXXXXX)
echo "$d"
mkdir "$d"/{mac,ios}
git archive 2eb57c52f2fd6b3fe6d575185f27c9776bd315fe > "$d/src.tar"
for p in ios mac; do tar xf "$d/src.tar" -C "$d/$p"; done
printf 'SWIFT_MAXIMUM_DETERMINISM = YES\nOTHER_SWIFT_FLAGS = $(inherited) -j3\n' > "$d/limits.xcconfig"

(
  cd "$d/ios"
  export PATH=/usr/bin:/bin:/usr/sbin:/sbin
  if command -v node; then exit 1; fi
  for pkg in KotoProtocol KotoCore KotoDesign KotoDiffWeb; do
    swift test -j 3 --package-path "apple/Packages/$pkg" > "$d/$pkg.log" 2>&1
  done
  xcodebuild -resolvePackageDependencies -workspace apple/Koto.xcworkspace \
    -scheme KotoIOS -derivedDataPath apple/DerivedData \
    -onlyUsePackageVersionsFromResolvedFile -jobs 3 > "$d/resolve-ios.log" 2>&1
  xcodebuild -workspace apple/Koto.xcworkspace -scheme KotoIOS -jobs 3 \
    -destination 'generic/platform=iOS Simulator' -derivedDataPath apple/DerivedData \
    CODE_SIGNING_ALLOWED=NO build > "$d/simulator.log" 2>&1
  export XCODE_XCCONFIG_FILE="$d/limits.xcconfig"
  bash deploy/scripts/archive-ios-testflight.sh --dry-run \
    --output-dir "$d/ios-out" > "$d/ios.log" 2>&1
)
(
  cd "$d/mac"
  sed 's/-j3$/-j3 -num-threads 3/' "$d/limits.xcconfig" > "$d/mac-limits.xcconfig"
  bash deploy/scripts/build-machine-payload.sh --output-dir "$d/payload" > "$d/payload.log" 2>&1
  xcodebuild -resolvePackageDependencies -workspace apple/Koto.xcworkspace \
    -scheme KotoMac -derivedDataPath apple/DerivedData \
    -onlyUsePackageVersionsFromResolvedFile -jobs 3 > "$d/resolve.log" 2>&1
  export XCODE_XCCONFIG_FILE="$d/mac-limits.xcconfig" KOTO_SIGNING_STYLE=manual
  bash deploy/scripts/archive-macos.sh --skip-notarize --machine-payload-dir "$d/payload" \
    --output-dir "$d/mac-out" > "$d/mac.log" 2>&1
)
```

## 退出旧目标时的 iOS 保留项

- 保留 `apple/Koto.xcworkspace`、`apple/Koto.xcodeproj` 的 KotoIOS 目标及共享 scheme、`apple/Apps/KotoIOS` 与共享源码。保留 KotoProtocol（含协议生成物）、KotoCore（GRDB.swift 7.12.1）、KotoDesign（令牌、图标、Textual 0.5.0 及传递依赖）和 KotoDiffWeb。工作区仍解析 SwiftTerm 1.11.2，只有 KotoMac 链接它。移除目标后须重新解析锁文件并在干净环境复跑。
- 保留 `apple/Packages/KotoDiffWeb/Resources` 的离线包 0.2.0-m2、manifest、HTML、CSS、JS、文件图标许可证及 WebKit 桥。保留 `.github/workflows/ts-and-codegen.yml` 的生成与零漂移检查、`.github/workflows/apple.yml` 的四包测试、模拟器构建与 iOS 归档。
- 保留 dev.koto.ios、最低 iOS 26、AppIcon、koto://、remote-notification、相机用途与加密声明。保留 Debug 和 Release 的 KotoIOS.entitlements 与 KotoIOS.Release.entitlements，APNs 分别为 development 和 production。保留 `deploy/scripts/archive-ios-testflight.sh` 与 `deploy/apple/ExportOptions-iOS-TestFlight.plist.template` 的 app-store-connect 配置，正式导出沿用团队、签名、描述文件和凭据注入。干跑使用空签名和模拟团队，未验证真实证书、IPA 上传或推送送达。

## 复测日志

四包在受限 PATH 下依次执行，均退出 0，共 338 项 Swift Testing 用例通过。下表保留原始日志末行。GRDB.swift 的 SQLiteCustom/src 子模块锁定在 69395d1，本轮 KotoCore 首次检出联网取回，KotoDesign 与两侧工作区预解析可复用本机同一提交的 Git 对象。

| 日志 | 测试结果 |
| --- | --- |
| KotoProtocol.log | ✔ Test run with 22 tests in 0 suites passed after 0.023 seconds. |
| KotoCore.log | ✔ Test run with 178 tests in 30 suites passed after 1.197 seconds. |
| KotoDesign.log | ✔ Test run with 131 tests in 6 suites passed after 0.427 seconds. |
| KotoDiffWeb.log | ✔ Test run with 7 tests in 0 suites passed after 1.477 seconds. |

### iOS

`simulator.log` 以 `** BUILD SUCCEEDED **` 结束，退出 0，`lipo -archs` 返回 x86_64 arm64。Xcode 报告 CoreSimulator 1174.21.0 低于 1215.3.0，模拟器设备支持停用，并有 CoreDevice 插件加载告警。此项只覆盖 generic/platform=iOS Simulator 编译，未启动设备。

`ios.log` 退出 0。两份 iOS 构建日志中均未见 KotoMac 或 SwiftTerm 构建目标。用 `diff -rq` 比较归档内 KotoIOS.app/KotoDiffWeb_KotoDiffWeb.bundle/Resources 和冻结源码的离线资源，退出 0。归档摘录如下。

```text
** ARCHIVE SUCCEEDED **
Verified KotoIOS.app: id=dev.koto.ios, version=1.0.0, scheme=koto://, bg=remote-notification, icon=AppIcon
=== [DRY RUN] KotoIOS TestFlight archive & delivery configuration verified cleanly ===
```

### Mac

`mac.log` 退出 0，KotoMac 1.0.0（dev.koto.mac）使用 Developer ID Application 手动签名，关闭 App Sandbox，开启 Hardened Runtime。签名之前由脚本注入 Machine 1.0.0 和独立 Node 26.15.0。主程序含 x86_64 与 arm64 两种架构，载荷为 darwin arm64，本次仅在 Apple Silicon 核对。没有替换现有安装。

`verify.log` 中，`codesign --verify --deep --strict --verbose=2` 对导出应用返回 `valid on disk` 与 `satisfies its Designated Requirement`。主程序、Node 和原生启动器分别通过严格验签，`codesign -dv --verbose=4` 均显示 runtime，团队与原安装一致。内嵌 `bin/node --version` 返回 v26.15.0，LaunchAgents/dev.koto.machine.plist 通过 `plutil -lint`。下列摘要取自签名后产物，复核时在临时目录中使用 `shasum -a 256`。

```text
8ea69d88664e87481a3b3171bad81f6bebdf8f789352672fa36947e1f87906d4  mac-out/export/KotoMac.app/Contents/MacOS/KotoMac
60aa5ce1ff86ab43f383c8e0239094f2e543f63bbfe74251804fe2ac1f32e7f2  mac-out/export/KotoMac.app/Contents/Resources/koto-machine/bin/node
1cdf7afcc27fab2714b79a0b880543bf7b8167b9b400fd00c24f08278f0a24c4  mac-out/export/KotoMac.app/Contents/Resources/koto-machine/koto-machine-launcher
6437fde75d0701e09baf0fffaa1296033d5c744594f35150350131f25ccaf609  mac-out/export/KotoMac.app/Contents/Resources/koto-machine/bin/koto-machine
3f73ac6a81a2904cd364854fc56f03bc2d9065b8deccdfb5ded48f9dc0e065f7  mac-out/export/KotoMac.app/Contents/Resources/koto-machine/app/apps/machine/src/cli.ts
e728ebccfb31040cbba3e2827d363eede47f50f4cf8780237b2eb8702cdf2852  mac-out/export/KotoMac.app/Contents/Resources/koto-machine/manifest.json
bb60c29bafd52fc5e7dc5f0f81a339169d32c64017c4bdd726aff3e464a2e2e9  mac-out/KotoMac-1.0.0.zip
```

本次完整日志、限流配置、退出码和签名后 ZIP 留在构建机 `~/Library/Application Support/KotoMigration/P0/20261215-2eb57c5/`，进入该目录运行 `shasum -a 256 -c SHA256SUMS` 复核。日志可能含本机签名信息，仅保留在本机。归档通过仅证明可重建，应用引导、编码、远程、工作台及退出常驻的实操状态见[对照样本](p0-samples.md)。
