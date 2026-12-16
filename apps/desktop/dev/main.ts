import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import http, { type ClientRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, BrowserWindow, ipcMain, session } from "electron";
import type { CompletionQuery, Intent } from "../src/access.ts";
import type { DiffRequest } from "../src/diff-access.ts";
import type { FileRequest } from "../src/file-access.ts";
import type { SystemIntent } from "../src/system-types.ts";
import type { TerminalRequest } from "../src/terminal-access.ts";
import {
  type ElectronDiagnosticsReport,
  RedactedDevLogger,
  redactSensitiveText,
} from "./dev-diagnostics.ts";
import {
  devChannels,
  isAllowedDevRequest,
  isLoopbackDevUrl,
  isTrustedDevRequest,
} from "./dev-ipc.ts";
import { createMockScenarioController, isScenarioId, parseScenarioId } from "./mock-bridge.ts";

const serverUrl = process.env.KOTO_DEV_SERVER_URL ?? "";
const appUrl = process.env.KOTO_DEV_APP_URL ?? `${serverUrl}/app`;
const headless = process.env.KOTO_DEV_ELECTRON_HEADLESS === "1";

if (!isLoopbackDevUrl(serverUrl) || !isLoopbackDevUrl(appUrl)) {
  console.error("[koto:dev] 无效的本地开发地址，已拒绝启动 Electron 模拟窗口。");
  process.exit(1);
}

const devOrigin = new URL(serverUrl).origin;
const instanceId = `electron-${process.pid}-${randomUUID().slice(0, 8)}`;
const initialScenario = parseScenarioId(new URL(appUrl).searchParams.get("scenario"), "default");

// Never touch the daily Koto Desktop profile or daily Machine.
const isolatedProfile = mkdtempSync(join(tmpdir(), "koto-dev-mock-"));
app.setPath("userData", isolatedProfile);
app.setPath("sessionData", isolatedProfile);
app.enableSandbox();
if (headless) {
  app.dock?.hide();
}

const cleanupProfile = () => {
  try {
    rmSync(isolatedProfile, { recursive: true, force: true });
  } catch {
    // Best-effort temp directory cleanup.
  }
};
process.once("exit", cleanupProfile);

const controller = createMockScenarioController({
  initialScenario,
  autoStart: false,
  autoReplayTerminal: false,
});
const mockBridge = controller.bridge;
const mockLogger = new RedactedDevLogger();
const mockIpcStats = {
  totalCalls: 0,
  errorCount: 0,
  lastError: null as string | null,
};
let lastMockView: import("../src/access.ts").View | undefined;
let mainWindow: BrowserWindow | undefined;
let holdRequest: ClientRequest | undefined;
let closing = false;

function postJson(path: string, body: unknown) {
  if (closing) return;
  const payload = JSON.stringify(body);
  const target = new URL(path, serverUrl);
  const req = http.request(
    {
      hostname: target.hostname,
      port: target.port,
      path: target.pathname,
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(payload),
      },
    },
    (res) => {
      res.resume();
    },
  );
  req.on("error", () => {});
  req.end(payload);
}

