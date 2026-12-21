#!/usr/bin/env bash
set -euo pipefail
out="${1:?supply output .node path}"
headers="${NODE_INCLUDE_DIR:-$(node -p 'require("node:path").resolve(process.execPath, "../../include/node")')}"
hud="$(mktemp)"
trap 'rm -f "$hud"' EXIT
node - "$(dirname "$0")/../../../packages/design-tokens/tokens.json" > "$hud" <<'JS'
const { typography, radius, colors, spacing } = JSON.parse(require("node:fs").readFileSync(process.argv[2], "utf8"));
function color(hex) {
  const [r, g, b, a = 255] = hex.slice(1).match(/../g).map(pair => parseInt(pair, 16));
  return `[NSColor colorWithSRGBRed:${r/255} green:${g/255} blue:${b/255} alpha:${a/255}]`;
}
console.log(`#define HUD_FONT_SIZE ${typography.scale.xl.size}
#define HUD_RADIUS ${radius.xl}
#define HUD_BACKGROUND ${color(colors.surfaces.scrimHeavy.dark)}
#define HUD_TEXT ${color(colors.text.primary.dark)}
#define HUD_INSET_X ${spacing.xl}
#define HUD_INSET_Y ${spacing.lg}
#define HUD_LABEL_X ${spacing.sm}
#define HUD_LABEL_Y ${spacing.xs}`);
JS
xcrun clang -include "$hud" -bundle -undefined dynamic_lookup -fobjc-arc -O2 -Wall -Werror \
  -mmacosx-version-min=13.0 -DNAPI_VERSION=8 -I"$headers" \
  -framework AppKit -framework ServiceManagement \
  "$(dirname "$0")/bridge.m" -o "$out"
