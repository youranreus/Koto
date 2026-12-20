# Electron 正式签名准备与隔离复验（#116）

正式发布入口见[桌面发布说明](desktop.md)。以下保留签名排障和旧样本复验方法。签名准备完成不能代替首次发布验收。

## 离线回归与旧样本负例

在干净检出中使用 Node 26、锁定版本的 pnpm 和已安装依赖。以下测试只用临时目录与工具替身，无证书、上传、安装或服务操作。

```bash
bash -n deploy/scripts/sign-desktop.sh
pnpm exec vitest run tests/desktop-release.test.ts tests/desktop-release-audit.test.ts
pnpm exec tsc --noEmit -p tsconfig.json
```

原 [P1 签名](https://github.com/youranreus/Koto/blob/a9fd9b752ea1edb9f1b0b939af397da44ccccd2e/docs/migration/p1-native.md)单参数命令和 [P6 双版本夹具](https://github.com/youranreus/Koto/blob/a9fd9b752ea1edb9f1b0b939af397da44ccccd2e/docs/migration/p6-update-signed.md)保留本地 Developer ID 与 `--timestamp=none`，只供演练。它们需要本机签名身份，不能作为正式签名证据。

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

手动排查时，在可信的 Mac 检出中准备候选包，确认 `apps/desktop/package.json` 已写入目标版本。记录提交、工具版本、硬件架构和系统版本。使用原团队的完整 Developer ID Application 身份名设置 `DEVELOPER_ID_APPLICATION`，禁止记录私钥及公证凭据。以下步骤需要联网和相应授权。设置 `version` 为目标三段版本号，`machine` 为核准的 Machine 版本，均不得为 0.0.0。使用原生架构的 Node 26 和 Xcode 工具链。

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

应用与镜像分别签名。只提交最终 DMG 公证，接受后装订并验证镜像。只读挂载后对内含应用执行 notarized 审计及隔离启动验证。首次公开前按[桌面发布说明](desktop.md)完成实机验收。
