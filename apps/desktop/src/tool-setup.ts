import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { join } from "node:path";
import { BrowserWindow } from "electron";

// A local setup task can run before onboarding has connected to a project.
// Keep interactive login data in its own sandbox, away from the workspace.
export async function runToolSetup(owner: BrowserWindow, command: string) {
  const panel = new BrowserWindow({
    parent: owner,
    modal: true,
    show: false,
    width: 760,
    height: 500,
    resizable: false,
    minimizable: false,
    fullscreenable: false,
    title: "Koto · 编码工具",
    webPreferences: {
      preload: join(__dirname, "tool-preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      partition: "koto-tool-setup",
    },
  });
  const web = panel.webContents;
  web.setWindowOpenHandler(() => ({ action: "deny" }));
  web.on("will-navigate", (event) => event.preventDefault());
  web.session.setPermissionRequestHandler((_web, _permission, callback) => callback(false));
  try {
    const ready = new Promise<void>((resolve, reject) => {
      web.ipc.once("tool-ready", () => resolve());
      panel.once("closed", () => reject(Error()));
      web.once("preload-error", () => reject(Error()));
    });
    const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><title>Koto · 编码工具</title><p role="status">正在准备…</p><main></main>`;
    await Promise.all([
      ready,
      panel.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html)),
    ]);
    if (panel.isDestroyed()) return;
    panel.show();
    // Only Main's fixed commands reach this point. script supplies a private
    // pseudo-terminal for interactive tools. No transcript is stored.
    // macOS script rejects Node's socket as stdin. cat supplies a pipe.
    const child = spawn(
      "/bin/zsh",
      [
        "-fc",
        'exec /usr/bin/script -q /dev/null /bin/zsh -lic "$1" < <(/bin/cat)',
        "koto",
        `stty rows 22 cols 84; exec ${command}`,
      ],
      { cwd: homedir(), env: { ...process.env, TERM: "xterm-256color" } },
    );
    const output = (chunk: Buffer) => {
      if (!web.isDestroyed()) web.send("tool-output", chunk);
    };
    child.stdout.on("data", output);
    child.stderr.on("data", output);
    child.stdin.on("error", () => {});
    web.ipc.on("tool-input", (_event, data: unknown) => {
      if (typeof data === "string" && data.length <= 65536 && child.stdin.writable)
        child.stdin.write(data);
    });
    panel.once("closed", () => {
      child.stdin.end();
      if (child.exitCode === null && !child.signalCode) child.kill("SIGHUP");
    });
    web.once("render-process-gone", () => panel.destroy());
    child.once("error", () => {
      if (!web.isDestroyed()) web.send("tool-done", false);
    });
    child.once("exit", () => child.stdin.end());
    child.once("close", (code) => {
      if (!web.isDestroyed()) web.send("tool-done", code === 0);
    });
    web.send("tool-start", command);
  } catch (error) {
    if (!panel.isDestroyed()) panel.destroy();
    throw error;
  }
}
