import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, type Plugin } from "esbuild";
import { createDiffWebAssets } from "../src/index.ts";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const packageDir = resolve(scriptDir, "..");
const repoRoot = resolve(scriptDir, "../../..");
const appleResourcesDir = resolve(repoRoot, "apple/Packages/KotoDiffWeb/Resources");

/**
 * Retain common software-engineering Shiki grammars and Pierre light/dark themes
 * while pruning ~200 obscure grammars and unused themes so the committed offline
 * Apple bundle stays compact (< 2 MiB) and fast to parse in WKWebView.
 */
const KEPT_SHIKI_LANGS = new Set([
  "bash",
  "c",
  "cpp",
  "css",
  "diff",
  "dockerfile",
  "go",
  "html",
  "ini",
  "java",
  "javascript",
  "json",
  "jsonc",
  "jsx",
  "kotlin",
  "markdown",
  "python",
  "ruby",
  "rust",
  "shellscript",
  "sql",
  "swift",
  "toml",
  "tsx",
  "typescript",
  "xml",
  "yaml",
]);

const pruneUnusedShikiPlugin: Plugin = {
  name: "koto-prune-unused-shiki",
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /^@shikijs\/langs\// }, (args) => {
      const langName = args.path.slice("@shikijs/langs/".length).replace(/\.mjs$/, "");
      if (KEPT_SHIKI_LANGS.has(langName)) {
        return null;
      }
      return { path: args.path, namespace: "koto-pruned-shiki-lang" };
    });

    pluginBuild.onLoad({ filter: /.*/, namespace: "koto-pruned-shiki-lang" }, () => ({
      contents: "export default [];",
      loader: "js",
    }));

    pluginBuild.onResolve({ filter: /^@shikijs\/themes\// }, (args) => {
      return { path: args.path, namespace: "koto-pruned-shiki-theme" };
    });

    pluginBuild.onLoad({ filter: /.*/, namespace: "koto-pruned-shiki-theme" }, () => ({
      contents: 'export default { name: "empty", type: "dark", colors: {}, tokenColors: [] };',
      loader: "js",
    }));
  },
};

const { icons } = JSON.parse(
  readFileSync(resolve(repoRoot, "packages/design-tokens/generated/kubai-line-svgs.json"), "utf8"),
);
const names = [
  "arrow-up",
  "arrow-down",
  "arrow-up-right",
  "circle-plus",
  "circle-minus",
  "undo-2",
  "circle-check",
  "circle",
  "file",
  "chevron-down",
  "chevron-right",
];
const result = await build({
  define: {
    reviewFileImages: JSON.stringify(
      JSON.parse(
        readFileSync(new URL(import.meta.resolve("@koto/design-tokens/file-icons.json")), "utf8"),
      ).images,
    ),
    reviewIcons: JSON.stringify(Object.fromEntries(names.map((name) => [name, icons[name]]))),
  },
  entryPoints: [resolve(packageDir, "src/app.ts")],
  bundle: true,
  format: "iife",
  platform: "browser",
  target: ["safari18"],
  minify: true,
  sourcemap: false,
  legalComments: "none",
  write: false,
  plugins: [pruneUnusedShikiPlugin],
});

const outputFile = result.outputFiles?.[0];
if (outputFile === undefined) {
  throw new Error("esbuild produced no output for @koto/diff-web");
}

rmSync(appleResourcesDir, { recursive: true, force: true });
mkdirSync(appleResourcesDir, { recursive: true });

const assets = createDiffWebAssets(outputFile.text);
for (const [filename, content] of Object.entries(assets)) {
  const targetPath = resolve(appleResourcesDir, filename);
  writeFileSync(targetPath, content, "utf8");
  console.log(`Built ${targetPath} (${Buffer.byteLength(content, "utf8")} bytes)`);
}

writeFileSync(
  resolve(appleResourcesDir, "LICENSE-file-icons.txt"),
  readFileSync(resolve(repoRoot, "packages/design-tokens/generated/LICENSE-file-icons.txt")),
);
