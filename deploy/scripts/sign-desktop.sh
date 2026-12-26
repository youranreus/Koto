#!/usr/bin/env bash
# Local P1 by default. Explicit --release contacts Apple's timestamp service.
# Neither mode submits a package, installs it or registers any service.
set -euo pipefail
root="$(cd "$(dirname "$0")/../.." && pwd -P)"
desktop="$root/apps/desktop"
apple="$root/deploy/apple"
app="$desktop/dist/KotoMac.app"
resources="$app/Contents/Resources"
frameworks="$app/Contents/Frameworks"
payload="${1:?pass a fresh build-machine-payload.sh output directory}"
machine="$resources/koto-machine"
plist="$app/Contents/Library/LaunchAgents/dev.koto.machine.plist"
identity="${DEVELOPER_ID_APPLICATION:?set DEVELOPER_ID_APPLICATION to your signing identity}"
[[ "$(cd "$resources" && pwd -P)" == "$resources" && ! -e "$machine" && ! -L "$machine" ]] ||
  { echo 'Expected a fresh desktop package in apps/desktop/dist' >&2; exit 1; }
[[ "$(plutil -extract CFBundleIdentifier raw "$app/Contents/Info.plist")" == dev.koto.mac ]]
[[ "$(plutil -extract CFBundleURLTypes.0.CFBundleURLSchemes.0 raw "$app/Contents/Info.plist")" == koto ]]
timestamp=--timestamp=none
if [[ "$payload" == --release ]]; then
  [[ ( $# == 3 || $# == 5 ) && "$identity" == "Developer ID Application: "*" (UT6A2M8G3J)" ]]
  [[ "$(plutil -extract CFBundleShortVersionString raw "$app/Contents/Info.plist")" == "$2" ]]
  for version in "$2" "$3"; do
    [[ "$version" =~ ^(0|[1-9][0-9]{0,8})[.](0|[1-9][0-9]{0,8})[.](0|[1-9][0-9]{0,8})$ && "$version" != 0.0.0 ]]
  done
  timestamp=--timestamp
  work="$(mktemp -d "${TMPDIR:-/tmp}/koto-release.XXXXXXXX")"
  trap 'rm -rf "$work"' EXIT
  if [[ $# == 5 ]]; then
    [[ "$4" == /*.app && -d "$4" && ! -L "$4" ]]
    source_app="$(cd "$work" && pwd -P)/KotoMac.app"
    ditto "$4" "$source_app"
    node "$root/deploy/scripts/desktop-release.ts" source "$source_app" "$2" "$3" "$5"
    payload="$source_app/Contents/Resources/koto-machine"
  else
    payload="$work/payload"
    MACOSX_DEPLOYMENT_TARGET=13.5 bash "$root/deploy/scripts/build-machine-payload.sh" --output-dir "$payload" --version "$3"
  fi
else
  [[ $# == 1 ]]
fi
[[ -x "$payload/bin/node" && -x "$payload/koto-machine-launcher" &&
   -f "$payload/app/apps/machine/src/cli.ts" && -f "$resources/app.asar" ]]

sign() {
  codesign --force --options runtime "$timestamp" --sign "$identity" "$@"
}

bash "$desktop/native/build.sh" "$resources/koto-native.node"
ditto "$payload" "$machine"
chmod -R u+rwX,go+rX,go-w "$machine"
mkdir -p "$(dirname "$plist")"
chmod 0755 "$app/Contents/Library" "$app/Contents/Library/LaunchAgents"
cp "$apple/dev.koto.machine.plist.template" "$plist"
chmod 0644 "$plist"
plutil -lint "$plist"

# Seal leaf binaries before their containers. Existing updaters only allow
# Claude to retain its vendor signature. Verify Cursor's original helpers
# before signing the packaged copies. Audited, reused payloads stay intact.
while IFS= read -r -d '' file; do
  case "$file" in
    */@cursor/sdk-darwin-*/bin/rg|*/@cursor/sdk-darwin-*/bin/cursorsandbox)
      if [[ $# != 5 ]]; then
        codesign --verify --strict \
          -R="anchor apple generic and identifier \"${file##*/}\" and certificate leaf[subject.OU] = \"DCNK4UB866\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists" "$file"
        sign "$file"
      fi
      ;;
    *.node|*.so|*.dylib) sign "$file" ;;
    *) if file -b "$file" | grep -q 'Mach-O'; then
         if ! codesign --verify --strict "$file" 2>/dev/null ||
            codesign -dv "$file" 2>&1 | grep -q 'Signature=adhoc'; then
           sign "$file"
         fi
       fi ;;
  esac
done < <(find "$machine/app" -type f \( -perm +111 -o -name '*.node' -o -name '*.so' -o -name '*.dylib' \) -print0)
sign --entitlements "$apple/NodeRuntime.entitlements" "$machine/bin/node"
sign "$machine/koto-machine-launcher"
sign "$resources/koto-native.node"

for framework in "$frameworks"/*.framework; do
  while IFS= read -r -d '' file; do
    if file -b "$file" | grep -q 'Mach-O'; then sign "$file"; fi
  done < <(find "$framework" -type f \( -name '*.dylib' -o -path '*/Helpers/*' -o -name ShipIt \) -print0)
  sign "$framework"
done
for helper in "$frameworks"/*.app; do
  sign --entitlements "$apple/DesktopHelper.entitlements" "$helper"
done
sign --entitlements "$apple/Desktop.entitlements" "$app"

requirement="$(plutil -extract requirement raw "$desktop/native/signature.json")"
[[ -n "$requirement" ]]
codesign --verify --deep --strict --verbose=2 \
  -R="$requirement" "$app"
for item in "$app" "$frameworks"/*.app "$frameworks"/*.framework "$resources/koto-native.node" \
            "$machine/bin/node" "$machine/koto-machine-launcher"; do
  codesign --verify --strict "$item"
  codesign -dv --verbose=2 "$item" 2>&1 | grep -E '^(Executable|Identifier|CodeDirectory |TeamIdentifier)'
done
for bin in "$app/Contents/MacOS/KotoMac" "$frameworks/Electron Framework.framework/Electron Framework" \
           "$resources/koto-native.node" "$machine/bin/node" "$machine/koto-machine-launcher"; do
  shasum -a 256 "$bin"
  target="$(xcrun vtool -show-build "$bin" | awk '/minos/ { print $2; exit }')"
  echo "minos $target"
  awk -v version="$target" 'BEGIN {split(version, v, "."); exit !(v[1] && (v[1]<13 || (v[1]==13 && v[2]<=5)))}' ||
    { echo "Binary requires macOS newer than the 13.5 candidate" >&2; exit 1; }
done
if [[ "$timestamp" == --timestamp ]]; then
  node "$root/deploy/scripts/desktop-release.ts" signed "$app" "$2" "$3" "${@:5}"
fi
"$machine/bin/node" "$desktop/native/check.mjs" "$resources/koto-native.node"
