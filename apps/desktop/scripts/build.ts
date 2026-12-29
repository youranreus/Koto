import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { build } from "esbuild";
import manifest from "../package.json" with { type: "json" };
import { desktopVersion } from "../scripts/build-version.ts";
import { writeDockIconPng } from "./app-icon.ts";

const out = "dist/app";
await rm(out, { recursive: true, force: true });
await mkdir(`${out}/renderer`, { recursive: true });
await writeFile(
  `${out}/package.json`,
  JSON.stringify({
    name: "koto-desktop",
    productName: "Koto",
    version: manifest.version,
    main: "main.cjs",
  }),
);
await writeDockIconPng(`${out}/app-icon.png`);
// Rasterize shared Kubai Line paths only at build time. Tray needs native PNGs.
const tokens = resolve("../../packages/design-tokens");
const { Resvg } = createRequire(resolve(tokens, "package.json"))("@resvg/resvg-js");
const { icons } = JSON.parse(
  await readFile(resolve(tokens, "generated/kubai-line-svgs.json"), "utf8"),
);
for (const icon of ["sparkles", "sparkles-off"]) {
  if (!icons[icon]) throw Error("菜单栏图标缺失");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="36" height="36">${icons[icon]}</svg>`;
  await writeFile(`${out}/${icon}@2x.png`, new Resvg(svg).render().asPng());
}
await copyFile(
  createRequire(import.meta.url).resolve("pdfjs-dist/build/pdf.worker.min.mjs"),
  `${out}/renderer/pdf.worker.mjs`,
);
for (const dependency of ["@meowsora/bloub-react", "fflate"]) {
  await copyFile(
    `node_modules/${dependency}/LICENSE`,
    `${out}/LICENSE-${dependency.split("/").at(-1)}`,
  );
}
await copyFile("src/index.html", `${out}/renderer/index.html`);
await build({
  entryPoints: ["src/main.ts", "src/update-helper.ts", "src/preload.ts", "src/tool-preload.ts"],
  loader: { ".css": "text" },
  outdir: out,
  outExtension: { ".js": ".cjs" },
  bundle: true,
  external: ["electron"],
  platform: "node",
  format: "cjs",
});
await build({
  entryPoints: ["src/app.tsx", "src/boot-theme.ts"],
  define: desktopVersion(),
  loader: { ".png": "dataurl" },
  outdir: `${out}/renderer`,
  bundle: true,
  platform: "browser",
  minify: true,
});

// Keep regression fixtures for the previous workspace outside the packaged app.
if (process.argv.includes("--legacy-fixture")) {
  await build({
    entryPoints: ["src/legacy-app.tsx"],
    outfile: "dist/legacy/app.js",
    bundle: true,
    platform: "browser",
    minify: true,
  });
}
