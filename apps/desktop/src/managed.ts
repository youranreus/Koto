import { execFile } from "node:child_process";
import { lstatSync } from "node:fs";
import { createRequire } from "node:module";
import { userInfo } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { connectLoopback } from "@koto/client-core";
import type { BrowserWindow } from "electron";
import { readDiscovery } from "./discovery.ts";
import {
  enableEmbedded,
  type NativeStatus,
  serviceStatus,
  verifiedInstallation,
} from "./native.ts";

type Discovery = Awaited<ReturnType<typeof readDiscovery>>;
type Mode = "embedded" | "cli";
type Action = "connect" | "enable" | "takeover";

interface Host {
  home: string;
  status(): NativeStatus["service"];
  confirm(takeover: boolean): boolean;
  register(safe: () => boolean): ReturnType<typeof enableEmbedded>;
  current(): boolean;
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

async function healthy(home: string, target: Discovery) {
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
      !probe.connected
    )
      throw new ManagedError("本机后台服务已变化，请重新连接。");
    return target;
  } finally {
    probe.close();
  }
}

const awaitingApproval = "请在系统设置的登录项中批准 Koto 后台运行，再重新连接。";
const notExited = "尚未确认本机后台服务已退出。请检查后台进程，确认后重试。";
const wrongInstall = "请将完整、签名有效的 Koto 安装到应用程序文件夹。";
const recovery =
  "未能启用应用托管。请先检查登录项，确认 Koto 未启动后台服务后，按原方式启动外部 CLI。";

function checkRegistration(status: NativeStatus["service"]) {
  if (status === "requiresApproval") throw new ManagedError(awaitingApproval);
  if (status === "enabled") throw new ManagedError("本机后台服务正在启动，请稍后重新连接。");
  if (status !== "notRegistered")
    throw new ManagedError("无法确认托管状态，请检查 Koto 是否安装在应用程序文件夹中。");
}

// An absent descriptor alone cannot prove shutdown. Verify both launch agents
// and the read-only single-instance database before asking macOS to register.
export function checkStopped(home: string, oldPid?: number) {
  if (oldPid !== undefined) {
    try {
      process.kill(oldPid, 0);
      throw new ManagedError(notExited);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw new ManagedError(notExited);
    }
  }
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
    const instance = await healthy(host.home, target);
    if (!host.current()) throw new ManagedError("运行方式已切换。");
    const external = mode === "embedded" && instance.managedBy === "cli";
    offer?.(external);
    if (action !== "takeover") return instance;
    if (!external) throw new ManagedError("本机后台服务已由 Koto 管理。");
  } else {
    if (mode === "cli") throw new ManagedError("请先启动外部 CLI，再重新连接。");
  }
  checkRegistration(host.status());
  if (action === "connect") throw new ManagedError("本机后台服务尚未启动。");
  if (!target) checkStopped(host.home);
  const takeover = action === "takeover";
  if (!host.current() || !host.confirm(takeover)) throw new ManagedError("已取消启用应用托管。");
  const safe = () => {
    if (!host.current()) return false;
    checkStopped(host.home, target?.pid);
    return true;
  };
  checkRegistration(host.status());
  if (!safe()) throw new ManagedError("运行方式已切换。");
  const status = host.register(safe);
  if (status === "requiresApproval") throw new ManagedError(awaitingApproval);
  if (status === "wrong-install") throw new ManagedError(wrongInstall);
  if (status !== "enabled") throw new ManagedError(recovery);
  offer?.(false);

  for (let i = 0; i < 30 && host.current(); i++) {
    const next = await discover(host.home);
    if (next) {
      if (next.managedBy !== "app" || (target && next.machineId !== target.machineId))
        throw new ManagedError(recovery);
      return healthy(host.home, next);
    }
    await delay(200);
  }
  throw new ManagedError("已启用应用托管，尚未连接。请检查登录项并重新连接。");
}

export async function checkService(
  mode: Mode,
  action: Action,
  parent: BrowserWindow,
  offer?: (available: boolean) => void,
  current = () => true,
) {
  const { app, dialog }: typeof import("electron") = createRequire(process.execPath)("electron");
  return manageService(
    mode,
    action,
    {
      home: userInfo().homedir,
      current: () => !parent.isDestroyed() && current(),
      status: serviceStatus,
      confirm: (takeover) => {
        if (!verifiedInstallation(app.isPackaged)) throw new ManagedError(wrongInstall);
        return (
          dialog.showMessageBoxSync(parent, {
            type: "warning",
            defaultId: 0,
            cancelId: 0,
            buttons: ["取消", takeover ? "已退出，接管" : "启用"],
            message: takeover ? "由 Koto 接管本机后台服务？" : "启用应用托管？",
            detail: takeover
              ? "请先确认任务、审批和终端已结束，在原终端退出外部 CLI 并关闭其登录启动。Koto 将保留项目和会话，登录时启动后台服务。"
              : "登录时自动启动本机后台服务，退出 Koto 后仍会运行。现有项目和会话会保留。",
          }) === 1
        );
      },
      register: (safe) => enableEmbedded(app.isPackaged, safe),
    },
    offer,
  );
}
