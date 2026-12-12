# Koto v1.0 Apple 双端签名、公证归档与 TestFlight 交付指南

> 适用范围：`KotoMac`（macOS 26，Developer ID 签名 + Hardened Runtime + 公证归档）与 `KotoIOS`（iOS 26，TestFlight / App Store Connect 归档导出 + APNs 推送）。
> 架构依据：`docs/spec/koto-v1.md`（§3.3、§6）、ADR-0006、ADR-0009。

## 1. 安全与工程前提

- **Apple 日常构建零 Node.js 依赖，Release 阶段支持注入预构建 `koto-machine` 载荷**：所有日常 Xcode 编译、`swift test` 与无签名干跑脚本均在 `PATH="/usr/bin:/bin:/usr/sbin:/sbin"` 下运行，不依赖 Node/pnpm（Debug 构建默认回退连接外部 `~/.koto/userdata/daemon.json`）；仅在打 macOS 正式 Release 分发包时，通过预先构建的 `koto-machine` + 私有 Node.js 26 载荷目录注入 `KotoMac.app/Contents/Resources/koto-machine/` 与 `Contents/Library/LaunchAgents/dev.koto.machine.plist`，并随主包统一完成 Hardened Runtime 深度签名与公证。
- **严禁提交证书或私钥**：Apple Developer Team ID、Developer ID 签名身份、`notarytool` 凭证与 App Store Connect API Key（`.p8`）均仅在发布时通过环境变量或本机 Keychain 注入。
- **版本基线**：`MARKETING_VERSION = 1.0.0`，最低部署目标锁定 `macOS 26.0` / `iOS 26.0`（零 `#available` 历史兼容分支）。

## 2. 双端权限与元数据清单

| 目标端 | Bundle ID | 权限配置（Entitlements） | 关键 `Info.plist` 元数据 |
|---|---|---|---|
| `KotoMac` | `dev.koto.mac` | [`apple/Apps/KotoMac/KotoMac.entitlements`](../../apple/Apps/KotoMac/KotoMac.entitlements)：显式 `com.apple.security.app-sandbox = false`（保障读取 `~/.koto/userdata/daemon.json` 本机回环、通过 `SMAppService.agent` 托管内嵌 `koto-machine` 与唤起外部编辑器/终端）+ `ENABLE_HARDENED_RUNTIME = YES` | `koto://` URL Scheme（`dev.koto.mac.url`）、`LSApplicationCategoryType = public.app-category.developer-tools`、`AppIcon`、Release 载荷 `Contents/Library/LaunchAgents/dev.koto.machine.plist` |
| `KotoIOS` | `dev.koto.ios` | Debug：[`KotoIOS.entitlements`](../../apple/Apps/KotoIOS/KotoIOS.entitlements)（`aps-environment = development`）<br>Release / TestFlight：[`KotoIOS.Release.entitlements`](../../apple/Apps/KotoIOS/KotoIOS.Release.entitlements)（`aps-environment = production`） | `koto://` URL Scheme（`dev.koto.ios.url`）、`UIBackgroundModes = [remote-notification]`、`NSCameraUsageDescription`、`ITSAppUsesNonExemptEncryption = false`、`AppIcon` |

## 3. 无证书本地 / CI 归档干跑验证（Dry Run）

无需任何 Apple Developer 证书即可端到端验证 Release `.xcarchive` 构建、签名模板渲染与产物元数据完整性：

```bash
# macOS Release 无签名归档干跑 + 非沙盒 / Hardened Runtime / koto:// / AppIcon 校验
bash deploy/scripts/archive-macos.sh --dry-run

# iOS Release 无签名归档干跑 + Debug/Release APNs entitlement / koto:// / ExportOptions 校验
bash deploy/scripts/archive-ios-testflight.sh --dry-run
```

干跑脚本默认在临时目录中构建并自动清理中间 `.xcarchive`，不会污染 Git 工作区。如需保留干跑归档以便人工检查，追加 `--keep-artifacts --output-dir /tmp/koto-dryrun`。

## 4. macOS Developer ID 签名与公证归档发布

### 4.1 一次性准备 `notarytool` Keychain Profile

```bash
xcrun notarytool store-credentials "koto-notary" \
  --apple-id "<your-apple-id>" \
  --team-id "<YOUR_10_CHAR_TEAM_ID>" \
  --password "<app-specific-password>"
```

（或改用 App Store Connect API Key：`ASC_API_KEY_PATH`、`ASC_API_KEY_ID`、`ASC_API_ISSUER_ID`。）

