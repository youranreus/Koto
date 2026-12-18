import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { writeMacIcns } from "../scripts/app-icon.ts";

// macOS uses the host bundle for the Dock and application switcher.
// Publish a complete copy atomically so concurrent instances can share it.
export async function devElectronBinary(dist: string): Promise<string> {
  const require = createRequire(import.meta.url);
  const binary: string = require("electron");
  if (process.platform !== "darwin") return binary;

  const version = require("electron/package.json").version;
  const cache = join(dist, `electron-${version}-${process.arch}`);
  const app = join(cache, "Koto Dev.app");
  const executable = join(app, "Contents/MacOS/Electron");
  if (existsSync(executable)) return executable;

  await mkdir(cache, { recursive: true });
  const temp = await mkdtemp(join(cache, "build-"));
  try {
    const copy = join(temp, "Koto Dev.app");
    execFileSync("ditto", [resolve(binary, "../../.."), copy]);
    const plist = join(copy, "Contents/Info.plist");
    for (const [key, value] of Object.entries({
      CFBundleName: "Koto Dev",
      CFBundleDisplayName: "Koto Dev",
      CFBundleIdentifier: "dev.koto.mac.dev",
    })) {
      execFileSync("plutil", ["-replace", key, "-string", value, plist]);
    }
    await writeMacIcns(join(copy, "Contents/Resources/electron.icns"));
    execFileSync("codesign", ["--force", "--sign", "-", copy]);
    try {
      await rename(copy, app);
    } catch (error) {
      if (!existsSync(executable)) throw error;
    }
    return executable;
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
}
