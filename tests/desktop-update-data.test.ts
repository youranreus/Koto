import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { seedUpdateData } from "./desktop-update-data.ts";

test("update rehearsal checks durable Machine turns and desktop draft/pending state on reopen", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "koto-restore-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const check = seedUpdateData(root);
  check();
  const missing = mkdtempSync(join(tmpdir(), "koto-restore-"));
  onTestFinished(() => rmSync(missing, { recursive: true, force: true }));
  const checkMachine = seedUpdateData(missing);
  rmSync(join(missing, "machine.db"));
  expect(checkMachine).toThrow();
  writeFileSync(join(root, "desktop", "local.json"), "{}");
  expect(check).toThrow();
});
