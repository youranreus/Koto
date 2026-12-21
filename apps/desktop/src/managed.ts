import { execFile } from "node:child_process";
import { lstatSync, unlinkSync } from "node:fs";
import { createRequire } from "node:module";
import { userInfo } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import {
  connectLoopback,
  type LocalConnection,
  PrivateJsonFile,
  preflightLocalStop,
  requestLocalStop,
} from "@koto/client-core";
import { machineDrainBusy } from "@koto/protocol";
import type { BrowserWindow } from "electron";
import { readDiscovery } from "./discovery.ts";
import {
  desktopChild,
  enableEmbedded,
  freeLoginDomain,
  hasEmbeddedServicePlist,
  loginJobDisabled,
  type NativeStatus,
  serviceStatus,
  unregisterEmbedded,
  verifiedInstallation,
} from "./native.ts";

type Discovery = Awaited<ReturnType<typeof readDiscovery>>;
type Mode = "embedded" | "cli";
type Action = "connect" | "enable" | "takeover";

interface Host {
  home: string;
  autostart?: boolean;
  ownsChild?(pid: number): boolean;
  status(): NativeStatus["service"];
  hasPlist?(): boolean;
  confirm(takeover: boolean): boolean;
  register(safe: () => boolean): ReturnType<typeof enableEmbedded>;
  current(): boolean;
  free(): boolean;
  disabled?(): boolean;
  unregister?(): boolean;
}

export class ManagedError extends Error {
  override name = "ManagedError";
}

export async function discover(home: string) {
  try {
    return await readDiscovery(home);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new ManagedError("无法确认本机后台服务归属，请检查运行状态和文件权限。");
  }
}

async function healthy(
  home: string,
  target: Discovery,
  takeover?: (probe: LocalConnection) => Promise<void>,
) {
  if (!target.managedBy || target.pid > 2147483647)
    throw new ManagedError("无法确认本机后台服务归属。");
  const { stdout } = await promisify(execFile)(
    "/bin/ps",
    ["-p", String(target.pid), "-o", "uid="],
    { timeout: 2000 },
  ).catch(() => {
    throw new ManagedError("无法确认本机后台服务是否正在运行，请检查后重试。");
  });
  if (stdout.trim() !== String(userInfo().uid))
    throw new ManagedError("本机后台服务属于其他用户。");
  const probe = await connectLoopback(target).catch((error: unknown) => {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "protocol_incompatible"
    )
      throw error;
    throw new ManagedError("本机后台服务没有响应，请检查服务状态后重试。");
  });
  try {
    const next = await discover(home);
    if (
      next?.ownerId !== target.ownerId ||
      next.pid !== target.pid ||
      next.managedBy !== target.managedBy ||
      probe.machineId !== target.machineId ||
      probe.epochId !== target.epochId ||
      !probe.connected
    )
      throw new ManagedError("本机后台服务已变化，请重新连接。");
    await takeover?.(probe);
    return target;
  } finally {
    probe.close();
  }
}

const awaitingApproval = "请在系统设置的登录项中批准 Koto 后台运行，再重新连接。";
const notExited = "尚未确认本机后台服务已退出。请检查后台进程，确认后重试。";
const wrongInstall = "请将完整、签名有效的 Koto 安装到应用程序文件夹。";
const recovery = "未能启用应用托管。请检查本机后台服务状态后重试。";

function checkRegistration(status: NativeStatus["service"], allowNotFound = false) {
  if (status === "requiresApproval") throw new ManagedError(awaitingApproval);
  if (status === "enabled") throw new ManagedError("本机后台服务正在启动，请稍后重新连接。");
  if (status !== "notRegistered" && !(allowNotFound && status === "notFound"))
    throw new ManagedError("无法确认托管状态，请检查 Koto 是否安装在应用程序文件夹中。");
}

// The daemon can remove discovery and release the lock before its process
// exits. Persist the PID before commit, including when its reply may be lost.
export function pendingExit(data: string, committingPid?: number, hasExited = exited) {
  const name = "desktop-pending-exit.json";
  const kind = "koto-cli-exit-v1";
  try {
    const record = new PrivateJsonFile(data, name, (value) => {
      if (
        !value ||
        typeof value !== "object" ||
        Object.keys(value).length !== 2 ||
        !("kind" in value) ||
        value.kind !== kind ||
        !("pid" in value) ||
        typeof value.pid !== "number" ||
        !Number.isInteger(value.pid) ||
        value.pid <= 0 ||
        value.pid > 2147483647
      )
        throw new ManagedError(notExited);
      return { kind, pid: value.pid };
    });
    const previous = record.load();
    if (previous && previous.pid !== committingPid) {
      if (!hasExited(previous.pid)) throw new ManagedError(notExited);
      unlinkSync(join(data, name));
    }
    if (committingPid !== undefined) record.save({ kind, pid: committingPid });
  } catch {
    throw new ManagedError(notExited);
  }
}

