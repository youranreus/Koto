export interface DiffWebAssetBundle {
  readonly "index.html": string;
  readonly "diff-web.css": string;
  readonly "diff-web.js": string;
  readonly "manifest.json": string;
}

export const DIFF_WEB_BUNDLE_VERSION = "0.1.0-m0" as const;

export function createDiffWebAssets(): DiffWebAssetBundle {
  const manifest = {
    name: "@koto/diff-web",
    bundleVersion: DIFF_WEB_BUNDLE_VERSION,
    entry: "index.html",
    offline: true,
    assets: ["index.html", "diff-web.css", "diff-web.js"],
  };

  return {
    "index.html": `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Koto Diff Island</title>
    <link rel="stylesheet" href="./diff-web.css" />
  </head>
  <body>
    <main id="koto-diff-root" data-bundle-version="${DIFF_WEB_BUNDLE_VERSION}">
      <p>Koto offline diff island placeholder.</p>
    </main>
    <script type="module" src="./diff-web.js"></script>
  </body>
</html>
`,
    "diff-web.css": `:root {
  color-scheme: light dark;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", sans-serif;
}

body {
  margin: 0;
  padding: 16px;
}
`,
    "diff-web.js": `export const KOTO_DIFF_WEB_VERSION = "${DIFF_WEB_BUNDLE_VERSION}";

export function mountDiffIsland(root) {
  if (!root) {
    return;
  }
  root.setAttribute("data-mounted", "true");
}

if (typeof document !== "undefined") {
  mountDiffIsland(document.getElementById("koto-diff-root"));
}
`,
    "manifest.json": `${JSON.stringify(manifest, null, 2)}\n`,
  };
}
