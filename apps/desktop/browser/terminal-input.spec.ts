import { expect, test } from "@playwright/test";
import { build } from "esbuild";

test("xterm forwards Chromium key events, deferred IME and status replies through preload", async ({
  page,
}) => {
  const result = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `
        import { emulator } from "./src/terminal-emulator.ts";
        import { terminal, observeTerminalOutput } from "./src/terminal-preload.ts";
        import { terminalGesture } from "./src/terminal-access.ts";
        const input = {targetKey:"device", scope:"a".repeat(64), sessionId:"s", id:"one", kind:"input"};
        const screen = document.querySelector("div");
        screen.dataset.terminalInput = terminalGesture(input);
        const item = {id:input.id, cols:80, rows:24, status:"live"};
        const term = emulator(screen,item,action => {
          if (action.kind === "input")
            terminal({...input,...action}).catch(() => window.rejected.push(action.data));
        }, () => {});
        window.output = (text, visible) => {
          term.update(item, visible);
          const data = new TextEncoder().encode(text);
          const retire = observeTerminalOutput({...input,data});
          return term.write(data).finally(retire);
        };
        window.output("\\x1b[5n",true);
      `,
    },
    loader: { ".css": "empty" },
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
  await page.setContent('<div style="--koto-bg-pane: #123456;"></div>');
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

  await page.evaluate('window.output("\\x1b]11;?\\x07", true)');
  expect(await page.evaluate("[window.sent.at(-1),window.rejected]")).toEqual([
    "\x1b]11;rgb:1212/3434/5656\x1b\\",
    [],
  ]);

  await page.evaluate('window.output("\\x1b[6n", false)');
  expect(await page.evaluate("[window.sent.length,window.rejected]")).toEqual([7, []]);
  await page.evaluate('window.output("\\x1b[6n", true)');
  expect(await page.evaluate("[window.sent.at(-1),window.rejected]")).toEqual(["\x1b[1;1R", []]);

  await page.evaluate(
    'window.output("\\x1b[?1004h\\x1b[?2004$p\\x1bP$qm\\x1b\\\\\\x1b]4;0;?\\x07\\x1b]10;?;?\\x07", true)',
  );
  expect(await page.evaluate("[window.sent.length,window.rejected]")).toEqual([8, []]);
});
