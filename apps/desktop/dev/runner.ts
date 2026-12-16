import { type ChildProcess, spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { ThemeMode } from "@koto/design";
import { type BuildContext, context as esbuildContext } from "esbuild";
import { buildScenarioUrl, isScenarioId, type MockScenarioId } from "./mock-scenarios.ts";
import { isThemeMode } from "./theme.ts";
import { type DevServerHandle, startDevServer } from "./vite-server.ts";

export type RunnerMode = "both" | "web" | "electron";

export interface RunnerOptions {
  mode: RunnerMode;
  port: number;
  strictPort: boolean;
  openBrowser: boolean;
  headless: boolean;
  cdpPort?: number | undefined;
  scenario?: MockScenarioId | undefined;
  theme?: ThemeMode | undefined;
}

export function parseRunnerArgs(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): RunnerOptions {
  let mode: RunnerMode = "both";
  let port = Number(env.KOTO_DEV_PORT ?? "5173");
  let strictPort = false;
  let openBrowser = env.KOTO_DEV_NO_OPEN !== "1" && env.CI !== "true";
  let headless = env.KOTO_DEV_ELECTRON_HEADLESS === "1";
  let cdpPort = env.KOTO_DEV_CDP_PORT ? Number(env.KOTO_DEV_CDP_PORT) : undefined;
  let scenario: MockScenarioId | undefined;
  let theme: ThemeMode | undefined;

  if (env.KOTO_DEV_SCENARIO) {
    if (!isScenarioId(env.KOTO_DEV_SCENARIO)) {
      throw Error(`不支持的模拟场景：${env.KOTO_DEV_SCENARIO}`);
    }
    scenario = env.KOTO_DEV_SCENARIO;
  }
  if (env.KOTO_DEV_THEME) {
    if (!isThemeMode(env.KOTO_DEV_THEME)) {
      throw Error(`不支持的外观主题：${env.KOTO_DEV_THEME}`);
    }
    theme = env.KOTO_DEV_THEME;
  }

  for (const arg of argv) {
    if (arg.startsWith("--mode=")) {
      const value = arg.slice("--mode=".length);
      if (value === "both" || value === "web" || value === "electron") {
        mode = value;
      } else {
        throw Error(`不支持的启动模式：${value}`);
      }
    } else if (arg.startsWith("--port=")) {
      const parsed = Number(arg.slice("--port=".length));
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw Error(`无效端口：${arg}`);
      }
      port = parsed;
      strictPort = parsed !== 0;
    } else if (arg === "--no-open") {
      openBrowser = false;
    } else if (arg === "--headless") {
      headless = true;
    } else if (arg.startsWith("--cdp-port=")) {
      const parsed = Number(arg.slice("--cdp-port=".length));
      if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) {
        throw Error(`无效调试端口：${arg}`);
      }
      cdpPort = parsed;
    } else if (arg.startsWith("--scenario=")) {
      const value = arg.slice("--scenario=".length);
      if (!isScenarioId(value)) {
        throw Error(`不支持的模拟场景：${value}`);
      }
      scenario = value;
    } else if (arg.startsWith("--theme=")) {
      const value = arg.slice("--theme=".length);
      if (!isThemeMode(value)) {
        throw Error(`不支持的外观主题：${value}`);
      }
      theme = value;
    }
  }

  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    port = 5173;
  }

  if (mode === "electron") {
    openBrowser = false;
  }

  return {
    mode,
    port,
    strictPort,
    openBrowser,
    headless,
    ...(cdpPort !== undefined ? { cdpPort } : {}),
    ...(scenario !== undefined ? { scenario } : {}),
    ...(theme !== undefined ? { theme } : {}),
  };
}

async function probeExistingDevServer(port: number): Promise<string | undefined> {
  if (port === 0) return undefined;
  const candidate = `http://127.0.0.1:${port}`;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 800);
    try {
      const res = await fetch(`${candidate}/__koto_dev/health`, { signal: controller.signal });
      if (!res.ok) return undefined;
      const body = (await res.json()) as { ok?: boolean; service?: string; url?: string };
      if (body.ok && body.service === "koto-desktop-dev" && typeof body.url === "string") {
        return body.url;
      }
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function openExternalUrl(url: string) {
  const command = process.platform === "darwin" ? "open" : "xdg-open";
  const child = spawn(command, [url], {
    stdio: "ignore",
    detached: true,
  });
  child.on("error", () => {});
  child.unref();
}

async function terminateProcess(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolveExit) => {
    const done = () => {
      clearTimeout(killTimer);
      resolveExit();
    };
    child.once("exit", done);
    const killTimer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        resolveExit();
      }
    }, 3000);
    try {
      child.kill("SIGTERM");
    } catch {
      done();
    }
  });
}

function printBanner(url: string, options: RunnerOptions) {
  const appUrl = buildScenarioUrl(`${url}/app`, {
    scenario: options.scenario,
    theme: options.theme,
  });
  const lines = [
    "",
    `[koto:dev] 本地开发环境已就绪（模式：${options.mode === "web" ? "仅浏览器" : options.mode === "electron" ? "仅 Electron 模拟窗口" : "浏览器 + Electron 模拟窗口"}）`,
    `  本地开发首页:     ${url}/`,
    `  整窗应用场景:     ${appUrl}`,
    `  React 组件审查页: ${url}/review`,
    `  组件原型（冻结）: ${url}/prototypes/koto-design.html`,
    `  整窗原型（冻结）: ${url}/prototypes/swiftui-97-prototype.html`,
    "  按 Ctrl+C 停止本次启动的全部开发进程。",
    "",
  ];
  console.log(lines.join("\n"));
}

