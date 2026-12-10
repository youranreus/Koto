import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createDiffWebAssets } from "../src/index.ts";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(scriptDir, "../../..");
const appleResourcesDir = resolve(repoRoot, "apple/Packages/KotoDiffWeb/Resources");

rmSync(appleResourcesDir, { recursive: true, force: true });
mkdirSync(appleResourcesDir, { recursive: true });

const assets = createDiffWebAssets();
for (const [filename, content] of Object.entries(assets)) {
  const targetPath = resolve(appleResourcesDir, filename);
  writeFileSync(targetPath, content, "utf8");
  console.log(`Built ${targetPath}`);
}
