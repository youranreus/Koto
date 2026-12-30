import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { localChannel, page } from "./access.ts";
import { systemChannel, systemEvent } from "./system-access.ts";
import { terminalConsumed } from "./terminal-access.ts";
import { TerminalOutput } from "./terminal-output.ts";
import { DesktopWorkspace } from "./workspace.ts";

test("cold launch, menu actions, IME priority, window close, warm activation, idle menu and Dock quit", async ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "koto-system-"));
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.doUnmock("electron");
    rmSync(root, { recursive: true, force: true });
  });
  const lock = vi.fn(() => true);
  let ready = false;
  const app = Object.assign(new EventEmitter(), {
    isReady: () => ready,
    getPath: () => root,
    getVersion: () => "1.0.6",
    isPackaged: false,
    setPath: vi.fn(),
    setName: vi.fn(),
    setAboutPanelOptions: vi.fn(),
    enableSandbox: vi.fn(),
    requestSingleInstanceLock: lock,
    whenReady: () => Promise.resolve(),
  });
  const consumed = vi.spyOn(TerminalOutput.prototype, "consumed");
  const reset = vi.spyOn(TerminalOutput.prototype, "reset");
  const createContents = () =>
    Object.assign(new EventEmitter(), {
      ipc: new EventEmitter(),
      mainFrame: { url: page },
      getURL: () => page,
      isDestroyed: () => false,
      isCrashed: () => false,
      setWindowOpenHandler: vi.fn(),
      setIgnoreMenuShortcuts: vi.fn(),
      send: vi.fn(),
    });
  const windows: Window[] = [];
  class Window extends EventEmitter {
    webContents = createContents();
    constructor() {
      super();
      windows.push(this);
    }
    loadURL = async () => {};
    isMinimized = () => false;
    focus = vi.fn();
    show = vi.fn();
  }
  const ipc = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>();
  const items = new Map<string, Electron.MenuItemConstructorOptions>();
  const menu = {
    buildFromTemplate: (template: Electron.MenuItemConstructorOptions[]) => {
      for (const group of template)
        if (Array.isArray(group.submenu))
          for (const item of group.submenu) if (item.id) items.set(item.id, item);
    },
    setApplicationMenu: vi.fn(),
    getApplicationMenu: () => ({ getMenuItemById: (id: string) => items.get(id) }),
  };
  const confirm = vi.fn(() => 0);
  vi.doMock("electron", () => ({
    app,
    powerMonitor: new EventEmitter(),
    BrowserWindow: Window,
    safeStorage: { isEncryptionAvailable: () => false },
    Menu: menu,
    dialog: { showMessageBoxSync: confirm },
    session: {
      defaultSession: {
        on: vi.fn(),
        setPermissionRequestHandler: vi.fn(),
        setPermissionCheckHandler: vi.fn(),
        webRequest: { onBeforeRequest: vi.fn() },
        protocol: { handle: vi.fn() },
      },
    },
    screen: { getPrimaryDisplay: () => ({ workArea: {} }), getAllDisplays: () => [] },
    ipcMain: { handle: (name: string, handler: () => Promise<unknown>) => ipc.set(name, handler) },
    nativeImage: { createFromPath: vi.fn(() => ({ isEmpty: () => false })) },
    protocol: { registerSchemesAsPrivileged: vi.fn() },
  }));
  await import("./main.ts");
  expect(lock).toHaveBeenCalledOnce();
  const preventDefault = vi.fn();
  app.emit("open-url", { preventDefault }, "koto://machine/mac");
  ready = true;
  app.emit("activate");
  const content = windows[0]?.webContents;
  if (!content) throw Error("Missing first window");
  const sync = ipc.get(systemChannel);
  const event = { sender: content, senderFrame: content.mainFrame };
  const state = { kind: "menu", enabled: ["refresh", "info"], modal: false, activeSession: false };
  await ipc.get(localChannel)?.(event, { kind: "read" });
  const closeWorkspace = vi.spyOn(DesktopWorkspace.prototype, "close");
  await sync?.(event, state);
  expect(content.send).toHaveBeenCalledWith(systemEvent, { kind: "machine", machineId: "mac" });
  expect(items.get("info")?.enabled).toBe(false);
  expect(items.get("refresh")?.accelerator).toBe("Command+R");
  expect(items.get("terminal")?.enabled).toBe(false);
  const refresh = items.get("refresh")?.click as () => void;
  refresh();
  expect(content.send).toHaveBeenLastCalledWith(systemEvent, {
    kind: "command",
    command: "refresh",
  });
  const shortcuts = {
    settings: ",",
    newSession: "N",
    search: "K",
    assistant: "1",
    kanban: "Shift+K",
    files: "Shift+E",
    diff: "Shift+D",
    terminal: "J",
    info: "I",
    refresh: "R",
  };
  await sync?.(event, { ...state, activeSession: true, enabled: Object.keys(shortcuts) });
  for (const [command, key] of Object.entries(shortcuts)) {
    const item = items.get(command);
    expect(item).toMatchObject({ enabled: true, accelerator: `Command+${key}` });
    content.send.mockClear();
    const click = item?.click as () => void;
    click();
    expect(content.send.mock.calls).toEqual([[systemEvent, { kind: "command", command }]]);
  }
  await sync?.(event, { ...state, modal: true });
  expect(items.get("refresh")?.enabled).toBe(false);
  content.emit("before-input-event", {}, { isComposing: true });
  expect(content.setIgnoreMenuShortcuts).toHaveBeenCalledWith(true);
  app.emit("second-instance", {}, ["Koto", "koto://kanban/t"]);
  expect(windows).toHaveLength(1);
  expect(windows[0]?.focus).toHaveBeenCalledOnce();
  expect(content.send).not.toHaveBeenCalledWith(systemEvent, { kind: "kanban", taskId: "t" });
  await sync?.(event, state);
  expect(content.send).toHaveBeenLastCalledWith(systemEvent, { kind: "kanban", taskId: "t" });
  expect(content.ipc.listenerCount(terminalConsumed)).toBe(1);
  content.ipc.emit(terminalConsumed, { ...event, senderFrame: { url: page } }, "invalid-frame");
  expect(consumed).not.toHaveBeenCalled();
  content.ipc.emit(terminalConsumed, event, "first");
  expect(consumed).toHaveBeenCalledWith("first");
  windows[0]?.emit("closed");
  expect(reset).toHaveBeenCalledOnce();
  expect(content.ipc.listenerCount(terminalConsumed)).toBe(0);
  expect(items.get("refresh")?.enabled).toBe(false);
  const cancel = vi.fn();
  app.emit("before-quit", { preventDefault: cancel });
  expect(cancel).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  app.emit("activate");
  expect(windows).toHaveLength(2);
  const next = windows[1]?.webContents;
  if (!next) throw Error("Missing replacement window");
  expect(next.ipc.listenerCount(terminalConsumed)).toBe(1);
  next.ipc.emit(terminalConsumed, event, "stale");
  expect(consumed).toHaveBeenCalledOnce();
  next.ipc.emit(terminalConsumed, { sender: next, senderFrame: next.mainFrame }, "next");
  expect(consumed).toHaveBeenLastCalledWith("next");
  expect(closeWorkspace).not.toHaveBeenCalled();

  app.emit("before-quit", { preventDefault: cancel });
  expect(cancel).not.toHaveBeenCalled();
  expect(confirm).not.toHaveBeenCalled();
  app.emit("will-quit");
  expect(closeWorkspace).toHaveBeenCalledOnce();
});
