// Keep both isolated drivers pinned to the sealed runtime in signed scenarios.
import assert from "node:assert/strict";
import { cpSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

export const desktop = fileURLToPath(new URL("../apps/desktop/", import.meta.url));
export const signed = process.argv[2] === "--signed";
const resources = join(desktop, "dist/KotoMac.app/Contents/Resources");
const embedded = join(resources, "koto-machine");
if (signed) assert.equal(process.execPath, realpathSync(join(embedded, "bin/node")));
const source = signed
  ? join(embedded, "app/apps/machine/src")
  : fileURLToPath(new URL("../apps/machine/src/", import.meta.url));
const load = (path: string) => import(pathToFileURL(join(source, path)).href);
export const { MachineDaemon }: typeof import("../apps/machine/src/daemon.ts") =
  await load("daemon.ts");
export const {
  createDefaultCodexCapabilities,
}: typeof import("../apps/machine/src/harness/codex-adapter.ts") = await load(
  "harness/codex-adapter.ts",
);
export const { enrollMachineWithHub }: typeof import("../apps/machine/src/hub-credentials.ts") =
  await load("hub-credentials.ts");
export const {
  buildStandardApprovalOptions,
}: typeof import("../apps/machine/src/harness/shared.ts") = await load("harness/shared.ts");

export function copyArchive(home: string) {
  assert.ok(signed);
  cpSync(join(resources, "app.asar"), join(home, "app.asar"));
}
