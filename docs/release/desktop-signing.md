# Electron 正式签名准备与隔离复验（#116）

**仍禁止发布。** 本流程只补签名准备。未取得正式签名、公证、安装、两版切换及服务连续性证据。[P6 放行条件](../migration/p6-release.md)继续适用。任一步失败立即停下，保留日志，隔离失败产物。不得降级为离线模式或关闭系统验证。

## 离线回归与旧样本负例

在干净检出中使用 Node 26、锁定版本的 pnpm 和已安装依赖。以下测试只用临时目录与工具替身，无证书、上传、安装或服务操作。

```bash
bash -n deploy/scripts/sign-desktop.sh
pnpm exec vitest run tests/desktop-release.test.ts tests/desktop-release-audit.test.ts
pnpm exec tsc --noEmit -p tsconfig.json
```

原 [P1 签名](../migration/p1-native.md)单参数命令和 [P6 双版本夹具](../migration/p6-update-signed.md)保留本地 Developer ID 与 `--timestamp=none`，只供演练。它们需要本机签名身份，不能作为正式签名证据。

另在获准使用系统公证检查的隔离 Mac 上，按下列步骤复查历史拒绝。此检查可能联网，不提交公证。用 Bash 从仓库根目录运行。仅解压副本，前后复核原件。只有 notarized 检查在 Gatekeeper 对该应用返回拒绝（退出码 3），且详细复查再次拒绝并报告 `source=Unnotarized Developer ID` 时，负例才通过。意外放行、其他拒绝、缺文件、工具异常或访问受限都应停止。

```bash
set -euo pipefail
archive="$HOME/Library/Application Support/KotoMigration/P6/20261216-30c137d"
check_archive() { (cd "$archive" && shasum -a 256 -c SHA256SUMS); }
check_archive
work="$(mktemp -d /private/tmp/koto-negative.XXXXXXXX)"
ditto -x -k "$archive/1/KotoMac.zip" "$work"
app="$work/KotoMac.app"
node --input-type=module -e 'import {inspectLocalBundle} from "./apps/desktop/src/update-macos.ts"; console.log(await inspectLocalBundle(process.argv[1]))' "$app"
status=0
node --input-type=module -e 'import {expectUnnotarized} from "./deploy/scripts/desktop-release.ts"; console.log(await expectUnnotarized(process.argv[1], "0.0.1", "1.0.0"))' "$app" >"$work/rejection.log" 2>&1 || status=$?
check_archive
cat "$work/rejection.log"
test "$status" -eq 0
```

## 正式候选

在独立、可丢弃且可信的 Mac 检出中准备发布提交，确认 `apps/desktop/package.json` 已写入目标版本。记录提交、工具版本、硬件架构和系统版本。使用原团队的完整 Developer ID Application 身份名设置 `DEVELOPER_ID_APPLICATION`，禁止记录私钥及公证凭据。以下步骤需要联网和相应授权。设置 `version` 为目标三段版本号，`machine` 为核准的 Machine 版本，均不得为 0.0.0。使用原生架构的 Node 26 和 Xcode 工具链。

```bash
set -euo pipefail
pnpm --filter @koto/desktop package:mac
app="$(pwd -P)/apps/desktop/dist/KotoMac.app"
bash deploy/scripts/sign-desktop.sh --release "$version" "$machine"
```

上例从当前源构建完整载荷。仅界面变更时，核对服务源码、依赖、启动配置及运行时仍适用后，可将最后一行替换为下列命令。`previous` 是受信旧 Electron 应用归档解出的绝对路径，`digest` 来自独立核准的旧构建记录中完整的 64 位十六进制 `payload`，不要从待检查包现算现用。

```bash
bash deploy/scripts/sign-desktop.sh --release "$version" "$machine" "$previous" "$digest"
```

脚本在私有副本上验证旧版签名、公证、Gatekeeper、架构、版本及摘要，复制完整载荷后只重签新包。新包必须通过更新器的本地深度检查及逐个 Mach-O、逐架构时间戳检查。官方 Claude 保留已验证的供应商身份。记录输出的应用签名摘要和载荷摘要。复用要求重签后载荷摘要仍一致，启动配置或元数据漂移亦须停止。若需重新构建，重新打包并保留更新器停服保护。

## 公证和安装前置

1. 签名成功后用 `ditto -c -k --keepParent "$app" "$zip"` 归档到新的 ZIP。另行授权后使用发布机现有公证流程提交 ZIP，只接受 Accepted。对原应用执行 `xcrun stapler staple "$app"` 和 `xcrun stapler validate "$app"`，再运行 `node deploy/scripts/desktop-release.ts notarized "$app" "$version" "$machine" "$digest"`。这里的 `digest` 为刚核准的候选载荷摘要。该入口强制公证及 Gatekeeper 检查。
2. 将 `image` 设为新镜像的绝对路径，后续所有步骤沿用同一路径。只把该应用放进空目录，用 `hdiutil create -srcfolder "$folder" -fs HFS+ -format UDZO "$image"` 制作镜像。文件名按 Node 架构使用 `KotoMac-arm64.dmg` 或 `KotoMac-x64.dmg`。执行 `codesign --timestamp --sign "$DEVELOPER_ID_APPLICATION" "$image"`。单独公证镜像，Accepted 后对镜像执行相同的 staple 和 validate，再执行 `hdiutil verify "$image"` 及下列生产检查。记录最终镜像 SHA-256。
   ```bash
   node --input-type=module -e 'import {resolve} from "node:path"; import {verifyImage} from "./apps/desktop/src/update-macos.ts"; await verifyImage(resolve(process.argv[1]))' "$image"
   ```
3. 在隔离机只读挂载，复验镜像内应用的 notarized 入口、版本、应用签名摘要和载荷摘要与候选一致，卸载。两版分别通过且满足前序验收后，才可按 [P6 实机步骤](../migration/p6-release.md)由用户手动安装、验证授权与服务归属、兼容更新 PID、失败恢复和数据完整性。禁止静默或 Hub 触发，禁止回切 Swift。
