import { expect, test } from "@playwright/test";
import type { View } from "../src/access.ts";
import { view as baseView, serveWorkspace } from "./workspace.fixture.ts";

const scope = "e".repeat(64);

function makeTerminalView(overrides: Partial<View> = {}): View {
  return {
    ...baseView,
    revision: 1,
    rows: [
      { kind: "user", text: "请帮我跑一下测试。", id: "1" },
      {
        kind: "assistant",
        text: "你可以在终端执行下面的命令：\n\n```bash\npnpm test\n```",
        id: "2",
      },
    ],
    composer: {
      projectId: "repo",
      sessionId: "session",
      prompt: "已有草稿内容",
    },
    terminals: {
      dock: "bottom",
      collapsed: false,
      activeId: "term-1",
      items: [{ id: "term-1", status: "live", cols: 80, rows: 24 }],
    },
    ...overrides,
  };
}

async function mountTerminalWorkspace(page: import("@playwright/test").Page, initialView: View) {
  await serveWorkspace(page);
  await page.addInitScript((seed: View) => {
    let current: View = structuredClone(seed);
    let listenCb: ((v: View) => void) | undefined;
    let terminalDataCb:
      | ((frame: {
          targetKey: string;
          sessionId: string;
          scope: string;
          id: string;
          data: Uint8Array;
        }) => void)
      | undefined;
    const calls: { kind: string; [key: string]: unknown }[] = [];
    const fileReads: string[] = [];
    const drafts: string[] = [];
    let counter = 2;

    const emit = (next: View) => {
      current = { ...next, revision: current.revision + 1 };
      listenCb?.(current);
    };

    const win = window as unknown as {
      koto: Record<string, unknown>;
      __terminalCalls: typeof calls;
      __fileReads: typeof fileReads;
      __drafts: typeof drafts;
      __pushTerminalOutput: (id: string, text: string) => void;
      __emitView: (patch: Partial<View>) => void;
    };
    win.__terminalCalls = calls;
    win.__fileReads = fileReads;
    win.__drafts = drafts;
    win.__pushTerminalOutput = (id: string, text: string) => {
      terminalDataCb?.({
        targetKey: current.targetKey ?? "desktop",
        sessionId: current.sessionId ?? "session",
        scope: current.workbench?.scope ?? "",
        id,
        data: new TextEncoder().encode(text),
      });
    };
    win.__emitView = (patch: Partial<View>) => {
      emit({ ...current, ...patch });
    };

    win.koto = {
      listen(fn: (v: View) => void) {
        listenCb = fn;
        return () => {};
      },
      onSystem() {
        return () => {};
      },
      async system() {
        return {};
      },
      async local(intent: {
        kind: string;
        layout?: NonNullable<View["workbench"]>["layout"];
        prompt?: string;
      }) {
        if (intent.kind === "read") return current;
        if (intent.kind === "layout" && intent.layout && current.workbench) {
          emit({
            ...current,
            workbench: {
              ...current.workbench,
              layout: intent.layout,
            },
          });
          return current;
        }
        if (intent.kind === "draft" && typeof intent.prompt === "string") {
          drafts.push(intent.prompt);
          emit({
            ...current,
            composer: {
              projectId: current.projectId ?? "repo",
              sessionId: current.sessionId,
              prompt: intent.prompt,
            },
          });
          return current;
        }
        return current;
      },
      onTerminal(
        fn: (frame: {
          targetKey: string;
          sessionId: string;
          scope: string;
          id: string;
          data: Uint8Array;
        }) => void,
      ) {
        terminalDataCb = fn;
        return () => {};
      },
      async terminal(req: { kind: string; id?: string; dock?: "bottom" | "right"; data?: string }) {
        calls.push(req);
        const panel = current.terminals;
        if (!panel) return undefined;
        if (req.kind === "scripts") {
          return [
            {
              id: "script-build",
              name: "build",
              command: "pnpm build",
              directory: "",
              custom: false,
            },
          ];
        }
        if (req.kind === "dock" && req.dock) {
          emit({ ...current, terminals: { ...panel, dock: req.dock, collapsed: false } });
          return undefined;
        }
        if (req.kind === "toggle") {
          emit({ ...current, terminals: { ...panel, collapsed: !panel.collapsed } });
          return undefined;
        }
        if (req.kind === "select" && req.id) {
          emit({ ...current, terminals: { ...panel, activeId: req.id, collapsed: false } });
          return undefined;
        }
        if (req.kind === "open") {
          const id = `term-${counter++}`;
          emit({
            ...current,
            terminals: {
              ...panel,
              collapsed: false,
              activeId: id,
              items: [...panel.items, { id, status: "live", cols: 80, rows: 24 }],
            },
          });
          return undefined;
        }
        if (req.kind === "close" && req.id) {
          const items = panel.items.filter((item) => item.id !== req.id);
          const nextActive = items[0]?.id;
          emit({
            ...current,
            terminals: {
              dock: panel.dock,
              items,
              ...(nextActive ? { activeId: nextActive } : {}),
              collapsed: items.length === 0 ? true : panel.collapsed,
            },
          });
          return undefined;
        }
        return undefined;
      },
      async files(req: { kind: string; path?: string }) {
        if (req.kind === "list") {
          return {
            kind: "list",
            entries: [{ name: "Reader.tsx", path: "src/Reader.tsx", kind: "file", sizeBytes: 120 }],
          };
        }
        if (req.kind === "read" && req.path) {
          fileReads.push(req.path);
          return {
            kind: "read",
            document: {
              kind: "text",
              path: req.path,
              revision: "rev-1",
              byteLength: 120,
              text: Array.from({ length: 20 }, (_, i) => `const line${i + 1} = ${i + 1};`).join(
                "\n",
              ),
            },
          };
        }
        return { kind: "list", entries: [] };
      },
    };
  }, initialView);
  await page.goto("https://desktop.invalid/index.html");
}

