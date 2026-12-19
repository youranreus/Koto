#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ "$(uname -s)" == Darwin && "$(node -p process.arch)" == arm64 ]] || {
  echo '请在 Apple Silicon Mac 上打包。' >&2
  exit 1
}
out="$PWD/apps/desktop/dist"
image="$out/KotoMac-arm64.dmg"
if [[ $# == 0 ]]; then
  bash deploy/scripts/build-koto.sh
elif [[ ( $# == 3 || $# == 5 ) && "$1" == --release ]]; then
  pnpm --filter @koto/desktop package:mac
  bash deploy/scripts/sign-desktop.sh "$@"
else
  exit 2
fi
work="$(mktemp -d "${TMPDIR:-/tmp}/koto-dmg.XXXXXXXX")"
trap 'rm -rf "$work"' EXIT
ditto "$out/KotoMac.app" "$work/KotoMac.app"
ln -s /Applications "$work/Applications"
hdiutil create -ov -format UDZO -fs HFS+ -volname Koto -srcfolder "$work" "$image"
if [[ $# != 0 ]]; then
  codesign --sign "$DEVELOPER_ID_APPLICATION" --timestamp "$image"
  codesign --verify --strict "$image"
fi
echo "$image"
