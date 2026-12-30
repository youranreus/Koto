import { readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { app, type BrowserWindow, dialog } from "electron";
import { checkStopped, discover } from "./managed.ts";
import { enableEmbedded } from "./native.ts";
import {
  prepareForUpdate,
  type ServiceReport,
  serviceHost,
  serviceRecovery,
  unregisteredForUpdate,
} from "./service-settings.ts";
import { installUpdate, type Release } from "./update.ts";
import type { Feed } from "./update-feed.ts";
import { bundleFiles } from "./update-fs.ts";
import {
  bundleInspector,
  exchangeBundles,
  identifyUpdateTarget,
  type UpdatePhase,
  updateReceipt,
} from "./update-macos.ts";
import { copyBundle, installed, stagedPath } from "./update-preparation.ts";
import { matchRestart, restartTicket } from "./update-restart.ts";
import { superviseRestart } from "./update-supervisor.ts";

const executable = join(installed, "Contents/MacOS/KotoMac");
const cancel = { ok: false, cancelled: true, message: "已取消更新。" };

export async function manualUpdate(
  action: "install" | "local",
  parent: BrowserWindow,
  current: () => boolean,
  embedded: boolean,
  signal: AbortSignal,
  pick: () => Promise<string | undefined>,
  cached?: {
    feed: Feed;
    path: string;
    inspect: (path: string, cachedOnly?: boolean) => Promise<Release>;
    timing: { verifyMs: number; prepareMs: number };
    discard: () => void;
  },
): Promise<ServiceReport & { installed?: boolean }> {
  if (!app.isPackaged || process.execPath !== executable || realpathSync(executable) !== executable)
    return { ok: false, message: "请先将 Koto 安装到应用程序文件夹。" };
  let waitingMs = 0;
  const prompt = (message: string, detail: string, label: string) => {
    const before = Date.now();
    const confirmed =
      current() &&
      (action === "install" || parent.isFocused()) &&
      dialog.showMessageBoxSync(parent, {
        message,
        detail,
        buttons: ["取消", label],
        defaultId: 0,
        cancelId: 0,
      }) === 1 &&
      current();
    waitingMs += Date.now() - before;
    return confirmed;
  };
  let originalSeal: string | null = null;
  let targetId: string | undefined;
  const inspectBundle = cached?.inspect ?? bundleInspector();
  // This callback only authorizes stopping the existing service for this
  // replacement. It never authorizes starting code from an unsigned bundle.
  const host = serviceHost(parent, current, undefined, async () => {
    if (targetId) return (await identifyUpdateTarget(installed, app.getVersion())).id === targetId;
    const active = await inspectBundle(installed);
    return active.version === app.getVersion() && active.seal === originalSeal;
  });
  if (action === "install")
    host.confirmUpdateInterrupt = (work) =>
      prompt(
        work ? "本机仍有工作正在进行" : "无法确认本机任务状态",
        work ? `立即更新将中断 ${work}。` : "继续更新可能会中断正在进行的工作。",
        "强制安装并重启",
      );
  let directory: string | undefined;
  let swapped = false;
  let changed = false;
  let restore = false;
  const started = Date.now();
  let exchanged = false;
  const receipt = updateReceipt(join(app.getPath("userData"), "system"));
  let targetVersion = "";
  let phase: UpdatePhase | undefined;
  function checkpoint(next: UpdatePhase) {
    if (!directory) throw Error();
    receipt.save({ backup: basename(directory), version: targetVersion, phase: next });
    phase = next;
  }
  function recoveryNeeded() {
    return phase && phase !== "approved";
  }
  function warn(message: string) {
    const detail = targetId
      ? "请保留项目和会话数据，手动安装新版 Koto 后再启用本机后台服务。"
      : recoveryAdvice(phase, directory);
    dialog.showErrorBox(
      "请检查更新状态",
      message.includes(detail) ? message : `${message}\n${detail}`,
    );
  }
  try {
    if (receipt.load())
      return { ok: false, message: "请重新打开 Koto，核对上次更新并确认恢复正常后再试。" };
    const selected = action === "local" ? await pick() : undefined;
    if (!current() || (action === "local" && !selected)) return cancel;
    directory = await mkdtemp("/Applications/.koto-update-");
    const backupPath = join(directory, "KotoMac.app");
    let staged = backupPath;
    const expected = cached?.feed.version;
    if (selected) await copyBundle(selected, staged);
    else {
      if (!cached || !current()) return cancel;
      staged = stagedPath(cached.path);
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
    let script: Buffer | undefined;
    let installedSeal: string | undefined;
    const result = await installUpdate({
      current,
      async identifyOriginal(slot) {
        const target = await identifyUpdateTarget(
          slot === "installed" ? installed : staged,
          app.getVersion(),
        );
        targetId ??= target.id;
        return target;
      },
      async inspect(slot) {
        const active = slot === "installed";
        const original = active !== swapped;
        const cachedOnly = original && !originalSeal && !!cached;
        const release = await inspectBundle(active ? installed : staged, cachedOnly).catch(
          (error) => {
            if (!active && !swapped && !exchanged) cached?.discard();
            throw error;
          },
        );
        const expectedVersion = original ? app.getVersion() : expected;
        if (expectedVersion && release.version !== expectedVersion) {
          if (!active && !swapped && !exchanged) cached?.discard();
          throw Error();
        }
        if (!swapped) {
          if (active) originalSeal ??= release.seal;
          else installedSeal ??= release.seal;
        }
        return release;
      },
      confirm(version, changes) {
        changed = changes || Boolean(host.child?.());
        const confirmed =
          action === "install"
            ? current() && version === expected
            : prompt(
                `安装 Koto ${version} 并重新启动？`,
                (changed
                  ? "如已启用应用托管，会先安全停止本机后台服务。更新成功后会自动恢复。"
                  : "本机后台服务会继续运行。") +
                  (originalSeal
                    ? `项目和会话会保留。请记下恢复方法。\n${recoverySteps(dirname(staged))}`
                    : "项目和会话会保留。如果更新失败，无法自动恢复旧版。"),
                "安装并重启",
              );
        if (confirmed) {
          targetVersion = version;
          checkpoint("approved");
        }
        return confirmed;
      },
      async prepare(changes) {
        const result = await prepareForUpdate(host, changes, embedded, signal, checkpoint);
        restore = result.ok && result.login === false;
        return result;
      },
      swap() {
        if (changed) {
          if (!unregisteredForUpdate(host) || !host.free()) throw Error();
          checkStopped(host.home);
        }
        checkpoint(swapped ? "rollingBack" : "exchanging");
        if (staged !== backupPath) {
          renameSync(staged, backupPath);
          staged = backupPath;
        }
        // Read from the verified candidate at its unique path before exchange.
        // Electron may still cache the old ASAR at the live application path.
        if (!swapped)
          script = readFileSync(join(staged, "Contents/Resources/app.asar/update-helper.cjs"));
        exchanged = true;
        exchangeBundles(
          join(staged, "Contents/Resources/koto-machine/bin/node"),
          installed,
          staged,
        );
        swapped = !swapped;
        if (swapped) checkpoint("exchanged");
      },
      resume() {
        // installUpdate re-inspects the original seal and payload before this callback.
        if (phase === "rollingBack") checkpoint("rolledBack");
        return resume();
      },
      async scheduleRestart() {
        if (!script || !installedSeal) throw Error();
        const backup = basename(dirname(staged));
        const action = restore
          ? "restore"
          : !changed && embedded && host.status() === "enabled"
            ? "reconnect"
            : "none";
        const ticket = restartTicket(action, targetVersion, backup);
        receipt.save({ backup, version: targetVersion, phase: "restarting", proof: ticket.proof });
        phase = "restarting";
        await superviseRestart(
          {
            backup,
            argument: ticket.argument,
            proof: ticket.proof,
            version: targetVersion,
            originalSeal,
            installedSeal,
            started,
            waitingMs,
            ...(cached && { preparation: cached.timing }),
            unchanged: !changed,
            system: join(app.getPath("userData"), "system"),
          },
          script,
        );
      },
    });
    // Until the real workspace opens, keep a changed service stopped so a
    // failed startup cannot leave a replacement running against old data.
    if (!result.installed) {
      if (recoveryNeeded()) {
        if (!exchanged && result.originalVerified) checkpoint("retained");
        warn(result.message);
      } else if (phase) receipt.save(null);
      return {
        ok: result.ok,
        message: result.message,
        ...(result.cancelled && { cancelled: true }),
      };
    }
    return result;
  } catch {
    if (recoveryNeeded()) {
      const message = "更新中断，请保留现有文件，核对应用版本和签名。";
      warn(message);
      return { ok: false, message };
    }
    if (signal.aborted) return cancel;
    return { ok: false, message: "更新未完成，请检查网络、更新包和应用程序文件夹的写入权限。" };
  } finally {
    // The exchanged directory may be the only surviving backup.
    if (directory && !exchanged && !recoveryNeeded())
      await bundleFiles.rm(directory, { recursive: true, force: true }).catch(() => {});
  }
}

function recoverySteps(directory: string) {
  return `若无法启动，请退出 Koto，保留项目和会话数据。在已安装依赖的可信 Koto 源码目录中使用 Node.js 26 运行以下命令，核验两个版本后手动恢复。\nnode apps/desktop/scripts/recover-update.ts ${basename(directory)}`;
}

function recoveryAdvice(phase: UpdatePhase | undefined, directory: string | undefined) {
  if (phase === "retained" || phase === "rolledBack") return serviceRecovery;
  const verify = "请保留应用和数据，先核验应用版本和签名。确认前请勿启动本机后台服务。";
  if (
    !directory ||
    (phase && !["exchanging", "exchanged", "rollingBack", "restarting"].includes(phase))
  )
    return verify;
  return `${verify}\n${recoverySteps(directory)}`;
}

export function pendingServiceRestart(directory: string) {
  if (!app.isPackaged || process.execPath !== executable) return false;
  try {
    const marker = updateReceipt(directory).load();
    const action = marker && matchRestart(process.argv, app.getVersion(), marker);
    return Boolean(marker) && action !== "none";
  } catch {
    return true;
  }
}

export async function finishUpdate(
  directory: string,
  parent: BrowserWindow,
  current: () => boolean,
  canRestore: () => boolean,
  connect: () => Promise<boolean>,
) {
  if (!app.isPackaged || process.execPath !== executable) return;
  const file = updateReceipt(directory);
  try {
    const marker = file.load();
    if (!marker) return;
    const action = matchRestart(process.argv, app.getVersion(), marker);
    if (!action) return showUpdateReceipt(directory);
    const workspaceAt = Date.now();
    // Consume before registration. A crash leaves only manual recovery available.
    file.save({ backup: marker.backup, version: marker.version, phase: "restarting" });
    if (!current()) throw Error();
    if (action !== "none") {
      const host = serviceHost(parent, current);
      if (!canRestore() || (await host.installation()) !== "verified" || !current()) throw Error();
      if (action === "restore") {
        const status = enableEmbedded(true, () => {
          checkStopped(host.home);
          return current() && canRestore();
        });
        if (status !== "enabled") throw Error();
      }
      let target = await discover(host.home);
      for (let i = 0; !target && i < 30 && current() && canRestore(); i++) {
        await delay(200);
        target = await discover(host.home);
      }
      if (target?.managedBy !== "app" || !host.owned(target.pid) || !current() || !canRestore())
        throw Error();
      if (
        !(await connect()) ||
        !current() ||
        !canRestore() ||
        (!host.child?.() && host.status() !== "enabled") ||
        !host.owned(target.pid)
      )
        throw Error();
      const live = await discover(host.home);
      if (
        live?.ownerId !== target.ownerId ||
        live?.epochId !== target.epochId ||
        live?.pid !== target.pid
      )
        throw Error();
    }
    file.save(null);
    if (marker.proof) {
      try {
        writeFileSync(join(directory, marker.proof + ".complete"), String(workspaceAt), {
          flag: "wx",
          mode: 0o600,
        });
      } catch {
        /* Retain the backup on cleanup failure. */
      }
    }
    return `已更新到 Koto ${marker.version}`;
  } catch {
    if (current()) showUpdateReceipt(directory, true);
  }
}

export function showUpdateReceipt(directory: string, failed = false) {
  if (!app.isPackaged || process.execPath !== executable) return;
  try {
    const file = updateReceipt(directory);
    const marker = file.load();
    if (!marker) return;
    const beforeSwap =
      marker.phase &&
      [
        "approved",
        "stopRequested",
        "stopCommitted",
        "exited",
        "unregistering",
        "unregistered",
      ].includes(marker.phase);
    let message = "无法确认上次更新是否已替换应用";
    if (beforeSwap) message = "上次更新在替换应用前中断";
    if (marker.phase === "rolledBack") message = "更新失败，已恢复原版本，请确认运行正常";
    if (marker.phase === "retained") message = "请确认原版本运行正常";
    if (marker.phase === "restarting") message = "请确认更新后的工作台和会话是否正常";
    if (failed) message = "更新后未能确认本机后台服务已恢复";
    const detail =
      (failed ? `${serviceRecovery}\n` : "") + recoveryAdvice(marker.phase, marker.backup);
    if (
      dialog.showMessageBoxSync({
        message,
        detail,
        buttons: ["稍后提醒", "确认正常"],
        defaultId: 0,
        cancelId: 0,
      }) === 1
    )
      file.save(null);
  } catch {
    /* An unreadable receipt cannot authorize a retry or block startup. */
  }
}
