import { contextBridge, ipcRenderer } from "electron";
import { type DesktopBridge, statusChannel } from "./access.ts";

contextBridge.exposeInMainWorld("koto", {
  readStatus: async (...args: unknown[]) => {
    if (args.length !== 0) throw Error("拒绝访问");
    return ipcRenderer.invoke(statusChannel);
  },
} satisfies DesktopBridge);