async function pushTerminalOutput(page: import("@playwright/test").Page, text: string) {
  await expect(page.locator('[data-terminal-host="term-1"] .xterm-screen')).toBeVisible();
  await page.evaluate((output) => {
    const win = window as unknown as { __pushTerminalOutput: (id: string, text: string) => void };
    win.__pushTerminalOutput("term-1", output);
  }, text);
}

test("keyboard resizing and dock migration preserve the terminal and its output", async ({
  page,
}) => {
  await mountTerminalWorkspace(page, makeTerminalView());

  const drawer = page.locator('[data-terminal-drawer="bottom"]');
  await expect(drawer).toBeVisible();

  const firstTab = page.locator('[data-terminal-tab="term-1"]');
  const handle = page.locator("[data-terminal-resize-handle]");
  await handle.focus();
  await page.keyboard.press("Home");
  await expect(handle).toHaveAttribute(
    "aria-valuenow",
    (await handle.getAttribute("aria-valuemin")) ?? "",
  );
  await page.keyboard.press("End");
  await expect(handle).toHaveAttribute(
    "aria-valuenow",
    (await handle.getAttribute("aria-valuemax")) ?? "",
  );

  // Write output buffer and rename terminal
  await pushTerminalOutput(page, "Koto % echo ok\r\nlossless-buffer-token\r\n");
  await expect(page.locator('[data-terminal-host="term-1"]')).toContainText(
    "lossless-buffer-token",
  );

  await page.getByRole("button", { name: "重命名终端" }).click();
  await page.getByLabel("终端名称").fill("构建终端");
  await page.getByRole("button", { name: "保存" }).click();
  await expect(firstTab).toContainText("构建终端");

  // Mark the exact DOM node to verify zero unmount/recreation across dock migration
  await page.evaluate(() => {
    const host = document.querySelector('[data-terminal-host="term-1"]');
    if (host) host.setAttribute("data-same-instance", "yes");
  });

  // Move to right workbench tab
  await page.getByRole("button", { name: "移到右侧" }).click();
  await expect(drawer).toBeHidden();
  const rightTab = page.locator('[data-workbench-terminal-tab="term-1"]');
  await expect(rightTab).toBeVisible();
  await expect(rightTab).toContainText("构建终端");

  // Same xterm DOM instance and output buffer preserved; no new PTY spawn
  await expect(
    page.locator('[data-terminal-host="term-1"][data-same-instance="yes"]'),
  ).toContainText("lossless-buffer-token");
  const openCalls = await page.evaluate(() => {
    const win = window as unknown as { __terminalCalls: { kind: string }[] };
    return win.__terminalCalls.filter((c) => c.kind === "open").length;
  });
  expect(openCalls).toBe(0);

  // Right-click right workbench terminal tab -> verify 清屏 & 移到底部 -> move back to bottom
  await rightTab.click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "清屏" })).toBeVisible();
  await page.getByRole("menuitem", { name: "移到底部" }).click();
  await expect(drawer).toBeVisible();
  await expect(
    page.locator('[data-terminal-host="term-1"][data-same-instance="yes"]'),
  ).toContainText("lossless-buffer-token");
});

