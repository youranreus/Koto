#!/usr/bin/env bash
# Local signed build only. Never install, register services or submit to Apple.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ "$(uname -s)" == Darwin && "$(node -p 'process.versions.node.split(".")[0]')" == 26 ]] ||
  { echo '请在 Mac 上使用 Node.js 26 构建。' >&2; exit 1; }

if [[ -z "${DEVELOPER_ID_APPLICATION:-}" ]]; then
  identity="$(security find-identity -v -p codesigning |
    awk '/"Developer ID Application: .* \(UT6A2M8G3J\)"/ {print $2}' | sort -u)"
  [[ "$identity" =~ ^[[:xdigit:]]{40}$ ]] ||
    { echo '请用 DEVELOPER_ID_APPLICATION 指定 Koto 的 Developer ID Application 签名身份。' >&2; exit 1; }
  export DEVELOPER_ID_APPLICATION="$identity"
fi

work="$(mktemp -d "${TMPDIR:-/tmp}/koto-local.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
MACOSX_DEPLOYMENT_TARGET=13.5 bash deploy/scripts/build-machine-payload.sh --output-dir "$work/payload"
pnpm --filter @koto/desktop package:mac
bash deploy/scripts/sign-desktop.sh "$work/payload"
app="$PWD/apps/desktop/dist/KotoMac.app"
"$app/Contents/MacOS/KotoMac" --koto-test-sandbox
printf '构建完成，运行以下命令打开应用\nopen "%s"\n' "$app"
