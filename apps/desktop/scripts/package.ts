import { execFileSync } from "node:child_process";
import { rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { FuseV1Options, FuseVersion, flipFuses } from "@electron/fuses";
import { packager } from "@electron/packager";
import manifest from "../package.json" with { type: "json" };
import { writeMacIcns } from "./app-icon.ts";

if (process.platform !== "darwin") throw Error("请在 Mac 上打包");
if (process.arch !== "arm64" && process.arch !== "x64") throw Error("暂不支持这台 Mac");

const icnsPath = "dist/Koto.icns";
await writeMacIcns(icnsPath);

const [folder] = await packager({
  dir: "dist/app",
  out: "dist",
  name: "Koto",
  executableName: "KotoMac",
  appBundleId: "dev.koto.mac",
  icon: icnsPath,
  electronVersion: manifest.devDependencies.electron,
  platform: "darwin",
  arch: process.arch,
  overwrite: true,
  asar: true,
  prune: false,
  protocols: [{ name: "Koto", schemes: ["koto"] }],

  extendInfo: {
    LSMinimumSystemVersion: "13.5",
    NSAppleEventsUsageDescription: "Koto 需要在你选择的终端中打开会话。",
  },
});
if (!folder) throw Error("未生成桌面应用");
await rm("dist/KotoMac.app", { recursive: true, force: true });
await rename(join(folder, "Koto.app"), "dist/KotoMac.app");
// Packager derives the display name from the updater's fixed executable name.
execFileSync("plutil", [
  "-replace",
  "CFBundleDisplayName",
  "-string",
  "Koto",
  "dist/KotoMac.app/Contents/Info.plist",
]);
await flipFuses("dist/KotoMac.app", {
  version: FuseVersion.V1,
  resetAdHocDarwinSignature: true,
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
  [FuseV1Options.GrantFileProtocolExtraPrivileges]: false,
});
