import { randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import http, { type ClientRequest } from "node:http";
import { join } from "node:path";
import type { DaemonDiscoveryInfo } from "@koto/protocol";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  nativeTheme,
  protocol,
  safeStorage,
  screen,
  session,
} from "electron";
import {
  childChannel,
  completionChannel,
  dropChannel,
  localChannel,
  parseChildQuery,
  parseCompletion,
  parseIntent,
  parseSide,
  parseUsage,
  projectChannel,
  StatusDenied,
  sideChannel,
  statusChannel,
  updatesChannel,
  usageChannel,
  type View,
} from "../src/access.ts";
import { pastedAttachment, validDroppedPaths } from "../src/attachment-input.ts";
import { copyChannel } from "../src/clipboard.ts";
import { writeCopy } from "../src/clipboard-main.ts";
import { diffChannel, parseDiffRequest } from "../src/diff-access.ts";
import { localMachineEnrolled } from "../src/discovery.ts";
import { fileChannel, parseFileRequest } from "../src/file-access.ts";
import { readNativeStatus } from "../src/native.ts";
import { previewUrl } from "../src/preview-store.ts";
import { DesktopProfile } from "../src/profile.ts";
import { saveAttachment } from "../src/save-attachment.ts";
import { parseSettings, settingsChannel } from "../src/settings-access.ts";
import { parseSystemIntent, systemChannel, systemEvent } from "../src/system-access.ts";
import { macTools } from "../src/system-macos.ts";
import { desktopMenu } from "../src/system-menu.ts";
import { SystemRouter } from "../src/system-routing.ts";
import type { SystemEvent } from "../src/system-types.ts";
import { windowState } from "../src/system-window.ts";
import {
  parseTerminal,
  terminalChannel,
  terminalConsumed,
  terminalData,
} from "../src/terminal-access.ts";
import { TerminalOutput } from "../src/terminal-output.ts";
import { updateChannel } from "../src/update-feed.ts";
import { DesktopWorkspace } from "../src/workspace.ts";
import {
  type ElectronDiagnosticsReport,
  extractViewDiagnostics,
  postDevJson,
  RedactedDevLogger,
  redactSensitiveText,
} from "./dev-diagnostics.ts";
import {
  connectDevMachine,
  prepareDevInstanceDirectories,
  resolveDevInstanceConfig,
} from "./dev-instance.ts";
import {
  type DevRuntimeMeta,
  devChannels,
  isAllowedDevRequest,
  isLoopbackDevUrl,
  isTrustedDevRequest,
} from "./dev-ipc.ts";

const serverUrl = process.env.KOTO_DEV_SERVER_URL ?? "";
const appUrl = process.env.KOTO_DEV_APP_URL ?? `${serverUrl}/app`;
const integrated = new URL(appUrl).searchParams.get("desktop") === "koto";
const headless = process.env.KOTO_DEV_ELECTRON_HEADLESS === "1";

if (!isLoopbackDevUrl(serverUrl) || !isLoopbackDevUrl(appUrl)) {
  console.error("[koto:dev] 无效的本地开发地址，已拒绝启动 Electron 独立联调窗口。");
  process.exit(1);
}

// Unified startup selection of dev config, discovery target, persistent userData, workspace, and logs.
// Preserve harnessMode persisted by dev-machine.ts unless explicitly overridden via env.
const devConfig = resolveDevInstanceConfig({}, process.env);
prepareDevInstanceDirectories(devConfig, {
  writeConfigFile: Boolean(process.env.KOTO_DEV_HARNESS),
});

