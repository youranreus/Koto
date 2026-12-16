import "../src/preload.ts";
import { contextBridge, ipcRenderer } from "electron";
import { type DevRuntimeControl, devChannels } from "./dev-ipc.ts";

contextBridge.exposeInMainWorld("kotoDevRuntime", {
  getInfo: () => ipcRenderer.invoke(devChannels.runtimeInfo),
} satisfies DevRuntimeControl);
