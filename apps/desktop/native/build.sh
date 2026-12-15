#!/usr/bin/env bash
set -euo pipefail
out="${1:?supply output .node path}"
headers="${NODE_INCLUDE_DIR:-$(node -p 'require("node:path").resolve(process.execPath, "../../include/node")')}"
xcrun clang -bundle -undefined dynamic_lookup -fobjc-arc -O2 -Wall -Werror \
  -mmacosx-version-min=13.0 -DNAPI_VERSION=8 -I"$headers" \
  -framework AppKit -framework ApplicationServices -framework ServiceManagement \
  "$(dirname "$0")/bridge.m" -o "$out"
