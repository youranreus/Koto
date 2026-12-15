import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { exchangeBundles, inspectBundle } from "./update-macos.ts";

test.skipIf(process.platform !== "darwin")(
  "atomic swap always keeps the prior package and can undo a failed launch",
  () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "update-")));
    try {
      const installed = join(root, "KotoMac.app"),
        staged = join(root, "candidate");
      for (const path of [installed, staged]) {
        mkdirSync(path);
        writeFileSync(join(path, "data"), path);
      }
      exchangeBundles(process.execPath, installed, staged);
      expect(readFileSync(join(installed, "data"), "utf8")).toBe(staged);
      exchangeBundles(process.execPath, installed, staged);
      expect(readFileSync(join(installed, "data"), "utf8")).toBe(installed);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
test("untrusted bundle links never qualify for inspection", async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "update-")));
  try {
    symlinkSync(root, join(root, "KotoMac.app"));
    await expect(inspectBundle(join(root, "KotoMac.app"))).rejects.toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("a persisted interruption never supplies executable paths to recovery", async () => {
  const { updateReceipt } = await import("./update-macos.ts");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "update-")));
  try {
    const marker = updateReceipt(root);
    marker.save({ backup: ".koto-update-Aabc58", version: "1.0.1" });
    expect(updateReceipt(root).load()).toEqual({ backup: ".koto-update-Aabc58", version: "1.0.1" });
    for (const backup of ["../../KotoMac.app", "/tmp/other", ".koto-update-../foo"])
      expect(() => marker.save({ backup, version: "1.0.1" })).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
test("an interrupted update retains the last service or exchange checkpoint", async () => {
  const { updateReceipt } = await import("./update-macos.ts");
  const root = realpathSync(mkdtempSync(join(tmpdir(), "update-")));
  try {
    const marker = {
      backup: ".koto-update-Aabc58",
      version: "1.0.1",
      phase: "stopRequested" as const,
    };
    updateReceipt(root).save(marker);
    expect(updateReceipt(root).load()).toEqual(marker);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
