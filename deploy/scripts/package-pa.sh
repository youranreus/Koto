#!/usr/bin/env bash
# Build a standalone CLI with the official Node runtime for each target.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
runtime=v26.15.0
[[ $(node -v) == "$runtime" ]] || { echo "Build with Node $runtime" >&2; exit 1; }
version=$(node -p 'require("./apps/pa/package.json").version')
out="$PWD/.koto-dev/releases/pa-v$version"
cache="$PWD/.koto-dev/pa-node"
mkdir -p "$out" "$cache"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
printf %s "$version" > "$work/version"
node_modules/.bin/esbuild apps/pa/src/cli.ts --bundle --platform=node --target=node26 \
  --define:process.env.WS_NO_BUFFER_UTIL=true --define:process.env.WS_NO_UTF_8_VALIDATE=true --format=esm --banner:js='import { createRequire } from "node:module"; const require = createRequire(process.execPath);' \
  --outfile="$work/cli.mjs"
cp apps/pa/src/hermes/koto-context/{plugin.yaml,__init__.py} "$work/"
if [[ $# == 0 ]]; then
  set -- "$(node -p 'process.platform+"-"+process.arch')"
fi
for target in "$@"; do
  case "$target" in
    darwin-arm64) sha=6de622de10ad1bd66a25d6d5d9cef09aafc9b9985a79e83dfa0d52f0c93be406 ;;
    darwin-x64) sha=4cb7bb2d4757f21159359588d340a77df31c6055af4948e0891de910474f7f06 ;;
    linux-arm64) sha=7fee839b2ac4e5f1ed4cf56c2e484b317e9ca8e06b7829fa10ba465a98251e67 ;;
    linux-x64) sha=a531f5c08156828506cb0db029ef0ed4c4411482a2961763bcb1408ff2dbc0c0 ;;
    *) echo "Unknown target: $target" >&2; exit 1 ;;
  esac
  name=node-$runtime-$target
  archive="$cache/$name.tar.gz"
  if [[ ! -f $archive ]]; then
    curl -fLsS --retry 3 "https://nodejs.org/dist/$runtime/$name.tar.gz" -o "$work/node.tar.gz"
    mv "$work/node.tar.gz" "$archive"
  fi
  echo "$sha  $archive" | shasum -a 256 -c -
  tar xzf "$archive" -C "$work" "$name/bin/node" "$name/LICENSE"
  dest="$out/$target"
  mkdir -p "$dest"
  (
    cd "$work"
    cat >sea.json <<JSON
{"main":"cli.mjs","mainFormat":"module","executable":"$name/bin/node","output":"koto-pa",
 "useSnapshot":false,"useCodeCache":false,"disableExperimentalSEAWarning":true,
 "execArgvExtension":"none","assets":{"version":"version","plugin.yaml":"plugin.yaml","__init__.py":"__init__.py"}}
JSON
    node --build-sea sea.json
    chmod 755 koto-pa
    if [[ $target == darwin-* ]]; then
      if [[ -n ${KOTO_PA_SIGN_IDENTITY:-} ]]; then
        echo '<plist version="1.0"><dict><key>com.apple.security.cs.allow-jit</key><true/></dict></plist>' > entitlement.plist
        codesign --force --timestamp --options runtime --entitlements entitlement.plist --sign "$KOTO_PA_SIGN_IDENTITY" koto-pa
      else
        codesign --force -s - koto-pa
      fi
      codesign --verify --strict koto-pa
    fi
    mv koto-pa "$dest/"
  )
  cp "$work/$name/LICENSE" "$dest/Node-LICENSE"
  for dep in apps/pa/node_modules/ws packages/protocol/node_modules/zod packages/transport/node_modules/image-size; do
    cp "$dep/LICENSE" "$dest/${dep##*/}-LICENSE"
  done
  file="koto-pa-$version-$target.tar.gz"
  COPYFILE_DISABLE=1 tar czf "$out/$file" -C "$dest" koto-pa Node-LICENSE ws-LICENSE zod-LICENSE image-size-LICENSE
  (cd "$out" && shasum -a 256 "$file" > "$file.sha256")
done
