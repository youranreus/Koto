import { KOTO_TOKENS_CSS } from "@koto/design-tokens/generated";
import { Terminal } from "@xterm/xterm";
import css from "@xterm/xterm/css/xterm.css";
import { ipcRenderer } from "electron";

window.addEventListener("DOMContentLoaded", () => {
  const style = document.createElement("style");
  style.textContent = `${KOTO_TOKENS_CSS}\n${css}
    body { color-scheme: light dark; margin: 16px; background: var(--koto-bg-pane);
      color: var(--koto-text-primary); font: 14px system-ui; }
    p { margin: 0 0 12px; font-weight: 500; }`;
  document.head.append(style);
  const colors = getComputedStyle(document.body);
  const status = document.querySelector("p");
  const main = document.querySelector("main");
  if (!main || !status) throw Error();
  const term = new Terminal({
    cols: 84,
    rows: 22,
    fontSize: 13,
    scrollback: 1000,
    theme: { background: colors.backgroundColor, foreground: colors.color, cursor: colors.color },
  });
  term.open(main);
  ipcRenderer.once("tool-start", (_event, command: string) => {
    status.textContent = `正在执行 ${command}`;
    term.focus();
  });
  ipcRenderer.on("tool-output", (_event, data: Uint8Array) => term.write(data));
  const input = term.onData((data) => ipcRenderer.send("tool-input", data));
  ipcRenderer.once("tool-done", (_event, ok: boolean) => {
    input.dispose();
    term.options.disableStdin = true;
    status.textContent = ok ? "操作完成，关闭此窗口后可重新检查。" : "操作未完成，请查看下方提示。";
  });
  ipcRenderer.send("tool-ready");
});
