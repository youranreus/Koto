import { mkdtempSync, rmSync } from "node:fs";
import { readFile, realpath, stat } from "node:fs/promises";
import { hostname, networkInterfaces, tmpdir, userInfo } from "node:os";
import { join } from "node:path";
import { connectHub, connectLoopback, enrollHub, preflightLocalStop } from "@koto/client-core";
import { fetchPreviewResource } from "@koto/transport/html-network";
import { htmlBodyLimit } from "@koto/transport/html-preview";
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  powerMonitor,
  protocol,
  safeStorage,
  screen,
  session,
  shell,
} from "electron";
import {
  childChannel,
  completionChannel,
  dropChannel,
  localChannel,
  localIntent,
  page,
  parseChildQuery,
  parseCompletion,
  parseSide,
  parseUsage,
  projectChannel,
  readStatus,
  StatusDenied,
  sandboxFlag,
  sideChannel,
  statusChannel,
  trusted,
  updatesChannel,
  usageChannel,
  type View,
} from "./access.ts";
import { allowsAsset, serveAsset } from "./assets.ts";
import { pastedAttachment, validDroppedPaths } from "./attachment-input.ts";
import { copyChannel } from "./clipboard.ts";
import { writeCopy } from "./clipboard-main.ts";
import { devChannel, type ServiceAction } from "./dev-access.ts";
import { ServiceBrowser } from "./dev-browser.ts";
import { diffChannel, parseDiffRequest } from "./diff-access.ts";
import { localMachineEnrolled } from "./discovery.ts";
import { fileChannel, parseFileRequest } from "./file-access.ts";
import { type HtmlAction, htmlChannel } from "./html-access.ts";
import { HtmlStore } from "./html-store.ts";
import { checkService, discover } from "./managed.ts";
import { importLegacyPairing, migrateLegacyFlag } from "./migrate-legacy.ts";
import { desktopChild, installQuitMonitor, readNativeStatus, showQuit } from "./native.ts";
import { previewUrl } from "./preview-store.ts";
import { DesktopProfile } from "./profile.ts";
import {
  allowQuit,
  quitGesture,
  quitImpact,
  stopDesktopChild,
  uncertain,
  verifyQuit,
} from "./quit.ts";
import { checkSandbox } from "./sandbox-check.ts";
import { saveAttachment } from "./save-attachment.ts";
import { migrateLoginService, serviceAction, serviceHost } from "./service-settings.ts";
import { parseSettings, settingsChannel } from "./settings-access.ts";
import { systemChannel, systemEvent, systemIntent } from "./system-access.ts";
import { macTools } from "./system-macos.ts";
import { desktopMenu } from "./system-menu.ts";
import { SystemRouter } from "./system-routing.ts";
import type { SystemEvent } from "./system-types.ts";
import { windowState } from "./system-window.ts";
import {
  parseTerminal,
  terminalChannel,
  terminalConsumed,
  terminalData,
} from "./terminal-access.ts";
import { TerminalOutput } from "./terminal-output.ts";
import { updateChannel, website } from "./update-feed.ts";
import { finishUpdate, manualUpdate, pendingServiceRestart } from "./update-main.ts";
import { createUpdates } from "./update-manager.ts";
import { enterWorkspace } from "./update-supervisor.ts";
import { DesktopWorkspace } from "./workspace.ts";

const sandboxCheck = process.argv.includes(sandboxFlag);
const migrateLegacy = !sandboxCheck && process.argv.includes(migrateLegacyFlag);
let rejectedByMain = false;

// The old Swift app and Electron must never share profile directories.
const sandboxRoot = sandboxCheck ? mkdtempSync(join(tmpdir(), "koto-sandbox-")) : undefined;
if (sandboxRoot) process.once("exit", () => rmSync(sandboxRoot, { recursive: true, force: true }));
app.setName("Koto");
app.setAboutPanelOptions({ applicationName: "Koto" });
app.setPath("userData", sandboxRoot ?? join(app.getPath("appData"), "Koto Desktop"));
app.enableSandbox();
const appIcon = nativeImage.createFromPath(join(__dirname, "app-icon.png"));
const htmlStore = new HtmlStore();
protocol.registerSchemesAsPrivileged([
  {
    scheme: "koto-html",
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true },
  },
  { scheme: "koto-app", privileges: { standard: true, secure: true } },
  {
    scheme: "koto-preview",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  },
]);

