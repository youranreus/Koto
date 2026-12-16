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
import {
  devChannels,
  isAllowedDevRequest,
  isLoopbackDevUrl,
  isTrustedDevRequest,
} from "./dev-ipc.ts";
import { createInitialMockBridge } from "./mock-bridge.ts";

const serverUrl = process.env.KOTO_DEV_SERVER_URL ?? "";
const appUrl = process.env.KOTO_DEV_APP_URL ?? `${serverUrl}/app`;
const headless = process.env.KOTO_DEV_ELECTRON_HEADLESS === "1";

if (!isLoopbackDevUrl(serverUrl) || !isLoopbackDevUrl(appUrl)) {
  console.error("[koto:dev] 无效的本地开发地址，已拒绝启动 Electron 模拟窗口。");
  process.exit(1);
}

const devOrigin = new URL(serverUrl).origin;
const instanceId = `electron-${process.pid}-${randomUUID().slice(0, 8)}`;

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

const mockBridge = createInitialMockBridge();
let mainWindow: BrowserWindow | undefined;
let holdRequest: ClientRequest | undefined;
let closing = false;

function postState(windows: number) {
  if (closing) return;
  const payload = JSON.stringify({
    id: instanceId,
    mode: "desktop:mock",
    windows,
  });
  const target = new URL("/__koto_dev/electron/state", serverUrl);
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

function connectStatusHold() {
  if (closing) return;
  const target = new URL(
    `/__koto_dev/electron/hold?id=${encodeURIComponent(instanceId)}&mode=desktop:mock&windows=${mainWindow && !mainWindow.isDestroyed() ? 1 : 0}`,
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
      res.on("data", () => {});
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

function registerDevIpc() {
  mockBridge.listen((view) => {
    const content = mainWindow?.webContents;
    if (content && !content.isDestroyed() && !content.isCrashed()) {
      content.send(devChannels.updates, view);
    }
  });

  ipcMain.handle(devChannels.local, async (event, intent: Intent) => {
    assertTrusted(event);
    return mockBridge.local(intent);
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
    app.quit();
  });
});
