# KotoIOS 签名与 TestFlight 交付指南

Xcode 工作区只交付 SwiftUI iOS 客户端。macOS 的同名应用包 `KotoMac.app` 由 Electron 生成，参见[桌面签名与复验](desktop-signing.md)。

## 1. 工程前提

- 使用 `apple/Koto.xcworkspace` 的 `KotoIOS` scheme，最低部署目标为 iOS 26.0，当前版本为 1.0.2。
- SwiftPM 测试、模拟器构建和归档均可在 `PATH="/usr/bin:/bin:/usr/sbin:/sbin"` 下独立运行。保留仓库中的协议、令牌及离线 Diff 生成产物。
- 签名证书、私钥和 App Store Connect 凭据仅通过本机钥匙串或发布环境注入，禁止提交。

## 2. 权限与元数据

| 目标端 | Bundle ID | 权限配置（Entitlements） | 关键 `Info.plist` 元数据 |
|---|---|---|---|
| `KotoIOS` | `dev.koto.ios` | Debug：[`KotoIOS.entitlements`](../../apple/Apps/KotoIOS/KotoIOS.entitlements)（`aps-environment = development`）<br>Release / TestFlight：[`KotoIOS.Release.entitlements`](../../apple/Apps/KotoIOS/KotoIOS.Release.entitlements)（`aps-environment = production`） | `koto://` URL Scheme（`dev.koto.ios.url`）、`UIBackgroundModes = [remote-notification]`、`NSSupportsLiveActivities = true`、`NSCameraUsageDescription`、`ITSAppUsesNonExemptEncryption = false`、`AppIcon` |
| `KotoIOSWidgets` | `dev.koto.ios.widgets` | 嵌入 `KotoIOS.app/PlugIns/KotoIOSWidgets.appex`（无额外 App Group 权限，`APPLICATION_EXTENSION_API_ONLY = YES`） | `NSExtension.NSExtensionPointIdentifier = com.apple.widgetkit-extension`、`CFBundleShortVersionString` 与主应用一致 |

## 3. 无证书本地 / CI 归档干跑验证（Dry Run）

无需任何 Apple Developer 证书即可端到端验证 Release `.xcarchive` 构建、签名模板渲染与产物元数据完整性：

```bash
# iOS Release 无签名归档干跑 + Debug/Release APNs entitlement / NSSupportsLiveActivities / KotoIOSWidgets.appex / ExportOptions 校验
bash deploy/scripts/archive-ios-testflight.sh --dry-run
```

干跑脚本默认在临时目录中构建并自动清理中间 `.xcarchive`，不会污染 Git 工作区。如需保留干跑归档以便人工检查，追加 `--keep-artifacts --output-dir /tmp/koto-dryrun`。

## 4. iOS TestFlight 归档导出与上传

### 4.1 导出本地签名 IPA（供 Transporter / Xcode Organizer 上传）

```bash
APPLE_TEAM_ID="<YOUR_10_CHAR_TEAM_ID>" \
bash deploy/scripts/archive-ios-testflight.sh --output-dir ./dist/ios
```

### 4.2 使用 App Store Connect API Key 全自动归档并直传 TestFlight

```bash
APPLE_TEAM_ID="<YOUR_10_CHAR_TEAM_ID>" \
ASC_API_KEY_PATH="/path/to/AuthKey_XXXXXXXXXX.p8" \
ASC_API_KEY_ID="XXXXXXXXXX" \
ASC_API_ISSUER_ID="00000000-0000-0000-0000-000000000000" \
bash deploy/scripts/archive-ios-testflight.sh --upload --output-dir ./dist/ios
```

脚本自动完成：
1. 校验 `KotoIOS.entitlements`（`development`）与 `KotoIOS.Release.entitlements`（`production`）；
2. 通过 `python3` `plistlib` 从 [`deploy/apple/ExportOptions-iOS-TestFlight.plist.template`](../../deploy/apple/ExportOptions-iOS-TestFlight.plist.template) 安全渲染 `method=app-store-connect` 导出配置（`KOTO_SIGNING_STYLE=Manual` 时支持可选 `IOS_PROVISIONING_PROFILE_NAME` 绑定 `dev.koto.ios`，以及可选 `IOS_WIDGETS_PROVISIONING_PROFILE_NAME` 绑定 `dev.koto.ios.widgets` 描述文件）；
3. 以 `Release` 配置归档 `generic/platform=iOS`，自动构建并嵌入 `KotoIOSWidgets.appex` 与生产 APNs entitlement，同时校验主应用 `NSSupportsLiveActivities = true` 及扩展 `Info.plist` / 可执行文件完整性；
4. 执行 `xcodebuild -exportArchive` 导出 IPA 或直传 TestFlight。

> **APNs 服务端联动提醒**：在自建 **Hub** 容器中挂载 Apple Push Notifications `.p8` 密钥并配置 `KOTO_APNS_KEY_ID`、`KOTO_APNS_TEAM_ID`、`KOTO_APNS_BUNDLE_ID=dev.koto.ios` 与 `KOTO_APNS_ENVIRONMENT=production`（TestFlight / App Store 构建默认使用生产 APNs 网关 `api.push.apple.com`；本地 Xcode Debug 真机调试使用 `sandbox`）。
