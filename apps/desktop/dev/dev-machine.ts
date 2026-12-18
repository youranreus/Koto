import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { DaemonDiscoveryInfo } from "@koto/protocol";
import { MachineDaemon } from "../../machine/src/daemon.ts";
import { RedactedDevLogger } from "./dev-diagnostics.ts";
import {
  type DevHarnessMode,
  type DevInstanceConfig,
  ensureIsolatedWorkspace,
  isDevHarnessMode,
  prepareDevInstanceDirectories,
  resolveDevInstanceConfig,
} from "./dev-instance.ts";
import { createDevTestHarnessAdapter } from "./dev-test-harness.ts";

export interface DevMachineCliOptions {
  readonly instance: string;
  readonly harnessMode: DevHarnessMode;
  readonly port: number;
  readonly dataDir?: string | undefined;
  readonly workspaceDir?: string | undefined;
  readonly seedWorkspace: boolean;
}

export interface DevMachineHandle {
  readonly config: DevInstanceConfig;
  readonly daemon: MachineDaemon;
  readonly discovery: DaemonDiscoveryInfo;
  readonly logger: RedactedDevLogger;
  stop(): Promise<void>;
}

export function parseDevMachineArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): DevMachineCliOptions {
  let instance = (env.KOTO_DEV_INSTANCE ?? "default").trim();
  let harnessMode: DevHarnessMode = "test";
  let port = Number(env.KOTO_DEV_MACHINE_PORT ?? "0");
  let dataDir = env.KOTO_DEV_DATA_DIR;
  let workspaceDir = env.KOTO_DEV_WORKSPACE;
  let seedWorkspace = true;

  if (env.KOTO_DEV_HARNESS) {
    if (!isDevHarnessMode(env.KOTO_DEV_HARNESS)) {
      throw Error(`不支持的智能体运行模式：${env.KOTO_DEV_HARNESS}`);
    }
    harnessMode = env.KOTO_DEV_HARNESS;
  }

  for (const arg of argv) {
    if (arg.startsWith("--instance=")) {
      instance = arg.slice("--instance=".length).trim();
    } else if (arg.startsWith("--harness=")) {
      const value = arg.slice("--harness=".length).trim();
      if (!isDevHarnessMode(value)) {
        throw Error(`不支持的智能体运行模式：${value}（仅支持 test 或 real）`);
      }
      harnessMode = value;
    } else if (arg.startsWith("--port=")) {
      const parsed = Number(arg.slice("--port=".length));
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw Error(`无效端口：${arg}`);
      }
      port = parsed;
    } else if (arg.startsWith("--data-dir=")) {
      dataDir = arg.slice("--data-dir=".length);
    } else if (arg.startsWith("--workspace=")) {
      workspaceDir = arg.slice("--workspace=".length);
    } else if (arg === "--no-seed-workspace") {
      seedWorkspace = false;
    } else {
      throw Error(`不支持的参数：${arg}`);
    }
  }

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    port = 0;
  }

  return {
    instance,
    harnessMode,
    port,
    ...(dataDir ? { dataDir } : {}),
    ...(workspaceDir ? { workspaceDir } : {}),
    seedWorkspace,
  };
}

export async function startDevMachine(
  config: DevInstanceConfig,
  options: {
    readonly port?: number | undefined;
    readonly seedWorkspace?: boolean | undefined;
    readonly autoProbe?: boolean;
  } = {},
): Promise<DevMachineHandle> {
  prepareDevInstanceDirectories(config);
  if (options.seedWorkspace ?? true) {
    ensureIsolatedWorkspace(config.workspaceDir);
  }

  const logger = new RedactedDevLogger(join(config.logsDir, "machine.log"));
  const isTestHarness = config.harnessMode === "test";

  const daemon = new MachineDaemon({
    baseDir: config.machineBaseDir,
    managedBy: "cli",
    port: options.port ?? 0,
    autoConnectHub: false,
    autoProbeHarnessesOnStart: !isTestHarness && (options.autoProbe ?? true),
    ...(isTestHarness
      ? {
          shellCapturer: async () => ({
            PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin",
            HOME: config.discoveryHome,
            SHELL: process.env.SHELL ?? "/bin/zsh",
            USER: process.env.USER ?? "koto-dev",
            LANG: process.env.LANG ?? "en_US.UTF-8",
          }),
          streamThrottleMaxBytes: 1,
          harnessAdapters: new Map([
            ["codex", createDevTestHarnessAdapter({ harnessId: "codex" })],
            ["claude", createDevTestHarnessAdapter({ harnessId: "claude" })],
            ["antigravity", createDevTestHarnessAdapter({ harnessId: "antigravity" })],
            ["acp", createDevTestHarnessAdapter({ harnessId: "acp" })],
          ]),
        }
      : {}),
  });

  const discovery = await daemon.start();
  if (isTestHarness) {
    await daemon
      .getHarnessCatalogManager()
      .refreshCatalog(["codex", "claude", "antigravity", "acp"]);
  }

  logger.log(
    "info",
    "machine",
    `独立开发 Machine 已启动（实例：${config.instance}，智能体模式：${config.harnessMode}，PID：${discovery.pid}，端口：${discovery.port}）`,
  );

  let stopped = false;
  return {
    config,
    daemon,
    discovery,
    logger,
    async stop() {
      if (stopped) return;
      stopped = true;
      logger.log("info", "machine", `正在停止独立开发 Machine（实例：${config.instance}）`);
      await daemon.shutdown({ drainTimeoutMs: 1500, reason: "dev_stop" });
    },
  };
}

async function runCli() {
  const options = parseDevMachineArgs(process.argv.slice(2));
  const config = resolveDevInstanceConfig({
    instance: options.instance,
    harnessMode: options.harnessMode,
    dataDir: options.dataDir,
    workspaceDir: options.workspaceDir,
  });
  const handle = await startDevMachine(config, {
    port: options.port,
    seedWorkspace: options.seedWorkspace,
  });

  console.log(
    [
      "",
      `[koto:dev:machine] 独立外部 CLI 开发后台服务已就绪`,
      `  实例名称:   ${config.instance}`,
      `  智能体模式: ${config.harnessMode === "real" ? "真实智能体（用户显式启用）" : "测试智能体（默认，不调用真实模型）"}`,
      `  发现目录:   ${config.discoveryHome}`,
      `  隔离项目:   ${config.workspaceDir}`,
      `  日志目录:   ${config.logsDir}`,
      `  Machine ID: ${handle.discovery.machineId} (PID ${handle.discovery.pid}, 127.0.0.1:${handle.discovery.port})`,
      "  已禁用自动连接 Hub，日常 ~/.koto 与日常桌面数据完全隔离。",
      `  下一步可运行：pnpm dev:connect${config.instance !== "default" || config.harnessMode === "real" ? " --" : ""}${config.instance !== "default" ? ` --instance=${config.instance}` : ""}${config.harnessMode === "real" ? " --harness=real" : ""}`,
      "  按 Ctrl+C 停止本次启动的独立开发后台服务。",
      "",
    ].join("\n"),
  );

  const shutdown = async () => {
    await handle.stop();
    process.exit(0);
  };
  process.once("SIGINT", () => void shutdown());
  process.once("SIGTERM", () => void shutdown());
  process.once("SIGHUP", () => void shutdown());
}

const isEntrypoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint) {
  void runCli().catch((error) => {
    console.error("[koto:dev:machine] 启动失败：", error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
