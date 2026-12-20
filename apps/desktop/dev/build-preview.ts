import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const devDir = import.meta.dirname;
const desktopDir = resolve(devDir, "..");

export interface BuildPreviewOptions {
  outFile?: string | undefined;
}

export interface BuildPreviewResult {
  outFile: string;
  bytes: number;
}

export async function buildDesignSystemPreview(
  options: BuildPreviewOptions = {},
): Promise<BuildPreviewResult> {
  const outFile = options.outFile ?? resolve(desktopDir, "dist/preview/koto-design-system.html");
  const entry = resolve(devDir, "design-system-entry.tsx");

  const bundle = await build({
    entryPoints: [entry],
    outdir: "virtual",
    bundle: true,
    loader: { ".png": "dataurl" },
    write: false,
    platform: "browser",
    format: "iife",
    target: ["chrome124", "safari17"],
    minify: true,
    jsx: "automatic",
    define: {
      "process.env.NODE_ENV": '"production"',
    },
  });

  const jsFiles = bundle.outputFiles.filter((file) => file.path.endsWith(".js"));
  const cssFiles = bundle.outputFiles.filter((file) => file.path.endsWith(".css"));

  const css = cssFiles
    .map((file) => file.text)
    .join("\n")
    .replaceAll("</style", "<\\/style");
  const js = jsFiles
    .map((file) => file.text)
    .join("\n")
    .replaceAll("</script", "<\\/script");

  const html = `<!doctype html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Koto Design System</title>
    <style>${css}</style>
  </head>
  <body>
    <main id="root"></main>
    <script>${js}</script>
  </body>
</html>
`;

  await mkdir(dirname(outFile), { recursive: true });
  await writeFile(outFile, html, "utf8");
  return {
    outFile,
    bytes: Buffer.byteLength(html, "utf8"),
  };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = await buildDesignSystemPreview();
  const kb = (result.bytes / 1024).toFixed(1);
  console.log(`已构建离线单文件设计系统预览：${result.outFile} (${kb} KB)`);
}
