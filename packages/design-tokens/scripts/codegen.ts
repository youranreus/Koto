import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  generateCssTokens,
  generateSwiftTokens,
  generateTsTokens,
  loadDesignTokens,
} from "../src/index.ts";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "../../..");

const cssOutputPath = resolve(repoRoot, "packages/design-tokens/generated/koto-tokens.css");
const tsOutputPath = resolve(repoRoot, "packages/design-tokens/generated/tokens.ts");
const swiftOutputPath = resolve(
  repoRoot,
  "apple/Packages/KotoDesign/Sources/KotoDesign/Generated/KotoDesignTokens.generated.swift",
);

const tokens = loadDesignTokens();
const outputs: ReadonlyArray<readonly [string, string]> = [
  [cssOutputPath, generateCssTokens(tokens)],
  [tsOutputPath, generateTsTokens(tokens)],
  [swiftOutputPath, generateSwiftTokens(tokens)],
];

for (const [targetPath, content] of outputs) {
  mkdirSync(dirname(targetPath), { recursive: true });
  writeFileSync(targetPath, content, "utf8");
  console.log(`Generated ${targetPath} (${Buffer.byteLength(content, "utf8")} bytes)`);
}
