import { execFile, spawnSync } from "node:child_process";
import { accessSync, constants, lstatSync } from "node:fs";
import { createRequire } from "node:module";
import { userInfo } from "node:os";
import { join } from "node:path";

import { promisify } from "node:util";
import signature from "../native/signature.json" with { type: "json" };

type Service = "enabled" | "requiresApproval" | "notRegistered" | "notFound" | "unknown";
type Permission = "granted" | "denied" | "unknown";
export type NativeStatus = {
  service: Service;
  disk: Permission;
  automation: Permission;
  browsers: string[];
};

interface Native {
  service(): Service;
  disk(): Permission;
  automation(launchIfClosed?: boolean): Permission | Promise<Permission>;
  requestAutomation?(): Permission | Promise<Permission>;
  browsers(): string[];
  register(): boolean;
}

function load(): Native & { unregister(): boolean } {
  const path = join(process.resourcesPath, "koto-native.node");
  return createRequire(path)(path);
}

function probe<T>(operation: () => T, fallback: T): T {
  try {
    return operation();
  } catch {
    return fallback;
  }
}

export async function statusOf(
  loader: () => Native,
  launchTerminalIfClosed = true,
): Promise<NativeStatus> {
  const adapter = probe(loader, undefined);
  return {
    service: probe(() => adapter?.service() ?? "unknown", "unknown"),
    disk: probe(() => adapter?.disk() ?? "unknown", "unknown"),
    browsers: probe(() => adapter?.browsers() ?? [], []),
    automation: await Promise.resolve()
      .then(() => adapter?.automation(launchTerminalIfClosed) ?? "unknown")
      .catch(() => "unknown" as const),
  };
}

export function readNativeStatus(launchTerminalIfClosed = true) {
  return statusOf(load, launchTerminalIfClosed);
}

export function registerService(
  adapter: Pick<Native, "service" | "register">,
  fresh: () => boolean,
  confirm: () => boolean,
) {
  const eligible = () => adapter.service() === "notRegistered" && fresh();
  if (!eligible() || !confirm() || !eligible()) return "blocked";
  return adapter.register() ? adapter.service() : "failed";
}

// launchctl getenv writes no bytes for an absent value and a trailing newline
// for a defined value. Machine uses even empty or whitespace overrides.
export function registrationEnvironmentMatches(
  homedir: string,
  read: (key: "HOME" | "KOTO_HOME") => string | undefined,
): boolean {
  const home = read("HOME");
  return (home === "" || home === `${homedir}\n`) && read("KOTO_HOME") === "";
}

// P1 only accepts an untouched default Machine home. Even a stale descriptor or
// an empty directory blocks the probe. No attempt to repair, stop or adopt.
function freshAccount(): boolean {
  return (
    !lstatSync(join(userInfo().homedir, ".koto"), { throwIfNoEntry: false }) && freeLoginDomain()
  );
}

export function freeLoginDomain(): boolean {
  const { uid, homedir } = userInfo();
  if (process.env.KOTO_HOME !== undefined || process.env.HOME !== homedir || uid <= 0) return false;
  const launchctl = (...args: string[]) =>
    spawnSync("/bin/launchctl", args, { encoding: "utf8", timeout: 3000 });
  if (
    !registrationEnvironmentMatches(homedir, (key) => {
      const result = launchctl("getenv", key);
      return result.status === 0 && !result.stderr ? result.stdout : undefined;
    })
  )
    return false;
  return ["dev.koto.machine", "dev.koto.machine.service"].every((label) => {
    const service = launchctl("print", `gui/${uid}/${label}`);
    return service.status === 113 && service.stderr.includes(`Could not find service "${label}"`);
  });
}

