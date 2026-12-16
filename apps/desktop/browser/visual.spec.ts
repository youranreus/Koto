import { expect, type Page, test } from "@playwright/test";
import type { View } from "../src/access.ts";
import { defaultLayout } from "../src/layout.ts";
import { serveWorkspace, view } from "./workspace.fixture.ts";

const samplePatch = [
  "diff --git a/apps/desktop/src/settings.module.css b/apps/desktop/src/settings.module.css",
  "--- a/apps/desktop/src/settings.module.css",
  "+++ b/apps/desktop/src/settings.module.css",
  "@@ -26,8 +26,12 @@",
  ' .tabs [role="tablist"] {',
  "   align-items: stretch;",
  "   overflow: auto;",
  "+  gap: var(--koto-spacing-xxs);",
  " }",
  ' .tabs [role="tab"] {',
  "-  padding: var(--koto-spacing-md);",
  "+  height: 36px;",
  "+  padding: 0 var(--koto-spacing-md);",
  "+  font-weight: 400;",
  "+  border-radius: var(--koto-radius-menu-row);",
  " }",
  "",
].join("\n");

const sampleHarnessCatalog: View["harnesses"] = [
  {
    id: "codex",
    name: "Codex",
    defaultModel: "gpt-5.4",
    models: [
      {
        id: "gpt-5.4",
        name: "GPT-5.4",
        levels: [
          { value: "low", label: "低" },
          { value: "medium", label: "中" },
          { value: "high", label: "高" },
        ],
      },
    ],
  },
  {
    id: "claude",
    name: "Claude",
    defaultModel: "claude-sonnet-4-6",
    models: [
      {
        id: "claude-sonnet-4-6",
        name: "Claude Sonnet 4.6",
        levels: [
          { value: "medium", label: "中" },
          { value: "high", label: "高" },
        ],
      },
    ],
  },
];

function createRichView(overrides: Partial<View> = {}): View {
  return {
    ...view,
    remote: false,
    mode: "embedded",
    session: {
      title: "恢复工作台",
      cwd: "/workspace/worktrees/sidebar",
    },
    harnesses: sampleHarnessCatalog,
    strategy: {
      harnessId: "codex",
      model: "gpt-5.4",
      thinkingLevel: "high",
      runtimeMode: "approval-required",
      levels: [
        { value: "low", label: "low" },
        { value: "medium", label: "medium" },
        { value: "high", label: "high" },
      ],
      settled: false,
    },
    directory: {
      locations: [
        { machineId: "one", machine: "工作室", online: true, projects: [...view.projects] },
      ],
      items: [
        {
          machineId: "one",
          machine: "工作室",
          online: true,
          projectId: "repo",
          project: "Koto",
          sessionId: "session",
          title: "恢复工作台",
          tool: "Codex",
          path: "/workspace/worktrees/sidebar",
          settled: false,
          updatedAt: "2026-12-15T01:01:01Z",
        },
      ],
    },
    rows: [
      { kind: "user", text: "切换会话后，请保留我打开的页签。", id: "1" },
      {
        kind: "step",
        id: "step-1",
        title: "已工作 用时 38秒",
        text: "读取 apps/desktop/src/settings.module.css 并校准左侧导航与卡片投影",
        status: "success",
      },
      {
        kind: "assistant",
        text: "固定的页签会按原来的顺序恢复，临时预览只在当前会话中保留。",
        id: "2",
        timestamp: Date.parse("2026-12-15T10:27:00.000Z"),
        durationMs: 38_000,
      },
    ],
    assistantName: "小满",
    assistant: {
      connected: true,
      busy: false,
      checked: true,
      status: undefined,
      unknown: undefined,
      failed: undefined,
      pinnedFocus: [],
      draft: { text: "", references: [], attachments: [] },
      pending: undefined,
      stream: undefined,
      groups: (["user", "assistant"] as const).map((role) => ({
        role,
        ...(role === "assistant" && { finalReplyId: role }),
        messages: [
          {
            role,
            messageId: role,
            sessionId: "sample",
            text:
              role === "user"
                ? "帮我梳理今天的工作。"
                : "先检查工作台的页签顺序，再核对浅色和深色下的设置页。",
            attachments: [],
            references: [],
            createdAt: "2026-12-15T00:00:00Z",
          },
        ],
      })),
      dispatch: {
        token: "scope",
        connected: true,
        globalLocked: false,
        notice: "",
        pending: [],
        machines: [],
        proposals: [],
        links: [],
      },
      tasks: { scope: "sample", stale: false, connected: true, busy: false, tasks: [] },
    },
    workbench: {
      scope: "e".repeat(64),
      layout: {
        ...defaultLayout(),
        right: { size: 480, mode: "collapsed" },
      },
    },
    ...overrides,
  };
}

