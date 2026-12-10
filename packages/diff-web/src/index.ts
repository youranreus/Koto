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
<html lang="en" data-theme="light">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Koto Diff Island</title>
    <link rel="stylesheet" href="./diff-web.css" />
  </head>
  <body>
    <main id="koto-diff-root" data-bundle-version="${DIFF_WEB_BUNDLE_VERSION}"></main>
    <script src="./diff-web.js"></script>
  </body>
</html>
`,
    "diff-web.css": `:root {
  color-scheme: light dark;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
  --koto-bg: #ffffff;
  --koto-surface: #f7f7f8;
  --koto-surface-elevated: #f0f1f3;
  --koto-text-primary: #141416;
  --koto-text-secondary: #686b73;
  --koto-accent: #1680f3;
  --koto-accent-fg: #ffffff;
}

:root[data-theme="dark"] {
  --koto-bg: #16171a;
  --koto-surface: #1e2024;
  --koto-surface-elevated: #262930;
  --koto-text-primary: #f2f3f5;
  --koto-text-secondary: #989da6;
  --koto-accent: #2c8ff8;
  --koto-accent-fg: #ffffff;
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
  padding: 12px;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.koto-selection-bar {
  position: sticky;
  top: 8px;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 12px;
  background: var(--koto-surface-elevated);
  color: var(--koto-text-primary);
  font-size: 12px;
}

.koto-selection-bar[hidden] {
  display: none;
}

.koto-selection-label {
  flex: 1;
  font-family: "SF Mono", ui-monospace, Menlo, monospace;
  font-size: 11.5px;
  color: var(--koto-text-secondary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.koto-selection-quote-btn {
  appearance: none;
  border: none;
  border-radius: 8px;
  padding: 5px 10px;
  font-size: 12px;
  font-weight: 600;
  background: var(--koto-accent);
  color: var(--koto-accent-fg);
  cursor: pointer;
}

.koto-selection-clear-btn {
  appearance: none;
  border: none;
  border-radius: 8px;
  padding: 5px 8px;
  font-size: 12px;
  background: transparent;
  color: var(--koto-text-secondary);
  cursor: pointer;
}

.koto-diff-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.koto-diff-file-card {
  border-radius: 12px;
  overflow: hidden;
  background: var(--koto-surface);
}

.koto-diff-file-host {
  width: 100%;
}

.koto-diff-empty {
  padding: 40px 16px;
  text-align: center;
  font-size: 13px;
  color: var(--koto-text-secondary);
}

.koto-diff-empty[hidden] {
  display: none;
}
`,
    "diff-web.js": bundledJs.endsWith("\n") ? bundledJs : `${bundledJs}\n`,
    "manifest.json": `${JSON.stringify(manifest, null, 2)}\n`,
  };
}