const serviceBrowser = new ServiceBrowser();
let main: BrowserWindow | undefined;
const terminalOutput = new TerminalOutput();

const directory = join(app.getPath("userData"), "system");
let workspace: DesktopWorkspace | undefined;
function activeWorkspace() {
  workspace ??= localWorkspace();
  return workspace;
}
function sendSystem(event: SystemEvent) {
  const content = main?.webContents;
  if (content && !content.isDestroyed() && !content.isCrashed() && content.getURL() === page)
    content.send(systemEvent, event);
}
const routes = new SystemRouter(present, sendSystem, async (link) => {
  if (sandboxCheck) return;
  const view = await activeWorkspace().pair(link);
  publish(view);
});
const menu = desktopMenu(directory, routes, present);
const placement = windowState(directory);
const tools = macTools(
  directory,
  () => main,
  () => workspace?.currentView(),
  async (intent) => {
    if (!workspace || !main?.isFocused() || panels) throw new StatusDenied();
    await workspace.authorizeFile(intent);
    if (!main?.isFocused() || panels) throw new StatusDenied();
  },
);
function publish(view: View) {
  const content = main?.webContents;
  if (content && !content.isDestroyed() && !content.isCrashed() && content.getURL() === page)
    content.send(updatesChannel, view);
  if (view.sideLease) return;
  menu.service(view.machines?.some((m) => m.local && m.connected) ?? false);
}

let updating: AbortController | undefined;
let restarting = false;
let quitting = false;
let checkedRestart = false;
let panels = 0;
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
    routes.reset();
    menu.install();
    load();
  });
  load();
}