app.setName("Koto Dev");
app.setAboutPanelOptions({ applicationName: "Koto Dev" });
app.setPath("userData", devConfig.desktopUserDataDir);
app.setPath("sessionData", devConfig.desktopUserDataDir);
app.enableSandbox();
const appIcon = nativeImage.createFromPath(join(__dirname, "app-icon.png"));
if (headless) {
  app.commandLine.appendSwitch("use-mock-keychain");
  app.dock?.hide();
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: "koto-preview",
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

const devOrigin = new URL(serverUrl).origin;
const instanceId = `electron-dev-${devConfig.instance}-${process.pid}-${randomUUID().slice(0, 8)}`;
const logger = new RedactedDevLogger(join(devConfig.logsDir, "desktop-main.log"));
logger.log(
  "info",
  "main",
  `启动 desktop:dev（实例：${devConfig.instance}，智能体模式：${devConfig.harnessMode}，发现目录：${devConfig.discoveryHome}）`,
);

let mainWindow: BrowserWindow | undefined;
let holdRequest: ClientRequest | undefined;
let closing = false;
let panels = 0;
let workspace: DesktopWorkspace | undefined;
let lastDiscovery: DaemonDiscoveryInfo | undefined;
let lastMachineError: string | null = null;
let lastView: View | undefined;

const terminalOutput = new TerminalOutput();
const ipcChannels = [
  copyChannel,
  localChannel,
  dropChannel,
  sideChannel,
  statusChannel,
  projectChannel,
  fileChannel,
  diffChannel,
  usageChannel,
  childChannel,
  completionChannel,
  settingsChannel,
  systemChannel,
  terminalChannel,
  devChannels.runtimeInfo,
] as const;

const ipcStats = {
  totalCalls: 0,
  errorCount: 0,
  lastError: null as string | null,
};

function recordIpcCall<T>(channel: string, fn: () => Promise<T> | T): Promise<T> {
  ipcStats.totalCalls += 1;
  return Promise.resolve()
    .then(fn)
    .catch((error: unknown) => {
      ipcStats.errorCount += 1;
      const message = error instanceof Error ? error.message : String(error);
      ipcStats.lastError = redactSensitiveText(`${channel}: ${message}`);
      logger.log("warn", "ipc", `IPC 调用异常 ${channel}: ${message}`);
      scheduleDiagnosticsPush();
      throw error;
    });
}

function assertTrusted(event: Electron.IpcMainInvokeEvent | Electron.IpcMainEvent) {
  if (!isTrustedDevRequest(mainWindow?.webContents, event, devOrigin)) {
    throw new StatusDenied("拒绝访问");
  }
}

function canAcceptAction(): boolean {
  if (panels > 0) return false;
  if (headless) return Boolean(mainWindow && !mainWindow.isDestroyed());
  return Boolean(mainWindow?.isFocused());
}

const systemDir = join(devConfig.desktopUserDataDir, "system");
const placement = windowState(systemDir);

function sendSystem(event: SystemEvent) {
  const content = mainWindow?.webContents;
  if (content && !content.isDestroyed() && !content.isCrashed()) {
    content.send(systemEvent, event);
  }
}

const routes = new SystemRouter(present, sendSystem, async () => {
  logger.log("info", "main", "开发联调模式未启用 Hub 配对，已忽略外部配对链接。");
});
const menu = desktopMenu(systemDir, routes, present);
const tools = macTools(
  systemDir,
  () => mainWindow,
  () => workspace?.currentView(),
  async (intent) => {
    if (!workspace || !canAcceptAction()) throw new StatusDenied();
    await workspace.authorizeFile(intent);
    if (!canAcceptAction()) throw new StatusDenied();
  },
);

function panelState() {
  const open = panels > 0;
  routes.block(open);
  menu.sync();
  sendSystem({ kind: "panel", open });
}

async function choose(window: BrowserWindow, options: Electron.OpenDialogOptions) {
  panels++;
  panelState();
  try {
    return await dialog.showOpenDialog(window, options);
  } finally {
    panels--;
    panelState();
  }
}

function buildDiagnosticsReport(): ElectronDiagnosticsReport {
  const view = lastView ?? workspace?.currentView();
  const viewDiag = extractViewDiagnostics(view);

  return {
    mode: "desktop:dev",
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron ?? null,
    machineVersion: lastDiscovery?.version ?? null,
    window: {
      connected: Boolean(mainWindow && !mainWindow.isDestroyed()),
      count: mainWindow && !mainWindow.isDestroyed() ? 1 : 0,
      windows: mainWindow && !mainWindow.isDestroyed() ? 1 : 0,
      url: mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.getURL() : appUrl,
      sandbox: true,
      contextIsolation: true,
    },
    ipc: {
      channels: ipcChannels,
      totalCalls: ipcStats.totalCalls,
      errorCount: ipcStats.errorCount,
      lastError: ipcStats.lastError,
      originChecked: true,
    },
    machine: {
      instance: devConfig.instance,
      harnessMode: devConfig.harnessMode,
      discoveryHome: devConfig.discoveryHome,
      desktopDataDir: devConfig.desktopUserDataDir,
      workspaceDir: devConfig.workspaceDir,
      logsDir: devConfig.logsDir,
      connected: Boolean(view?.connected),
      fallbackBlocked: true,
      machineId: view?.machineId ?? lastDiscovery?.machineId ?? null,
      epochId: lastDiscovery?.epochId ?? null,
      pid: lastDiscovery?.pid ?? null,
      managedBy: lastDiscovery?.managedBy ?? null,
      lastError: view?.connected ? null : (lastMachineError ?? view?.error ?? null),
    },
    hub: {
      status: viewDiag.hubStatus,
      required: false,
      note: "当前本机隔离联调无须启动真实 Hub",
    },
    sessionSync: viewDiag.sessionSync,
    harnesses: viewDiag.harnesses,
    logs: logger.list(),
  };
}

let diagPushTimer: ReturnType<typeof setTimeout> | undefined;

function pushDiagnosticsNow() {
  if (closing) return;
  postDevJson(serverUrl, "/__koto_dev/electron/diagnostics", {
    id: instanceId,
    report: buildDiagnosticsReport(),
  });
}

function scheduleDiagnosticsPush() {
  if (closing || diagPushTimer) return;
  diagPushTimer = setTimeout(() => {
    diagPushTimer = undefined;
    pushDiagnosticsNow();
  }, 150);
}

function postState(windows: number) {
  if (closing) return;
  postDevJson(serverUrl, "/__koto_dev/electron/state", {
    id: instanceId,
    mode: "desktop:dev",
    windows,
  });
}

function publish(view: View) {
  const content = mainWindow?.webContents;
  if (content && !content.isDestroyed() && !content.isCrashed()) {
    content.send(updatesChannel, view);
  }
  if (view.sideLease) return;
  lastView = view;
  menu.service(view.machines?.some((m) => m.local && m.connected) ?? false);
  scheduleDiagnosticsPush();
}

function createDevCipher() {
  if (!headless) return safeStorage;
  return {
    isEncryptionAvailable: () => false,
    encryptString: () => {
      throw Error("headless_no_keychain");
    },
    decryptString: () => {
      throw Error("headless_no_keychain");
    },
  };
}

function localWorkspace() {
  const profile = new DesktopProfile(
    join(devConfig.desktopUserDataDir, "connections"),
    createDevCipher(),
  );
  if (!profile.current.mode) {
    profile.save({ ...profile.current, mode: "cli" });
  }
  const ws = new DesktopWorkspace(
    devConfig.desktopUserDataDir,
    profile,
    {
      localEnrolled: () => localMachineEnrolled(devConfig.discoveryHome),
      terminalWeb: (url, current) => tools.terminalWeb(url, current),
      terminalData(frame) {
        const content = mainWindow?.webContents;
        if (content && !content.isDestroyed() && !content.isCrashed()) {
          return terminalOutput.send((token) => content.send(terminalData, frame, token));
        }
      },
      async connect(mode, action, offer, isCurrent) {
        offer(false);
        try {
          const { connection, discovery } = await connectDevMachine(
            devConfig,
            mode,
            action,
            isCurrent,
          );
          // Wait for the shell environment and full harness catalog (Codex, Claude, Antigravity, ACP)
          // before the first snapshot. A failed probe leaves the workspace available for a manual retry.
          if (integrated && devConfig.harnessMode === "real") {
            await connection
              .request("harness.catalog.refresh", {})
              .catch(() => logger.log("warn", "main", "无法读取智能体模型列表"));
          }
          lastDiscovery = discovery;
          lastMachineError = null;
          logger.log(
            "info",
            "main",
            `已连接独立开发 Machine（machineId=${discovery.machineId}，PID=${discovery.pid}，port=${discovery.port}）`,
          );
          scheduleDiagnosticsPush();
          return connection;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          lastMachineError = redactSensitiveText(message);
          logger.log("warn", "main", `连接开发 Machine 停止：${message}`);
          scheduleDiagnosticsPush();
          throw error;
        }
      },
      open: async () => {
        throw Error("当前本机隔离联调无须启动真实 Hub，暂不支持连接 Hub。");
      },
      enroll: async () => {
        throw Error("当前本机隔离联调无须启动真实 Hub，暂不支持配对 Hub。");
      },
      async copyLink(link) {
        if (!canAcceptAction()) throw new StatusDenied();
        await clipboard.writeText(link);
      },
      clipboard: () => clipboard.readText(),
      saveAttachment: async (name, data, current) => {
        const owner = mainWindow;
        if (headless || !owner?.isFocused() || panels || !current()) throw new StatusDenied();
        panels++;
        panelState();
        try {
          return await saveAttachment(owner, name, data, () => mainWindow === owner && current());
        } finally {
          panels--;
          panelState();
        }
      },
      confirm: () => false,
      attachment: async (kind, current) => {
        const owner = mainWindow;
        if (!owner || owner.isDestroyed() || !canAcceptAction()) return;
        const processId = owner.webContents.getOSProcessId();
        const active = () =>
          current() &&
          mainWindow === owner &&
          !owner.isDestroyed() &&
          !owner.webContents.isCrashed() &&
          owner.webContents.getOSProcessId() === processId;
        if (kind === "attachFile") {
          const { canceled, filePaths } = await choose(owner, {
            title: "选择附件",
            defaultPath: devConfig.workspaceDir,
            properties: ["openFile", "multiSelections", "noResolveAliases"],
          });
          return active() && !canceled && filePaths.length > 0 ? { paths: filePaths } : undefined;
        }
        const items = await clipboard.read();
        if (!active()) return;
        const input = await pastedAttachment(
          items,
          (paths) =>
            active() &&
            !headless &&
            dialog.showMessageBoxSync(owner, {
              message:
                paths.length === 1
                  ? "将这个文件添加为附件？"
                  : `将这 ${paths.length} 个文件添加为附件？`,
              detail: paths.join("\n"),
              buttons: ["取消", "添加"],
              defaultId: 0,
              cancelId: 0,
            }) === 1,
        );
        return active() ? input : undefined;
      },
      pick: async () => {
        if (integrated && !ws.currentView().projects.length) return devConfig.workspaceDir;
        const owner = mainWindow;
        if (!owner) return;
        const renderer = owner.webContents.getOSProcessId();
        const isCurrent = () =>
          mainWindow === owner &&
          !owner.webContents.isCrashed() &&
          owner.webContents.getOSProcessId() === renderer;
        const { canceled, filePaths } = await choose(owner, {
          title: "选择项目文件夹（文件修改将直接保存）",
          defaultPath: devConfig.workspaceDir,
          properties: ["openDirectory"],
        });
        if (canceled || !filePaths[0] || !isCurrent()) return;
        const chosen = await realpath(filePaths[0]);
        if (!(await stat(chosen)).isDirectory() || !isCurrent()) return;
        return chosen;
      },
    },
    publish,
  );
  ws.start();
  app.once("will-quit", () => ws.close());
  return ws;
}

function activeWorkspace() {
  workspace ??= localWorkspace();
  return workspace;
}

function connectStatusHold() {
  if (closing) return;
  const target = new URL(
    `/__koto_dev/electron/hold?id=${encodeURIComponent(instanceId)}&mode=desktop:dev&windows=${mainWindow && !mainWindow.isDestroyed() ? 1 : 0}`,
    serverUrl,
  );
  const req = http.request(
    {
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method: "GET",
    },
    (res) => {
      res.setEncoding("utf8");
      res.on("data", () => {
        // Keep SSE hold stream open.
      });
      pushDiagnosticsNow();
      res.on("end", () => {
        if (!closing) {
          setTimeout(connectStatusHold, 500);
        }
      });
    },
  );
  req.on("error", () => {
    if (!closing) {
      setTimeout(connectStatusHold, 500);
    }
  });
  req.end();
  holdRequest = req;
}

function closeStatusHold() {
  closing = true;
  if (diagPushTimer) {
    clearTimeout(diagPushTimer);
    diagPushTimer = undefined;
  }
  try {
    holdRequest?.destroy();
  } catch {
    // Ignore destroy errors during exit.
  }
  holdRequest = undefined;
}

function present() {
  if (!app.isReady()) return;
  if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    if (!headless) {
      mainWindow.show();
      mainWindow.focus();
    }
    return;
  }

  const win = new BrowserWindow({
    ...placement.restore([
      screen.getPrimaryDisplay().workArea,
      ...screen.getAllDisplays().map((d) => d.workArea),
    ]),
    title: "Koto Dev",
    ...(!appIcon.isEmpty() ? { icon: appIcon } : {}),
    titleBarStyle: integrated ? "hidden" : "hiddenInset",
    ...(integrated && process.platform === "darwin"
      ? { trafficLightPosition: { x: 16, y: 23 } }
      : {}),
    minWidth: 440,
    minHeight: 400,
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: true,
      webviewTag: false,
      preload: join(__dirname, "dev-preload.cjs"),
    },
  });

  mainWindow = win;
  const windowIpc = win.webContents.ipc;
  const syncTheme = (event: Electron.IpcMainEvent, theme: unknown) => {
    if (
      integrated &&
      isTrustedDevRequest(mainWindow?.webContents, event, devOrigin) &&
      (theme === "system" || theme === "light" || theme === "dark") &&
      nativeTheme.themeSource !== theme
    ) {
      nativeTheme.themeSource = theme;
    }
  };
  windowIpc.on(devChannels.theme, syncTheme);
  const receiveTerminalReceipt = (event: Electron.IpcMainEvent, token: unknown) => {
    if (isTrustedDevRequest(mainWindow?.webContents, event, devOrigin)) {
      terminalOutput.consumed(token);
    }
  };
  windowIpc.on(terminalConsumed, receiveTerminalReceipt);
  win.webContents.on("did-start-loading", () => terminalOutput.reset());
  let recovering = false;
  let readyAt = Number.POSITIVE_INFINITY;
  let loadGeneration = 0;

  function loadDevPage() {
    const current = ++loadGeneration;
    readyAt = Number.POSITIVE_INFINITY;
    void win.loadURL(appUrl).then(
      () => {
        if (current === loadGeneration) readyAt = performance.now();
      },
      (err: unknown) => {
        if (current !== loadGeneration || win.isDestroyed() || win.webContents.isCrashed()) return;
        logger.log(
          "warn",
          "main",
          `加载开发页面失败：${err instanceof Error ? err.message : String(err)}`,
        );
      },
    );
  }

  win.webContents.on("render-process-gone", (_event, details) => {
    terminalOutput.reset();
    if (mainWindow !== win || win.isDestroyed() || details.reason === "clean-exit") return;
    logger.log("warn", "main", `Renderer 进程异常退出（${details.reason}），准备重建工作台`);
    // Only a stable page earns another automatic recovery. Never replay the last IPC call:
    // the replacement page reads Main's existing live DesktopWorkspace.
    if (recovering && performance.now() - readyAt < 30_000) {
      logger.log("warn", "main", "Renderer 30 秒内连续异常退出，暂停自动恢复循环");
      if (!headless) {
        const choice = dialog.showMessageBoxSync(win, {
          type: "warning",
          message: "工作台连续意外关闭，已暂停自动恢复",
          detail: "重新打开工作台不会重复发送消息，草稿与已保存会话记录仍保留。",
          buttons: ["关闭窗口", "重新打开"],
          defaultId: 0,
          cancelId: 0,
        });
        if (choice !== 1) {
          win.destroy();
          return;
        }
      } else {
        return;
      }
    }
    recovering = true;
    routes.reset();
    menu.sync();
    loadDevPage();
  });
  placement.track(win);

  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-attach-webview", (event) => event.preventDefault());
  win.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedDevRequest(url, devOrigin)) {
      event.preventDefault();
    }
  });

  win.once("ready-to-show", () => {
    if (!headless) {
      win.show();
    }
  });

  win.webContents.on("did-finish-load", () => {
    postState(1);
    pushDiagnosticsNow();
  });

  win.once("closed", () => {
    windowIpc.off(devChannels.theme, syncTheme);
    windowIpc.off(terminalConsumed, receiveTerminalReceipt);
    terminalOutput.reset();
    workspace?.dropSide();
    mainWindow = undefined;
    routes.reset();
    menu.sync();
    postState(0);
    pushDiagnosticsNow();
  });

  loadDevPage();
}

