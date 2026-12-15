import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { build } from "esbuild";
import manifest from "../package.json" with { type: "json" };

const out = "dist/app";
await rm(out, { recursive: true, force: true });
await mkdir(`${out}/renderer`, { recursive: true });
await writeFile(
  `${out}/package.json`,
  JSON.stringify({
    name: "koto-desktop",
    version: manifest.version,
    main: "main.cjs",
  }),
);
await copyFile("src/index.html", `${out}/renderer/index.html`);
await build({
  entryPoints: ["src/main.ts", "src/preload.ts"],
  outdir: out,
  outExtension: { ".js": ".cjs" },
  bundle: true,
  external: ["electron"],
  platform: "node",
  format: "cjs",
});
await build({
  entryPoints: ["src/app.tsx", "src/app.css"],
  outdir: `${out}/renderer`,
  bundle: true,
  platform: "browser",
  minify: true,
});
