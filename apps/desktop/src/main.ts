import { readFile, realpath, stat } from "node:fs/promises";
import { userInfo } from "node:os";
import { join } from "node:path";
import { connectLoopback, FileLocalStorage, LocalClient } from "@koto/client-core";
import { app, BrowserWindow, dialog, ipcMain, Menu, protocol, session } from "electron";
import {
  localChannel,
  localIntent,
  page,
  readStatus,
  StatusDenied,
  sandboxFlag,
  statusChannel,
  updatesChannel,
} from "./access.ts";
import { allowsAsset, serveAsset } from "./assets.ts";
import { readDiscovery } from "./discovery.ts";
import { LocalDesktop } from "./local.ts";
import { enableEmbedded, readNativeStatus, runRegistrationProbe } from "./native.ts";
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

function installMenu() {
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: "Koto",
        submenu: [{ label: "退出 Koto", role: "quit" }],
      },
    ]),
  );
}

function loadWorkspace(window: BrowserWindow) {
  const content = window.webContents;
  let recovering = false;
  let readyAt = Number.POSITIVE_INFINITY;
  let generation = 0;

  function load() {
    const current = ++generation;
    readyAt = Number.POSITIVE_INFINITY;
    void window.loadURL(page).then(
      () => {
        if (current === generation) readyAt = performance.now();
      },
      () => {
        // A crash may also reject the interrupted navigation.
        if (current !== generation || window.isDestroyed() || content.isCrashed()) return;
        if (sandboxCheck) return app.exit(1);
        dialog.showErrorBox("无法打开工作台", "请重新打开 Koto。若问题持续，请查看系统诊断报告。");
        window.destroy();
      },
    );
  }

  content.on("render-process-gone", (_event, details) => {
    if (main !== window || window.isDestroyed() || details.reason === "clean-exit") return;
    if (sandboxCheck) return app.exit(1);
    // Only a stable page earns another automatic recovery. Never replay the
    // last IPC call: the replacement page reads the existing Main workspace.
    if (recovering && performance.now() - readyAt < 30_000) {
      const choice = dialog.showMessageBoxSync(window, {
        type: "warning",
        message: "工作台连续意外关闭，已暂停自动恢复",
        detail: "请查看系统诊断报告。重新打开工作台不会重复发送消息。",
        buttons: ["关闭窗口", "重新打开"],
        defaultId: 0,
        cancelId: 0,
      });
      if (choice !== 1) return window.destroy();
    }
    recovering = true;
    installMenu();
    load();
  });
  load();
}

function present() {
  if (!app.isReady()) return;
  if (main) {
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
    return;
  }
  const window = new BrowserWindow({
    width: 1080,
    height: 720,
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
  loadWorkspace(window);
}

function localWorkspace() {
  const client = new LocalClient({
    storage: new FileLocalStorage(join(app.getPath("userData"), "local")),
  });
  return new LocalDesktop(
    client,
    {
      connect: async () => connectLoopback(await readDiscovery(userInfo().homedir)),
      enable: () =>
        enableEmbedded(
          app.isPackaged,
          () =>
            !!main &&
            dialog.showMessageBoxSync(main, {
              type: "question",
              buttons: ["取消", "启用"],
              defaultId: 0,
              cancelId: 0,
              message: "启用本机后台服务？",
              detail: "服务将在登录时自动启动，退出 Koto 后仍会运行。",
            }) === 1,
        ),
      pick: async () => {
        const owner = main;
        if (!owner) return;
        const renderer = owner.webContents.getOSProcessId();
        const isCurrent = () =>
          main === owner &&
          !owner.webContents.isCrashed() &&
          owner.webContents.getOSProcessId() === renderer;
        const { canceled, filePaths } = await dialog.showOpenDialog(owner, {
          title: "选择项目文件夹",
          properties: ["openDirectory"],
        });
        if (canceled || !filePaths[0] || !isCurrent()) return;
        const path = await realpath(filePaths[0]);
        if (!(await stat(path)).isDirectory() || !isCurrent()) return;
        return path;
      },
    },
    (view) => {
      const content = main?.webContents;
      if (content && !content.isDestroyed() && !content.isCrashed() && content.getURL() === page)
        content.send(updatesChannel, view);
    },
  );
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
  let workspace: LocalDesktop | undefined;
  ipcMain.handle(localChannel, async (event, ...args: unknown[]) => {
    const intent = localIntent(main?.webContents, event, args);
    if (sandboxCheck && intent.kind !== "read") throw new StatusDenied("拒绝访问");
    try {
      workspace ??= localWorkspace();
      return await workspace.run(intent);
    } catch {
      throw Error("无法读取本机会话");
    }
  });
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
  installMenu();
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