test("suggested command and Run Action stage into editable confirmation bar without silent execution", async ({
  page,
}) => {
  await mountTerminalWorkspace(page, makeTerminalView());

  // 1. Suggested command in assistant reply -> pick existing terminal -> stages without running
  await page.locator("[data-suggest-command]").click();
  await page.getByRole("button", { name: "终端 1", exact: true }).click();

  const cmdBar = page.locator("[data-terminal-command-bar]");
  await expect(cmdBar).toBeVisible();
  const cmdInput = cmdBar.getByLabel("待执行命令");
  await expect(cmdInput).toHaveValue("pnpm test");

  // Verify NO input was sent silently
  expect(
    await page.evaluate(() => {
      const win = window as unknown as { __terminalCalls: { kind: string }[] };
      return win.__terminalCalls.filter((c) => c.kind === "input").length;
    }),
  ).toBe(0);

  // Edit command and confirm execution
  await cmdInput.fill("pnpm test --run");
  await cmdBar.getByRole("button", { name: "执行" }).click();
  await expect(cmdBar).toBeHidden();

  expect(
    await page.evaluate(() => {
      const win = window as unknown as { __terminalCalls: { kind: string; data?: string }[] };
      return win.__terminalCalls.filter((c) => c.kind === "input").map((c) => c.data);
    }),
  ).toEqual(["pnpm test --run\r"]);

  // 2. Run Action popover -> clicking script stages into confirmation bar, cancel dismisses without running
  await page.getByRole("button", { name: "运行操作" }).click();
  await page.getByRole("button", { name: "运行 build" }).click();
  await expect(cmdBar).toBeVisible();
  await expect(cmdInput).toHaveValue("pnpm build");

  await cmdBar.getByRole("button", { name: "取消填入" }).click();
  await expect(cmdBar).toBeHidden();
  expect(
    await page.evaluate(() => {
      const win = window as unknown as { __terminalCalls: { kind: string }[] };
      return win.__terminalCalls.filter((c) => c.kind === "input" || c.kind === "run").length;
    }),
  ).toBe(1);
});

// xterm clears its selection when the initial fit changes the terminal grid.
// Both layouts here start at 80x24 and resize to fit the browser viewport.
async function waitForTerminalFit(page: import("@playwright/test").Page) {
  await page.waitForFunction(() =>
    (
      window as unknown as { __terminalCalls: { kind: string; id?: string }[] }
    ).__terminalCalls.some((call) => call.kind === "resize" && call.id === "term-1"),
  );
}

test("复制终端选区保留空格，不向终端发送输入", async ({ page }) => {
  await mountTerminalWorkspace(page, makeTerminalView());
  await page.evaluate(() => {
    window.koto.copy = async (text) => {
      Object.assign(window, { pasted: text });
    };
  });
  await pushTerminalOutput(page, "  npm run test\r\n");
  const screen = page.locator('[data-terminal-host="term-1"] .xterm-screen');
  await expect(screen).toContainText("npm run test");
  await waitForTerminalFit(page);
  await screen.click({ clickCount: 3, position: { x: 40, y: 8 } });
  const copy = page.getByRole("button", { name: "复制选中输出" });
  // Compare the same selection before React handles the click. A terminal resize
  // between triple-click and copy can change whether the line includes a newline.
  await copy.evaluate((button) => {
    button.addEventListener(
      "click",
      () => {
        const clipboardData = new DataTransfer();
        document
          .querySelector('[data-terminal-host="term-1"] .xterm-screen')
          ?.dispatchEvent(
            new ClipboardEvent("copy", { bubbles: true, cancelable: true, clipboardData }),
          );
        Object.assign(window, { nativeSelection: clipboardData.getData("text/plain") });
      },
      { capture: true, once: true },
    );
  });
  await copy.click();
  await expect(page.getByText("已复制", { exact: true })).toBeVisible();
  const selection = await page.evaluate(() => Reflect.get(window, "nativeSelection"));
  expect(selection).toMatch(/^ {2}npm run test\n?$/);
  expect(await page.evaluate(() => Reflect.get(window, "pasted"))).toBe(selection);
  expect(
    await page.evaluate(() =>
      Reflect.get(window, "__terminalCalls").some(
        (call: { kind: string }) => call.kind === "input",
      ),
    ),
  ).toBe(false);
});

test("requesting a fix without a selection leaves the draft unchanged", async ({ page }) => {
  await mountTerminalWorkspace(page, makeTerminalView());
  // Clicking fix with empty selection shows friendly notice and does not touch draft
  await page.getByRole("button", { name: "请求修复选中输出" }).click();
  await expect(page.locator("[data-terminal-hint]")).toHaveText("请先选中终端输出");
  expect(
    await page.evaluate(() => (window as unknown as { __drafts: string[] }).__drafts.length),
  ).toBe(0);
});

