import { expect, test } from "@playwright/test";
import { build } from "esbuild";

test("xterm forwards Chromium key events, deferred IME and status replies through preload", async ({
  page,
}) => {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { Terminal } from "@xterm/xterm";
        import { terminal, observeTerminalOutput } from "./src/terminal-preload.ts";
        import { terminalGesture } from "./src/terminal-access.ts";
        const input = {targetKey:"device", scope:"a".repeat(64), sessionId:"s", id:"one", kind:"input"};
        const screen = document.querySelector("div");
        screen.dataset.terminalInput = terminalGesture(input);
        const term = new Terminal();
        term.open(screen);
        term.onData(data => terminal({...input, data}).catch(() => window.rejected.push(data)));
        term.focus();
        const data = new TextEncoder().encode("\\x1b[5n");
        observeTerminalOutput({...input,data});
        term.write(data);
      `,
    },
    bundle: true,
    write: false,
    plugins: [
      {
        name: "ipc",
        setup(builder) {
          builder.onResolve({ filter: /^electron$/ }, () => ({
            path: "electron",
            namespace: "mock",
          }));
          builder.onLoad({ filter: /.*/, namespace: "mock" }, () => ({
            contents: `
        window.sent=[]; window.rejected=[];
        export const ipcRenderer={invoke:(_,req)=>window.sent.push(req.data)};
      `,
          }));
        },
      },
    ],
  });
  await page.setContent("<div></div>");
  await page.addScriptTag({ content: result.outputFiles[0]?.text ?? "" });
  await expect.poll(() => page.evaluate("window.sent")).toEqual(["\x1b[0n"]);
  for (const key of ["a", "Control+c", "ArrowUp", "Enter"]) await page.keyboard.press(key);
  const session = await page.context().newCDPSession(page);
  await session.send("Input.imeSetComposition", {
    text: "zhong",
    selectionStart: 5,
    selectionEnd: 5,
  });
  await session.send("Input.insertText", { text: "中文" });
  await expect
    .poll(() => page.evaluate("[window.sent,window.rejected]"))
    .toEqual([["\x1b[0n", "a", "\x03", "\x1b[A", "\r", "中文"], []]);
});