function pushMockDiagnostics() {
  const view = lastMockView;
  const state = controller.getState();
  const report: ElectronDiagnosticsReport = {
    mode: "desktop:mock",
    appVersion: app.getVersion(),
    electronVersion: process.versions.electron ?? null,
    machineVersion: null,
    window: {
      connected: Boolean(mainWindow && !mainWindow.isDestroyed()),
      count: mainWindow && !mainWindow.isDestroyed() ? 1 : 0,
      windows: mainWindow && !mainWindow.isDestroyed() ? 1 : 0,
      url: mainWindow && !mainWindow.isDestroyed() ? mainWindow.webContents.getURL() : appUrl,
      sandbox: true,
      contextIsolation: true,
    },
    ipc: {
      channels: Object.values(devChannels),
      totalCalls: mockIpcStats.totalCalls,
      errorCount: mockIpcStats.errorCount,
      lastError: mockIpcStats.lastError,
      originChecked: true,
    },
    machine: {
      instance: `mock:${state.scenarioId}`,
      harnessMode: "mock",
      discoveryHome: null,
      desktopDataDir: isolatedProfile,
      workspaceDir: null,
      logsDir: null,
      connected: false,
      fallbackBlocked: true,
      machineId: view?.machineId ?? null,
      epochId: null,
      pid: null,
      managedBy: "mock",
      lastError: null,
    },
    hub: {
      status: view?.hubStatus ?? "unpaired",
      required: false,
      note: "当前为离线模拟模式，无须启动真实 Machine 或 Hub",
    },
    sessionSync: {
      projectCount: view?.projects.length ?? 0,
      sessionCount: view?.directory?.items.length ?? 0,
      activeProjectId: view?.projectId ?? null,
      activeSessionId: view?.sessionId ?? null,
      detail: view?.detail ?? null,
      revision: view?.revision ?? 0,
      pendingRequests: view?.requests?.length ?? 0,
      turnActive: Boolean(view?.turnActive),
    },
    harnesses: (view?.harnesses ?? []).map((item) => ({
      id: item.id,
      name: item.name,
      available: !item.unavailable,
      unavailableReason: item.unavailable ?? null,
      modelCount: item.models.length,
      models: item.models.map((m) => m.id),
    })),
    logs: mockLogger.list(),
  };
  postJson("/__koto_dev/electron/diagnostics", { id: instanceId, report });
}

function postState(windows: number) {
  postJson("/__koto_dev/electron/state", {
    id: instanceId,
    mode: "desktop:mock",
    windows,
  });
  pushMockDiagnostics();
}

function handleNavigateCommand(rawUrl: string) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!isAllowedDevRequest(rawUrl, devOrigin)) return;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.pathname !== "/app" && parsed.pathname !== "/app.html") return;
    controller.pause();
    void mainWindow.loadURL(parsed.toString());
    if (!headless) {
      mainWindow.show();
      mainWindow.focus();
    }
  } catch {
    // Ignore malformed navigate commands.
  }
}

function connectStatusHold() {
  if (closing) return;
  const target = new URL(
    `/__koto_dev/electron/hold?id=${encodeURIComponent(instanceId)}&mode=desktop:mock&windows=${mainWindow && !mainWindow.isDestroyed() ? 1 : 0}`,
    serverUrl,
  );
  let sseBuffer = "";
  const req = http.request(
    {
      hostname: target.hostname,
      port: target.port,
      path: `${target.pathname}${target.search}`,
      method: "GET",
    },
    (res) => {
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        sseBuffer += chunk;
        let boundary = sseBuffer.indexOf("\n\n");
        while (boundary >= 0) {
          const frame = sseBuffer.slice(0, boundary);
          sseBuffer = sseBuffer.slice(boundary + 2);
          let eventName = "";
          let dataText = "";
          for (const line of frame.split("\n")) {
            if (line.startsWith("event:")) eventName = line.slice(6).trim();
            else if (line.startsWith("data:")) dataText += line.slice(5).trim();
          }
          if (eventName === "navigate" && dataText) {
            try {
              const payload = JSON.parse(dataText) as { url?: unknown };
              if (typeof payload.url === "string") {
                handleNavigateCommand(payload.url);
              }
            } catch {
              // Ignore malformed SSE payload.
            }
          }
          boundary = sseBuffer.indexOf("\n\n");
        }
      });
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
  try {
    holdRequest?.destroy();
  } catch {
    // Ignore destroy errors during exit.
  }
  holdRequest = undefined;
}

function assertTrusted(event: Electron.IpcMainInvokeEvent) {
  if (!isTrustedDevRequest(mainWindow?.webContents, event, devOrigin)) {
    throw Error("拒绝访问");
  }
}

function sendToWindow(channel: string, payload: unknown) {
  const content = mainWindow?.webContents;
  if (content && !content.isDestroyed() && !content.isCrashed()) {
    content.send(channel, payload);
  }
}