export async function runDev(options: RunnerOptions) {
  const desktopDir = resolve(import.meta.dirname, "..");
  const devDistDir = resolve(desktopDir, "dist/dev");
  const electronBinary: string = createRequire(import.meta.url)("electron");

  let server: DevServerHandle | undefined;
  let serverUrl: string;
  let ownsServer = false;

  if (options.mode === "electron") {
    const existing = await probeExistingDevServer(options.port);
    if (existing) {
      serverUrl = existing;
      console.log(`[koto:dev] 已附着到运行中的本地开发服务：${serverUrl}`);
    } else {
      server = await startDevServer({ port: options.port, strictPort: options.strictPort });
      serverUrl = server.url;
      ownsServer = true;
    }
  } else {
    server = await startDevServer({ port: options.port, strictPort: options.strictPort });
    serverUrl = server.url;
    ownsServer = true;
  }

  let shuttingDown = false;
  let electronChild: ChildProcess | undefined;
  let restartQueue: Promise<void> = Promise.resolve();
  let devBuildCtx: BuildContext | undefined;

  const stopAll = async (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log("\n[koto:dev] 正在停止本地开发进程…");
    const activeChild = electronChild;
    electronChild = undefined;
    await Promise.allSettled([
      devBuildCtx?.dispose(),
      terminateProcess(activeChild),
      ownsServer ? server?.close() : Promise.resolve(),
    ]);
    process.exit(exitCode);
  };

  process.once("SIGINT", () => void stopAll(0));
  process.once("SIGTERM", () => void stopAll(0));
  process.once("SIGHUP", () => void stopAll(0));

  const launchElectron = (reason: string) => {
    restartQueue = restartQueue.then(async () => {
      if (shuttingDown) return;
      if (electronChild) {
        console.log(`[koto:dev] ${reason}，正在重启 Electron 模拟窗口…`);
        // Detach before terminating so --mode=electron does not interpret a planned restart as user close.
        const previous = electronChild;
        electronChild = undefined;
        await terminateProcess(previous);
      }
      if (shuttingDown) return;

      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        KOTO_DEV_SERVER_URL: serverUrl,
        KOTO_DEV_APP_URL: buildScenarioUrl(`${serverUrl}/app`, {
          scenario: options.scenario,
          theme: options.theme,
        }),
      };
      delete childEnv.ELECTRON_RUN_AS_NODE;
      if (options.headless) {
        childEnv.KOTO_DEV_ELECTRON_HEADLESS = "1";
      }

      const electronArgs = [resolve(devDistDir, "main.cjs")];
      if (options.cdpPort !== undefined) {
        electronArgs.unshift(`--remote-debugging-port=${options.cdpPort}`);
      }

      const child = spawn(electronBinary, electronArgs, {
        cwd: desktopDir,
        env: childEnv,
        stdio: "inherit",
      });
      electronChild = child;
      console.log(`[koto:dev] Electron 模拟窗口已启动（PID ${child.pid ?? "unknown"}）`);

      child.once("exit", (code, signal) => {
        if (electronChild === child) {
          electronChild = undefined;
          if (!shuttingDown && options.mode === "electron") {
            console.log(
              `[koto:dev] Electron 模拟窗口已退出（code=${code ?? "null"}, signal=${signal ?? "null"}）。`,
            );
            void stopAll(code ?? 0);
          }
        }
      });
    });
  };

  if (options.mode === "both" || options.mode === "electron") {
    await mkdir(devDistDir, { recursive: true });

    let initialBuildDone: (() => void) | undefined;
    const ready = new Promise<void>((resolveReady) => {
      initialBuildDone = resolveReady;
    });

    let initialized = false;
    const watchPlugin = {
      name: "koto-dev-restart",
      setup(build: import("esbuild").PluginBuild) {
        build.onEnd((result) => {
          if (result.errors.length > 0) {
            console.error("[koto:dev] Main/Preload 构建失败，已保留当前窗口，等待下一次修改。");
            return;
          }
          if (!initialized) {
            initialized = true;
            launchElectron("初始构建完成");
            initialBuildDone?.();
            initialBuildDone = undefined;
            return;
          }
          if (electronChild) {
            launchElectron("检测到 Main/Preload 变更");
          }
        });
      },
    };

    devBuildCtx = await esbuildContext({
      absWorkingDir: desktopDir,
      entryPoints: ["dev/main.ts", "dev/preload.ts"],
      outdir: devDistDir,
      outExtension: { ".js": ".cjs" },
      bundle: true,
      external: ["electron"],
      platform: "node",
      format: "cjs",
      plugins: [watchPlugin],
    });

    await devBuildCtx.watch();
    await ready;
  }

  printBanner(serverUrl, options);

  if (options.openBrowser) {
    const startUrl =
      options.scenario || options.theme
        ? buildScenarioUrl(`${serverUrl}/app`, {
            scenario: options.scenario,
            theme: options.theme,
          })
        : `${serverUrl}/`;
    openExternalUrl(startUrl);
  }
}

const isEntrypoint =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isEntrypoint) {
  const options = parseRunnerArgs(process.argv.slice(2));
  void runDev(options).catch((error) => {
    console.error("[koto:dev] 启动失败：", error);
    process.exit(1);
  });
}