// An absent descriptor alone cannot prove shutdown. Verify both launch agents
// and the read-only single-instance database before launching the child.
export function checkStopped(home: string, oldPid?: number, hasExited = exited) {
  if (oldPid !== undefined && !hasExited(oldPid)) throw new ManagedError(notExited);
  const exists = (file: string) => lstatSync(file, { throwIfNoEntry: false });
  if (exists(join(home, "Library/LaunchAgents/dev.koto.machine.service.plist")))
    throw new ManagedError("请先关闭外部 CLI 的登录启动，再启用应用托管。");
  const root = join(home, ".koto");
  const data = join(root, "userdata");
  for (const dir of [root, data]) {
    const stat = exists(dir);
    if (!stat) return;
    if (
      !stat.isDirectory() ||
      stat.uid !== userInfo().uid ||
      stat.mode & (dir === root ? 0o022 : 0o077)
    )
      throw new ManagedError(notExited);
  }
  pendingExit(data, undefined, hasExited);
  if (exists(join(data, "daemon.json"))) throw new ManagedError(notExited);
  const file = join(data, "daemon-owner.sqlite");
  const lock = exists(file);
  if (!lock) return;
  if (!lock.isFile() || lock.uid !== userInfo().uid || lock.nlink !== 1 || lock.mode & 0o077)
    throw new ManagedError(notExited);
  try {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout=0; PRAGMA schema_version;");
    } finally {
      db.close();
    }
  } catch {
    throw new ManagedError(notExited);
  }
}

function exited(pid: number) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

// SMAppService may still report enabled after launchctl removed the job.
// Never unregister a loaded job or change a pending approval.
function repairRegistration(host: Host, action: Action, oldPid?: number) {
  checkStopped(host.home, oldPid);
  const automatic = action === "connect";
  if (action !== "takeover" && (host.disabled?.() ?? true)) {
    if (automatic) throw new ManagedError("本机后台服务已停用，请在设置中点「启用服务」。");
    if (!host.current() || !host.confirm(false)) throw new ManagedError("已取消启用应用托管。");
  }
  checkStopped(host.home, oldPid);
  if (
    !host.current() ||
    host.status() !== "enabled" ||
    !host.free() ||
    (automatic && host.disabled?.()) ||
    !host.unregister?.()
  )
    throw new ManagedError("无法恢复本机后台服务，请检查系统登录项后重试。");
}

async function stopExternal(host: Host, target: Discovery, probe: LocalConnection) {
  const state = await preflightLocalStop(probe);
  if (!state) throw new ManagedError("外部 CLI 不支持安全停止，已推迟接管。");
  if (state.draining || machineDrainBusy(state))
    throw new ManagedError("外部 CLI 仍在使用或正在停止，已推迟接管。");
  const verify = async () => {
    const next = await discover(host.home);
    const status = host.status();
    const verified = Boolean(host.hasPlist?.());
    if (status !== "enabled" || !verified || !host.unregister) checkRegistration(status, verified);
    if (
      !host.current() ||
      next?.managedBy !== "cli" ||
      next.ownerId !== target.ownerId ||
      next.epochId !== target.epochId ||
      next.pid !== target.pid ||
      next.machineId !== target.machineId
    )
      throw new ManagedError("本机后台服务已变化，已推迟接管。");
    if (
      !host.free() ||
      lstatSync(join(host.home, "Library/LaunchAgents/dev.koto.machine.service.plist"), {
        throwIfNoEntry: false,
      })
    )
      throw new ManagedError("无法确认登录启动状态，已推迟接管。");
  };
  await verify();
  if (!host.confirm(true)) throw new ManagedError("已取消接管。");
  const send = probe.requestDrain?.bind(probe);
  if (!send) throw new ManagedError("外部 CLI 不支持安全停止，已推迟接管。");
  probe.requestDrain = async (params) => {
    if (params.action === "begin" || params.action === "commit") await verify();
    if (params.action === "commit") pendingExit(join(host.home, ".koto/userdata"), target.pid);
    return send(params);
  };
  if ((await requestLocalStop(probe, { mode: "defer" })) !== "accepted")
    throw new ManagedError("无法安全停止外部 CLI，已推迟接管。");
}

