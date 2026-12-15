import { contextBridge, ipcRenderer } from "electron";
import {
  type DesktopBridge,
  localChannel,
  parseIntent,
  sandboxFlag,
  statusChannel,
  updatesChannel,
  type View,
} from "./access.ts";

contextBridge.exposeInMainWorld("koto", {
  local: async (...args: unknown[]) => {
    if (args.length !== 1) throw Error("拒绝访问");
    const intent = parseIntent(args[0]);
    if (intent.kind !== "read" && !intent.targetKey) throw Error("拒绝访问");
    return ipcRenderer.invoke(localChannel, intent);
  },
  listen: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, view: View) => listener(view);
    ipcRenderer.on(updatesChannel, handler);
    return () => {
      ipcRenderer.off(updatesChannel, handler);
    };
  },
  readStatus: async (...args: unknown[]) => {
    if (args.length !== 0) {
      // A fixed invalid intent exercises the real Main guard during isolation tests.
      // Never forward any renderer-supplied payload.
      if (process.argv.includes(sandboxFlag)) {
        return ipcRenderer.invoke(statusChannel, { path: "credentials" });
      }
      throw Error("拒绝访问");
    }
    return ipcRenderer.invoke(statusChannel);
  },
} satisfies DesktopBridge);
