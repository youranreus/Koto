#!/usr/bin/env bash
# Only for a fresh private clone. No install, notarization, upload, or GUI launch.
set -euo pipefail
cd "$(dirname "$0")/../.."
root="$(pwd -P)"
[[ "$root" == /private/tmp/* && -d .git && ! -L .git && ! -e apps/desktop/dist ]]
[[ "$(stat -f %u "$root")" == "$(id -u)" && "$(stat -f %Lp "$root")" == 700 ]]
[[ -z "$(git status --porcelain)" ]]
export DEVELOPER_ID_APPLICATION="${DEVELOPER_ID_APPLICATION:-Developer ID Application}"
out="$root/.git/p6"
mkdir -m 700 "$out"
git rev-parse HEAD > "$out/revision"
MACOSX_DEPLOYMENT_TARGET=13.5 bash deploy/scripts/build-machine-payload.sh --output-dir "$out/payload"
(
  manifest=apps/desktop/package.json
  cp "$manifest" "$out/original.json"
  trap 'cp "$out/original.json" "$manifest"' EXIT
  for v in 1 2; do
    node --input-type=module - "$manifest" "$v" <<'JS'
import { readFileSync, writeFileSync } from "node:fs";
const [, , path, version] = process.argv;
const pkg = JSON.parse(readFileSync(path, "utf8"));
pkg.version = "0.0." + version;
writeFileSync(path, JSON.stringify(pkg, null, 2) + "\n");
JS
    pnpm --filter @koto/desktop package:mac
    bash deploy/scripts/sign-desktop.sh "$out/payload" </dev/null
    mkdir "$out/$v"
    mv apps/desktop/dist/KotoMac.app "$out/$v/"
    shasum -a 256 "$out/$v/KotoMac.app/Contents/Resources/app.asar"
  done
)
cd "$out"
image="KotoMac-$(node -p process.arch).dmg"
hdiutil create -nospotlight -srcfolder 2 -fs HFS+ -format UDZO -volname KotoOffline "$image"
codesign --timestamp=none --sign "$DEVELOPER_ID_APPLICATION" "$image" </dev/null
codesign --verify --strict "$image"
hdiutil verify "$image"
shasum -a 256 "$image"
