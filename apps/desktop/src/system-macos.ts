import { execFile } from "node:child_process";
import { statSync } from "node:fs";
import { promisify } from "node:util";
import { clipboard, dialog, shell } from "electron";
import type { View } from "./access.ts";
import { installedBrowsers, requestAutomation } from "./native.ts";
import { ExternalTools, type FileIntent } from "./system-external.ts";
import { readLocalMachineMetrics } from "./system-metrics.ts";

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
    confirm(command, copy) {
      const window = owner();
      if (!window?.isFocused()) return false;
      return (
        dialog.showMessageBoxSync(window, {
          message: copy ? "未能自动执行，复制命令并打开终端？" : "在本机终端执行命令？",
          detail: command,
          buttons: ["取消", copy ? "复制并打开" : "执行"],
          defaultId: 0,
          cancelId: 0,
        }) === 1
      );
    },
    async automate(command) {
      // Command is selected from the closed Main-side table. Pass it as argv, never script source.
      const script =
        'on run argv\ntell application id "com.apple.Terminal"\nactivate\ndo script (item 1 of argv)\nend tell\nend run';
      await execute("/usr/bin/osascript", ["-e", script, command], { ...options, timeout: 60000 });
    },
    requestAutomation,
    copy: (command) => clipboard.writeText(command),
    async terminal() {
      await execute("/usr/bin/open", ["-b", "com.apple.Terminal"], options);
    },
  });
}
