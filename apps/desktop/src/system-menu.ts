import { join } from "node:path";
import { PrivateJsonFile } from "@koto/client-core";
import { app, Menu, nativeImage, Tray } from "electron";
import { commands } from "./system-access.ts";
import type { SystemRouter } from "./system-routing.ts";
import type { DesktopCommand } from "./system-types.ts";

export function desktopMenu(directory: string, routes: SystemRouter, present: () => void) {
  const preference = new PrivateJsonFile(directory, "tray.json", (value) => value === true);
  let tray: Tray | undefined;
  let status: boolean | undefined;
  function command(id: DesktopCommand): Electron.MenuItemConstructorOptions {
    const [name, accelerator] = commands[id];
    return {
      id,
      label: id === "assistant" ? name + routes.assistantName : name,
      accelerator,
      enabled: routes.enabled(id),
      click: () => routes.command(id),
    };
  }
  function install() {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: "Koto",
          submenu: [
            { label: "关于 Koto", role: "about" },
            command("settings"),
            {
              label: "显示菜单栏图标",
              type: "checkbox",
              checked: !!tray,
              click: () => toggle(!tray),
            },
            { type: "separator" },
            { label: "隐藏 Koto", role: "hide" },
            { label: "退出 Koto", role: "quit" },
          ],
        },
        { label: "文件", submenu: [command("newSession"), { label: "关闭窗口", role: "close" }] },
        {
          label: "编辑",
          submenu: [
            { label: "撤销", role: "undo" },
            { label: "重做", role: "redo" },
            { type: "separator" },
            { label: "剪切", role: "cut" },
            { label: "复制", role: "copy" },
            { label: "粘贴", role: "paste" },
            { label: "全选", role: "selectAll" },
          ],
        },
        {
          label: "工作台",
          submenu: [
            command("search"),
            command("assistant"),
            command("kanban"),
            { type: "separator" },
            command("info"),
            command("files"),
            command("terminal"),
            command("diff"),
            { type: "separator" },
            command("refresh"),
          ],
        },
        {
          label: "窗口",
          submenu: [
            { label: "打开 Koto", click: present },
            { label: "最小化", role: "minimize" },
            { label: "缩放", role: "zoom" },
            { label: "切换全屏", role: "togglefullscreen" },
          ],
        },
      ]),
    );
  }
  function sync() {
    const current = Menu.getApplicationMenu();
    for (const id of Object.keys(commands) as DesktopCommand[]) {
      const item = current?.getMenuItemById(id);
      if (!item) continue;
      item.enabled = routes.enabled(id);
      if (id === "assistant") item.label = commands.assistant[0] + routes.assistantName;
    }
  }
  function icon() {
    const path = join(__dirname, status ? "sparkles@2x.png" : "sparkles-off@2x.png");
    const image = nativeImage.createFromPath(path);
    image.setTemplateImage(true);
    return image;
  }
  function render() {
    if (!tray) return;
    tray.setImage(icon());
    tray.setToolTip("Koto");
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: status ? "已连接本机后台服务" : "未连接本机后台服务", enabled: false },
        { type: "separator" },
        { label: "打开 Koto", click: present },
        { label: "隐藏菜单栏图标", click: () => toggle(false) },
        { type: "separator" },
        { label: "退出 Koto", role: "quit" },
      ]),
    );
  }
  function show() {
    tray = new Tray(icon());
    render();
  }
  function toggle(visible: boolean) {
    try {
      preference.save(visible);
      if (visible) show();
      else {
        tray?.destroy();
        tray = undefined;
      }
    } catch {
      console.warn("未能设置菜单栏图标");
    }
    install();
  }
  return {
    init() {
      try {
        if (preference.load()) show();
      } catch {
        console.warn("未能读取菜单栏设置");
      }
      app.once("will-quit", () => tray?.destroy());
      install();
    },
    install,
    sync,
    service(connected: boolean) {
      if (status === connected) return;
      status = connected;
      render();
    },
  };
}