function verifyInstallation(isPackaged: boolean) {
  if (!isPackaged || process.execPath !== "/Applications/KotoMac.app/Contents/MacOS/KotoMac")
    return "wrong-install";
  const verified = spawnSync(
    "/usr/bin/codesign",
    ["--verify", "--deep", "--strict", `-R=${signature.requirement}`, "/Applications/KotoMac.app"],
    { timeout: 30000 },
  );
  if (verified.status !== 0) return "invalid-signature";
  for (const path of ["bin/node", "koto-machine-launcher", "app/apps/machine/src/cli.ts"]) {
    accessSync(
      join(process.resourcesPath, "koto-machine", path),
      path.endsWith(".ts") ? constants.R_OK : constants.X_OK,
    );
  }
  accessSync(
    join(process.resourcesPath, "..", "Library/LaunchAgents/dev.koto.machine.plist"),
    constants.R_OK,
  );
  return "verified";
}

export async function requestAutomationForTest(
  eligible: () => boolean,
  confirm: () => boolean,
  request: () => Promise<unknown>,
) {
  try {
    if (!eligible() || !confirm() || !eligible()) return "blocked";
    await request();
    return "granted";
  } catch {
    return "unknown";
  }
}

function confirmProbe(dialog: Electron.Dialog, automation: boolean): boolean {
  return (
    dialog.showMessageBoxSync({
      type: "warning",
      buttons: ["取消", automation ? "请求授权" : "注册并启动"],
      defaultId: 0,
      cancelId: 0,
      message: automation
        ? "在隔离测试账户中请求控制终端的权限？"
        : "在隔离测试账户中启动本机后台服务？",
      detail: automation
        ? "Koto 将查询终端窗口数量以触发系统授权。请勿在日常使用的账户中继续。"
        : "服务将在登录时启动，退出 Koto 后仍会运行。请勿在日常使用的账户中继续。",
    }) === 1
  );
}

export function runRegistrationProbe(): void {
  const automation = process.argv.includes("--koto-test-automation");
  if (automation === process.argv.includes("--koto-test-register")) return;
  const result = probe(() => {
    const { app, dialog }: typeof import("electron") = createRequire(process.execPath)("electron");
    const installation = verifyInstallation(app.isPackaged);
    if (installation !== "verified") return installation;
    const adapter = load();
    const confirm = () => confirmProbe(dialog, automation);
    if (!automation) return registerService(adapter, freshAccount, confirm);
    // Only this explicit Main-only intent sends an Apple event. No commands,
    // arguments or data from the renderer can reach the fixed read-only script.
    return requestAutomationForTest(
      () => adapter.service() === "notRegistered" && freshAccount(),
      confirm,
      () =>
        promisify(execFile)(
          "/usr/bin/osascript",
          ["-e", 'tell application id "com.apple.Terminal" to count windows'],
          { timeout: 60000, env: { PATH: "/usr/bin:/bin" } },
        ),
    );
  }, "failed");
  void Promise.resolve(result).then((status) =>
    console.info(automation ? "Koto automation probe" : "Koto registration probe", status),
  );
}

export function verifiedInstallation(isPackaged: boolean) {
  return probe(() => verifyInstallation(isPackaged) === "verified", false);
}

export function serviceStatus(): Service {
  return probe(() => load().service(), "unknown");
}

export function hasEmbeddedServicePlist(): boolean {
  return probe(
    () =>
      lstatSync("/Applications/KotoMac.app/Contents/Library/LaunchAgents/dev.koto.machine.plist", {
        throwIfNoEntry: false,
      })?.isFile() === true,
    false,
  );
}

export async function requestAutomation(): Promise<Permission> {
  const adapter = probe(load, undefined);
  return await Promise.resolve()
    .then(() => adapter?.requestAutomation?.() ?? "unknown")
    .catch(() => "unknown" as const);
}

export function enableEmbedded(isPackaged: boolean, safe: () => boolean) {
  return probe(() => {
    if (!verifiedInstallation(isPackaged)) return "wrong-install";
    const adapter = load();
    const current = adapter.service();
    if ((current !== "notRegistered" && current !== "notFound") || !freeLoginDomain() || !safe())
      return "blocked";
    return adapter.register() ? adapter.service() : "failed";
  }, "failed");
}

export function unregisterEmbedded() {
  return probe(() => load().unregister(), false);
}

export function installedBrowsers(): string[] {
  return probe(() => load().browsers(), []);
}