export async function manageService(
  mode: Mode,
  action: Action,
  host: Host,
  offer?: (available: boolean) => void,
) {
  offer?.(false);
  if (!host.current() || (mode !== "embedded" && mode !== "cli"))
    throw new ManagedError("运行方式已切换。");
  if (mode === "cli" && action !== "connect") throw new ManagedError("请切换到应用托管。");
  const target = await discover(host.home);
  if (target) {
    if (target.managedBy === "app" && host.ownsChild && !host.ownsChild(target.pid))
      throw new ManagedError("无法确认本机后台服务归属，请检查后台进程。");
    const external = mode === "embedded" && target.managedBy === "cli";
    if (action === "takeover" && !external) throw new ManagedError("本机后台服务已由 Koto 管理。");
    const instance = await healthy(
      host.home,
      target,
      action === "takeover"
        ? (probe) => {
            offer?.(true);
            return stopExternal(host, target, probe);
          }
        : undefined,
    );
    if (!host.current()) throw new ManagedError("运行方式已切换。");
    if (action !== "takeover") {
      offer?.(external);
      return instance;
    }
    const deadline = Date.now() + 10000;
    while (Date.now() < deadline && host.current() && !exited(target.pid)) await delay(100);
    if (host.status() === "enabled" && host.free() && host.hasPlist?.())
      repairRegistration(host, action, target.pid);
  } else {
    if (mode === "cli") throw new ManagedError("请先启动外部 CLI，再重新连接。");
    const status = host.status();
    if (status === "enabled" && action !== "takeover" && host.unregister && host.free()) {
      if (!host.hasPlist?.()) throw new ManagedError(wrongInstall);
      repairRegistration(host, action);
    } else {
      checkRegistration(status, Boolean(host.hasPlist?.()));
      if (action !== "enable" && !(action === "connect" && host.autostart))
        throw new ManagedError("本机后台服务尚未启动。");
      checkStopped(host.home);
      if (!host.current() || (action === "enable" && !host.confirm(false)))
        throw new ManagedError("已取消启用应用托管。");
    }
  }
  const safe = () => {
    if (!host.current()) return false;
    checkStopped(host.home, target?.pid);
    return true;
  };
  checkRegistration(host.status(), Boolean(host.hasPlist?.()));
  if (!safe()) throw new ManagedError("运行方式已切换。");
  const status = host.register(safe);
  if (status === "wrong-install") throw new ManagedError(wrongInstall);
  if (status !== "enabled") throw new ManagedError(recovery);
  offer?.(false);

  for (let i = 0; i < 30 && host.current(); i++) {
    const next = await discover(host.home);
    if (next) {
      if (
        next.managedBy !== "app" ||
        (host.ownsChild && !host.ownsChild(next.pid)) ||
        (target && next.machineId !== target.machineId)
      )
        throw new ManagedError(recovery);
      // Protect the gap between discovery removal and actual exit even if
      // the desktop itself disappears before it can begin a normal drain.
      if (host.ownsChild) pendingExit(join(host.home, ".koto/userdata"), next.pid);
      return healthy(host.home, next);
    }
    await delay(200);
  }
  throw new ManagedError("本机后台服务尚未就绪，请稍后重新连接。");
}

export async function checkService(
  mode: Mode,
  action: Action,
  parent: BrowserWindow,
  offer?: (available: boolean) => void,
  current = () => true,
  autostart = false,
) {
  const { app, dialog }: typeof import("electron") = createRequire(process.execPath)("electron");
  return manageService(
    mode,
    action,
    {
      home: userInfo().homedir,
      autostart,
      ownsChild: (pid) => desktopChild()?.pid === pid,
      current: () => !parent.isDestroyed() && current(),
      status: serviceStatus,
      hasPlist: () => verifiedInstallation(app.isPackaged) && hasEmbeddedServicePlist(),
      free: freeLoginDomain,
      disabled: loginJobDisabled,
      unregister: unregisterEmbedded,
      confirm: (takeover) => {
        if (!verifiedInstallation(app.isPackaged)) throw new ManagedError(wrongInstall);
        return (
          dialog.showMessageBoxSync(parent, {
            type: "warning",
            defaultId: 0,
            cancelId: 0,
            buttons: ["取消", takeover ? "停止并接管" : "启用"],
            message: takeover ? "由 Koto 接管本机后台服务？" : "启用应用托管？",
            detail: takeover
              ? "Koto 将安全停止外部 CLI，保留项目和会话，并在打开 Koto 时启动后台服务。如有新任务、审批或终端，将推迟接管。"
              : "打开 Koto 时启动本机后台服务，退出时停止。现有项目和会话会保留。",
          }) === 1
        );
      },
      register: (safe) => enableEmbedded(app.isPackaged, safe),
    },
    offer,
  );
}
