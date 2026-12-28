import { execFile, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  accessSync,
  constants,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { createRequire } from "node:module";
import { userInfo } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import {
  connectLoopback,
  type LocalConnection,
  preflightLocalStop,
  requestLocalStop,
} from "@koto/client-core";
import {
  type DaemonDiscoveryInfo,
  MACHINE_DRAIN_TIMEOUT_MS,
  machineDrainBusy,
} from "@koto/protocol";
import type { BrowserWindow } from "electron";
import signature from "../native/signature.json" with { type: "json" };
import { checkStopped, discover, ManagedError, pendingExit } from "./managed.ts";
import {
  desktopChild,
  freeLoginDomain,
  hasEmbeddedServicePlist,
  type NativeStatus,
  serviceStatus,
  unregisterEmbedded,
} from "./native.ts";
import { describeLocalWork } from "./quit.ts";

type Registration = NativeStatus["service"];
type Link = "installed" | "absent" | "conflict";
export type ServiceReport = {
  cancelled?: boolean;
  ok: boolean;
  message: string;
  link?: Link;
  registration?: Registration;
  login?: boolean;
};
export type ServiceAction =
  | "inspect"
  | "installLink"
  | "removeLink"
  | "disable"
  | "reset"
  | "cancelDrain";
type Installation = "verified" | "wrong-install" | "invalid-signature";
interface Host {
  home: string;
  payload: string;
  current(): boolean;
  installation(): Installation | Promise<Installation>;
  status(): Registration;
  child?(): number | undefined;
  hasPlist?(): boolean;
  confirm(action: ServiceAction | "force"): boolean;
  owned(pid?: number): boolean;
  exited(pid: number): boolean;
  free(): boolean;
  unregister(): boolean;
  connect(target: DaemonDiscoveryInfo): Promise<LocalConnection>;
  prepareReset(): void;
  confirmUpdateInterrupt?(work: string | undefined): boolean;
  busy(): "defer" | "wait" | "force";
}
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false });
function checkDirectory(path: string, mask = 0o022) {
  const dir = stat(path);
  if (
    !dir?.isDirectory() ||
    dir.uid !== process.getuid?.() ||
    dir.mode & mask ||
    realpathSync(path) !== path
  )
    throw Error();
}
function command(host: Host, create = false): Link {
  checkDirectory(host.home);
  for (const dir of [join(host.home, ".local"), join(host.home, ".local/bin")]) {
    if (!stat(dir)) {
      if (!create) return "absent";
      mkdirSync(dir, { mode: 0o755 });
    }
    checkDirectory(dir);
  }
  const link = join(host.home, ".local/bin/koto-machine");
  const target = join(host.payload, "bin/koto-machine");
  const existing = stat(link);
  if (!existing) return "absent";
  return existing.isSymbolicLink() && readlinkSync(link) === target ? "installed" : "conflict";
}
function payloadPresent(host: Host) {
  try {
    for (const file of [
      "bin/koto-machine",
      "bin/node",
      "koto-machine-launcher",
      "app/apps/machine/src/cli.ts",
    ]) {
      const path = join(host.payload, file);
      if (!stat(path)?.isFile() || realpathSync(path) !== path) return false;
      accessSync(path, file.endsWith(".ts") ? constants.R_OK : constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}
const cancelled = { ok: false, message: "操作已取消。" };
export async function manageSettings(
  action: ServiceAction,
  host: Host,
  signal?: AbortSignal,
): Promise<ServiceReport> {
  if (!host.current()) return cancelled;
  try {
    const registration = host.status();
    let link: Link = "conflict";
    try {
      link = command(host);
    } catch {
      // An unsafe bin directory should not prevent management of the service.
    }
    const report = { registration, login: registration === "enabled", link };
    const install = await host.installation();
    if (!host.current()) return cancelled;
    if (install === "wrong-install")
      return { ...report, ok: false, message: "请将 Koto 移到应用程序文件夹。" };
    if (!payloadPresent(host))
      return { ...report, ok: false, message: "本机后台服务组件不完整，请重新安装 Koto。" };
    if (install !== "verified")
      return { ...report, ok: false, message: "无法验证 Koto 的签名，请重新安装。" };
    if (action === "disable" || action === "reset") return await stop(host, action, signal);
    if (action === "cancelDrain") return cancelled;
    if (action === "inspect") {
      if (host.child?.())
        return {
          ...report,
          registration: "enabled",
          login: false,
          ok: true,
          message: "本机后台服务随 Koto 启动和退出。",
        };
      if (registration === "notFound" && host.hasPlist?.()) {
        return {
          ...report,
          ok: true,
          message: "应用托管未启用。",
        };
      }
      if (registration === "enabled" && host.free()) {
        const target = await discover(host.home);
        if (target?.managedBy === "cli")
          return {
            ...report,
            login: false,
            ok: true,
            message: "正在使用外部 CLI，应用托管未启动。",
          };
        if (target)
          return {
            ...report,
            login: false,
            ok: false,
            message: "无法确认应用托管状态，请检查系统登录项。",
          };
        return {
          ...report,
          login: false,
          ok: false,
          message: "本机后台服务未启动，请点「启用服务」恢复。",
        };
      }
      const messages = {
        enabled: "旧版本的本机后台服务仍在运行。",
        requiresApproval: "请在系统设置的登录项中批准 Koto 后台运行。",
        notRegistered: "应用托管未启用。",
        notFound: "未找到本机后台服务，请重新安装 Koto。",
        unknown: "无法确认本机后台服务的注册状态。",
      };
      return {
        ...report,
        ok: registration === "enabled" || registration === "notRegistered",
        message: messages[registration],
      };
    }
    if (link === "conflict")
      return { ...report, ok: false, message: "同名文件、目录或其他链接已存在，请先移走。" };
    if (
      !host.confirm(action) ||
      !host.current() ||
      (await host.installation()) !== "verified" ||
      !host.current() ||
      !payloadPresent(host)
    )
      return cancelled;
    const path = join(host.home, ".local/bin/koto-machine");
    if (action === "installLink" && command(host, true) === "absent")
      symlinkSync(join(host.payload, "bin/koto-machine"), path);
    if (action === "removeLink" && command(host) === "installed") {
      // Move the candidate first. If another writer swaps in a regular file
      // between inspection and rename, never unlink it.
      const stage = mkdtempSync(join(dirname(path), ".koto-link-"));
      const moved = join(stage, "koto-machine");
      try {
        renameSync(path, moved);
        if (
          !stat(moved)?.isSymbolicLink() ||
          readlinkSync(moved) !== join(host.payload, "bin/koto-machine")
        )
          return {
            ok: false,
            message: `命令链接已变化。原项目保存在 ~/.local/bin/${basename(stage)}，请核对后恢复。`,
          };
        unlinkSync(moved);
      } finally {
        if (!stat(moved)) rmdirSync(stage);
      }
    }
    const after = command(host);
    if (after !== (action === "installLink" ? "installed" : "absent")) throw Error();
    return {
      ...report,
      ok: true,
      link: after,
      message: after === "installed" ? "已安装命令链接。" : "已移除命令链接。",
    };
  } catch {
    return { ok: false, message: "操作失败，请检查文件位置和访问权限。" };
  }
}

const deferred = { ok: false, message: "本机后台服务暂不支持安全停止，请稍后再试。" };
const failed = {
  ok: false,
  message: "未能确认本机后台服务已停止，请检查登录项和后台进程，确认退出后再试。",
};
type StopPhase = "stopRequested" | "stopCommitted" | "exited" | "unregistering" | "unregistered";
export const serviceRecovery =
  "如原先使用应用托管且服务未运行，请先检查系统登录项和后台进程，确认服务已退出后，在设置中点「启用服务」重新启用。若仍有注册，请先点「关闭服务」。";
export function unregisteredForUpdate(host: Pick<Host, "status" | "hasPlist">) {
  const status = host.status();
  return status === "notRegistered" || (status === "notFound" && host.hasPlist?.() === true);
}

// A successful drain exits with code zero, so the old KeepAlive job stays
// stopped until its identity is verified again and registration is removed.
export async function migrateLoginService(host: Host) {
  if (host.child?.() || host.status() !== "enabled") return false;
  const target = await discover(host.home);
  if (!target) {
    if (host.free()) return false; // Missing jobs use the disabled-login guard in manageService.
    if ((await host.installation()) !== "verified" || !host.current())
      throw new ManagedError(failed.message);
    checkStopped(host.home, undefined, host.exited);
    if (
      host.status() !== "enabled" ||
      !host.owned() ||
      !host.unregister() ||
      !unregisteredForUpdate(host) ||
      !host.free()
    )
      throw new ManagedError(failed.message);
    return true;
  }
  if (target.managedBy === "cli") return false;
  const result = await stopForReplacement(host, "migrate");
  if (!result.ok) throw new ManagedError(result.message);
  return true;
}

// Freeze admission before taking the snapshot so a new task cannot slip
// between the warning and the stop. Only the online updater supplies this prompt.
async function stopForOnlineUpdate(
  connection: LocalConnection,
  confirm: NonNullable<Host["confirmUpdateInterrupt"]>,
  current: () => boolean,
) {
  const send = connection.requestDrain?.bind(connection);
  if (!send || !connection.connected) return "unsupported";
  const lease = randomUUID();
  const deadline = Date.now() + MACHINE_DRAIN_TIMEOUT_MS;
  let accepted = false;
  try {
    if ((await send({ action: "begin", lease, wait: true })) !== "started") return "busy";
    const state = await preflightLocalStop(connection);
    if (!current()) return "cancelled";
    if (!connection.connected || (state && !state.draining)) return "unsupported";
    const force = !state || machineDrainBusy(state);
    if (force && !confirm(state && describeLocalWork(state))) return "cancelled";
    if (!current()) return "cancelled";
    if (Date.now() >= deadline) return "timeout";
    const result = await send({
      action: "commit",
      lease,
      ...(force ? { confirmInterrupt: true as const } : {}),
    });
    accepted = result === "accepted";
    return accepted ? "accepted" : "busy";
  } finally {
    if (!accepted && connection.connected) await send({ action: "cancel", lease }).catch(() => {});
  }
}

export async function prepareForUpdate(
  host: Host,
  changed: boolean,
  embedded: boolean,
  signal?: AbortSignal,
  checkpoint?: (phase: StopPhase) => void,
): Promise<ServiceReport> {
  const ready = { ok: true, message: "" };
  const child = host.child?.();
  if (!changed && !child) return ready;
  if (!child && unregisteredForUpdate(host)) {
    try {
      checkStopped(host.home, undefined, host.exited);
      return host.free() ? ready : failed;
    } catch {
      return failed;
    }
  }
  if ((!child && host.status() !== "enabled") || !embedded) return deferred;
  return stopForReplacement(host, "update", signal, checkpoint);
}

async function stopForReplacement(
  host: Host,
  action: "update" | "migrate",
  signal?: AbortSignal,
  checkpoint?: (phase: StopPhase) => void,
) {
  let stopping = false;
  const result = await stop(host, action, signal, (phase) => {
    checkpoint?.(phase);
    stopping = true;
  });
  if (stopping && !result.ok)
    return {
      ok: false,
      message: `${action === "update" ? "更新" : "迁移"}中断，本机后台服务可能已停止。${serviceRecovery}`,
    };
  return result;
}

async function stop(
  host: Host,
  action: "disable" | "reset" | "update" | "migrate",
  signal?: AbortSignal,
  checkpoint?: (phase: StopPhase) => void,
): Promise<ServiceReport> {
  try {
    const replacement = action === "update" || action === "migrate";
    const current = () => host.current() && !signal?.aborted;
    const target = await discover(host.home);
    const status = host.status();
    const child = host.child?.();
    if (child && (target?.pid !== child || !unregisteredForUpdate(host))) return failed;
    if (status === "requiresApproval")
      return { ok: false, message: "请在系统设置的登录项中批准 Koto 后台运行。" };
    if (target?.managedBy === "cli")
      return { ok: false, message: "正在使用外部 CLI，无法关闭应用托管或重置本机数据。" };
    if (!current()) return cancelled;
    if (target) {
      if (
        (!child && status !== "enabled") ||
        target.managedBy !== "app" ||
        target.executablePath !== join(host.payload, "koto-machine-launcher") ||
        !host.owned(target.pid)
      )
        return failed;
      const connection = await host.connect(target);
      try {
        if (connection.machineId !== target.machineId || connection.epochId !== target.epochId)
          return failed;
        const ask = action === "update" ? host.confirmUpdateInterrupt : undefined;
        let choice: "force" | "wait" | "defer" = "defer";
        if (!ask) {
          const state = await preflightLocalStop(connection);
          if (!state || state.draining) return deferred;
          if (!current() || (!replacement && !host.confirm(action)) || !current()) return cancelled;
          if (machineDrainBusy(state)) {
            if (replacement)
              return {
                ok: false,
                message:
                  action === "update"
                    ? `本机还有 ${describeLocalWork(state)}。请处理完后再更新。`
                    : "仍有任务、审批或终端在使用，请稍后重新连接。",
              };
            choice = host.busy();
            if (choice === "force" && !host.confirm("force")) return cancelled;
            if (choice === "defer")
              return { ok: false, message: "仍有任务、审批或终端在使用，已推迟停止。" };
          }
        }
        const same = async () => {
          const now = await discover(host.home);
          return (
            current() &&
            now?.ownerId === target.ownerId &&
            now.pid === target.pid &&
            now.managedBy === "app" &&
            now.executablePath === target.executablePath &&
            host.status() === status &&
            host.child?.() === child &&
            host.owned(target.pid)
          );
        };
        if ((await host.installation()) !== "verified" || !(await same())) return failed;
        // Revalidate after a long wait as well. Never prevent release of a drain lease.
        const send = connection.requestDrain?.bind(connection);
        if (!send) return deferred;
        connection.requestDrain = async (params) => {
          if ((params.action === "begin" || params.action === "commit") && !(await same()))
            throw Error();
          if (params.action === "commit") {
            checkpoint?.("stopRequested");
            pendingExit(join(host.home, ".koto/userdata"), target.pid, host.exited);
          }
          return send(params);
        };
        const result = ask
          ? await stopForOnlineUpdate(connection, ask, current)
          : await requestLocalStop(connection, {
              mode: choice === "force" ? "confirmed-force" : choice,
              ...(signal ? { signal } : {}),
            });
        if (result === "cancelled") return ask ? { ...cancelled, cancelled: true } : cancelled;
        if (result === "unsupported") return deferred;
        if (ask && result === "timeout")
          return { ok: false, message: "确认已超时，更新包已保留。请再次点击「安装并重启」。" };
        if (result !== "accepted")
          return { ok: false, message: "本机后台服务暂时无法停止，请稍后重试。" };
        checkpoint?.("stopCommitted");
      } finally {
        connection.close();
      }
      const deadline = Date.now() + 10000;
      while (Date.now() < deadline && current() && !host.exited(target.pid)) await delay(100);
      if (!current() || !host.exited(target.pid)) return failed;
      checkpoint?.("exited");
    }
    if (!current()) return cancelled;
    checkStopped(host.home, undefined, host.exited);
    if (!target && (replacement || !host.confirm(action) || !current())) return cancelled;
    if ((await host.installation()) !== "verified" || !current() || host.status() !== status)
      return failed;
    checkStopped(host.home, undefined, host.exited);
    if (status === "enabled") {
      if (!host.owned()) return failed;
      checkpoint?.("unregistering");
      if (!host.unregister()) return failed;
      checkpoint?.("unregistered");
    }
    if (!unregisteredForUpdate(host) || !host.free() || !current()) return failed;
    checkStopped(host.home, undefined, host.exited);
    if (action === "reset") return resetData(host, current);
    return {
      ok: true,
      message: "已关闭应用托管，原有数据已保留。",
      registration: "notRegistered",
      login: false,
    };
  } catch {
    return failed;
  }
}

// Keep the Machine lock inode and the emergency stop sentinel. Move only known
// state, so unrelated user files and worktrees never enter the reset operation.
function resetData(host: Host, current: () => boolean): ServiceReport {
  const root = join(host.home, ".koto");
  const data = join(root, "userdata");
  checkDirectory(root);
  checkDirectory(data, 0o077);
  const lock = join(data, "daemon-owner.sqlite");
  const before = stat(lock);
  if (
    !before?.isFile() ||
    before.nlink !== 1 ||
    before.mode & 0o077 ||
    before.uid !== process.getuid?.()
  )
    return failed;
  const db = new DatabaseSync(lock);
  const moved: string[] = [];
  let backup = "";
  try {
    db.exec("PRAGMA busy_timeout=0; BEGIN EXCLUSIVE");
    const held = stat(lock);
    if (
      held?.ino !== before.ino ||
      held.dev !== before.dev ||
      stat(join(data, "daemon.json")) ||
      !current() ||
      host.status() !== "notRegistered" ||
      !host.free()
    )
      return failed;
    const files = [
      "config.json",
      "machine.db",
      "machine.db-shm",
      "machine.db-wal",
      "machine.db-journal",
      "secrets",
      "shell-env-cache.json",
      "harness-catalog-cache.json",
      "antigravity.json",
      "audit",
    ].filter((name) => {
      const st = stat(join(data, name));
      if (!st) return false;
      if (
        st.uid !== before.uid ||
        (["secrets", "audit"].includes(name) ? !st.isDirectory() : !st.isFile() || st.nlink !== 1)
      )
        throw Error();
      return true;
    });
    if (!current()) return cancelled;
    backup = mkdtempSync(join(root, "recovery-"));
    checkDirectory(backup, 0o077);
    // Persist the new cache identity under the same lock before moving any data.
    host.prepareReset();
    for (const name of files) {
      renameSync(join(data, name), join(backup, name));
      moved.push(name);
    }
    return {
      ok: true,
      login: false,
      registration: "notRegistered",
      message: `已重置并关闭应用托管。原数据保存在 ~/.koto/${basename(backup)}，如需恢复，请保持服务关闭并将文件移回 ~/.koto/userdata。`,
    };
  } catch {
    for (const name of moved.reverse()) {
      try {
        if (!stat(join(data, name))) renameSync(join(backup, name), join(data, name));
      } catch {
        /* Report the private location of any files left behind below. */
      }
    }
    return {
      ok: false,
      message: backup
        ? `重置未完成，请保持服务关闭并检查 ~/.koto/${basename(backup)}，将剩余文件移回 ~/.koto/userdata。`
        : "重置未完成，数据已保留，请检查访问权限。",
    };
  } finally {
    db.close();
  }
}

const contents = "/Applications/KotoMac.app/Contents";
const payload = join(contents, "Resources/koto-machine");
export function matchesAgent(output: string, pid?: number) {
  const lines = output.split("\n").map((line) => line.trim());
  const matches = (key: string, value?: string) => {
    const entries = lines.filter((line) => line.startsWith(`${key} = `));
    return value === undefined
      ? entries.length === 0
      : entries.length === 1 && entries[0] === `${key} = ${value}`;
  };
  // SMAppService can report a bundle-relative program instead of absolute paths.
  const submitted = lines.find((line) => /^path = \(submitted by smd\.\d+\)$/.test(line));
  if (submitted) {
    return (
      matches("path", submitted.slice("path = ".length)) &&
      matches("managed_by", "com.apple.xpc.ServiceManagement") &&
      matches("parent bundle identifier", "dev.koto.mac") &&
      matches(
        "program identifier",
        "Contents/Resources/koto-machine/koto-machine-launcher (mode: 2)",
      ) &&
      matches("program") &&
      matches("pid", pid?.toString())
    );
  }
  return (
    matches("path", join(contents, "Library/LaunchAgents/dev.koto.machine.plist")) &&
    matches("program", join(payload, "koto-machine-launcher")) &&
    matches("pid", pid?.toString())
  );
}

function owned(pid?: number) {
  const { uid } = userInfo();
  if (uid <= 0) return false;
  const agent = spawnSync("/bin/launchctl", ["print", `gui/${uid}/dev.koto.machine`], {
    encoding: "utf8",
    timeout: 2000,
  });
  if (agent.status !== 0 || !matchesAgent(agent.stdout, pid)) return false;
  if (pid === undefined) return true;
  if (pid > 2147483647) return false;
  const processInfo = spawnSync("/bin/ps", ["-p", String(pid), "-o", "uid=,comm="], {
    encoding: "utf8",
    timeout: 2000,
  });
  return (
    processInfo.status === 0 &&
    processInfo.stdout.trim().replace(/\s+/, " ") === `${uid} ${join(payload, "bin/node")}`
  );
}

const confirmations = {
  installLink: ["安装命令链接", "在 ~/.local/bin 中添加 koto-machine，供终端使用。"],
  removeLink: ["移除命令链接", "只移除 Koto 自己的命令链接，保留服务和数据。"],
  disable: ["关闭应用托管", "停止本机后台服务，项目和会话数据会保留。"],
  reset: [
    "重置本机数据",
    "停止本机后台服务。设备身份、配对、项目列表和会话将移到 ~/.koto 下的私有恢复目录，重新启用后需重新配对。项目源文件会保留。",
  ],
  force: ["强制停止", "正在进行的任务和终端将被中断，未保存的内容可能丢失。"],
} as const;

let active: AbortController | undefined;
export async function serviceAction(
  action: ServiceAction,
  parent: BrowserWindow,
  current: () => boolean,
  prepareReset: () => void,
): Promise<ServiceReport> {
  if (parent.isDestroyed() || !parent.isFocused() || !current()) return cancelled;
  if (action === "cancelDrain") {
    active?.abort();
    return { ok: false, message: "已请求取消等待，请稍后核对服务状态。" };
  }
  if (active) return { ok: false, message: "正在处理本机后台服务，请稍后再试。" };
  const controller = new AbortController();
  active = controller;
  try {
    return await manageSettings(
      action,
      serviceHost(parent, current, prepareReset),
      controller.signal,
    );
  } finally {
    active = undefined;
  }
}

export function serviceHost(
  parent: BrowserWindow,
  current: () => boolean,
  prepareReset: () => void = () => {
    throw Error();
  },
  verifyPreparedInstallation?: () => Promise<boolean>,
): Host {
  const { app, dialog }: typeof import("electron") = createRequire(process.execPath)("electron");
  const prompt = (message: string, detail: string, buttons: string[]) =>
    dialog.showMessageBoxSync(parent, {
      type: "warning",
      defaultId: 0,
      cancelId: 0,
      buttons,
      message,
      detail,
    });
  return {
    home: userInfo().homedir,
    payload,
    current: () => !parent.isDestroyed() && current(),
    status: serviceStatus,
    child: () => desktopChild()?.pid,
    hasPlist: hasEmbeddedServicePlist,
    installation() {
      if (
        !app.isPackaged ||
        process.execPath !== join(contents, "MacOS/KotoMac") ||
        process.resourcesPath !== join(contents, "Resources")
      )
        return "wrong-install";
      if (
        realpathSync(process.execPath) !== process.execPath ||
        realpathSync(process.resourcesPath) !== process.resourcesPath
      )
        return "wrong-install";
      if (verifyPreparedInstallation)
        return verifyPreparedInstallation().then<Installation, Installation>(
          (valid) => (valid ? "verified" : "invalid-signature"),
          () => "invalid-signature",
        );
      return new Promise<Installation>((resolve) => {
        execFile(
          "/usr/bin/codesign",
          [
            "--verify",
            "--deep",
            "--strict",
            `-R=${signature.requirement}`,
            "/Applications/KotoMac.app",
          ],
          { timeout: 30000 },
          (error) => resolve(error ? "invalid-signature" : "verified"),
        );
      });
    },
    prepareReset,
    owned: (pid) =>
      desktopChild() ? pid !== undefined && desktopChild()?.pid === pid : owned(pid),
    free: freeLoginDomain,
    unregister: unregisterEmbedded,
    exited(pid) {
      try {
        process.kill(pid, 0);
        return false;
      } catch (error) {
        return (error as NodeJS.ErrnoException).code === "ESRCH";
      }
    },
    connect: connectLoopback,
    confirm(intent) {
      if (intent === "inspect" || intent === "cancelDrain") return false;
      const [label, detail] = confirmations[intent];
      return prompt(`${label}？`, detail, ["取消", label]) === 1;
    },
    busy() {
      const result = prompt(
        "仍有任务、审批或终端在使用",
        "等待期间将暂停接收新任务，最多等待 60 秒。",
        ["稍后再试", "等待结束", "强制停止…"],
      );
      return result === 1 ? "wait" : result === 2 ? "force" : "defer";
    },
  };
}