function registerIpc() {
  ipcMain.handle(devChannels.runtimeInfo, async (event): Promise<DevRuntimeMeta> => {
    assertTrusted(event);
    return {
      mode: "desktop:dev",
      instance: devConfig.instance,
      harnessMode: devConfig.harnessMode,
      workspaceDir: devConfig.workspaceDir,
      discoveryHome: devConfig.discoveryHome,
      desktopDataDir: devConfig.desktopUserDataDir,
      homeUrl: `${serverUrl}/`,
    };
  });

  // The shared preload subscribes in dev, where no packaged updater runs.
  ipcMain.handle(updateChannel, (event) => {
    assertTrusted(event);
    return null;
  });
  ipcMain.handle(copyChannel, async (event, ...args: unknown[]) => {
    assertTrusted(event);
    if (!canAcceptAction()) throw new StatusDenied("拒绝访问");
    await writeCopy(args);
  });
  ipcMain.handle(systemChannel, async (event, ...args: unknown[]) =>
    recordIpcCall(systemChannel, async () => {
      assertTrusted(event);
      if (args.length !== 1) throw new StatusDenied("拒绝访问");
      const intent = parseSystemIntent(args[0]);
      if (intent.kind === "menu") {
        routes.sync(intent);
        menu.sync();
        return {};
      }
      if (intent.kind === "metrics") {
        return tools.run(intent);
      }
      if (!canAcceptAction()) throw new StatusDenied("拒绝访问");
      return tools.run(intent);
    }),
  );

  ipcMain.handle(terminalChannel, async (event, ...args: unknown[]) =>
    recordIpcCall(terminalChannel, async () => {
      assertTrusted(event);
      const input = parseTerminal(args);
      const allowed = () =>
        isTrustedDevRequest(mainWindow?.webContents, event, devOrigin) &&
        (input.kind === "resize" || input.kind === "scripts" || canAcceptAction());
      try {
        return await activeWorkspace().terminal(input, allowed);
      } catch {
        throw new StatusDenied("终端操作失败，请检查开发后台服务连接和终端权限。");
      }
    }),
  );

  ipcMain.handle(diffChannel, async (event, ...args: unknown[]) =>
    recordIpcCall(diffChannel, async () => {
      assertTrusted(event);
      const input = parseDiffRequest(args);
      if ((input.kind === "file" || input.kind === "commit") && !canAcceptAction()) {
        throw new StatusDenied("拒绝访问");
      }
      try {
        return await activeWorkspace().diff(input);
      } catch {
        throw new StatusDenied("请刷新变更并核对当前会话");
      }
    }),
  );

  ipcMain.handle(projectChannel, async (event, ...args: unknown[]) =>
    recordIpcCall(projectChannel, async () => {
      assertTrusted(event);
      if (
        args.length !== 1 ||
        ((args[0] as { kind?: string })?.kind !== "read" && !canAcceptAction())
      ) {
        throw new StatusDenied("拒绝访问");
      }
      try {
        return await activeWorkspace().projects(args[0]);
      } catch {
        throw new StatusDenied("操作失败，请刷新后重试");
      }
    }),
  );

  ipcMain.handle(fileChannel, async (event, ...args: unknown[]) =>
    recordIpcCall(fileChannel, async () => {
      assertTrusted(event);
      return activeWorkspace().files(parseFileRequest(args));
    }),
  );

  ipcMain.handle(usageChannel, async (event, ...args: unknown[]) =>
    recordIpcCall(usageChannel, async () => {
      assertTrusted(event);
      try {
        return await activeWorkspace().subscriptionUsage(parseUsage(args));
      } catch {
        return { status: "failed", windows: [] };
      }
    }),
  );

  ipcMain.handle(sideChannel, async (event, ...args: unknown[]) =>
    recordIpcCall(sideChannel, async () => {
      assertTrusted(event);
      return activeWorkspace().side(parseSide(args));
    }),
  );

  ipcMain.handle(childChannel, async (event, ...args: unknown[]) =>
    recordIpcCall(childChannel, async () => {
      assertTrusted(event);
      return activeWorkspace().subagents(parseChildQuery(args));
    }),
  );

  ipcMain.handle(completionChannel, async (event, ...args: unknown[]) =>
    recordIpcCall(completionChannel, async () => {
      assertTrusted(event);
      try {
        return await activeWorkspace().complete(parseCompletion(args));
      } catch {
        return [];
      }
    }),
  );

  ipcMain.handle(settingsChannel, async (event, ...args: unknown[]) =>
    recordIpcCall(settingsChannel, async () => {
      const owner = mainWindow;
      assertTrusted(event);
      if (!owner || !canAcceptAction()) throw new StatusDenied("拒绝访问");
      const pid = owner.webContents.getOSProcessId();
      const current = () =>
        mainWindow === owner &&
        !owner.isDestroyed() &&
        !owner.webContents.isCrashed() &&
        owner.webContents.getOSProcessId() === pid &&
        isTrustedDevRequest(owner.webContents, event, devOrigin);
      try {
        const input = parseSettings(args);
        return await activeWorkspace().settings(
          input,
          current,
          async () => ({
            ok: false,
            message: "开发联调模式仅连接独立外部 CLI 后台服务，不会修改系统登录项或日常数据。",
          }),
          async () => ({
            ok: false,
            message: "开发联调模式不执行应用更新操作。",
          }),
        );
      } catch {
        throw Error("无法完成设置，请检查连接后重试。");
      }
    }),
  );

  ipcMain.handle(localChannel, async (event, ...args: unknown[]) =>
    recordIpcCall(localChannel, async () => {
      assertTrusted(event);
      if (args.length !== 1) throw new StatusDenied("拒绝访问");
      const intent = parseIntent(args[0]);
      if (intent.kind !== "read" && !intent.targetKey) throw new StatusDenied("拒绝访问");
      try {
        const result = await activeWorkspace().run(intent);
        if (result.sideLease) return result;
        lastView = result;
        menu.service(result.machines?.some((m) => m.local && m.connected) ?? false);
        scheduleDiagnosticsPush();
        return result;
      } catch {
        throw Error("无法读取工作台");
      }
    }),
  );

  ipcMain.handle(dropChannel, async (event, ...args: unknown[]) =>
    recordIpcCall(dropChannel, async () => {
      assertTrusted(event);
      const [payload, paths] = args;
      const intent = parseIntent(payload);
      if (
        args.length !== 2 ||
        (intent.kind !== "attachFile" &&
          !(intent.kind === "assistant" && intent.action.kind === "attachFile")) ||
        !validDroppedPaths(paths) ||
        panels > 0 ||
        !mainWindow ||
        mainWindow.isDestroyed() ||
        (!headless && !mainWindow.isVisible())
      ) {
        throw new StatusDenied("拒绝访问");
      }
      try {
        return await activeWorkspace().run(intent, paths);
      } catch {
        throw Error("无法添加附件");
      }
    }),
  );

  ipcMain.handle(statusChannel, async (event, ...args: unknown[]) =>
    recordIpcCall(statusChannel, async () => {
      assertTrusted(event);
      if (args.length !== 0) throw new StatusDenied("拒绝访问");
      const native = await readNativeStatus();
      return {
        service: native.service,
        disk: native.disk,
        browserCount: native.browsers.length,
      };
    }),
  );
}

