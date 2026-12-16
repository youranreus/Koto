import { type ChildProcess, spawn } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { type BuildContext, context as esbuildContext } from "esbuild";
import { type DevServerHandle, startDevServer } from "./vite-server.ts";

export type RunnerMode = "both" | "web" | "electron";

export interface RunnerOptions {
  mode: RunnerMode;
  port: number;
  strictPort: boolean;
  openBrowser: boolean;
  headless: boolean;
  cdpPort?: number | undefined;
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

function printBanner(url: string, mode: RunnerMode) {
  const lines = [
    "",
    `[koto:dev] 本地开发环境已就绪（模式：${mode === "web" ? "仅浏览器" : mode === "electron" ? "仅 Electron 模拟窗口" : "浏览器 + Electron 模拟窗口"}）`,
    `  本地开发首页:     ${url}/`,
    `  整窗应用场景:     ${url}/app`,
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
  const prodWatchDir = resolve(devDistDir, "prod-watch");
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
  let prodWatchCtx: BuildContext | undefined;

  const stopAll = async (exitCode = 0) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log("\n[koto:dev] 正在停止本地开发进程…");
    await Promise.allSettled([
      devBuildCtx?.dispose(),
      prodWatchCtx?.dispose(),
      terminateProcess(electronChild),
      ownsServer ? server?.close() : Promise.resolve(),
    ]);
    electronChild = undefined;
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
        await terminateProcess(electronChild);
        electronChild = undefined;
      }
      if (shuttingDown) return;

      const childEnv: NodeJS.ProcessEnv = {
        ...process.env,
        KOTO_DEV_SERVER_URL: serverUrl,
        KOTO_DEV_APP_URL: `${serverUrl}/app`,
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
    await mkdir(prodWatchDir, { recursive: true });

    let initialBuildDone: (() => void) | undefined;
    const ready = new Promise<void>((resolveReady) => {
      initialBuildDone = resolveReady;
    });

    const onBuildEnd = (label: "dev" | "prod") => {
      let initialized = false;
      return {
        name: `koto-dev-restart-${label}`,
        setup(build: import("esbuild").PluginBuild) {
          build.onEnd((result) => {
            if (result.errors.length > 0) {
              console.error(`[koto:dev] ${label} 构建失败，已保留当前窗口，等待下一次修改。`);
              return;
            }
            if (!initialized) {
              initialized = true;
              if (label === "dev") {
                launchElectron("初始构建完成");
                initialBuildDone?.();
                initialBuildDone = undefined;
              }
              return;
            }
            if (electronChild) {
              launchElectron(
                `检测到 ${label === "prod" ? "Main/Preload" : "开发 Main/Preload"} 变更`,
              );
            }
          });
        },
      };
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
      plugins: [onBuildEnd("dev")],
    });

    prodWatchCtx = await esbuildContext({
      absWorkingDir: desktopDir,
      entryPoints: ["src/main.ts", "src/preload.ts"],
      outdir: prodWatchDir,
      outExtension: { ".js": ".cjs" },
      bundle: true,
      external: ["electron"],
      platform: "node",
      format: "cjs",
      plugins: [onBuildEnd("prod")],
    });

    await devBuildCtx.watch();
    await prodWatchCtx.watch();
    await ready;
  }

  printBanner(serverUrl, options.mode);

  if (options.openBrowser) {
    openExternalUrl(`${serverUrl}/`);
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
