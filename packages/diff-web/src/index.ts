import { KOTO_TOKENS_CSS } from "@koto/design-tokens/generated";
import { DIFF_WEB_BUNDLE_VERSION } from "./version.ts";

export {
  type DiffWebBridgeOutboundMessage,
  type DiffWebLineSelection,
  type DiffWebLineSide,
  type DiffWebRenderPayload,
  type DiffWebTheme,
  type DiffWebViewMode,
  extractLineSelectionFromFileDiff,
  formatLineSelectionQuote,
} from "./bridge.ts";
export { DIFF_WEB_BUNDLE_VERSION } from "./version.ts";

export interface DiffWebAssetBundle {
  readonly "index.html": string;
  readonly "diff-web.css": string;
  readonly "diff-web.js": string;
  readonly "manifest.json": string;
}

export function createDiffWebAssets(bundledJs: string): DiffWebAssetBundle {
  const manifest = {
    name: "@koto/diff-web",
    bundleVersion: DIFF_WEB_BUNDLE_VERSION,
    entry: "index.html",
    offline: true,
    renderer: "@pierre/diffs",
    assets: ["index.html", "diff-web.css", "diff-web.js"],
  };

  return {
    "index.html": `<!doctype html>
<html lang="zh-CN" data-theme="light">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>变更审阅</title>
    <link rel="stylesheet" href="./diff-web.css" />
  </head>
  <body>
    <main id="koto-diff-root" data-bundle-version="${DIFF_WEB_BUNDLE_VERSION}"></main>
    <script src="./diff-web.js"></script>
  </body>
</html>
`,
    "diff-web.css": `${KOTO_TOKENS_CSS}
:root {
  font-family: var(--koto-font-sans);
  --koto-bg: var(--koto-bg-canvas);
  --koto-surface: var(--koto-bg-pane);
  --koto-surface-elevated: var(--koto-bg-elevated);
  --koto-accent: var(--koto-accent-fill);
  --koto-accent-fg: var(--koto-text-on-primary);
}

* {
  box-sizing: border-box;
}

html,
body {
  margin: 0;
  padding: 0;
  background: var(--koto-bg);
  color: var(--koto-text-primary);
  min-height: 100%;
  -webkit-font-smoothing: antialiased;
}

#koto-diff-root {
  padding: var(--koto-spacing-md);
  display: flex;
  flex-direction: column;
  gap: var(--koto-spacing-md);
}

.koto-selection-bar {
  position: sticky;
  top: var(--koto-spacing-sm);
  z-index: 20;
  display: flex;
  align-items: center;
  gap: var(--koto-spacing-sm);
  padding: var(--koto-spacing-sm) var(--koto-spacing-md);
  border-radius: var(--koto-radius-lg);
  border: var(--koto-hairline-width) solid var(--koto-border-secondary);
  background: var(--koto-surface-elevated);
  color: var(--koto-text-primary);
  font-size: var(--koto-font-size-xs);
}

.koto-selection-bar[hidden] {
  display: none;
}

.koto-selection-label {
  flex: 1;
  font-family: var(--koto-font-mono);
  font-size: 11.5px;
  color: var(--koto-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.koto-selection-quote-btn {
  appearance: none;
  border: none;
  border-radius: var(--koto-radius-full);
  padding: 5px 12px;
  font-size: var(--koto-font-size-xs);
  font-weight: 500;
  background: var(--koto-accent);
  color: var(--koto-accent-fg);
  cursor: pointer;
}

.koto-selection-quote-btn:hover {
  background: var(--koto-accent-hover);
}

.koto-selection-clear-btn {
  appearance: none;
  border: none;
  border-radius: var(--koto-radius-full);
  padding: 5px 10px;
  font-size: var(--koto-font-size-xs);
  background: transparent;
  color: var(--koto-text-secondary);
  cursor: pointer;
}

.koto-selection-clear-btn:hover {
  background: var(--koto-fill-hover);
  color: var(--koto-text-primary);
}

.koto-diff-list {
  display: flex;
  flex-direction: column;
  gap: var(--koto-spacing-md);
}

.koto-diff-file-card {
  border-radius: var(--koto-radius-lg);
  border: var(--koto-hairline-width) solid var(--koto-border-secondary);
  overflow: hidden;
  background: var(--koto-surface);
}

.koto-diff-file-host {
  width: 100%;
}

.koto-diff-empty {
  padding: 40px var(--koto-spacing-lg);
  text-align: center;
  font-size: var(--koto-font-size-sm);
  color: var(--koto-text-secondary);
}

#koto-diff-root.review { --koto-bg:var(--koto-bg-workbench); background:var(--koto-bg); min-height:100vh; display:block; padding:0 0 calc(100vh - var(--koto-workbench-diff-header-height)); overflow-anchor:none; font-size:var(--koto-workbench-code-font-size); font-variant-numeric:tabular-nums; }
.review header, .review .gap { display:flex; align-items:center; gap:4px; background:var(--koto-bg); color:var(--koto-text-secondary); }
.review header {position:sticky;top:0;z-index:5;height:var(--koto-workbench-diff-header-height);border-bottom:var(--koto-hairline-width) solid var(--koto-bg-workbench-divider);padding:0 6px;user-select:none;white-space:nowrap;}
.review .path {min-width:0;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;flex:1;cursor:pointer;color:var(--koto-text-primary);}
.review .added {color:var(--koto-status-addition);}
.review .deleted {color:var(--koto-status-deletion);}
.review svg {width:16px;height:16px;flex:none;}
.review button {display:inline-flex;align-items:center;justify-content:center;height:24px;flex:none;min-width:22px;padding:0 3px;cursor:pointer;border:none;background:transparent;border-radius:var(--koto-radius-md);font:inherit;color:inherit;}
.review button:hover {background:var(--koto-bg-workbench-hover);color:var(--koto-text-primary);}
.review button:disabled {opacity:.4;cursor:default;}
.review .waiting {height:140px;padding:16px;}
.review section>div {color:var(--koto-text-secondary);line-height:28px;}
.review .gap {background:var(--koto-bg-pane);height:26px;justify-content:center;user-select:none;}
.review .koto-selection-bar {position:fixed;top:auto;bottom:14px;left:12px;right:12px;}
.review diffs-container {
  --diffs-font-size:var(--koto-workbench-code-font-size);
  --diffs-line-height:var(--koto-workbench-code-line-height);
  --diffs-bg-override:var(--koto-bg);
  --diffs-addition-color-override:var(--koto-status-addition);
  --diffs-bg-addition-override:var(--koto-status-addition-line);
  --diffs-deletion-color-override:var(--koto-status-deletion);
  --diffs-bg-deletion-override:var(--koto-status-deletion-line);
  --diffs-bg-addition-emphasis-override:var(--koto-status-addition-inline);
  --diffs-bg-deletion-emphasis-override:var(--koto-status-deletion-inline);
}

#koto-diff-root.koto-source {
  padding: 0;
  background: var(--koto-bg-workbench);
  overflow-anchor: none;
  min-width: max-content;
}

.koto-source pre {
  margin: 0;
  font: var(--koto-workbench-code-font-size)/var(--koto-workbench-code-line-height) var(--koto-font-mono);
  tab-size: 4;
  font-variant-ligatures: none;
}

.koto-source code {
  display: grid;
  grid-template-columns: auto 1fr;
  font: inherit;
  cursor: pointer;
}

.koto-source [data-gutter] {
  position: sticky;
  left: 0;
  z-index: 1;
  min-width: calc(var(--line-digits) * 1ch + 2 * var(--koto-spacing-md));
  border-right: var(--koto-hairline-width) solid var(--koto-bg-workbench-divider);
  background: var(--koto-bg-workbench);
  color: var(--koto-text-tertiary);
  font-variant-numeric: tabular-nums;
  user-select: none;
  text-align: right;
}

.koto-source [data-line], .koto-source [data-column-number] {
  height: var(--koto-line-height-code-block);
  padding-inline: var(--koto-spacing-sm);
}

.koto-source [data-line]:hover { background: var(--koto-bg-workbench-hover); }
.koto-source .target { background: var(--koto-fill-hover); }
.koto-source .selected { background: var(--koto-accent-link-hover); }
[data-theme="light"] .koto-source span { color: color-mix(in srgb, var(--diffs-token-light, currentColor) 84%, var(--koto-text-primary)); }
[data-theme="dark"] .koto-source span { color: color-mix(in srgb, var(--diffs-token-dark, currentColor) 88%, var(--koto-text-primary)); }

.koto-diff-empty[hidden] {
  display: none;
}
`,
    "diff-web.js": bundledJs.endsWith("\n") ? bundledJs : `${bundledJs}\n`,
    "manifest.json": `${JSON.stringify(manifest, null, 2)}\n`,
  };
}