function registerDevIpc() {
  mockBridge.listen((view) => {
    lastMockView = view;
    sendToWindow(devChannels.updates, view);
    pushMockDiagnostics();
  });
  mockBridge.onTerminal?.((frame) => sendToWindow(devChannels.terminalData, frame));
  controller.subscribeState((state) => {
    mockLogger.log(
      "info",
      "main",
      `模拟场景更新：${state.scenarioId}（第 ${state.generation} 轮）`,
    );
    sendToWindow(devChannels.scenarioState, state);
    pushMockDiagnostics();
  });

  ipcMain.handle(devChannels.local, async (event, intent: Intent) => {
    mockIpcStats.totalCalls += 1;
    try {
      assertTrusted(event);
      const next = await mockBridge.local(intent);
      lastMockView = next;
      pushMockDiagnostics();
      return next;
    } catch (error) {
      mockIpcStats.errorCount += 1;
      mockIpcStats.lastError = redactSensitiveText(
        error instanceof Error ? error.message : String(error),
      );
      pushMockDiagnostics();
      throw error;
    }
  });

  ipcMain.handle(devChannels.status, async (event) => {
    assertTrusted(event);
    return mockBridge.readStatus();
  });

  ipcMain.handle(devChannels.files, async (event, request: FileRequest) => {
    assertTrusted(event);
    return mockBridge.files ? mockBridge.files(request) : { kind: "cancelled" };
  });

  ipcMain.handle(devChannels.diff, async (event, request: DiffRequest) => {
    assertTrusted(event);
    return mockBridge.diff ? mockBridge.diff(request) : { kind: "closed" };
  });

  ipcMain.handle(devChannels.complete, async (event, query: CompletionQuery) => {
    assertTrusted(event);
    return mockBridge.complete ? mockBridge.complete(query) : [];
  });

  ipcMain.handle(devChannels.system, async (event, intent: SystemIntent) => {
    assertTrusted(event);
    return mockBridge.system ? mockBridge.system(intent) : {};
  });

  ipcMain.handle(devChannels.terminal, async (event, request: TerminalRequest) => {
    assertTrusted(event);
    return mockBridge.terminal ? mockBridge.terminal(request) : undefined;
  });

  ipcMain.handle(devChannels.terminalSync, async (event) => {
    assertTrusted(event);
    controller.replayTerminalOutputs();
  });

  ipcMain.handle(devChannels.scenarioGet, async (event) => {
    assertTrusted(event);
    return controller.getState();
  });

  ipcMain.handle(devChannels.scenarioSelect, async (event, id: unknown) => {
    assertTrusted(event);
    if (!isScenarioId(id)) {
      throw Error("未知模拟场景");
    }
    controller.selectScenario(id);
    return controller.getState();
  });

  ipcMain.handle(devChannels.scenarioReset, async (event) => {
    assertTrusted(event);
    controller.reset();
    return controller.getState();
  });

  ipcMain.handle(devChannels.scenarioReplay, async (event) => {
    assertTrusted(event);
    controller.replay();
    return controller.getState();
  });
}

function createDevWindow() {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 440,
    minHeight: 400,
    titleBarStyle: "hiddenInset",
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: true,
      webviewTag: false,
      preload: join(__dirname, "preload.cjs"),
    },
  });

  mainWindow = win;
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-attach-webview", (event) => event.preventDefault());
  win.webContents.on("will-navigate", (event, url) => {
    if (!isAllowedDevRequest(url, devOrigin)) {
      event.preventDefault();
    }
  });
  win.webContents.on("did-start-navigation", (_event, _url, isInPlace, isMainFrame) => {
    if (isMainFrame && !isInPlace) {
      controller.pause();
    }
  });

  win.once("ready-to-show", () => {
    if (!headless) {
      win.show();
    }
  });

  win.webContents.on("did-finish-load", () => {
    postState(1);
  });

  win.once("closed", () => {
    mainWindow = undefined;
    postState(0);
  });

  void win.loadURL(appUrl);
}

function shutdown() {
  closeStatusHold();
  controller.dispose();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.destroy();
  }
  app.exit(0);
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);

void app.whenReady().then(() => {
  const desktopSession = session.defaultSession;
  desktopSession.setPermissionRequestHandler((_content, _permission, respond) => respond(false));
  desktopSession.setPermissionCheckHandler(() => false);
  desktopSession.on("will-download", (event) => event.preventDefault());
  desktopSession.webRequest.onBeforeRequest(({ url }, callback) => {
    callback({ cancel: !isAllowedDevRequest(url, devOrigin) });
  });

  registerDevIpc();
  createDevWindow();
  connectStatusHold();

  app.on("window-all-closed", () => {
    closeStatusHold();
    controller.dispose();
    app.quit();
  });
});
