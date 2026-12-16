import { execFile, execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import { join, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { connectLoopback, type LocalConnection } from "@koto/client-core";
import type { DaemonDiscoveryInfo } from "@koto/protocol";
import { readDiscovery } from "../src/discovery.ts";
import { ManagedError } from "../src/managed.ts";

const execFileAsync = promisify(execFile);

export type DevHarnessMode = "test" | "real";

export interface DevInstanceConfig {
  readonly instance: string;
  readonly harnessMode: DevHarnessMode;
  readonly instanceRoot: string;
  readonly discoveryHome: string;
  readonly machineBaseDir: string;
  readonly desktopUserDataDir: string;
  readonly workspaceDir: string;
  readonly logsDir: string;
  readonly configFilePath: string;
}

export interface DevInstanceResolveOptions {
  readonly instance?: string | undefined;
  readonly dataDir?: string | undefined;
  readonly workspaceDir?: string | undefined;
  readonly harnessMode?: DevHarnessMode | undefined;
  readonly instancesBaseDir?: string | undefined;
}

export interface HostIsolationContext {
  readonly dailyHome?: string | undefined;
  readonly dailyDesktopDataDir?: string | undefined;
}

const INSTANCE_NAME_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export function defaultInstancesBaseDir(): string {
  // Compatible with both native Node ESM (apps/desktop/dev) and esbuild CJS bundles (apps/desktop/dist/dev).
  const repoRoot =
    typeof import.meta.dirname === "string"
      ? resolve(import.meta.dirname, "../../..")
      : typeof __dirname === "string"
        ? resolve(__dirname, "../../../..")
        : process.cwd();
  return join(repoRoot, ".koto-dev", "instances");
}

export function isDevHarnessMode(value: unknown): value is DevHarnessMode {
  return value === "test" || value === "real";
}

function defaultDailyDesktopDataDir(dailyHome: string): string {
  if (process.platform === "darwin") {
    return join(dailyHome, "Library", "Application Support", "Koto Desktop");
  }
  return join(dailyHome, ".config", "Koto Desktop");
}

function normalizeComparablePath(target: string): string {
  const abs = resolve(target);
  try {
    return realpathSync(abs);
  } catch {
    return abs;
  }
}

function sameOrContained(candidate: string, protectedPath: string): boolean {
  const a = normalizeComparablePath(candidate);
  const b = normalizeComparablePath(protectedPath);
  return a === b || a.startsWith(`${b}${sep}`) || b.startsWith(`${a}${sep}`);
}

export function assertIsolatedDevConfig(
  config: DevInstanceConfig,
  host: HostIsolationContext = {},
): void {
  const dailyHome = host.dailyHome ?? userInfo().homedir;
  const dailyKotoDir = join(dailyHome, ".koto");
  const dailyDesktop = host.dailyDesktopDataDir ?? defaultDailyDesktopDataDir(dailyHome);

  if (normalizeComparablePath(config.discoveryHome) === normalizeComparablePath(dailyHome)) {
    throw new ManagedError("开发发现目录禁止指向当前用户主目录，已拒绝连接以保护日常实例。");
  }
  if (sameOrContained(config.machineBaseDir, dailyKotoDir)) {
    throw new ManagedError("开发后台服务目录禁止与日常实例 ~/.koto 重叠，已拒绝启动。");
  }
  if (sameOrContained(config.desktopUserDataDir, dailyDesktop)) {
    throw new ManagedError("开发桌面持久目录禁止与日常 Koto Desktop 数据目录重叠，已拒绝启动。");
  }
  if (sameOrContained(config.desktopUserDataDir, dailyKotoDir)) {
    throw new ManagedError("开发桌面持久目录禁止指向日常 ~/.koto 目录，已拒绝启动。");
  }
  if (sameOrContained(config.instanceRoot, dailyKotoDir)) {
    throw new ManagedError("开发实例根目录禁止与日常 ~/.koto 重叠，已拒绝操作。");
  }
  const normalizedWorkspace = normalizeComparablePath(config.workspaceDir);
  if (
    normalizedWorkspace === normalizeComparablePath(dailyHome) ||
    normalizedWorkspace === sep ||
    sameOrContained(config.workspaceDir, dailyKotoDir) ||
    sameOrContained(config.workspaceDir, dailyDesktop)
  ) {
    throw new ManagedError("开发项目目录禁止指向用户主目录、根目录或日常数据目录，已拒绝操作。");
  }
}

function readPersistedHarnessMode(configFilePath: string): DevHarnessMode | undefined {
  if (!existsSync(configFilePath)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(configFilePath, "utf8")) as { harnessMode?: unknown };
    return isDevHarnessMode(parsed.harnessMode) ? parsed.harnessMode : undefined;
  } catch {
    return undefined;
  }
}

export function resolveDevInstanceConfig(
  options: DevInstanceResolveOptions = {},
  env: NodeJS.ProcessEnv = process.env,
  host: HostIsolationContext = {},
): DevInstanceConfig {
  const instance = (options.instance ?? env.KOTO_DEV_INSTANCE ?? "default").trim();
  if (!INSTANCE_NAME_RE.test(instance)) {
    throw Error(`无效的开发实例名称：${instance}（仅支持字母、数字、点、横线与下划线）`);
  }

  const baseDir = resolve(options.instancesBaseDir ?? defaultInstancesBaseDir());
  const rawDataDir = options.dataDir ?? env.KOTO_DEV_DATA_DIR;
  const instanceRoot = rawDataDir ? resolve(rawDataDir) : resolve(baseDir, instance);
  const discoveryHome = join(instanceRoot, "machine-home");
  const machineBaseDir = join(discoveryHome, ".koto");
  const desktopUserDataDir = join(instanceRoot, "desktop-data");
  const rawWorkspace = options.workspaceDir ?? env.KOTO_DEV_WORKSPACE;
  const workspaceDir = rawWorkspace ? resolve(rawWorkspace) : join(instanceRoot, "workspace");
  const logsDir = join(instanceRoot, "logs");
  const configFilePath = join(instanceRoot, "dev-instance.json");

  const explicitHarness = options.harnessMode ?? env.KOTO_DEV_HARNESS;
  const rawHarness = explicitHarness ?? readPersistedHarnessMode(configFilePath) ?? "test";
  if (!isDevHarnessMode(rawHarness)) {
    throw Error(`不支持的智能体运行模式：${String(rawHarness)}（仅支持 test 或 real）`);
  }

  const config: DevInstanceConfig = {
    instance,
    harnessMode: rawHarness,
    instanceRoot,
    discoveryHome,
    machineBaseDir,
    desktopUserDataDir,
    workspaceDir,
    logsDir,
    configFilePath,
  };

  assertIsolatedDevConfig(config, host);
  return config;
}

export function prepareDevInstanceDirectories(
  config: DevInstanceConfig,
  options: { readonly writeConfigFile?: boolean | undefined } = {},
): void {
  assertIsolatedDevConfig(config);
  mkdirSync(config.instanceRoot, { recursive: true, mode: 0o700 });
  mkdirSync(config.discoveryHome, { recursive: true, mode: 0o700 });
  mkdirSync(config.desktopUserDataDir, { recursive: true, mode: 0o700 });
  mkdirSync(config.logsDir, { recursive: true, mode: 0o700 });
  if (options.writeConfigFile ?? true) {
    const metadata = {
      instance: config.instance,
      harnessMode: config.harnessMode,
      discoveryHome: config.discoveryHome,
      desktopUserDataDir: config.desktopUserDataDir,
      workspaceDir: config.workspaceDir,
      logsDir: config.logsDir,
      updatedAt: new Date().toISOString(),
    };
    writeFileSync(config.configFilePath, `${JSON.stringify(metadata, null, 2)}\n`, { mode: 0o600 });
  }
}

export function ensureIsolatedWorkspace(workspaceDir: string): {
  readonly workspaceDir: string;
  readonly seeded: boolean;
} {
  const abs = resolve(workspaceDir);
  mkdirSync(abs, { recursive: true, mode: 0o755 });
  const existing = readdirSync(abs);
  if (existing.length > 0) {
    return { workspaceDir: abs, seeded: false };
  }

  mkdirSync(join(abs, "src"), { recursive: true, mode: 0o755 });
  writeFileSync(
    join(abs, "README.md"),
    [
      "# Koto 隔离联调项目",
      "",
      "本目录仅供本地开发环境联调使用，与日常项目与日常本机后台服务完全隔离。",
      "",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(
    join(abs, "src", "demo.ts"),
    [
      "export function greet(name: string): string {",
      '  return "Hello, " + name + "!";',
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  const gitEnv: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_AUTHOR_NAME: "Koto Dev",
    GIT_AUTHOR_EMAIL: "dev@koto.local",
    GIT_COMMITTER_NAME: "Koto Dev",
    GIT_COMMITTER_EMAIL: "dev@koto.local",
  };
  execFileSync("git", ["init", "-b", "main"], { cwd: abs, env: gitEnv, stdio: "ignore" });
  execFileSync("git", ["add", "."], { cwd: abs, env: gitEnv, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "chore: init isolated dev workspace"], {
    cwd: abs,
    env: gitEnv,
    stdio: "ignore",
  });

  return { workspaceDir: abs, seeded: true };
}

export async function discoverDevMachine(
  config: DevInstanceConfig,
  host?: HostIsolationContext,
): Promise<DaemonDiscoveryInfo | undefined> {
  assertIsolatedDevConfig(config, host);
  try {
    // Strictly reuse production discovery validation rules without ever falling back to daily home.
    return await readDiscovery(config.discoveryHome);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return undefined;
    }
    throw new ManagedError("无法确认开发后台服务归属，请检查隔离目录权限与运行状态。");
  }
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function verifyDevProcessOwner(pid: number): Promise<void> {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 2147483647) {
    throw new ManagedError("无法确认开发后台服务进程归属。");
  }
  const { stdout } = await execFileAsync("/bin/ps", ["-p", String(pid), "-o", "uid="], {
    timeout: 2000,
  }).catch(() => {
    throw new ManagedError("开发后台服务进程未在运行，已停止连接且不会回退到日常实例。");
  });
  if (stdout.trim() !== String(userInfo().uid)) {
    throw new ManagedError("开发后台服务属于其他用户，已拒绝连接。");
  }
}

export async function connectDevMachine(
  config: DevInstanceConfig,
  _mode: "embedded" | "cli",
  action: "connect" | "enable" | "takeover",
  isCurrent: () => boolean = () => true,
  host?: HostIsolationContext,
): Promise<{ connection: LocalConnection; discovery: DaemonDiscoveryInfo }> {
  assertIsolatedDevConfig(config, host);
  if (action !== "connect") {
    throw new ManagedError(
      "开发联调模式仅连接独立外部 CLI 开发后台服务，不会启用应用托管或接管日常实例。",
    );
  }
  const target = await discoverDevMachine(config, host);
  if (!target) {
    throw new ManagedError(
      `未发现开发后台服务（实例：${config.instance}），已停止连接且不会回退到日常实例。请先启动独立开发本机后台服务。`,
    );
  }
  if (target.managedBy !== "cli") {
    throw new ManagedError("开发实例仅允许连接外部 CLI 模式启动的独立后台服务。");
  }
  await verifyDevProcessOwner(target.pid);
  const connection = await connectLoopback(target).catch((error: unknown) => {
    if (
      error &&
      typeof error === "object" &&
      "code" in error &&
      error.code === "protocol_incompatible"
    ) {
      throw error;
    }
    throw new ManagedError("开发后台服务没有响应，请检查独立开发服务状态后重试。");
  });
  const latest = await discoverDevMachine(config, host);
  if (
    !isCurrent() ||
    !latest ||
    latest.ownerId !== target.ownerId ||
    latest.pid !== target.pid ||
    latest.machineId !== target.machineId ||
    latest.epochId !== target.epochId ||
    !connection.connected
  ) {
    connection.close();
    throw new ManagedError("开发后台服务状态已变化，请重新连接。");
  }
  return { connection, discovery: target };
}

export interface ResetDevInstanceOptions {
  readonly includeWorkspace?: boolean | undefined;
}

export interface ResetDevInstanceResult {
  readonly instance: string;
  readonly instanceRoot: string;
  readonly clearedPaths: readonly string[];
  readonly workspaceReset: boolean;
}

export async function resetDevInstance(
  config: DevInstanceConfig,
  options: ResetDevInstanceOptions = {},
  host?: HostIsolationContext,
): Promise<ResetDevInstanceResult> {
  assertIsolatedDevConfig(config, host);

  if (options.includeWorkspace) {
    const normalizedRoot = normalizeComparablePath(config.instanceRoot);
    const normalizedWs = normalizeComparablePath(config.workspaceDir);
    if (!normalizedWs.startsWith(`${normalizedRoot}${sep}`)) {
      throw new ManagedError(
        "为防止误删外部项目，仅允许重置位于当前开发实例根目录内部的工作目录。",
      );
    }
  }

  // Refuse to wipe an active Machine while its process is still running.
  const active = await discoverDevMachine(config, host).catch(() => undefined);
  if (active && isProcessAlive(active.pid)) {
    throw new ManagedError(
      `开发后台服务（实例：${config.instance}，PID ${active.pid}）仍在运行，请先停止该实例再执行重置。`,
    );
  }

  const targets = [
    config.desktopUserDataDir,
    config.machineBaseDir,
    config.logsDir,
    config.configFilePath,
    ...(options.includeWorkspace ? [config.workspaceDir] : []),
  ];

  const clearedPaths: string[] = [];
  for (const target of targets) {
    if (existsSync(target)) {
      rmSync(target, { recursive: true, force: true });
      clearedPaths.push(target);
    }
  }

  return {
    instance: config.instance,
    instanceRoot: config.instanceRoot,
    clearedPaths,
    workspaceReset: Boolean(options.includeWorkspace),
  };
}