let heartbeatTimer: ReturnType<typeof setInterval> | undefined;

function shutdown() {
  if (heartbeatTimer) {
    clearInterval(heartbeatTimer);
    heartbeatTimer = undefined;
  }
  closeStatusHold();
  workspace?.close();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.destroy();
  }
  app.exit(0);
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

void app.whenReady().then(() => {
  if (!headless && !appIcon.isEmpty()) {
    app.dock?.setIcon(appIcon);
  }
  const desktopSession = session.defaultSession;
  desktopSession.setPermissionRequestHandler((_content, _permission, respond) => respond(false));
  desktopSession.setPermissionCheckHandler(() => false);
  desktopSession.on("will-download", (event) => event.preventDefault());
  desktopSession.webRequest.onBeforeRequest(({ url, method, webContentsId }, callback) => {
    const allowed =
      isAllowedDevRequest(url, devOrigin) ||
      (method === "GET" && previewUrl(url) && mainWindow?.webContents.id === webContentsId);
    callback({ cancel: !allowed });
  });
  desktopSession.protocol.handle(
    "koto-preview",
    (request) => workspace?.previews.serve(request) ?? new Response(null, { status: 403 }),
  );

  registerIpc();
  menu.init();
  activeWorkspace();
  present();
  connectStatusHold();
  heartbeatTimer = setInterval(pushDiagnosticsNow, 2000);

  app.on("window-all-closed", () => {
    shutdown();
  });
});
