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
import { exchangeBundles, identifyUpdateTarget, inspectBundle } from "./update-macos.ts";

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

test.runIf(process.platform === "darwin")(
  "an unsigned target must still match Koto and the running version",
  async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "update-target-")));
    try {
      const app = join(root, "KotoMac.app");
      const executable = join(app, "Contents/MacOS/KotoMac");
      const plist = join(app, "Contents/Info.plist");
      mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
      writeFileSync(executable, "unsigned");
      const info = {
        CFBundleIdentifier: "dev.koto.mac",
        CFBundleExecutable: "KotoMac",
        CFBundleShortVersionString: "1.0.0",
      };
      writeFileSync(plist, JSON.stringify(info));
      const target = await identifyUpdateTarget(app, "1.0.0");
      await expect(identifyUpdateTarget(app, "1.0.1")).rejects.toThrow();
      rmSync(executable);
      symlinkSync(plist, executable);
      await expect(identifyUpdateTarget(app, "1.0.0")).rejects.toThrow();
      rmSync(executable);
      writeFileSync(executable, "replacement");
      expect((await identifyUpdateTarget(app, "1.0.0")).id).not.toBe(target.id);
      writeFileSync(plist, JSON.stringify({ ...info, CFBundleIdentifier: "another.app" }));
      await expect(identifyUpdateTarget(app, "1.0.0")).rejects.toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  },
);
