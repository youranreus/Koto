import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { promisify } from "node:util";
import { dialog, shell } from "electron";
import type { View } from "./access.ts";
import { installedBrowsers } from "./native.ts";
import { ExternalTools, type FileIntent } from "./system-external.ts";
import { readLocalMachineMetrics } from "./system-metrics.ts";
import { runToolSetup } from "./tool-setup.ts";

const execute = promisify(execFile);
const options = { timeout: 15000, env: { PATH: "/usr/bin:/bin" } };
export function macTools(
  directory: string,
  owner: () => Electron.BrowserWindow | undefined,
  target: () => View | undefined,
  authorizeFile: (intent: FileIntent) => Promise<void>,
) {
  return new ExternalTools(directory, {
    target,
    authorizeFile,
    browsers: installedBrowsers,
    metrics: () => readLocalMachineMetrics(),
    async open(value, bundle) {
      if (bundle) {
        await execute("/usr/bin/open", ["-b", bundle, "--", value], options);
      } else if (value.startsWith("/")) {
        // Use the default text editor for source, not a file association that could execute it.
        if (statSync(value).isDirectory()) {
          const failure = await shell.openPath(value);
          if (failure) throw Error(failure);
        } else await execute("/usr/bin/open", ["-t", "--", value], options);
      } else await shell.openExternal(value);
    },
    reveal: (path) => shell.showItemInFolder(path),
    confirm(command) {
      const window = owner();
      if (!window?.isFocused()) return false;
      return (
        dialog.showMessageBoxSync(window, {
          message: "在 Koto 中执行以下命令？",
          detail: command,
          buttons: ["取消", "执行"],
          defaultId: 0,
          cancelId: 0,
        }) === 1
      );
    },
    async runTool(command) {
      const window = owner();
      if (!window || window.isDestroyed()) throw Error();
      await runToolSetup(window, command);
    },
  });
}
