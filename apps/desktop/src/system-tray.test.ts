import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { SystemRouter } from "./system-routing.ts";

test("the optional menu bar item follows local service, activation and restart preferences", async ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "koto-tray-"));
  onTestFinished(() => {
    vi.doUnmock("electron");
    rmSync(root, { recursive: true, force: true });
  });
  const app = new EventEmitter();
  const present = vi.fn();
  type Item = { label: string; submenu?: Item[]; click?: () => void; checked?: boolean };
  let menu: Item[] = [];
  let trayMenu: Item[] = [];
  const destroyed = vi.fn();
  class Tray {
    setImage() {}
    setToolTip() {}
    setContextMenu(items: Item[]) {
      trayMenu = items;
    }
    destroy = destroyed;
  }
  vi.doMock("electron", () => ({
    app,
    Tray,
    nativeImage: { createFromPath: () => ({ setTemplateImage: vi.fn() }) },
    Menu: {
      buildFromTemplate: (items: Item[]) => items,
      setApplicationMenu: (items: Item[]) => {
        menu = items;
      },
    },
  }));
  const { desktopMenu } = await import("./system-menu.ts");
  const start = () => {
    const result = desktopMenu(root, new SystemRouter(present, vi.fn(), vi.fn()), present);
    result.init();
    return result;
  };
  const toggle = () => menu[0]?.submenu?.find((item) => item.label === "显示菜单栏图标");
  const first = start();
  expect(toggle()?.checked).toBe(false);
  first.service(true);
  expect(trayMenu).toHaveLength(0);
  toggle()?.click?.();
  expect(trayMenu[0]?.label).toBe("已连接本机后台服务");
  trayMenu.find((item) => item.label === "打开 Koto")?.click?.();
  expect(present).toHaveBeenCalledOnce();
  first.service(false);
  expect(trayMenu[0]?.label).toBe("未连接本机后台服务");
  app.emit("will-quit");
  expect(destroyed).toHaveBeenCalledOnce();
  start();
  expect(toggle()?.checked).toBe(true);
  trayMenu.find((item) => item.label === "隐藏菜单栏图标")?.click?.();
  expect(destroyed).toHaveBeenCalledTimes(2);
  app.emit("will-quit");
  start();
  expect(toggle()?.checked).toBe(false);
  expect(destroyed).toHaveBeenCalledTimes(2);
});
