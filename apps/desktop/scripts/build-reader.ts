import { copyFile, writeFile } from "node:fs/promises";
import { build } from "esbuild";

const out = "../../apple/Packages/KotoDiffWeb/Reader";
await copyFile("../../packages/design-tokens/generated/koto-tokens.css", `${out}/html-tokens.css`);
await build({
  entryPoints: ["src/design/reader-entry.tsx"],
  bundle: true,
  minify: true,
  platform: "browser",
  outfile: `${out}/reader.js`,
  target: "safari26",
  // Keep embedded grammar whitespace escaped in the committed bundle.
  supported: { "template-literal": false },
  loader: { ".png": "dataurl" },
});
await writeFile(
  `${out}/reader.html`,
  `<!doctype html>
<html lang="zh-CN"><head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src data:; font-src data:">
<link rel="stylesheet" href="reader.css">
<script defer src="reader.js"></script>
</head><body><main></main></body></html>
`,
);
