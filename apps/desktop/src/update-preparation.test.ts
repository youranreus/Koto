import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { updateReceipt } from "./update-macos.ts";
import { preparedInspector } from "./update-preparation.ts";
import { enterWorkspace } from "./update-supervisor.ts";

function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "koto-ready-")));
  const bundle = join(root, "KotoMac.app");
  mkdirSync(join(bundle, "Contents"), { recursive: true });
  writeFileSync(join(bundle, "Contents", "binary"), "one");
  return { root, bundle, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

test("a moved bundle retains its check but an in-place nested edit invalidates it", async () => {
  const { root, bundle, cleanup } = fixture();
  try {
    const inspect = vi.fn(async () => ({ version: "1.2.3", payload: "p", seal: "s" }));
    const check = preparedInspector(inspect);
    await check(bundle);
    const moved = join(root, "moved.app");
    renameSync(bundle, moved);
    await check(moved);
    expect(inspect).toHaveBeenCalledOnce();
    writeFileSync(join(moved, "Contents", "binary"), "two");
    await check(moved);
    expect(inspect).toHaveBeenCalledTimes(2);
  } finally {
    cleanup();
  }
});
test("a change during inspection cannot authorize the modified bundle", async () => {
  const { bundle, cleanup } = fixture();
  try {
    const check = preparedInspector(async () => {
      writeFileSync(join(bundle, "Contents", "other"), "data");
      return { version: "1.2.3", payload: "p", seal: "s" };
    });
    await expect(check(bundle)).rejects.toThrow();
  } finally {
    cleanup();
  }
});
test("workspace access and a rollback claim are mutually exclusive", () => {
  const { root, cleanup } = fixture();
  try {
    const proof = "a".repeat(64);
    updateReceipt(root).save({
      version: "1.2.3",
      phase: "restarting",
      backup: ".koto-update-AbC123",
      proof,
    });
    enterWorkspace(root);
    const gate = join(root, proof + ".started");
    expect(readFileSync(gate, "utf8")).toBe("started");
    expect(() => writeFileSync(gate, "rollback", { flag: "wx" })).toThrow();
    writeFileSync(gate, "rollback");
    expect(() => enterWorkspace(root)).toThrow();
  } finally {
    cleanup();
  }
});

test.runIf(process.platform === "darwin")(
  "Electron checks the physical ASAR and detects edits",
  () => {
    const { bundle, cleanup } = fixture();
    try {
      const electron = createRequire(import.meta.url)("electron") as string;
      execFileSync(
        electron,
        [
          "--input-type=module",
          "-e",
          `
          import assert from "node:assert/strict";
          import { join } from "node:path";
          import { preparedInspector } from "./update-preparation.ts";
          import { createRequire } from "node:module";
          const fs = createRequire(process.execPath)("original-fs");
          const bundle = process.argv[1];
          const archive = join(bundle, "Contents", "app.asar");
          fs.copyFileSync(join(process.resourcesPath, "default_app.asar"), archive);
          let checks = 0;
          const inspect = preparedInspector(async () => ({ version: String(++checks) }));
          await inspect(bundle);
          await inspect(bundle);
          assert.equal(checks, 1);
          fs.appendFileSync(archive, "changed");
          await inspect(bundle);
          assert.equal(checks, 2);
        `,
          bundle,
        ],
        { cwd: import.meta.dirname, env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" } },
      );
    } finally {
      cleanup();
    }
  },
);

test("rollback eligibility uses only a completed check of an unchanged original", async () => {
  const { bundle, cleanup } = fixture();
  try {
    const inspect = vi.fn(async () => ({ version: "1.0.1", seal: "old", payload: "same" }));
    const check = preparedInspector(inspect);
    await expect(check(bundle, true)).rejects.toThrow();
    expect(inspect).not.toHaveBeenCalled();
    await check(bundle);
    await expect(check(bundle, true)).resolves.toMatchObject({ seal: "old" });
    writeFileSync(join(bundle, "Contents", "binary"), "modified");
    await expect(check(bundle, true)).rejects.toThrow();
    expect(inspect).toHaveBeenCalledOnce();
  } finally {
    cleanup();
  }
});
