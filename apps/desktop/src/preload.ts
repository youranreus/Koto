import { contextBridge, ipcRenderer } from "electron";
import { type DesktopBridge, sandboxFlag, statusChannel } from "./access.ts";

contextBridge.exposeInMainWorld("koto", {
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
