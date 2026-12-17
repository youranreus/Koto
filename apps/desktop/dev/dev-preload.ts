import "../src/preload.ts";
import { contextBridge, ipcRenderer } from "electron";
import { type DevRuntimeControl, devChannels } from "./dev-ipc.ts";

contextBridge.exposeInMainWorld("kotoDevRuntime", {
  getInfo: () => ipcRenderer.invoke(devChannels.runtimeInfo),
} satisfies DevRuntimeControl);

// Keep macOS window controls in the same appearance as the rendered sidebar.
if (
  process.platform === "darwin" &&
  new URL(location.href).searchParams.get("desktop") === "koto"
) {
  window.addEventListener("DOMContentLoaded", () => {
    const root = document.documentElement;
    const sync = () => {
      const mode = root.dataset.themeMode ?? root.dataset.theme;
      if (mode === "system" || mode === "light" || mode === "dark") {
        ipcRenderer.send(devChannels.theme, mode);
      }
    };
    new MutationObserver(sync).observe(root, {
      attributeFilter: ["data-theme-mode", "data-theme"],
    });
    sync();
  });
}
