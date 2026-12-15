import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session } from "electron";
import { page, readStatus, StatusDenied, sandboxFlag, statusChannel } from "./access.ts";
import { allowsAsset, serveAsset } from "./assets.ts";
import { readNativeStatus, runRegistrationProbe } from "./native.ts";
import { checkSandbox } from "./sandbox-check.ts";

const sandboxCheck = process.argv.includes(sandboxFlag);
let rejectedByMain = false;

// The old Swift app and Electron must never share profile directories.
app.setPath("userData", join(app.getPath("appData"), "Koto Desktop"));
app.enableSandbox();
protocol.registerSchemesAsPrivileged([
  { scheme: "koto-app", privileges: { standard: true, secure: true } },
]);

let main: BrowserWindow | undefined;

function present() {
  if (!app.isReady()) return;
  if (main) {
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
    return;
  }
  const window = new BrowserWindow({
    width: 820,
    height: 580,
    minWidth: 440,
    minHeight: 400,
    show: false,
    webPreferences: {
      sandbox: true,
      additionalArguments: sandboxCheck ? [sandboxFlag] : [],
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true,
      devTools: false,
      webviewTag: false,
      preload: join(__dirname, "preload.cjs"),
    },
  });
  main = window;
  window.once("closed", () => {
    main = undefined;
  });
  window.once("ready-to-show", () => window.show());
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-frame-navigate", (event) => event.preventDefault());
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  if (sandboxCheck) {
    window.webContents.once("did-finish-load", () => {
      void checkSandbox(window.webContents, () => rejectedByMain);
    });
  }
  void window.loadURL(page);
}

function start() {
  const desktop = session.defaultSession;
  desktop.setPermissionRequestHandler((_content, _permission, respond) => respond(false));
  desktop.setPermissionCheckHandler(() => false);
  desktop.on("will-download", (event) => event.preventDefault());
  desktop.webRequest.onBeforeRequest(({ url, method }, reply) =>
    reply({ cancel: !allowsAsset(url, method) }),
  );
  desktop.protocol.handle("koto-app", (request) =>
    serveAsset(request, (file) => readFile(join(__dirname, "renderer", file))),
  );
  ipcMain.handle(statusChannel, async (event, ...args: unknown[]) => {
    try {
      return await readStatus(main?.webContents, event, args, readNativeStatus);
    } catch (error) {
      if (sandboxCheck && args.length === 1 && error instanceof StatusDenied) {
        rejectedByMain = true;
      }
      throw error;
    }
  });
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "Koto",
        submenu: [{ label: "退出 Koto", role: "quit" }],
      },
    ]),
  );
  app.on("activate", present);
  app.on("before-quit", (event) => {
    if (!main) return;
    const choice = dialog.showMessageBoxSync(main, {
      message: "退出 Koto？",
      buttons: ["取消", "退出"],
      defaultId: 0,
      cancelId: 0,
    });
    if (choice !== 1) event.preventDefault();
  });
  if (sandboxCheck) {
    setTimeout(() => app.exit(1), 20_000);
  } else {
    runRegistrationProbe();
  }
  present();
}

if (sandboxCheck && process.argv.filter((arg) => arg.startsWith("--koto-test-")).length !== 1) {
  app.exit(1);
} else if (app.requestSingleInstanceLock()) {
  app.on("second-instance", present);
  void app.whenReady().then(start);
} else {
  if (sandboxCheck) app.exit(1);
  else app.quit();
}
