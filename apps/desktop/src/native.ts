import { spawnSync } from "node:child_process";
import { accessSync, constants, lstatSync } from "node:fs";
import { createRequire } from "node:module";
import { userInfo } from "node:os";
import { join } from "node:path";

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
  automation(): Permission | Promise<Permission>;
  browsers(): string[];
  register(): boolean;
}

function load(): Native {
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
    automation: await Promise.resolve()
      .then(() => adapter?.automation() ?? "unknown")
      .catch(() => "unknown" as const),
  };
}

export function readNativeStatus() {
  return statusOf(load);
}

export function registerForTest(
  adapter: Pick<Native, "service" | "register">,
  fresh: () => boolean,
  confirm: () => boolean,
) {
  const eligible = () => adapter.service() === "notRegistered" && fresh();
  if (!eligible() || !confirm() || !eligible()) return "blocked";
  return adapter.register() ? adapter.service() : "failed";
}

// P1 only accepts an untouched default Machine home. Even a stale descriptor or
// an empty directory blocks the probe. No attempt to repair, stop or adopt.
function freshAccount(): boolean {
  const { uid, homedir } = userInfo();
  if (process.env.KOTO_HOME !== undefined || process.env.HOME !== homedir || uid <= 0) return false;
  if (lstatSync(join(homedir, ".koto"), { throwIfNoEntry: false })) return false;
  const launchctl = (...args: string[]) =>
    spawnSync("/bin/launchctl", args, { encoding: "utf8", timeout: 3000 });
  const override = launchctl("getenv", "KOTO_HOME");
  if (override.status !== 0 || override.stdout.trim()) return false;
  const service = launchctl("print", `gui/${uid}/dev.koto.machine`);
  return (
    service.status === 113 && service.stderr.includes('Could not find service "dev.koto.machine"')
  );
}

export function runRegistrationProbe(): void {
  if (!process.argv.includes("--koto-test-register")) return;
  const result = probe(() => {
    const { app, dialog }: typeof import("electron") = createRequire(process.execPath)("electron");
    if (!app.isPackaged || process.execPath !== "/Applications/KotoMac.app/Contents/MacOS/KotoMac")
      return "wrong-install";
    const signature = spawnSync(
      "/usr/bin/codesign",
      [
        "--verify",
        "--deep",
        "--strict",
        '-R=anchor apple generic and identifier "dev.koto.mac" and certificate leaf[subject.OU] = "UT6A2M8G3J" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists',
        "/Applications/KotoMac.app",
      ],
      { timeout: 30000 },
    );
    if (signature.status !== 0) return "invalid-signature";
    for (const path of ["bin/node", "koto-machine-launcher", "app/apps/machine/src/cli.ts"]) {
      accessSync(
        join(process.resourcesPath, "koto-machine", path),
        path.endsWith(".ts") ? constants.R_OK : constants.X_OK,
      );
    }
    return registerForTest(
      load(),
      freshAccount,
      () =>
        dialog.showMessageBoxSync({
          type: "warning",
          buttons: ["取消", "注册并启动"],
          defaultId: 0,
          cancelId: 0,
          message: "在隔离测试账户中启动本机后台服务？",
          detail: "服务将在登录时启动，退出 Koto 后仍会运行。请勿在日常使用的账户中继续。",
        }) === 1,
    );
  }, "failed");
  console.info("Koto registration probe", result);
}
