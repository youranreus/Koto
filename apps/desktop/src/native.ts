import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { accessSync, constants, lstatSync } from "node:fs";
import { createRequire } from "node:module";
import { userInfo } from "node:os";
import { join } from "node:path";

import signature from "../native/signature.json" with { type: "json" };

type Service = "enabled" | "requiresApproval" | "notRegistered" | "notFound" | "unknown";
type Permission = "granted" | "denied" | "unknown";
export type NativeStatus = {
  service: Service;
  disk: Permission;
  browsers: string[];
};

interface Native {
  service(): Service;
  disk(): Permission;
  browsers(): string[];
  register(): boolean;
}

function load(): Native & {
  unregister(): boolean;
  monitorQuit(key: (value: import("./quit.ts").QuitKey) => void): boolean;
  showQuit(text: string): void;
} {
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

export async function statusOf(loader: () => Native): Promise<NativeStatus> {
  const adapter = probe(loader, undefined);
  return {
    service: probe(() => adapter?.service() ?? "unknown", "unknown"),
    disk: probe(() => adapter?.disk() ?? "unknown", "unknown"),
    browsers: probe(() => adapter?.browsers() ?? [], []),
  };
}

export function readNativeStatus() {
  return statusOf(load).then((status) =>
    desktopChild() ? { ...status, service: "enabled" as const } : status,
  );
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

export function loginJobDisabled(): boolean {
  const result = spawnSync("/bin/launchctl", ["print-disabled", `gui/${userInfo().uid}`], {
    encoding: "utf8",
    timeout: 3000,
  });
  if (result.status !== 0 || result.stderr || !result.stdout.includes("disabled services = {"))
    return true;
  return /^\s*"dev\.koto\.machine"\s*=>\s*disabled\s*$/m.test(result.stdout);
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

let child: ChildProcess | undefined;
export function desktopChild() {
  return child;
}

export function enableEmbedded(isPackaged: boolean, safe: () => boolean) {
  return probe(() => {
    if (!verifiedInstallation(isPackaged)) return "wrong-install";
    const adapter = load();
    const current = adapter.service();
    if ((current !== "notRegistered" && current !== "notFound") || !freeLoginDomain() || !safe())
      return "blocked";
    if (child) return "blocked";
    const launcher = join(process.resourcesPath, "koto-machine/koto-machine-launcher");
    const { homedir } = userInfo();
    const launched = spawn(launcher, [], {
      cwd: homedir,
      stdio: "ignore",
      env: {
        HOME: homedir,
        USER: userInfo().username,
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
        LANG: process.env.LANG,
        TMPDIR: process.env.TMPDIR,
        KOTO_DESKTOP_PID: String(process.pid),
        KOTO_MACHINE_DRAIN_TIMEOUT_MS: "1500",
      },
    });
    child = launched;
    const clear = () => {
      if (child === launched) child = undefined;
    };
    launched.once("error", clear);
    launched.once("exit", clear);
    return launched.pid ? "enabled" : "failed";
  }, "failed");
}

export function unregisterEmbedded() {
  return probe(() => load().unregister(), false);
}

export function installedBrowsers(): string[] {
  return probe(() => load().browsers(), []);
}

export function installQuitMonitor(key: (key: import("./quit.ts").QuitKey) => void) {
  return probe(() => load().monitorQuit(key), false);
}

export function showQuit(title: string, detail?: string) {
  load().showQuit(detail ? `${title}\n${detail}` : title);
}
