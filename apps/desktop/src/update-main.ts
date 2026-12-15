import { lstatSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { app, type BrowserWindow, dialog } from "electron";
import { sandboxFlag } from "./access.ts";
import { checkStopped } from "./managed.ts";
import { enableEmbedded } from "./native.ts";
import { prepareForUpdate, type ServiceReport, serviceHost } from "./service-settings.ts";
import { installUpdate } from "./update.ts";
import {
  bundleInspector,
  exchangeBundles,
  systemTool,
  updateReceipt,
  verifyImage,
} from "./update-macos.ts";
import { downloadRelease } from "./update-source.ts";

const installed = "/Applications/KotoMac.app";
const executable = join(installed, "Contents/MacOS/KotoMac");
const cancel = { ok: false, message: "已取消更新。" };

async function copyBundle(source: string, destination: string) {
  if (
    basename(source) !== "KotoMac.app" ||
    (await realpath(source)) !== source ||
    !lstatSync(source).isDirectory()
  )
    throw Error();
  await systemTool("/usr/bin/ditto", ["--noacl", source, destination]);
}
async function copyImage(image: string, staged: string) {
  const mount = join(dirname(image), "volume");
  await mkdir(mount, { mode: 0o700 });
  await systemTool("/usr/bin/hdiutil", [
    "attach",
    "-readonly",
    "-nobrowse",
    "-noautoopen",
    "-mountpoint",
    mount,
    image,
  ]);
  try {
    await copyBundle(join(mount, "KotoMac.app"), staged);
  } finally {
    await systemTool("/usr/bin/hdiutil", ["detach", mount]);
  }
}

export async function manualUpdate(
  action: "check" | "local",
  parent: BrowserWindow,
  current: () => boolean,
  embedded: boolean,
  signal: AbortSignal,
  pick: () => Promise<string | undefined>,
): Promise<ServiceReport & { installed?: boolean }> {
  if (!app.isPackaged || process.execPath !== executable || realpathSync(executable) !== executable)
    return { ok: false, message: "请先将正式版 Koto 安装到应用程序文件夹。" };
  const prompt = (message: string, detail: string, label: string) =>
    current() &&
    parent.isFocused() &&
    dialog.showMessageBoxSync(parent, {
      message,
      detail,
      buttons: ["取消", label],
      defaultId: 0,
      cancelId: 0,
    }) === 1 &&
    current();
  const host = serviceHost(parent, current);
  let directory: string | undefined;
  let swapped = false;
  let changed = false;
  let restore = false;
  let mounted = false;
  let exchanged = false;
  const receipt = updateReceipt(join(app.getPath("userData"), "system"));
  let marked = false;
  try {
    const selected = action === "local" ? await pick() : undefined;
    if (!current() || (action === "local" && !selected)) return cancel;
    directory = await mkdtemp("/Applications/.koto-update-");
    const staged = join(directory, "KotoMac.app");
    let expected: string | undefined;
    if (selected) {
      await copyBundle(selected, staged);
    } else {
      const release = await downloadRelease(
        directory,
        app.getVersion(),
        (version) =>
          prompt(`发现 Koto ${version}`, "从 Koto 的发布页面下载更新包并验证签名。", "下载"),
        fetch,
        signal,
      );
      if (release === null) return { ok: true, message: "已是最新版本。" };
      if (!release || !current()) return cancel;
      expected = release.version;
      await verifyImage(release.path);
      mounted = true;
      await copyImage(release.path, staged);
      mounted = false;
      await rm(release.path);
    }
    const resume = () => {
      if (!restore) return true;
      return (
        enableEmbedded(true, () => {
          checkStopped(host.home);
          return true;
        }) === "enabled"
      );
    };
    const inspectBundle = bundleInspector();
    const result = await installUpdate({
      current,
      async inspect(slot) {
        const active = slot === "installed";
        const release = await inspectBundle(active ? installed : staged);
        const expectedVersion = active !== swapped ? app.getVersion() : expected;
        if (expectedVersion && release.version !== expectedVersion) throw Error();
        return release;
      },
      confirm(version, changes) {
        changed = changes;
        const confirmed = prompt(
          `安装 Koto ${version} 并重新启动？`,
          (changes
            ? "如已启用应用托管，将先安全停止本机后台服务，再重新启用。"
            : "本机后台服务会继续运行。") +
            `项目和会话会保留。若无法启动，可从以下文件夹恢复旧版本。\n${directory}`,
          "安装并重启",
        );
        if (confirmed) {
          receipt.save({ backup: basename(dirname(staged)), version });
          marked = true;
        }
        return confirmed;
      },
      async prepare(changes) {
        const enabled = changes && host.status() === "enabled";
        const result = await prepareForUpdate(host, changes, embedded, signal);
        restore = enabled && result.ok;
        return result;
      },
      swap() {
        if (changed && !swapped) {
          if (host.status() !== "notRegistered") throw Error();
          checkStopped(host.home);
        }
        const previous = swapped ? staged : installed;
        exchanged = true;
        exchangeBundles(
          join(previous, "Contents/Resources/koto-machine/bin/node"),
          installed,
          staged,
        );
        swapped = !swapped;
      },
      resume,
      async launch() {
        const { stdout } = await systemTool(executable, [sandboxFlag]);
        if (!stdout.includes("Koto sandbox passed")) throw Error();
      },
      scheduleRestart() {
        app.relaunch({ execPath: executable, args: [] });
      },
    });
    if (result.installed) {
      if (!resume())
        dialog.showErrorBox(
          "请重新启用本机后台服务",
          "重新启动后，请在设置中检查登录项和后台服务。",
        );
    } else if (marked && !swapped) receipt.save(null);
    return result;
  } catch {
    if (signal.aborted) return cancel;
    return { ok: false, message: "更新未完成，请检查网络、更新包和应用程序文件夹的写入权限。" };
  } finally {
    // Never recurse through a possibly mounted volume, or remove a retained previous release.
    if (directory && !exchanged && !mounted)
      await rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

export function showUpdateReceipt(directory: string) {
  if (!app.isPackaged || process.execPath !== executable) return;
  try {
    const file = updateReceipt(directory);
    const marker = file.load();
    if (!marker) return;
    const updated = app.getVersion() === marker.version;
    dialog.showMessageBoxSync({
      message: updated ? "Koto 已更新" : "上次更新中断，已保留当前版本",
      detail: `${
        updated
          ? `旧版本保存在 /Applications/${marker.backup}。如需恢复，请退出 Koto 后核对版本和签名。`
          : "请手动重新检查更新。"
      }如本机后台服务未运行，请在设置中检查登录项并重新启用。`,
      buttons: ["知道了"],
    });
    file.save(null);
  } catch {
    /* An unreadable receipt cannot authorize a retry or block startup. */
  }
}