async function openWorkspace(page: Page, initialView: View = createRichView()) {
  await serveWorkspace(page);
  await page.addInitScript(
    ({ initial, patch }) => {
      let current: View = structuredClone(initial);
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
      const emit = (next: View) => {
        current = { ...next, revision: current.revision + 1 };
        listenCb?.(current);
      };
      const sourceText = [
        "/* Settings modal visual contract */",
        '.tabs [role="tab"] {',
        "  height: 36px;",
        "  font-weight: 400;",
        "  border-radius: var(--koto-radius-menu-row);",
        "}",
        ".body :where(section) {",
        "  background: var(--koto-bg-elevated);",
        "  border: 0;",
        "  border-radius: var(--koto-radius-settings-card);",
        "}",
      ].join("\n");
      Object.assign(window, {
        __emitView: (patchView: Partial<View>) => emit({ ...current, ...patchView }),
        __restoreSession: () =>
          emit({
            ...initial,
            revision: current.revision + 1,
            workbench: current.workbench ?? initial.workbench,
            terminals: current.terminals,
          }),
        __pushTerminalOutput: (id: string, text: string) => {
          terminalDataCb?.({
            targetKey: current.targetKey ?? "desktop",
            sessionId: current.sessionId ?? "session",
            scope: current.workbench?.scope ?? "",
            id,
            data: new TextEncoder().encode(text),
          });
        },
        koto: {
          listen: (fn: (v: View) => void) => {
            listenCb = fn;
            return () => {};
          },
          onSystem: (dispatch: unknown) => {
            Object.assign(window, { dispatch });
            return () => {};
          },
          readStatus: async () => ({ disk: "granted", automation: "granted" }),
          system: async () => ({ browsers: ["Safari", "Google Chrome"], browserId: "" }),
          local: async (intent: import("../src/access.ts").Intent) => {
            if (intent.kind === "read") return current;
            if (intent.kind === "layout" && current.workbench) {
              emit({
                ...current,
                workbench: { ...current.workbench, layout: intent.layout },
              });
              return current;
            }
            if (intent.kind === "startSession") {
              emit({
                ...current,
                sessionId: undefined,
                session: undefined,
                rows: [],
                composer: { projectId: intent.projectId, prompt: "" },
              });
              return current;
            }
            if (intent.kind === "draft") {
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
          settings: async (req: { kind: string }) => {
            if (req.kind === "service") {
              return { service: { ok: true, message: "本机后台服务运行中", link: "installed" } };
            }
            if (req.kind === "tools") {
              return {
                tools: [
                  {
                    harnessId: "codex",
                    enabled: true,
                    cliPath: "/usr/local/bin/codex",
                    cliArgs: [],
                    defaultModel: "gpt-5.4",
                    defaultThinkingLevel: "high",
                  },
                ],
              };
            }
            return {
              assistant: {
                displayName: "小满",
                model: "claude-sonnet-4-6",
                provider: "anthropic",
                reasoningEffort: "high",
                soulMarkdown: "保持简洁、准确、先验证再下结论。",
                providers: [{ provider: "anthropic", configured: true }],
                configured: true,
                status: "ready",
              },
            };
          },
          files: async (request: import("../src/file-access.ts").FileRequest) => {
            if (request.kind === "list") {
              if (request.path === ".") {
                return {
                  kind: "list",
                  entries: [
                    { name: "apps", directory: true },
                    { name: "packages", directory: true },
                    { name: "settings.module.css", directory: false },
                    { name: "README.md", directory: false },
                  ],
                };
              }
              return {
                kind: "list",
                entries: [{ name: "settings.tsx", directory: false }],
              };
            }
            if (request.kind === "read") {
              return {
                kind: "read",
                document: {
                  kind: "text",
                  path: request.path,
                  text: sourceText,
                  revision: `rev-${request.path}`,
                  byteLength: new TextEncoder().encode(sourceText).length,
                },
              };
            }
            return { kind: "search", matches: [], truncated: false };
          },
          diff: async (request: import("../src/diff-access.ts").DiffRequest) => {
            if (request.kind === "summary") {
              return {
                kind: "summary",
                reviewId: "rev-1",
                summary: {
                  sessionId: "session",
                  cwd: "/workspace/koto",
                  isGitRepository: true,
                  branch: "ticket/124-settings-visual-qa",
                  branchRefs: ["main", "feat/118-electron-ui-restore"],
                  workspaceVersion: `git-review-v2:${"a".repeat(64)}`,
                  diffHash: "hash-1",
                  totalAdditions: 5,
                  totalDeletions: 1,
                  stagedCount: 1,
                  unstagedCount: 1,
                  generatedAt: "2026-12-15T12:00:00Z",
                  files: [
                    {
                      path: "apps/desktop/src/settings.module.css",
                      status: "modified",
                      additions: 5,
                      deletions: 1,
                      unstaged: true,
                      staged: false,
                      untracked: false,
                      actionVersion: "v1",
                      diffHash: "hash-1",
                      stagedHash: "S",
                      unstagedHash: "U",
                    },
                  ],
                },
              };
            }
            if (request.kind === "patch") {
              return {
                kind: "patch",
                patch: {
                  sessionId: "session",
                  path: request.path,
                  scope: request.range,
                  patch,
                  diffHash: "hash-1",
                  byteLength: patch.length,
                  truncated: false,
                  isBinary: false,
                  generatedAt: "2026-12-15T12:00:00Z",
                },
              };
            }
            return { kind: "validated" };
          },
          terminal: async (req: { kind: string; id?: string; dock?: "bottom" | "right" }) => {
            const currentTerminals = current.terminals ?? {
              dock: "bottom" as const,
              collapsed: false,
              activeId: "term-1",
              items: [{ id: "term-1", status: "live" as const, cols: 80, rows: 24 }],
            };
            if (req.kind === "open") {
              emit({
                ...current,
                terminals: { ...currentTerminals, collapsed: false },
              });
              return { kind: "opened", id: "term-1" };
            }
            if (req.kind === "dock" && req.dock) {
              emit({
                ...current,
                terminals: { ...currentTerminals, dock: req.dock, collapsed: false },
              });
            }
            if (req.kind === "close") {
              emit({ ...current, terminals: { ...currentTerminals, collapsed: true } });
            }
            return { kind: "ok" };
          },
          onTerminalOutput: (
            fn: (frame: {
              targetKey: string;
              sessionId: string;
              scope: string;
              id: string;
              data: Uint8Array;
            }) => void,
          ) => {
            terminalDataCb = fn;
            return () => {};
          },
        },
      });
    },
    { initial: initialView, patch: samplePatch },
  );
  await page.goto("https://desktop.invalid/index.html");
}

async function openSettings(page: Page) {
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await page.getByRole("tab", { name: "小满" }).click();
  await expect(page.getByRole("button", { name: "保存", exact: true })).toBeInViewport({
    ratio: 1,
  });
}

test("settings modal left nav stays 400 weight, cards use single-ring shadow, and zero blue focus ring", async ({
  page,
}) => {
  await openWorkspace(page);
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  const tablist = dialog.getByRole("tablist", { name: "设置分类" });
  const navNames = ["通用", "小满", "智能体", "项目", "Hub 与多机"];
  for (const name of navNames) {
    const tab = tablist.getByRole("tab", { name, exact: true });
    await expect(tab).toBeVisible();
    await expect(tab).toHaveCSS("font-weight", "400");
    await expect(tab).toHaveCSS("border-top-width", "0px");
    const box = await tab.boundingBox();
    expect(box?.height ?? 0).toBeGreaterThanOrEqual(34);
    await tab.hover();
    await expect(tab).toHaveCSS("font-weight", "400");
  }
  const generalTab = tablist.getByRole("tab", { name: "通用", exact: true });
  const assistantTab = tablist.getByRole("tab", { name: "小满", exact: true });
  await expect(generalTab).toHaveAttribute("data-state", "active");
  await expect(generalTab).toHaveCSS("font-weight", "400");
  expect(await generalTab.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(
    "rgba(0, 0, 0, 0)",
  );
  await assistantTab.click();
  await expect(assistantTab).toHaveAttribute("data-state", "active");
  await expect(assistantTab).toHaveCSS("font-weight", "400");
  await expect(generalTab).toHaveCSS("font-weight", "400");

  const card = dialog.locator('[role="tabpanel"] section').first();
  await expect(card).toBeVisible();
  await expect(card).toHaveCSS("border-top-width", "0px");
  await expect(card).not.toHaveCSS("box-shadow", "none");

  const nameInput = dialog.getByLabel("显示名");
  await nameInput.focus();
  await expect(nameInput).toHaveCSS("outline-style", "none");

  const selectTrigger = dialog.getByRole("combobox", { name: "思考深度" });
  await selectTrigger.focus();
  await expect(selectTrigger).toHaveCSS("outline-style", "none");
  await selectTrigger.click();
  const listbox = page.getByRole("listbox");
  await expect(listbox).toBeVisible();
  await expect(listbox).toHaveCSS("border-top-width", "0px");
  await expect(listbox).not.toHaveCSS("box-shadow", "none");
  await page.keyboard.press("Escape");
});

test("scrolling assistant preferences leaves the entire save bar opaque", async ({ page }) => {
  await openWorkspace(page);
  await openSettings(page);
  const panel = page.getByRole("tabpanel");
  const save = page.getByRole("button", { name: "保存", exact: true });
  const bounds = await panel.boundingBox();
  const button = await save.boundingBox();
  if (!bounds || !button) throw Error("Missing preferences");
  const clip = {
    x: bounds.x + 12,
    y: button.y,
    width: bounds.width - 30,
    height: bounds.y + bounds.height - button.y,
  };
  await page.mouse.move(0, 0);
  const before = await page.screenshot({ clip });
  await panel.evaluate((el) => (el.scrollTop = 48));
  await expect(panel).toHaveJSProperty("scrollTop", 48);
  await expect(save).toBeInViewport({ ratio: 1 });
  expect((await page.screenshot({ clip })).equals(before)).toBe(true);
});

async function checkPanes(page: Page) {
  const [header, sidebar, editor, tabs] = await Promise.all(
    [
      page.locator("header"),
      page.getByRole("complementary"),
      page.locator("[data-lexical-editor]"),
      page.getByRole("tablist", { name: "工作台页签" }),
    ].map(async (locator) => {
      await expect(locator).toBeInViewport({ ratio: 1 });
      return locator.boundingBox();
    }),
  );
  if (!header || !sidebar || !editor || !tabs) throw Error("Missing pane");
  expect(sidebar.x).toBe(0);
  expect(sidebar.y).toBe(0);
  expect(header.x).toBeGreaterThanOrEqual(sidebar.x + sidebar.width - 1);
  expect(sidebar.x + sidebar.width).toBeLessThanOrEqual(editor.x);
  expect(editor.x + editor.width).toBeLessThanOrEqual(tabs.x);
  await expect(page.locator("[data-composer]")).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("button", { name: "发送", exact: true })).toBeInViewport({
    ratio: 1,
  });
}

for (const colorScheme of ["light", "dark"] as const) {
  test(`19.01 / 19.13 full-scene light & dark visual suite • ${colorScheme}`, async ({
    page,
  }, info) => {
    test.setTimeout(45000);
    async function capture(scene: string) {
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      const name = `${scene}-${colorScheme}.png`;
      await page.screenshot({ path: info.outputPath(name), animations: "disabled", caret: "hide" });
      if (process.env.KOTO_COMPARE_VISUAL === "1") await expect(page).toHaveScreenshot(name);
    }

    // 1. Disconnected welcome onboarding scene
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await openWorkspace(
      page,
      createRichView({
        connected: false,
        projects: [],
        projectId: undefined,
        session: undefined,
        sessionId: undefined,
        workbench: undefined,
        rows: [],
        detail: "idle",
        directory: { locations: [], items: [] },
      }),
    );
    await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
    await expect(page.locator("[data-welcome-card]")).toBeVisible();
    await capture("welcome");

    // 2. Main connected workspace + reduced motion verification
    await page.emulateMedia({ colorScheme, reducedMotion: "no-preference" });
    await openWorkspace(page);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("设置").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).not.toHaveCSS("animation-name", "none");
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await expect(dialog).toHaveCSS("animation-name", "none");
    await expect(dialog.getByRole("button").first()).toHaveCSS("transition-duration", "0s");

    // 6a. Settings modal — General tab
    await expect(dialog.getByRole("tab", { name: "通用", exact: true })).toHaveAttribute(
      "data-state",
      "active",
    );
    await capture("settings-general");

    // 6b. Settings modal — Assistant tab
    await dialog.getByRole("tab", { name: "小满", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "保存", exact: true })).toBeInViewport({
      ratio: 1,
    });
    await capture("settings-assistant");
    await page.keyboard.press("Escape");
    await expect(button("设置")).toBeFocused();

    // 2a. Coding Session (stream + work steps + unified floating composer + expanded CascadeMenu)
    await expect(page.getByText("固定的页签会按原来的顺序恢复")).toBeVisible();
    const modelTrigger = page
      .locator("[data-composer]")
      .getByRole("button", { name: "模型与思考深度", exact: true });
    await modelTrigger.click();
    const menus = page.getByRole("menu");
    await expect(menus.first()).toBeVisible();
    if ((await menus.count()) > 1) {
      const firstBox = await menus.nth(0).boundingBox();
      const secondBox = await menus.nth(1).boundingBox();
      if (firstBox && secondBox) {
        expect(Math.abs(secondBox.y - firstBox.y)).toBeLessThan(180);
      }
    }
    await capture("coding");
    await page.keyboard.press("Escape");

    // 3. New Session state
    await page.evaluate(() => {
      const emit = (window as unknown as { __emitView: (p: Partial<View>) => void }).__emitView;
      emit({
        sessionId: undefined,
        session: undefined,
        workbench: undefined,
        detail: "idle",
        rows: [],
        strategy: undefined,
        composerTarget: { projectId: "repo" },
        composer: { projectId: "repo", prompt: "" },
      });
    });
    await expect(page.locator("[data-composer]")).toBeVisible();
    await expect(page.getByRole("button", { name: "模型与思考深度", exact: true })).toBeVisible();
    await capture("new-session");

    // Restore active coding session for Workbench scenes
    await page.evaluate(() => {
      (window as unknown as { __restoreSession: () => void }).__restoreSession();
    });
    await expect(page.getByText("固定的页签会按原来的顺序恢复")).toBeVisible();

    // 4a. Workbench — File browser wide right tree
    await button("浏览会话文件").click();
    await checkPanes(page);
    await expect(page.getByText("settings.module.css")).toBeVisible();
    await page.getByText("settings.module.css").click();
    await expect(page.getByText("Settings modal visual contract")).toBeVisible();
    await capture("workbench-files");

    // 4b. Workbench — File browser 479pt narrow overlay tree
    const workbenchDivider = page.getByRole("separator", { name: "工作台" });
    const wbBox = await workbenchDivider.boundingBox();
    if (!wbBox) throw Error("Missing workbench divider");
    await page.mouse.move(wbBox.x + 2, wbBox.y + 40);
    await page.mouse.down();
    await page.mouse.move(wbBox.x + 2 + 1, wbBox.y + 40);
    await page.mouse.up();
    await expect(workbenchDivider).toHaveAttribute("aria-valuenow", "479");
    await page.locator("[data-file-toolbar]").getByRole("button", { name: "显示目录" }).click();
    await expect(page.locator("[data-tree-overlay]")).toBeVisible();
    await capture("workbench-files-narrow");
    await page.keyboard.press("Escape");

    // 4c. Workbench — Diff Review unified
    await button("变更审阅").click();
    await expect(
      page.locator('section[data-path="apps/desktop/src/settings.module.css"]'),
    ).toBeVisible();
    await capture("workbench-diff-unified");

    // 4d. Workbench — Diff Review split (maximized workbench)
    await button("最大化工作台").click();
    await expect(page.locator("[data-diff-type=split]")).toBeVisible();
    await capture("workbench-diff-split");
    await button("还原工作台").click();

    // 4e. Workbench — User Terminal docked at bottom
    await page.evaluate(() => {
      const emit = (window as unknown as { __emitView: (p: Partial<View>) => void }).__emitView;
      emit({
        workbench: {
          scope: "e".repeat(64),
          layout: {
            sidebar: { size: 268, mode: "split" },
            right: { size: 480, mode: "collapsed" },
            pinned: [],
            selected: null,
          },
        },
        terminals: {
          dock: "bottom",
          collapsed: false,
          activeId: "term-1",
          items: [{ id: "term-1", status: "live", cols: 80, rows: 24 }],
        },
      });
    });
    await expect(page.locator('[data-terminal-drawer="bottom"]')).toBeVisible();
    await page.evaluate(() => {
      const push = (
        window as unknown as { __pushTerminalOutput: (id: string, text: string) => void }
      ).__pushTerminalOutput;
      push(
        "term-1",
        "$ pnpm --filter @koto/desktop test:browser\r\n✓ All desktop checks passed\r\n",
      );
    });
    await capture("workbench-terminal-bottom");

    // 4f. Workbench — User Terminal docked in right workbench tab
    await page.getByRole("button", { name: "移到右侧" }).click();
    await expect(page.locator('[data-workbench-terminal-tab="term-1"]')).toBeVisible();
    const tabBarBox = await page.getByRole("tablist", { name: "工作台页签" }).boundingBox();
    const rightTerminalBox = await page.locator('[data-terminal-pane="right"]').boundingBox();
    if (tabBarBox && rightTerminalBox) {
      expect(rightTerminalBox.y).toBeLessThanOrEqual(tabBarBox.y + tabBarBox.height + 4);
    }
    await capture("workbench-terminal-right");

    // 5. Mind / Assistant view (centered top pill + bubble stream + floating composer)
    await page.evaluate(() =>
      Reflect.get(window, "dispatch")({ kind: "command", command: "assistant" }),
    );
    await expect(page.getByText("帮我梳理今天的工作。")).toBeVisible();
    await expect(page.getByText("先检查工作台的页签顺序")).toBeVisible();
    await capture("assistant");
  });
}

test("19.08 scaled desktop preserves usable panes and focus", async ({ page, context }) => {
  await openWorkspace(page);
  await page.getByRole("button", { name: "展开工作台" }).click();
  const input = page.locator("[data-lexical-editor]");
  await input.fill("保留草稿");
  const cdp = await context.newCDPSession(page);
  // Model a 1280 × 800 display at 125% with fewer CSS pixels and increased DPR.
  for (const scale of [1.25, 1]) {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: 1280 / scale,
      height: 800 / scale,
      deviceScaleFactor: scale,
      mobile: false,
    });
    await expect.poll(() => page.evaluate(() => devicePixelRatio)).toBe(scale);
    await checkPanes(page);
    await expect(input).toBeFocused();
    await expect(input).toHaveText("保留草稿");
    await page.getByRole("button", { name: "最大化工作台" }).click();
    await page.getByRole("button", { name: "还原工作台" }).click();
    await input.click();
  }
});