### 4.2 执行归档、签名、公证、装订与打包

```bash
APPLE_TEAM_ID="<YOUR_10_CHAR_TEAM_ID>" \
DEVELOPER_ID_APPLICATION="Developer ID Application: <Your Name> (<YOUR_10_CHAR_TEAM_ID>)" \
NOTARY_KEYCHAIN_PROFILE="koto-notary" \
bash deploy/scripts/archive-macos.sh --output-dir ./dist/macos --create-dmg
```

脚本自动完成：
1. 通过 `python3` `plistlib` 从 [`deploy/apple/ExportOptions-macOS-DeveloperID.plist.template`](../../deploy/apple/ExportOptions-macOS-DeveloperID.plist.template) 安全渲染导出配置（`manual` 模式注入 `DEVELOPER_ID_APPLICATION`，`automatic` 模式自动省略 `signingCertificate`）并用 `plutil -lint` 校验；
2. 以 `Release` + `ENABLE_HARDENED_RUNTIME=YES` + `CODE_SIGN_STYLE=Manual|Automatic` + `--timestamp --options=runtime` 执行 `xcodebuild archive` 与 `-exportArchive`；若传入预构建 `koto-machine` + 私有 Node.js 26 载荷，则注入 `KotoMac.app/Contents/Resources/koto-machine/` 与 `Contents/Library/LaunchAgents/dev.koto.machine.plist`，按自底向上顺序对内嵌 Node 二进制、原生 `.node` 模块及外层 `KotoMac.app` 补齐 Hardened Runtime 签名（Node 运行时需附带 JIT / 未签名可执行内存最小必要 entitlement）；
3. 执行 `codesign --verify --deep --strict --verbose=2` 校验签名与 Hardened Runtime；
4. 使用 `xcrun notarytool submit --wait` 提交公证，使用 `xcrun stapler staple` 装订公证票据，并在装订后执行 `spctl --assess --type execute --verbose=4` 校验 Gatekeeper 放行；
5. 输出可直接分发的 `KotoMac-1.0.0.zip`（以及可选已公证 `KotoMac-1.0.0.dmg`，内含 `KotoMac.app` 与 `/Applications` 拖拽软链）。

## 5. iOS TestFlight 归档导出与上传

### 5.1 导出本地签名 IPA（供 Transporter / Xcode Organizer 上传）

```bash
APPLE_TEAM_ID="<YOUR_10_CHAR_TEAM_ID>" \
bash deploy/scripts/archive-ios-testflight.sh --output-dir ./dist/ios
```

### 5.2 使用 App Store Connect API Key 全自动归档并直传 TestFlight

```bash
APPLE_TEAM_ID="<YOUR_10_CHAR_TEAM_ID>" \
ASC_API_KEY_PATH="/path/to/AuthKey_XXXXXXXXXX.p8" \
ASC_API_KEY_ID="XXXXXXXXXX" \
ASC_API_ISSUER_ID="00000000-0000-0000-0000-000000000000" \
bash deploy/scripts/archive-ios-testflight.sh --upload --output-dir ./dist/ios
```

脚本自动完成：
1. 校验 `KotoIOS.entitlements`（`development`）与 `KotoIOS.Release.entitlements`（`production`）；
2. 通过 `python3` `plistlib` 从 [`deploy/apple/ExportOptions-iOS-TestFlight.plist.template`](../../deploy/apple/ExportOptions-iOS-TestFlight.plist.template) 安全渲染 `method=app-store-connect` 导出配置（`KOTO_SIGNING_STYLE=Manual` 时支持可选 `IOS_PROVISIONING_PROFILE_NAME` 绑定 `dev.koto.ios` 描述文件）；
3. 以 `Release` 配置归档 `generic/platform=iOS`，自动绑定生产 APNs entitlement；
4. 执行 `xcodebuild -exportArchive` 导出 IPA 或直传 TestFlight。

> **APNs 服务端联动提醒**：在自建 **Hub** 容器中挂载 Apple Push Notifications `.p8` 密钥并配置 `KOTO_APNS_KEY_ID`、`KOTO_APNS_TEAM_ID`、`KOTO_APNS_BUNDLE_ID=dev.koto.ios` 与 `KOTO_APNS_ENVIRONMENT=production`（TestFlight / App Store 构建默认使用生产 APNs 网关 `api.push.apple.com`；本地 Xcode Debug 真机调试使用 `sandbox`）。