function present() {
  if (!app.isReady()) return;
  if (main) {
    if (sandboxCheck) return;
    if (main.isMinimized()) main.restore();
    main.show();
    main.focus();
    return;
  }
  const window = new BrowserWindow({
    ...placement.restore([
      screen.getPrimaryDisplay().workArea,
      ...screen.getAllDisplays().map((d) => d.workArea),
    ]),
    title: "Koto",
    ...(!appIcon.isEmpty() ? { icon: appIcon } : {}),
    titleBarStyle: "hidden",
    ...(process.platform === "darwin" ? { trafficLightPosition: { x: 16, y: 23 } } : {}),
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
  const windowIpc = window.webContents.ipc;
  function receiveTerminalReceipt(event: Electron.IpcMainEvent, token: unknown) {
    if (trusted(main?.webContents, event)) terminalOutput.consumed(token);
  }
  windowIpc.on(terminalConsumed, receiveTerminalReceipt);
  window.webContents.on("render-process-gone", () => terminalOutput.reset());
  placement.track(window);
  window.webContents.on("before-input-event", (_event, input) => {
    window.webContents.setIgnoreMenuShortcuts(input.isComposing || panels > 0);
  });
  window.once("closed", () => {
    windowIpc.off(terminalConsumed, receiveTerminalReceipt);
    terminalOutput.reset();
    serviceBrowser.clear();
    workspace?.dropSide();
    main = undefined;
    routes.reset();
    menu.sync();
  });
  window.once("ready-to-show", () => {
    if (!sandboxCheck) window.show();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-frame-navigate", (event) => {
    if (
      event.isMainFrame ||
      event.initiator !== window.webContents.mainFrame ||
      !htmlStore.isPage(event.url)
    )
      event.preventDefault();
  });
  window.webContents.on("did-start-navigation", (event) => {
    if (event.isMainFrame && !event.isSameDocument) {
      serviceBrowser.clear();
      htmlStore.clear();
      terminalOutput.reset();
    }
  });
  window.webContents.on("destroyed", () => htmlStore.clear());
  window.webContents.on("will-attach-webview", (event) => event.preventDefault());
  if (sandboxCheck) {
    window.webContents.once("did-finish-load", () => {
      void checkSandbox(window.webContents, () => rejectedByMain);
    });
  }
  loadWorkspace(window);
}

function localWorkspace() {
  const root = app.getPath("userData");
  const profile = new DesktopProfile(join(root, "connections"), safeStorage);
  const workspace = new DesktopWorkspace(
    root,
    profile,
    {
      localEnrolled: () => localMachineEnrolled(userInfo().homedir),
      terminalWeb: (url, current) => tools.terminalWeb(url, current),
      terminalData(frame) {
        const content = main?.webContents;
        if (content && !content.isDestroyed() && !content.isCrashed() && content.getURL() === page)
          return terminalOutput.send((token) => content.send(terminalData, frame, token));
      },
      async connect(mode, action, offer, isCurrent) {
        const owner = main;
        if (quitting || restarting || !owner || owner.isDestroyed()) throw Error();
        const current = () => !quitting && !restarting && isCurrent();
        const migrated =
          mode === "embedded" &&
          action !== "takeover" &&
          (await migrateLoginService(serviceHost(owner, current)));
        const discovery = await checkService(
          mode,
          migrated ? "connect" : action,
          owner,
          offer,
          current,
          migrated || (profile.current.mode === "embedded" && !profile.current.servicePaused),
        );
        if (!isCurrent()) throw new StatusDenied();
        return connectLoopback(discovery);
      },
      open: (auth) => connectHub(auth),
      enroll: (link) => enrollHub(link, hostname()),
      async copyLink(link) {
        if (!main?.isFocused() || panels) throw new StatusDenied();
        await clipboard.writeText(link);
      },
      clipboard: () => clipboard.readText(),
      saveAttachment: async (name, data, current) => {
        const owner = main;
        if (!owner?.isFocused() || panels || !current()) throw new StatusDenied();
        panels++;
        panelState();
        try {
          return await saveAttachment(owner, name, data, () => main === owner && current());
        } finally {
          panels--;
          panelState();
        }
      },
      confirm: (origin) =>
        !!main &&
        dialog.showMessageBoxSync(main, {
          type: "question",
          buttons: ["取消", "配对"],
          cancelId: 0,
          defaultId: 0,
          message: "与此 Hub 配对？",
          detail: `确认这是你的 Hub 后再继续。\n${origin}`,
        }) === 1,
      attachment: async (kind, current) => {
        const owner = main;
        if (!owner || owner.isDestroyed() || !owner.isFocused()) return;
        const processId = owner.webContents.getOSProcessId();
        const active = () =>
          current() &&
          main === owner &&
          !owner.isDestroyed() &&
          !owner.webContents.isCrashed() &&
          owner.webContents.getOSProcessId() === processId;
        if (kind === "attachFile") {
          const { canceled, filePaths } = await choose(owner, {
            title: "选择附件",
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
        const owner = main;
        if (!owner) return;
        const renderer = owner.webContents.getOSProcessId();
        const isCurrent = () =>
          main === owner &&
          !owner.webContents.isCrashed() &&
          owner.webContents.getOSProcessId() === renderer;
        const { canceled, filePaths } = await choose(owner, {
          title: "选择项目文件夹",
          properties: ["openDirectory"],
        });
        if (canceled || !filePaths[0] || !isCurrent()) return;
        const path = await realpath(filePaths[0]);
        if (!(await stat(path)).isDirectory() || !isCurrent()) return;
        return path;
      },
    },
    publish,
  );
  if (!sandboxCheck) workspace.start(pendingServiceRestart(directory));
  // Compare interfaces in memory only. Never persist network addresses in diagnostics.
  function interfaces() {
    try {
      return JSON.stringify(
        Object.entries(networkInterfaces())
          .flatMap(
            ([name, items]) =>
              items?.filter((item) => !item.internal).map((item) => [name, item.address]) ?? [],
          )
          .sort(),
      );
    } catch {
      return undefined;
    }
  }
  let lastNetwork = interfaces();
  const networkTimer = setInterval(() => {
    const next = interfaces();
    if (next && next !== lastNetwork) {
      lastNetwork = next;
      workspace.connectionEvent("network");
    }
  }, 2000);
  networkTimer.unref();
  app.once("will-quit", () => clearInterval(networkTimer));
  powerMonitor.on("suspend", () => workspace.connectionEvent("suspended"));
  powerMonitor.on("resume", () => workspace.connectionEvent("network"));
  app.once("will-quit", () => workspace.close());
  return workspace;
}

function start() {
  const desktop = session.defaultSession;
  desktop.setPermissionRequestHandler((content, permission, respond, details) =>
    respond(
      permission === "fullscreen" &&
        content === main?.webContents &&
        details.isMainFrame &&
        details.requestingUrl === page,
    ),
  );
  desktop.setPermissionCheckHandler(
    (content, permission, origin, details) =>
      permission === "fullscreen" &&
      content === main?.webContents &&
      !details.embeddingOrigin &&
      origin === "koto-app://desktop",
  );
  desktop.on("will-download", (event) => event.preventDefault());
  desktop.webRequest.onBeforeRequest(
    ({ url, method, webContentsId, frame, resourceType }, reply) => {
      const owned = !!main && main.webContents.id === webContentsId;
      if (resourceType === "subFrame")
        return reply({ cancel: !owned || method !== "GET" || !htmlStore.isPage(url) });
      if (frame && frame !== main?.webContents.mainFrame && frame.url.startsWith("koto-html:"))
        return reply({ cancel: !owned || !htmlStore.allows(frame.url, url, resourceType) });
      reply({
        cancel: !allowsAsset(url, method) && !(method === "GET" && previewUrl(url) && owned),
      });
    },
  );
  desktop.protocol.handle("koto-html", (request) => htmlStore.serve(request));
  for (const scheme of ["https", "http"]) {
    desktop.protocol.handle(scheme, (request) =>
      fetchPreviewResource(request).catch(() => Response.error()),
    );
  }
  ipcMain.handle(devChannel, async (event, action: ServiceAction) => {
    const owner = main;
    if (
      sandboxCheck ||
      !owner ||
      !trusted(owner.webContents, event) ||
      (["open", "external"].includes(action.kind) && (!owner.isFocused() || panels))
    )
      throw new StatusDenied("拒绝访问");
    try {
      return await serviceBrowser.act(owner, activeWorkspace(), action);
    } catch {
      throw new StatusDenied("无法连接开发服务，请检查连接后重试。");
    }
  });
  ipcMain.handle(htmlChannel, async (event, action: HtmlAction) => {
    const owner = main;
    if (sandboxCheck || !owner || !trusted(owner.webContents, event))
      throw new StatusDenied("拒绝访问");
    if (action.kind === "open" && (action.theme === "dark" || action.theme === "light"))
      return htmlStore.open(action.payload, action.theme);
    if (action.kind === "close") {
      htmlStore.close(action.url);
      return "";
    }
    if (
      action.kind === "save" &&
      owner.isFocused() &&
      !panels &&
      typeof action.html === "string" &&
      Buffer.byteLength(action.html) <= htmlBodyLimit
    ) {
      panels++;
      panelState();
      try {
        const name = action.title.replace(/\.html?$/i, "") + ".html";
        await saveAttachment(
          owner,
          name,
          Buffer.from(action.html),
          () => main === owner && trusted(owner.webContents, event),
        );
        return "";
      } finally {
        panels--;
        panelState();
      }
    }
    throw new StatusDenied("无法保存 HTML。");
  });
  desktop.protocol.handle("koto-app", (request) =>
    serveAsset(request, (file) => readFile(join(__dirname, "renderer", file))),
  );
  const updates = createUpdates(
    directory,
    app.getVersion(),
    (state) => {
      const content = main?.webContents;
      if (
        !sandboxCheck &&
        content &&
        !content.isDestroyed() &&
        !content.isCrashed() &&
        content.getURL() === page
      )
        content.send(updateChannel, state);
    },
    app.isPackaged &&
      !sandboxCheck &&
      process.execPath === "/Applications/KotoMac.app/Contents/MacOS/KotoMac",
  );
  ipcMain.handle(updateChannel, (event) => {
    if (sandboxCheck || !trusted(main?.webContents, event)) throw new StatusDenied("拒绝访问");
    return updates.state;
  });
  ipcMain.handle(copyChannel, async (event, ...args: unknown[]) => {
    if (sandboxCheck || !trusted(main?.webContents, event) || !main?.isFocused() || panels)
      throw new StatusDenied("拒绝访问");
    await writeCopy(args);
  });
  ipcMain.handle(systemChannel, async (event, ...args: unknown[]) => {
    const intent = systemIntent(main?.webContents, event, args);
    if (intent.kind === "menu") {
      routes.sync(intent);
      menu.sync();
      return {};
    }
    if (intent.kind === "metrics") {
      if (sandboxCheck) throw new StatusDenied("拒绝访问");
      return tools.run(intent);
    }
    if (sandboxCheck || !main?.isFocused() || panels) throw new StatusDenied("拒绝访问");
    return tools.run(intent);
  });
  desktop.protocol.handle(
    "koto-preview",
    (request) => workspace?.previews.serve(request) ?? new Response(null, { status: 403 }),
  );
  ipcMain.handle(terminalChannel, async (event, ...args: unknown[]) => {
    if (sandboxCheck || !trusted(main?.webContents, event)) throw new StatusDenied("拒绝访问");
    const input = parseTerminal(args);
    const allowed = () =>
      trusted(main?.webContents, event) &&
      (input.kind === "restore" ||
        input.kind === "resize" ||
        input.kind === "scripts" ||
        !!(main?.isFocused() && !panels));
    try {
      return await activeWorkspace().terminal(input, allowed);
    } catch {
      throw new StatusDenied("终端操作失败，请检查设备连接和终端权限。");
    }
  });
  ipcMain.handle(diffChannel, async (event, ...args: unknown[]) => {
    if (sandboxCheck || !trusted(main?.webContents, event)) throw new StatusDenied("拒绝访问");
    const input = parseDiffRequest(args);
    if ((input.kind === "file" || input.kind === "commit") && (!main?.isFocused() || panels))
      throw new StatusDenied("拒绝访问");
    try {
      return await activeWorkspace().diff(input);
    } catch {
      throw new StatusDenied("请刷新变更并核对当前会话");
    }
  });
  ipcMain.handle(projectChannel, async (event, ...args: unknown[]) => {
    if (
      sandboxCheck ||
      !trusted(main?.webContents, event) ||
      args.length !== 1 ||
      ((args[0] as { kind?: string })?.kind !== "read" && (!main?.isFocused() || panels))
    )
      throw new StatusDenied("拒绝访问");
    try {
      return await activeWorkspace().projects(args[0]);
    } catch {
      throw new StatusDenied("操作失败，请刷新后重试");
    }
  });
  ipcMain.handle(fileChannel, async (event, ...args: unknown[]) => {
    if (sandboxCheck || !trusted(main?.webContents, event)) throw new StatusDenied("拒绝访问");
    return activeWorkspace().files(parseFileRequest(args));
  });
  ipcMain.handle(usageChannel, async (event, ...args: unknown[]) => {
    if (sandboxCheck || !trusted(main?.webContents, event)) throw new StatusDenied("拒绝访问");
    try {
      return await activeWorkspace().subscriptionUsage(parseUsage(args));
    } catch {
      return { status: "failed", windows: [] };
    }
  });
  ipcMain.handle(completionChannel, async (event, ...args: unknown[]) => {
    if (sandboxCheck || !trusted(main?.webContents, event)) throw new StatusDenied("拒绝访问");
    try {
      return await activeWorkspace().complete(parseCompletion(args));
    } catch {
      return [];
    }
  });
  ipcMain.handle(settingsChannel, async (event, ...args: unknown[]) => {
    const owner = main;
    if (sandboxCheck || !owner || panels || !trusted(owner.webContents, event))
      throw new StatusDenied("拒绝访问");
    const pid = owner.webContents.getOSProcessId();
    const current = () =>
      main === owner &&
      !owner.isDestroyed() &&
      !owner.webContents.isCrashed() &&
      owner.webContents.getOSProcessId() === pid &&
      trusted(owner.webContents, event);
    try {
      const input = parseSettings(args);
      // Closing the download dialog only revokes permission, including on Escape.
      if (input.kind === "update" && input.action === "background") {
        updates.background();
        return { update: { ok: true, message: "" } };
      }
      const allowUnfocused = input.kind === "harnessAuth" && input.action === "poll";
      if (!allowUnfocused && !owner.isFocused()) throw new StatusDenied("拒绝访问");
      if (updating && input.kind === "service" && input.action !== "inspect") throw Error();
      const runUpdate: NonNullable<Parameters<DesktopWorkspace["settings"]>[3]> = async (
        action,
        valid,
        embedded,
      ) => {
        if (updating || quitting || !valid() || input.kind !== "update") throw Error();
        const version = input.version ?? "";
        const done = { ok: true, message: "" };
        const state = updates.state;
        switch (action) {
          case "check": {
            const ok = await updates.check();
            if (!ok) return { ok: false, message: "无法检查更新，请稍后重试。" };
            return {
              ok: true,
              message: state.latest ? "发现 Koto " + state.latest.version : "已是最新版本。",
            };
          }
          case "history":
            await shell.openExternal(website + "/changelog/");
            return done;
          case "enable":
          case "disable":
            updates.automatic(action === "enable");
            return done;
          case "skip":
            updates.skip(version);
            return done;
          case "download":
          case "resume": {
            if (!(await updates.download(version, action === "resume"))) return done;
            // Acquire the workspace stop guard only after verification, never during transfer.
            if (!valid() || panels) throw Error();
            const result = await activeWorkspace().settings(
              { ...input, action: "install" },
              current,
              undefined,
              runUpdate,
            );
            if (!("update" in result)) throw Error();
            return result.update;
          }
          case "background":
            return done;
          case "cancel":
            updates.cancel();
            return done;
        }
        if (state.stage !== "idle") throw Error();
        const ready = state.ready;
        if (action === "install" && ready?.version !== version) throw Error();
        updates.installing(true);
        const controller = new AbortController();
        updating = controller;
        try {
          const updateResult = await manualUpdate(
            action,
            owner,
            () => valid() && !controller.signal.aborted,
            embedded,
            controller.signal,
            async () => {
              const { canceled, filePaths } = await choose(owner, {
                title: "选择 Koto 更新包",
                properties: ["openFile", "noResolveAliases"],
                filters: [{ name: "Koto", extensions: ["app"] }],
              });
              return !canceled && filePaths.length === 1 ? filePaths[0] : undefined;
            },
            ready && action === "install"
              ? {
                  feed: ready,
                  path: updates.image(ready),
                  inspect: updates.inspect,
                  timing: updates.timing,
                  discard: updates.discardReady,
                }
              : undefined,
          );
          if (updateResult.installed) {
            restarting = true;
            app.quit();
          }
          return updateResult;
        } finally {
          updating = undefined;
          updates.installing(false);
        }
      };
      const result = await activeWorkspace().settings(
        input,
        current,
        (action, active, prepareReset) => serviceAction(action, owner, active, prepareReset),
        runUpdate,
        async (field) => {
          const directory = field === "homeDir";
          const { canceled, filePaths } = await choose(owner, {
            title: directory ? "选择配置目录" : "选择可执行文件",
            properties: [directory ? "openDirectory" : "openFile", "showHiddenFiles"],
          });
          return canceled ? null : (filePaths[0] ?? null);
        },
      );
      if (
        input.kind === "harnessAuth" &&
        input.action === "start" &&
        "authStart" in result &&
        result.authStart.authorizationUrl &&
        current()
      ) {
        const opened = await tools.run({
          kind: "web",
          targetKey: input.targetKey,
          url: result.authStart.authorizationUrl,
        });
        return {
          authStart: {
            ...result.authStart,
            browserOpened: !opened.message,
            ...(opened.message ? { browserWarning: opened.message } : {}),
          },
        };
      }
      return result;
    } catch {
      // Never expose a Hub validation message, service details or a submitted key.
      throw Error("无法完成设置，请检查连接后重试。");
    }
  });
  ipcMain.handle(sideChannel, async (event, ...args: unknown[]) => {
    if (sandboxCheck || !trusted(main?.webContents, event)) throw new StatusDenied();
    return activeWorkspace().side(parseSide(args));
  });
  ipcMain.handle(childChannel, async (event, ...args: unknown[]) => {
    if (sandboxCheck || !trusted(main?.webContents, event)) throw new StatusDenied();
    return activeWorkspace().subagents(parseChildQuery(args));
  });
  ipcMain.handle(localChannel, async (event, ...args: unknown[]) => {
    const intent = localIntent(main?.webContents, event, args);
    if (sandboxCheck && intent.kind !== "read") throw new StatusDenied("拒绝访问");
    try {
      const active = activeWorkspace();
      const result = await active.run(intent);
      if (
        !sandboxCheck &&
        !checkedRestart &&
        !updating &&
        !restarting &&
        intent.kind === "read" &&
        main
      ) {
        checkedRestart = true;
        const owner = main;
        const current = () =>
          main === owner &&
          !owner.isDestroyed() &&
          !owner.webContents.isCrashed() &&
          trusted(owner.webContents, event);
        void finishUpdate(
          directory,
          owner,
          current,
          () => active.canRestoreService(),
          () => active.reconnectAfterUpdate(),
        ).then((notice) => {
          if (notice && current() && !updates.confirmRestart())
            publish({ ...active.currentView(), notice });
        });
      }
      if (result.sideLease) return result;
      menu.service(result.machines?.some((m) => m.local && m.connected) ?? false);
      return result;
    } catch {
      throw Error("无法读取工作台");
    }
  });
  // Isolated preload supplies the OS path of a real File from a trusted drop.
  // The public local channel never accepts a path.
  ipcMain.handle(dropChannel, async (event, ...args: unknown[]) => {
    const [payload, paths] = args;
    const intent = localIntent(main?.webContents, event, [payload]);
    if (
      sandboxCheck ||
      args.length !== 2 ||
      (intent.kind !== "attachFile" &&
        !(intent.kind === "assistant" && intent.action.kind === "attachFile")) ||
      !validDroppedPaths(paths) ||
      panels > 0 ||
      !main ||
      main.isDestroyed() ||
      !main.isVisible()
    )
      throw new StatusDenied("拒绝访问");
    try {
      return await activeWorkspace().run(intent, paths);
    } catch {
      throw Error("无法添加附件");
    }
  });
  ipcMain.handle(statusChannel, async (event, ...args: unknown[]) => {
    try {
      return await readStatus(main?.webContents, event, args, () => readNativeStatus());
    } catch (error) {
      if (sandboxCheck && args.length === 1 && error instanceof StatusDenied) {
        rejectedByMain = true;
      }
      throw error;
    }
  });
  if (!sandboxCheck && !appIcon.isEmpty()) {
    app.dock?.setIcon(appIcon);
  }
  menu.init();
  app.on("activate", present);
  // Keep the Mac application and its connections available after closing the last window.
  app.on("window-all-closed", () => {});
  let verifiedChild: ReturnType<typeof desktopChild>;
  let confirmed: ReturnType<typeof desktopChild>;
  async function withChild<T>(
    read: (connection: Awaited<ReturnType<typeof connectLoopback>>) => Promise<T>,
  ) {
    const child = desktopChild();
    const target = await discover(userInfo().homedir);
    if (!child || target?.managedBy !== "app" || target.pid !== child.pid) throw Error();
    const probe = await connectLoopback(target);
    try {
      if (
        child !== desktopChild() ||
        probe.machineId !== target.machineId ||
        probe.epochId !== target.epochId
      )
        throw Error();
      return await read(probe);
    } finally {
      probe.close();
    }
  }
  const key = quitGesture(
    showQuit,
    () => {
      if (quitting) return;
      confirmed = updating ? undefined : verifiedChild;
      app.quit();
    },
    async () =>
      desktopChild()
        ? withChild(async (connection) => quitImpact(await preflightLocalStop(connection))).catch(
            () => "unknown" as const,
          )
        : null,
    async (warned, signal) => {
      verifiedChild = desktopChild();
      if (updating || !verifiedChild) return null;
      return withChild((connection) => verifyQuit(connection, warned, signal)).catch(
        () => "unknown" as const,
      );
    },
  );
  if (!sandboxCheck) installQuitMonitor(key);
  app.on("before-quit", (event) => {
    key("cancel");
    if (restarting) return;
    if (updating) {
      event.preventDefault();
      if (
        !updating.signal.aborted &&
        dialog.showMessageBoxSync({
          message: "要取消更新吗？",
          detail: "取消后请等待 Koto 完成检查，再退出应用。",
          buttons: ["继续更新", "取消更新"],
          defaultId: 0,
          cancelId: 0,
        }) === 1
      )
        updating.abort();
      return;
    }
    const child = desktopChild();
    if (!child) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    const ask = (detail: string) =>
      child !== desktopChild() ||
      dialog.showMessageBoxSync({
        message: "退出 Koto？",
        detail,
        buttons: ["取消", "退出"],
        defaultId: 0,
        cancelId: 0,
      }) === 1;
    void (async () => {
      if (
        confirmed !== child &&
        !(await withChild((connection) => allowQuit(connection, ask)).catch(() => ask(uncertain)))
      ) {
        quitting = false;
        return;
      }
      if (child === desktopChild()) await stopDesktopChild(child);
      app.quit();
    })();
  });
  if (sandboxCheck) {
    // Older updaters can still request the release probe during the first upgrade.
    app.dock?.hide();
    setTimeout(() => app.exit(1), 20_000);
  }
  present();
}

async function runLegacyMigration() {
  app.dock?.hide();
  if (process.stdin.isTTY) {
    process.stderr.write("请通过迁移脚本从 stdin 传入老版配对数据，不要手动交互运行。\n");
    app.exit(1);
    return;
  }
  const chunks: Buffer[] = [];
  let total = 0;
  const maxBytes = 64 * 1024;
  try {
    for await (const chunk of process.stdin) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        process.stderr.write("迁移输入超过安全上限（64 KiB），已中止。\n");
        app.exit(1);
        return;
      }
      chunks.push(buf);
    }
    const raw = Buffer.concat(chunks).toString("utf8").trim();
    if (!raw) {
      process.stderr.write("未收到老版配对凭证。\n");
      app.exit(1);
      return;
    }
    const force = process.argv.includes("--force");
    const result = importLegacyPairing(
      join(app.getPath("userData"), "connections"),
      safeStorage,
      raw,
      { force },
    );
    process.stdout.write(`${JSON.stringify(result)}\n`);
    app.exit(0);
  } catch (error) {
    const code = error instanceof Error ? error.message.split(":")[0] : "migration_failed";
    process.stderr.write(`迁移失败（${code}）。\n`);
    app.exit(1);
  }
}

if (sandboxCheck && process.argv.filter((arg) => arg.startsWith("--koto-test-")).length !== 1) {
  app.exit(1);
} else if (migrateLegacy) {
  if (!app.requestSingleInstanceLock()) {
    process.stderr.write("请先退出正在运行的 Koto 桌面端后再执行迁移。\n");
    app.exit(2);
  } else {
    void app.whenReady().then(runLegacyMigration);
  }
} else if (app.requestSingleInstanceLock()) {
  if (!sandboxCheck && app.isPackaged) enterWorkspace(directory);
  app.on("open-url", (event, url) => {
    event.preventDefault();
    if (!sandboxCheck) routes.open(url);
  });
  app.on("second-instance", (_event, argv) => {
    const link = argv.find((arg) => /^koto:/i.test(arg));
    if (link && !sandboxCheck) routes.open(link);
    else present();
  });
  void app.whenReady().then(start);
} else {
  if (sandboxCheck) app.exit(1);
  else app.quit();
}