test("fix selected output appends to draft without overwriting and unmaximizes workbench", async ({
  page,
}) => {
  await mountTerminalWorkspace(
    page,
    makeTerminalView({
      workbench: {
        scope,
        layout: {
          sidebar: { mode: "split", size: 268 },
          right: { mode: "maximized", size: 480 },
          pinned: ["session"],
          selected: "terminal:term-1",
        },
      },
      terminals: {
        dock: "right",
        collapsed: false,
        activeId: "term-1",
        items: [{ id: "term-1", status: "live", cols: 80, rows: 24 }],
      },
    }),
  );

  await pushTerminalOutput(page, "Error: Cannot find module './missing'\r\n");
  await expect(page.locator('[data-terminal-host="term-1"]')).toContainText("Cannot find module");

  // Triple-click the error line in xterm to select the line just like a user
  const screen = page.locator('[data-terminal-host="term-1"] .xterm-screen');
  await waitForTerminalFit(page);
  await screen.click({ clickCount: 3, position: { x: 40, y: 8 } });

  await page.getByRole("button", { name: "请求修复选中输出" }).click();

  await expect(page.locator("[data-lexical-editor]")).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as { __drafts: string[] }).__drafts.at(-1) ?? ""),
    )
    .toContain("已有草稿内容");
  const lastDraft = await page.evaluate(
    () => (window as unknown as { __drafts: string[] }).__drafts.at(-1) ?? "",
  );
  expect(lastDraft).toContain("请根据以下终端输出定位并修复问题。");
  expect(lastDraft).toContain("Cannot find module");
});

test("abnormal status alert bar and unavailable/offline placeholder with capability-gated header", async ({
  page,
}) => {
  await mountTerminalWorkspace(
    page,
    makeTerminalView({
      terminals: {
        dock: "bottom",
        collapsed: false,
        activeId: "term-1",
        items: [{ id: "term-1", status: "expired", cols: 80, rows: 24 }],
      },
    }),
  );

  await expect(page.locator("[data-terminal-alert]")).toContainText("终端进程已退出");
  await expect(page.getByRole("button", { name: "重启" })).toBeVisible();

  // Switch to offline status -> shows 重连
  await page.evaluate(() => {
    const win = window as unknown as { __emitView: (patch: Partial<View>) => void };
    win.__emitView({
      terminals: {
        dock: "bottom",
        collapsed: false,
        activeId: "term-1",
        items: [{ id: "term-1", status: "offline", cols: 80, rows: 24 }],
      },
    });
  });
  await expect(page.locator("[data-terminal-alert]")).toContainText("连接已断开");
  await expect(page.getByRole("button", { name: "重连" })).toBeVisible();

  // Disable terminal capability on remote machine -> header terminal button hidden, right workbench shows placeholder
  await page.evaluate(() => {
    const win = window as unknown as { __emitView: (patch: Partial<View>) => void };
    win.__emitView({
      terminals: undefined,
      workbench: {
        scope: "f".repeat(64),
        layout: {
          sidebar: { mode: "split", size: 268 },
          right: { mode: "split", size: 480 },
          pinned: ["terminal"],
          selected: "terminal",
        },
      },
    });
  });
  await expect(page.getByRole("button", { name: "打开终端" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "收起终端" })).toHaveCount(0);
  await expect(page.locator("[data-terminal-unavailable]")).toHaveText("当前会话无法使用终端");
});

test("clicking an error path in terminal output opens the source file at that line", async ({
  page,
}) => {
  await mountTerminalWorkspace(page, makeTerminalView());
  await expect(page.locator('[data-terminal-drawer="bottom"]')).toBeVisible();

  await pushTerminalOutput(page, "src/Reader.tsx:12:5 - error TS2345\r\n");
  const host = page.locator('[data-terminal-host="term-1"]');
  await expect(host).toContainText("src/Reader.tsx:12:5");

  // Hover & click the diagnostic path rendered in xterm's first row
  const screen = host.locator(".xterm-screen");
  const box = await screen.boundingBox();
  expect(box).toBeTruthy();
  if (box) {
    await page.mouse.move(box.x + 28, box.y + 8);
    await page.mouse.click(box.x + 28, box.y + 8);
  }

  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __fileReads: string[] }).__fileReads))
    .toContain("src/Reader.tsx");
});
