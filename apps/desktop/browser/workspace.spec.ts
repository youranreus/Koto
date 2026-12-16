import { expect, test } from "@playwright/test";
import type { View } from "../src/access.ts";
import { defaultLayout } from "../src/layout.ts";
import { serveWorkspace, view } from "./workspace.fixture.ts";

for (const colorScheme of ["light", "dark"] as const) {
  test(`desktop shell • ${colorScheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme });
    await serveWorkspace(page);
    await page.addInitScript((initial) => {
      Object.assign(window, {
        koto: {
          listen: () => () => {},
          system: async () => ({}),
          onSystem: () => () => {},
          local: async () => initial,
        },
      });
    }, view);
    await page.goto("https://desktop.invalid/index.html");
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    const sidebar = button("收起侧栏");
    await page.setViewportSize({ width: 440, height: 400 });
    await expect(sidebar).toBeVisible();
    expect((await sidebar.boundingBox())?.x).toBeGreaterThanOrEqual(80);
    await expect(page.locator("header")).toHaveCSS("-webkit-app-region", "drag");
    await expect(sidebar).toHaveCSS("-webkit-app-region", "no-drag");
    expect((await button("展开工作台").boundingBox())?.x).toBeLessThan(410);
    await page.setViewportSize({ width: 1280, height: 800 });
    await button("展开工作台").click();
    await button("打开工具").first().click();
    await page.getByRole("menuitem", { name: "会话信息" }).click();
    await button("打开工具").first().click();
    await page.getByRole("menuitem", { name: "项目信息" }).click();
    await page.getByRole("tab", { name: "项目" }).press("Alt+ArrowLeft");
    await expect(page.getByRole("tab")).toHaveText(["项目", "会话"]);
    const input = page.locator("[data-lexical-editor]");
    await input.click();
    await input.fill("尚未发送");
    await expect(input).toBeFocused();
    const divider = page.getByRole("separator", { name: "工作台" });
    const box = await divider.boundingBox();
    if (!box) throw Error("No divider");
    await page.mouse.move(box.x + 3, box.y + 30);
    await page.mouse.down();
    await page.mouse.move(box.x + 63, box.y + 30);
    await expect(divider).toHaveAttribute("aria-valuenow", "420");
    await expect(input).toBeFocused();
    await page.mouse.up();
    await page.setViewportSize({ width: 680, height: 680 });
    await expect(input).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(divider).toHaveAttribute("aria-valuenow", "420");
    await button("最大化工作台").click();
    await expect(input).toBeHidden();
    await button("还原工作台").click();
    await expect(input).toHaveText("尚未发送");
    await sidebar.click();
    await button("展开侧栏").click();
    await expect(sidebar).toBeVisible();
    await button("收起工作台").first().click();
    await expect(input).toHaveText("尚未发送");
    await button("展开工作台").click();
    const infoButton = button("项目与会话信息");
    await infoButton.click();
    await expect(page.getByRole("dialog")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(infoButton).toBeFocused();
    await infoButton.click();
    await expect(page.getByRole("dialog")).toContainText("/workspace/worktrees/sidebar");
    await input.click();
    await expect(page.getByRole("dialog")).toBeHidden();
    await expect(input).toBeFocused();
    await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
    const name = `desktop-${colorScheme}.png`;
    await page.screenshot({ path: info.outputPath(name), animations: "disabled", caret: "hide" });
    if (process.env.KOTO_COMPARE_VISUAL === "1") await expect(page).toHaveScreenshot(name);
  });
}

test("full-height sidebar (y = 0, 268/480 defaults), floating single-ring pills, Mind pill workbench toggle, and zero focus rings", async ({
  page,
}) => {
  await serveWorkspace(page);
  await page.addInitScript(
    (initial) => {
      Object.assign(window, {
        koto: {
          listen: () => () => {},
          system: async () => ({}),
          onSystem: (fn: unknown) => {
            Object.assign(window, { dispatch: fn });
            return () => {};
          },
          settings: async () => ({
            assistant: {
              displayName: "小满",
              model: "标准",
              provider: "anthropic",
              reasoningEffort: "high",
              soulMarkdown: "",
              providers: [],
              configured: false,
              status: "ready",
            },
          }),
          local: async () => initial,
        },
      });
    },
    {
      ...view,
      mode: "embedded",
      remote: false,
      machines: [{ machineId: "one", local: true, connected: true, name: "工作室" }],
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
        groups: [],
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
        tasks: {
          scope: "sample",
          stale: false,
          connected: true,
          busy: false,
          tasks: [
            {
              taskId: "t1",
              description: "",
              title: "核对壳层尺寸",
              uri: "koto://kanban/t1",
              labels: [],
              updatedAt: "2026-12-15T00:00:00Z",
              priority: "normal",
              comments: [],
              status: "todo",
            },
          ],
        },
      },
    } satisfies View,
  );
  await page.goto("https://desktop.invalid/index.html");

  // 1. Full-height sidebar starting at y = 0 with default 268px width, no full-width header above it
  const aside = page.locator("aside");
  const header = page.locator("header");
  const asideBox = await aside.boundingBox();
  const headerBox = await header.boundingBox();
  if (!asideBox || !headerBox) throw Error("Missing sidebar or floating header");
  expect(asideBox.x).toBe(0);
  expect(asideBox.y).toBe(0);
  expect(asideBox.height).toBe(800);
  expect(asideBox.width).toBe(268);
  expect(headerBox.x).toBeGreaterThanOrEqual(asideBox.width - 1);
  await expect(page.getByRole("separator", { name: "侧栏" })).toHaveAttribute(
    "aria-valuenow",
    "268",
  );

  // 2. Sidebar contains no settings / Hub / local-status blocks
  const asideText = (await aside.textContent()) ?? "";
  for (const forbidden of ["运行方式", "Hub 与多机", "本机状态", "重新检查"]) {
    expect(asideText).not.toContain(forbidden);
  }
  await expect(aside.getByRole("button", { name: "收起侧栏", exact: true })).toBeVisible();
  await expect(aside.getByRole("button", { name: "搜索会话", exact: true })).toBeVisible();
  await expect(aside.getByRole("button", { name: "新建会话", exact: true })).toBeVisible();
  await expect(aside.getByRole("button", { name: "添加项目文件夹", exact: true })).toBeVisible();
  await expect(aside.getByRole("button", { name: "刷新工作台", exact: true })).toBeVisible();
  await expect(aside.getByRole("button", { name: "设置", exact: true })).toBeVisible();

  // 3. Floating pills have no double border (border-width === 0px)
  const identityPill = page.locator("[data-identity-pill]");
  const toolsPill = page.locator("[data-tools-pill]");
  await expect(identityPill).toHaveCSS("border-top-width", "0px");
  await expect(toolsPill).toHaveCSS("border-top-width", "0px");

  // 4. Default workbench width is 480, maximized keeps 268px sidebar visible
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("展开工作台").click();
  const workbenchDivider = page.getByRole("separator", { name: "工作台" });
  await expect(workbenchDivider).toHaveAttribute("aria-valuenow", "480");
  await button("最大化工作台").click();
  expect((await aside.boundingBox())?.width).toBe(268);
  await button("还原工作台").click();

  // 5. Collapsing sidebar merges expand button into identity pill with traffic-light clearance
  await button("收起侧栏").click();
  const expand = button("展开侧栏");
  await expect(expand).toBeVisible();
  expect((await expand.boundingBox())?.x).toBeGreaterThanOrEqual(80);
  await expand.click();

  // 6. Narrow 440px viewport keeps traffic-light clearance (x >= 80px)
  await page.setViewportSize({ width: 440, height: 400 });
  expect((await button("收起侧栏").boundingBox())?.x).toBeGreaterThanOrEqual(80);
  await page.setViewportSize({ width: 1280, height: 800 });

  // 7. Mind session shows centered Mind pill, toggles task drawer, hides workbench & restores on return
  await aside.getByRole("button", { name: "小满" }).click();
  await expect(page.getByRole("tablist", { name: "工作台页签" })).toBeHidden();
  const mindPill = page.locator("[data-mind-pill]");
  await expect(mindPill).toBeVisible();
  const mindBox = await mindPill.boundingBox();
  const canvasHeaderBox = await header.boundingBox();
  if (!mindBox || !canvasHeaderBox) throw Error("Missing mind pill or canvas header");
  const pillCenter = mindBox.x + mindBox.width / 2;
  const headerCenter = canvasHeaderBox.x + canvasHeaderBox.width / 2;
  expect(Math.abs(pillCenter - headerCenter)).toBeLessThanOrEqual(24);
  await mindPill.click();
  await expect(page.getByText("核对壳层尺寸")).toBeVisible();
  await page.evaluate(() =>
    (window as unknown as { dispatch: (e: unknown) => void }).dispatch({
      kind: "command",
      command: "kanban",
    }),
  );
  await button("返回编码").click();
  await expect(page.getByRole("tablist", { name: "工作台页签" })).toBeVisible();

  // 8. Global focus ring suppression on buttons, editor, and split-pane separators
  for (const target of [
    button("收起侧栏"),
    page.locator("[data-lexical-editor]"),
    workbenchDivider,
  ]) {
    await target.focus();
    const outline = await target.evaluate((el) => {
      const style = getComputedStyle(el);
      return { style: style.outlineStyle };
    });
    expect(outline.style).toBe("none");
  }
});

test("manages a session, opts into Worktree deletion separately and preserves branch edits in a new session", async ({
  page,
}) => {
  await serveWorkspace(page);
  await page.addInitScript(
    (initial) => {
      const intents: unknown[] = [];
      let current = initial;
      Object.assign(window, {
        intents,
        koto: {
          listen: () => () => {},
          system: async () => ({}),
          onSystem: () => () => {},
          local: async (input: import("../src/access.ts").Intent) => {
            intents.push(input);
            if (input.kind === "deleteSession")
              return {
                ...current,
                revision: ++current.revision,
                notice: "会话已删除，Worktree 已保留。",
              };
            if (input.kind === "startSession")
              current = {
                ...current,
                session: undefined,
                sessionId: undefined,
                workbench: undefined,
                detail: "idle",
                composerTarget: { projectId: input.projectId },
              };
            if (input.kind === "draft") current = { ...current, composer: input };
            return { ...current, revision: ++current.revision };
          },
        },
      });
    },
    {
      ...view,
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
            worktreeId: "wt",
            settled: false,
            updatedAt: "2026-12-15T01:01:01Z",
          },
        ],
      },
      harnesses: [
        {
          id: "codex",
          name: "Codex",
          models: [{ id: "one", name: "标准", levels: [{ value: "high", label: "high" }] }],
        },
      ],
      workspaceOptions: {
        path: "/workspace/koto",
        projectId: "repo",
        git: true,
        branches: ["main"],
        worktrees: [],
      },
    } as View,
  );
  await page.goto("https://desktop.invalid/index.html");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  async function remove() {
    await button("管理恢复工作台").click();
    await page.getByRole("menuitem", { name: "永久删除会话…" }).click();
  }
  const writes = () =>
    page.evaluate(() =>
      (window as unknown as { intents: { kind: string }[] }).intents.filter(
        (i) => !["read", "loadSessions"].includes(i.kind),
      ),
    );
  await remove();
  await expect(page.getByRole("checkbox")).not.toBeChecked();
  await button("取消").click();
  expect(await writes()).toEqual([]);
  await remove();
  await page.getByRole("checkbox").check();
  await button("确认删除并移除 Worktree").click();
  await expect.poll(writes).toEqual([
    {
      kind: "deleteSession",
      confirmed: true,
      confirmedWorktreeId: "wt",
      sessionId: "session",
      projectId: "repo",
      targetKey: "desktop",
    },
  ]);
  await expect(
    page.getByRole("status").filter({ hasText: "会话已删除，Worktree 已保留。" }),
  ).toBeVisible();
  await button("新建会话").click();
  await page.getByRole("button", { name: /Koto ·/ }).click();
  await page.getByRole("button", { name: "模型与思考深度", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Codex" }).hover();
  await page.getByRole("menuitemradio", { name: "标准" }).hover();
  await page.getByRole("menuitemradio", { name: "高" }).click();
  await page.locator("[data-workspace-trigger]").click();
  await page.getByRole("menuitem", { name: "新建 Worktree" }).click();
  await page.getByLabel("分支名").fill("feature/x");
  await page.getByLabel("首条消息").fill("第一条");
  await expect
    .poll(async () => (await writes()).at(-1))
    .toMatchObject({
      kind: "draft",
      model: "one",
      thinkingLevel: "high",
      createWorktree: { branch: "feature/x", createBranch: true },
      prompt: "第一条",
    });
});

test("strategy saves leave other choices and send available", async ({ page }) => {
  await serveWorkspace(page);
  await page.addInitScript(
    (initial) => {
      const actions: string[] = [];
      Object.assign(window, {
        actions,
        koto: {
          listen: () => () => {},
          system: async () => ({}),
          onSystem: () => () => {},
          local: async (input: import("../src/access.ts").Intent) => {
            actions.push(input.kind);
            if (input.kind === "strategy") await new Promise(() => {});
            return initial;
          },
        },
      });
    },
    {
      ...view,
      strategy: {
        harnessId: "codex",
        model: "one",
        runtimeMode: "approval-required",
        levels: [
          { value: "high", label: "high" },
          { value: "future-level", label: "future-level" },
        ],
        settled: false,
      },
      harnesses: [{ id: "codex", name: "Codex", models: [{ id: "one", name: "标准" }] }],
    } as View,
  );
  await page.goto("https://desktop.invalid/index.html");
  await page.getByLabel("继续会话").fill("保留这条消息");
  const mode = page.getByRole("combobox", { name: "执行权限" });
  await expect(mode.locator("svg")).toHaveCount(2);
  await expect(mode).not.toContainText("▼");
  await mode.click();
  await expect(page.getByRole("option").locator("svg").first()).toBeVisible();
  await expect(page.getByRole("option").filter({ has: page.locator("svg") })).toHaveCount(4);
  await page.getByRole("option", { name: "自动执行" }).click();
  const cascade = page.getByRole("button", { name: "模型与思考深度", exact: true });
  await expect(cascade).toBeEnabled();
  await cascade.click();
  await page.getByRole("menuitemradio", { name: "标准" }).hover();
  await expect(page.getByRole("menuitemradio", { name: "其他档位" })).toBeVisible();
  await page.getByRole("menuitemradio", { name: "高" }).click();
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { actions: string[] }).actions.slice(-3)))
    .toEqual(["strategy", "strategy", "prompt"]);
});

test("one assistant surface handles shell commands, native task links, streaming, source safety and explicit retry", async ({
  page,
}) => {
  await serveWorkspace(page);
  await page.addInitScript(
    (initial) => {
      const actions: string[] = [];
      const state: NonNullable<View["assistant"]> = initial.assistant;
      Object.assign(window, {
        actions,
        koto: {
          listen: () => () => {},
          system: async (input: unknown) => Object.assign(window, { menu: input }) && {},
          onSystem: (fn: unknown) => {
            Object.assign(window, { command: fn });
            return () => {};
          },
          local: async (input: import("../src/access.ts").Intent) => {
            if (input.kind === "assistant") {
              const a = input.action;
              actions.push(a.kind);
              if (a.kind === "draft") state.draft.text = a.text;
              if (a.kind === "interrupt") {
                state.groups.push({
                  role: "assistant",
                  finalReplyId: "final",
                  messages: [
                    {
                      sessionId: "s",
                      turnId: "active",
                      messageId: "final",
                      role: "assistant",
                      status: "complete",
                      text: "**正在核对…**完成",
                      reasoning: "查看资料",
                      attachments: [],
                      references: [],
                      createdAt: "2026-12-15T00:00:01Z",
                    },
                  ],
                });
                state.stream = undefined;
                state.status = undefined;
              }
              if (a.kind === "retry") state.pending = undefined;
            }
            if (input.kind === "task" && input.action.kind === "attach") {
              actions.push("attach");
              state.draft.references = [{ uri: "koto://kanban/t" }];
            }
            return { ...initial, revision: ++initial.revision };
          },
        },
      });
    },
    {
      ...view,
      assistantName: "小满",
      assistant: {
        connected: true,
        busy: false,
        checked: true,
        status: "running",
        unknown: undefined,
        failed: undefined,
        pinnedFocus: [],
        draft: { text: "更新的草稿", references: [], attachments: [] },
        groups: [
          {
            role: "user",
            messages: [
              {
                messageId: "older",
                sessionId: "s",
                role: "user",
                text: "历史附件",
                attachments: [{ filename: "notes.txt", mimeType: "text/plain", sizeBytes: 12 }],
                references: [],
                createdAt: "2026-10-01T00:00:00Z",
              },
            ],
          },
          {
            role: "assistant",
            messages: [
              {
                messageId: "tool",
                sessionId: "s",
                role: "tool",
                status: "error",
                text: "**执行异常**",
                attachments: [],
                references: [],
                createdAt: "2026-12-15T00:00:00Z",
              },
              {
                messageId: "first",
                sessionId: "s",
                role: "assistant",
                text: "已完成 ~~检查~~",
                attachments: [],
                references: ["koto://session/deleted"],
                createdAt: "2026-12-15T00:00:00Z",
              },
            ],
            finalReplyId: "first",
          },
        ],
        stream: { turnId: "active", text: "**正在核对…**", reasoning: "查看资料" },
        pending: {
          clientActionId: "old",
          input: {
            text: "先前的消息",
            attachments: [{ id: "file", filename: "原图.png", sizeBytes: 16 }],
            references: [],
          },
        },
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
        tasks: {
          scope: "s",
          stale: false,
          connected: true,
          busy: false,
          tasks: [
            {
              taskId: "t",
              description: "",
              title: "跟踪发布",
              uri: "koto://kanban/t",
              labels: [],
              updatedAt: "2026-12-15T00:00:00Z",
              priority: "normal",
              comments: [],
              status: "todo",
            },
          ],
        },
      },
    } satisfies View,
  );
  await page.goto("https://desktop.invalid/index.html");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await expect(button("交接会话")).toBeVisible();
  const invoke = (event: import("../src/system-types.ts").SystemEvent) =>
    page.evaluate(
      (v) => (window as unknown as { command: (e: unknown) => void }).command(v),
      event,
    );
  await invoke({ kind: "command", command: "assistant" });
  const transcript = page.getByLabel("消息记录");
  await expect(transcript.locator("strong").filter({ hasText: "正在核对…" })).toBeVisible();
  await expect(transcript.locator("del")).toHaveText("检查");
  await expect(transcript.getByText("notes.txt · 12 字节")).toBeVisible();
  await expect(transcript.getByRole("button", { name: "工具操作" })).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  await expect(transcript.getByText("执行异常")).toBeVisible();
  const thought = transcript.getByRole("button", { name: "思考过程" });
  await thought.click();
  await thought.click();
  const live = await transcript
    .locator("[data-message-id]")
    .filter({ hasText: "正在核对…" })
    .elementHandle();
  await button("停止小满回复").click();
  await expect(thought).toHaveAttribute("aria-expanded", "true");
  expect(await live?.evaluate((node) => node.isConnected)).toBe(true);
  await button("来源不可用").click();
  await expect(page.getByRole("alert")).toContainText("来源已失效");
  await button("关闭提示").click();
  await button("重新发送").click();
  await expect(button("确认重发")).toBeVisible();
  await button("确认重发").click();
  await expect(page.getByLabel("发送给小满")).toHaveText("更新的草稿");
  const paste = (suffix: string) =>
    page.getByLabel("发送给小满").evaluate((editor, extra) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "x".repeat(32 * 1024) + extra);
      return editor.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }),
      );
    }, suffix);
  expect(await paste("")).toBe(true);
  expect(await paste("好")).toBe(false);
  await expect(page.getByLabel("发送给小满")).toHaveText("更新的草稿");
  await button("任务抽屉").click();
  await expect(page.getByText("跟踪发布")).toBeVisible();
  await invoke({ kind: "kanban", taskId: "t" });
  await expect(page.getByLabel("标题")).toHaveValue("跟踪发布");
  await button("转入小满").click();
  await expect(button("移除引用")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as { actions: string[] }).actions)).toEqual([
    "interrupt",
    "retry",
    "pasteText",
    "attach",
  ]);
});

for (const sendKey of ["Enter", "Meta+Enter"]) {
  test(`Lexical accepts current file and skill candidates and defers to system panels and Chinese composition • ${sendKey}`, async ({
    page,
  }) => checkLexical(page, sendKey));
}
async function checkLexical(page: import("@playwright/test").Page, sendKey: string) {
  await serveWorkspace(page);
  await page.addInitScript((initial) => {
    const sent: string[] = [];
    Object.assign(window, {
      sent,
      koto: {
        listen: () => () => {},
        system: async () => ({}),
        onSystem: (listener: unknown) => {
          Object.assign(window, { listener });
          return () => {};
        },
        complete: async (input: import("../src/access.ts").CompletionQuery) => {
          if (
            input.targetKey !== "desktop" ||
            input.sessionId !== "session" ||
            input.projectId !== "repo"
          )
            throw Error("wrong target");
          if (input.kind === "skill" && input.query === "rev")
            return [{ label: "review", token: "$review" }];
          if (input.query === "old")
            await new Promise<void>((resolve) => Object.assign(window, { first: resolve }));
          return [{ label: input.query, token: `[${input.query}](src/${input.query})` }];
        },
        local: async (input: import("../src/access.ts").Intent) => {
          if (input.kind === "prompt") sent.push(input.prompt);
          return initial;
        },
      },
    });
  }, view);
  await page.goto("https://desktop.invalid/index.html");
  const edit = page.getByLabel("继续会话");
  await edit.click();
  await page.keyboard.insertText("@old");
  await page.waitForFunction(() => "first" in window);
  await page.keyboard.insertText("er");
  await expect(page.getByRole("option", { name: "older" })).toBeVisible();
  await page.evaluate(() => (window as unknown as { first: () => void }).first());
  await edit.press("Enter");
  await expect(edit).toHaveText("[older](src/older) ");
  await page.keyboard.insertText("$rev");
  await page.getByRole("option", { name: "review" }).click();
  await expect(edit).toHaveText("[older](src/older) $review ");
  const panel = (open: boolean) =>
    page.evaluate((open) => {
      // No task boundary between the native notification and a key returning
      // to the window. Probe outside the editor so its Enter handler cannot mask a stale guard.
      (window as unknown as { listener: (v: unknown) => void }).listener({ kind: "panel", open });
      return ["Enter", "Escape"].map((key) => {
        const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
        document.body.dispatchEvent(event);
        return event.defaultPrevented;
      });
    }, open);
  expect(await panel(true)).toEqual([true, true]);
  await edit.press("Enter");
  expect(await panel(false)).toEqual([false, false]);
  await expect(edit).toBeFocused();
  await edit.dispatchEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true });
  const sent = () => page.evaluate(() => (window as unknown as { sent: string[] }).sent);
  expect(await sent()).toEqual([]);
  await edit.press(sendKey);
  await expect.poll(sent).toEqual(["[older](src/older) $review "]);
}

test("coding transcript preserves manual steps and routes only safe links and quotes", async ({
  page,
}) => {
  await serveWorkspace(page);
  await page.addInitScript((initial) => {
    const actions: unknown[] = [];
    Object.assign(window, {
      actions,
      koto: {
        listen: (send: (v: View) => void) => {
          Object.assign(window, { publish: send });
          return () => {};
        },
        onSystem: () => () => {},
        system: async (action: { kind: string }) => {
          if (action.kind !== "menu") actions.push(action);
          return {};
        },
        local: async (action: { kind: string }) => {
          if (action.kind !== "read") actions.push(action);
          return initial;
        },
      },
    });
  }, view);
  await page.goto("https://desktop.invalid/index.html");
  await expect(page.getByText("恢复工作台", { exact: true }).first()).toBeVisible();
  const rows = [
    { kind: "step", id: "tool", text: "读取目录", status: "running" },
    {
      kind: "assistant",
      id: "result",
      seq: 2,
      text: "**结果** [文档](https://example.org/) [页面](koto://enroll/bad) [拒绝](javascript:alert(1))\n\n```ts\nconst item = 3;\n```",
    },
  ] as const;
  const update = async (next: View) =>
    page.evaluate((v) => (window as unknown as { publish: (v: View) => void }).publish(v), next);
  await update({ ...view, revision: 2, rows });
  const transcript = page.getByLabel("消息记录");
  await expect(transcript.locator("strong")).toHaveText("结果");
  await expect(transcript.locator("pre code span").first()).toBeVisible();
  const step = transcript.getByRole("button", { name: "读取目录" });
  await expect(step).toHaveAttribute("aria-expanded", "true");
  await step.click();
  await step.click();
  await update({ ...view, revision: 3, rows: [{ ...rows[0], status: "success" }, rows[1]] });
  await expect(step).toHaveAttribute("aria-expanded", "true");
  await expect(transcript.getByRole("button", { name: "拒绝" })).toHaveCount(0);
  await transcript.getByText("文档").click();
  await transcript.getByText("页面").click();
  await expect(page.getByRole("alert")).toContainText("来源");
  await transcript.getByRole("button", { name: "引用" }).click();
  expect(await page.evaluate(() => (window as unknown as { actions: unknown[] }).actions)).toEqual([
    { kind: "web", targetKey: "desktop", url: "https://example.org/" },
    { kind: "quoteMessage", projectId: "repo", sessionId: "session", seq: 2, targetKey: "desktop" },
  ]);
});

test("long coding sessions keep the reading anchor while composing and prepending history", async ({
  page,
}) => {
  await serveWorkspace(page);
  const rows = Array.from({ length: 160 }, (_, index) => ({
    kind: "assistant" as const,
    id: String(index),
    text: `第 ${index} 条回复\n\n${"正文 ".repeat(index % 10)}`,
  }));
  await page.addInitScript(
    (state) => {
      Object.assign(window, {
        koto: {
          listen: (send: (v: View) => void) => {
            Object.assign(window, { publish: send });
            return () => {};
          },
          onSystem: () => () => {},
          system: async () => ({}),
          local: async () => state,
        },
      });
    },
    { ...view, rows },
  );
  await page.goto("https://desktop.invalid/index.html");
  const viewport = page.getByLabel("消息记录");
  await expect(viewport.locator('[data-message-id="159"]')).toBeInViewport();
  await expect(viewport.locator('[data-message-id="0"]')).toHaveCount(0);
  await viewport.evaluate((node) => {
    node.scrollTop -= 500;
  });
  const back = page.getByRole("button", { name: "回到底部" });
  await expect(back).toBeVisible();
  const marker = await viewport.evaluate((node) => {
    const top = node.getBoundingClientRect().top;
    const row = Array.from(node.querySelectorAll("[data-message-id]")).find(
      (e) => e.getBoundingClientRect().top >= top,
    );
    return { id: row?.getAttribute("data-message-id"), y: row?.getBoundingClientRect().top };
  });
  if (!marker.id || !marker.y) throw Error("missing anchor");
  await page.locator("[data-lexical-editor]").fill("新草稿");
  const next: View = {
    ...view,
    revision: 2,
    rows: [
      { id: "old", kind: "user", text: "先前的指令" },
      ...rows,
      { id: "live", kind: "assistant", text: "**回复正在更新", status: "running" },
    ],
  };
  await page.evaluate(
    (v) => (window as unknown as { publish: (v: View) => void }).publish(v),
    next,
  );
  const anchor = viewport.locator(`[data-message-id="${marker.id}"]`);
  await expect
    .poll(async () => Math.abs(((await anchor.boundingBox())?.y ?? 0) - (marker.y ?? 0)))
    .toBeLessThan(3);
  await back.click();
  await expect(viewport.locator('[data-message-id="live"]')).toBeInViewport();
  await expect(page.locator("[data-lexical-editor]")).toHaveText("新草稿");
});

test("routes files through the session, keeps independent tab history and restores only pinned locations", async ({
  page,
}) => {
  await serveWorkspace(page);
  await page.addInitScript(
    (initial) => {
      const log: unknown[] = [];
      const workbench = initial.workbench;
      if (!workbench) throw Error();
      const saved = sessionStorage.getItem("layout");
      if (saved) workbench.layout = JSON.parse(saved);
      Object.assign(window, {
        log,
        koto: {
          listen: () => () => {},
          system: async () => ({}),
          onSystem: (handler: (e: unknown) => void) => {
            const open = () => handler({ kind: "command", command: "files" });
            window.addEventListener("file-menu", open);
            return () => window.removeEventListener("file-menu", open);
          },
          local: async (intent: import("../src/access.ts").Intent) => {
            if (intent.kind === "layout")
              sessionStorage.setItem("layout", JSON.stringify(intent.layout));
            return { ...initial, revision: ++initial.revision };
          },
          files: async (request: import("../src/file-access.ts").FileRequest) => {
            log.push(request);
            if (
              request.scope !== workbench.scope ||
              request.sessionId !== "session" ||
              request.targetKey !== "desktop"
            )
              throw Error();
            if (request.kind === "cancelRead") return { kind: "cancelled" };
            if (request.kind === "list")
              return {
                kind: "list",
                entries:
                  request.path === "."
                    ? [
                        { directory: true, name: "src" },
                        { directory: false, name: "b.ts" },
                      ]
                    : [{ directory: false, name: "a.ts" }],
              };
            if (request.kind === "search") {
              const match = request.query === "Change" && request.mode === "text";
              return {
                kind: "search",
                matches: match
                  ? [{ line: 402, lineByteOffset: 84005, path: "src/a.ts", text: "Change" }]
                  : [],
                truncated: match,
              };
            }
            const text = `${"line\n".repeat(401)}Begin${"你".repeat(28000)}Change\n${"end\n".repeat(500)}`;
            return {
              kind: "read",
              document: {
                kind: "text",
                path: request.path,
                text,
                revision: "rev1",
                byteLength: text.length,
              },
            };
          },
        },
      });
    },
    {
      ...view,
      rows: [
        {
          kind: "assistant",
          text: "[查看源码](/workspace/worktrees/sidebar/src/a.ts#L402) [查看目录](src/) [临时预览](c.ts)",
          id: "message",
        },
      ],
    },
  );
  await page.goto("https://desktop.invalid/index.html");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await expect(button("浏览会话文件")).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("file-menu")));
  await button("引用 src").click();
  await expect(page.locator("[data-lexical-editor]")).toContainText("[src](src/)");
  await button("查看目录").click();
  await expect(button("打开 src")).toHaveAttribute("aria-expanded", "true");
  await expect(button("查看源码").locator("img")).toHaveCount(2);
  await button("引用 src/a.ts").click();
  await expect(page.locator("[data-lexical-editor]")).toContainText("[a.ts](src/a.ts)");
  await button("按路径").click();
  const search = page.getByRole("textbox", { name: "搜索文件" });
  await search.fill("change");
  await expect(page.getByText("没有匹配的文件")).toBeVisible();
  await search.fill("Change");
  await expect(page.getByText("仅显示部分结果，请缩小搜索范围。")).toBeVisible();
  await button("打开 src/a.ts").click({ modifiers: ["Meta"] });
  await button("更多操作").click();
  await expect(page.getByRole("menuitem", { name: "在 Finder 中显示" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect
    .poll(() => page.locator(".cm-scroller").evaluate((el) => el.scrollLeft))
    .toBeGreaterThan(200000);
  await button("清除").click();
  await button("打开 b.ts").click();
  const tabs = page.getByRole("tab");
  await expect(tabs).toHaveText(["a.ts", "b.ts"]);
  await page.getByRole("tab", { name: "b.ts" }).dblclick();
  await button("查看源码").click();
  await expect(page.locator(".cm-scroller")).toHaveCSS("overflow-y", "auto");
  await expect(page.locator(".cm-line").filter({ hasText: "Begin" })).toBeVisible();
  await expect(tabs).toHaveText(["a.ts", "b.ts"]);
  await expect
    .poll(() => page.evaluate(() => sessionStorage.getItem("layout")))
    .toContain('"line":402');
  await page.getByRole("tab", { name: "b.ts" }).press("Alt+ArrowLeft");
  await page.getByRole("tab", { name: "a.ts" }).click();
  await button("收起侧栏").click();
  await button("临时预览").click();
  await expect(tabs).toHaveText(["b.ts", "a.ts", "c.ts"]);
  await page.reload();
  await expect(tabs).toHaveText(["b.ts", "a.ts"]);
  await expect(page.getByRole("tab", { selected: true })).toHaveText("a.ts");
  await expect(button("展开侧栏")).toBeVisible();
  await expect(page.locator(".cm-line").filter({ hasText: "Begin" })).toBeVisible();
  await Promise.all([
    page.waitForEvent("load"),
    page.locator(".cm-scroller").evaluate((scroller) => {
      scroller.scrollTop = 4000;
      scroller.dispatchEvent(new Event("scroll"));
      window.location.reload();
    }),
  ]);
  const scroller = page.locator(".cm-scroller");
  await expect
    .poll(() => scroller.evaluate((el) => Math.abs(el.scrollTop - 4000)))
    .toBeLessThan(25);
  await expect(page.locator(".cm-line").filter({ hasText: "Begin" })).toHaveCount(0);
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, "log")))
    .toContainEqual(expect.objectContaining({ path: "src/a.ts", revision: "rev1" }));
  await button("打开工具").first().click();
  await page.getByRole("menuitem", { name: "项目信息" }).click();
  await page.getByRole("tab", { name: "a.ts" }).click();
  await button("更多操作").click();
  await page.getByRole("menuitem", { name: "关闭全部文件" }).click();
  await expect(tabs).toHaveText(["项目"]);
});

test("repeated same-path links after 64 visits move to the new line and denied files cannot open externally", async ({
  page,
}) => {
  await serveWorkspace(page);
  await page.addInitScript(
    (initial) => {
      Object.assign(window, {
        koto: {
          listen: () => () => {},
          system: async () => ({}),
          local: async () => ({ ...initial, revision: ++initial.revision }),
          files: async (request: { path: string }) =>
            request.path === "blocked.ts"
              ? { kind: "error", message: "无法读取" }
              : {
                  kind: "read",
                  document: {
                    path: request.path,
                    kind: "text",
                    revision: "same",
                    text: Array.from({ length: 800 }, (_, n) => `row ${n + 1}`).join("\n"),
                    byteLength: 5000,
                  },
                },
        },
      });
    },
    {
      ...view,
      remote: false,
      rows: [{ kind: "assistant", text: "[阅读](read.ts#L511) [拒绝](blocked.ts)", id: "r" }],
      workbench: {
        scope: "e".repeat(64),
        layout: {
          ...defaultLayout(),
          right: { size: 510, mode: "split" },
          pinned: ["file:one"],
          selected: "file:one",
          files: [
            {
              id: "file:one",
              history: Array.from({ length: 64 }, () => ({
                path: "read.ts",
                line: 1,
                revision: "same",
              })),
              index: 63,
            },
          ],
        },
      },
    },
  );
  await page.goto("https://desktop.invalid/index.html");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await expect(page.getByText("row 1", { exact: true })).toBeInViewport();
  await button("阅读").click();
  await expect(page.getByText("row 511", { exact: true })).toBeInViewport();
  await button("更多操作").click();
  await expect(page.getByRole("menuitem", { name: "在 Finder 中显示" })).not.toHaveAttribute(
    "data-disabled",
    "",
  );
  await page.keyboard.press("Escape");
  await button("拒绝").click();
  await expect(button("重新打开")).toBeVisible();
  await button("更多操作").click();
  await expect(page.getByRole("menuitem", { name: "在 Finder 中显示" })).toHaveAttribute(
    "data-disabled",
    "",
  );
  await expect(page.getByRole("menuitem", { name: "用 VS Code 打开" })).toHaveAttribute(
    "data-disabled",
    "",
  );
});

test("directory links select a distant row and report deletion on revisit", async ({ page }) => {
  await serveWorkspace(page);
  await page.addInitScript(
    (initial) => {
      let removed = false;
      Object.assign(window, {
        koto: {
          listen: () => () => {},
          system: async () => ({}),
          local: async () => ({ ...initial, revision: ++initial.revision }),
          files: async ({ path }: { path: string }) => {
            const entries = Array.from({ length: 90 }, (_, n) => ({
              name: String(n),
              directory: false,
            }));
            if (!removed) entries.push({ name: "target", directory: true });
            removed = true;
            return { kind: "list", entries: path === "." ? entries : [] };
          },
        },
      });
    },
    { ...view, rows: [{ kind: "assistant", text: "[跳转](target/)", id: "folder" }] },
  );
  await page.goto("https://desktop.invalid/index.html");
  const link = page.getByRole("button", { name: "跳转", exact: true });
  await link.click();
  const row = page.getByRole("button", { name: "打开 target", exact: true });
  await expect(row).toBeInViewport();
  await expect(row).toHaveAttribute("aria-current", "true");
  await link.click();
  await expect(page.getByText("目录不存在或已移除。")).toBeInViewport();
  await expect(row).toHaveCount(0);
});
test("leaving a pending read cancels its ID and discards late handles", async ({ page }) => {
  await serveWorkspace(page);
  await page.addInitScript(
    (initial) => {
      const calls: unknown[] = [];
      Object.assign(window, {
        calls,
        koto: {
          listen: () => () => {},
          system: async () => ({}),
          local: async () => ({ ...initial, revision: ++initial.revision }),
          files: async (request: { kind: string }) => {
            calls.push(request);
            if (request.kind === "read") {
              await new Promise<void>((resolve) => Object.assign(window, { releaseRead: resolve }));
              return { kind: "read", document: { kind: "utf8", url: "stale", path: "long.ts" } };
            }
            return { kind: "list", entries: [] };
          },
        },
      });
    },
    { ...view, rows: [{ kind: "assistant", text: "[阅读](long.ts)", id: "long" }] },
  );
  await page.goto("https://desktop.invalid/index.html");
  await page.getByRole("button", { name: "阅读", exact: true }).click();
  await expect(page.getByText("正在打开文件…")).toBeVisible();
  await page.getByRole("tab", { name: "long.ts" }).hover();
  await page.getByRole("button", { name: "关闭 long.ts", exact: true }).click();
  await expect(page.locator("[data-workbench-empty]")).toBeVisible();
  const calls = await page.evaluate(async () => {
    window.fetch = async () => {
      Reflect.get(window, "calls").push("fetch");
      throw Error();
    };
    Reflect.get(window, "releaseRead")();
    await new Promise((resolve) => setTimeout(resolve, 0));
    return Reflect.get(window, "calls");
  });
  const id = calls[0].readId;
  expect(id).toBeTruthy();
  expect(calls).toContainEqual(expect.objectContaining({ kind: "cancelRead", readId: id }));
  expect(calls).not.toContain("fetch");
});
test("session diff uses the pinned workspace, restores progress and confirms exact Git writes", async ({
  page,
}) => {
  await serveWorkspace(page);
  const patch =
    "diff --git a/main.ts b/main.ts\n--- a/main.ts\n+++ b/main.ts\n@@ -1 +1 @@\n-before\n+after\n";
  await page.addInitScript(
    ({ initial, patch }) => {
      const workbench = initial.workbench;
      if (!workbench) throw Error();
      const layout = sessionStorage.getItem("layout");
      if (layout) workbench.layout = JSON.parse(layout);
      let count = 0;
      Object.assign(window, {
        koto: {
          listen: () => () => {},
          system: async () => ({}),
          onSystem: (callback: (event: unknown) => void) => {
            const open = () => callback({ kind: "command", command: "diff" });
            window.addEventListener("open-review", open);
            return () => window.removeEventListener("open-review", open);
          },
          local: async (input: import("../src/access.ts").Intent) => {
            if (input.kind === "layout")
              sessionStorage.setItem("layout", JSON.stringify(input.layout));
            return { ...initial, revision: ++initial.revision };
          },
          files: async () => ({}),
          diff: async (input: import("../src/diff-access.ts").DiffRequest) => {
            if (
              input.scope !== workbench.scope ||
              input.targetKey !== initial.targetKey ||
              input.sessionId !== initial.sessionId
            )
              throw Error();
            const diffHash = sessionStorage.getItem("changed") ? "d2" : "d1";
            if (input.kind === "summary")
              return {
                kind: "summary",
                reviewId: String(++count),
                summary: {
                  branch: "feature",
                  baseRef: input.baseRef,
                  branchRefs: ["refs/heads/main", "refs/heads/feature"],
                  sessionId: "session",
                  isGitRepository: true,
                  cwd: "/workspace/worktrees/sidebar",
                  workspaceVersion: sessionStorage.getItem("old")
                    ? "a".repeat(64)
                    : `git-review-v2:${"b".repeat(64)}`,
                  stagedCount: 1,
                  unstagedCount: 1,
                  totalAdditions: 1,
                  totalDeletions: 1,
                  files: [
                    {
                      path: "main.ts",
                      status: "modified",
                      unstaged: true,
                      staged: true,
                      untracked: true,
                      actionVersion: "v1",
                      diffHash,
                      unstagedHash: "d1",
                      additions: 1,
                      deletions: 1,
                    },
                  ],
                },
              };
            if (input.kind === "inline" && input.diffHash === "historic")
              return { kind: "patch", patch: { patch } };
            if (input.kind === "patch")
              return {
                kind: "patch",
                patch: {
                  sessionId: "session",
                  path: input.path,
                  scope: input.range,
                  diffHash,
                  patch,
                },
              };
            if (input.kind === "close") return { kind: "closed" };
            sessionStorage.setItem("write", JSON.stringify(input));
            if (input.kind === "commit")
              return {
                kind: "error",
                message: "未确认推送成功。提交可能已完成，请核对分支和远程仓库。",
              };
            return { kind: "closed" };
          },
        },
      });
    },
    {
      initial: {
        ...view,
        rows: [
          { id: "diff", kind: "assistant", text: `\x60\x60\x60diff\n${patch}\x60\x60\x60` },
          {
            id: "change",
            kind: "step",
            text: "工作区变更",
            status: "success",
            changes: ["main.ts"],
            diffHash: "historic",
          },
        ],
      } as View,
      patch,
    },
  );
  await page.goto("https://desktop.invalid/index.html");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const inline = page.locator("article details").first();
  await inline.locator("summary").click();
  await expect(inline.getByText("after", { exact: true })).toBeVisible();
  await page.getByText("变更文件", { exact: true }).click();
  await button("main.ts").click();
  await expect(page.locator('[data-message-id="change"] diffs-container')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event("open-review")));
  // A restart immediately after marking must not depend on an idle timer.
  await button("标记已审阅").click();
  await expect(page.getByText("已审阅 1/1")).toBeVisible();
  await page.reload();
  await expect(page.getByText("已审阅 1/1")).toBeVisible();
  await page.getByRole("button", { name: "选择审阅范围" }).click();
  await page.getByRole("menuitem", { name: /与 main 比较/ }).click();
  await expect(page.getByText("已审阅 0/1")).toBeVisible();
  await expect(button("提交…")).toHaveCount(0);
  await expect(button("暂存")).toHaveCount(0);
  await page.getByRole("button", { name: "选择审阅范围" }).click();
  await page.getByRole("menuitem", { name: /全部未提交/ }).click();
  await expect(page.getByText("已审阅 1/1")).toBeVisible();
  await button("丢弃更改…").click();
  await expect(page.getByRole("dialog")).toContainText("main.ts");
  await expect(page.getByRole("dialog")).toContainText("已暂存和未暂存");
  await expect(page.getByRole("dialog")).toContainText("恢复到上次提交的版本", { timeout: 1500 });
  await button("取消").click();
  const write = () => page.evaluate(() => JSON.parse(sessionStorage.getItem("write") ?? "null"));
  expect(await write()).toBeNull();
  await button("丢弃更改…").click();
  await button("确认丢弃").click();
  expect(await write()).toMatchObject({ path: "main.ts", action: "discard", confirmed: true });
  await page.getByRole("button", { name: "更多审阅操作" }).click();
  await page.getByRole("menuitem", { name: "提交…" }).click();
  await page.getByLabel("提交说明").fill("更新");
  await page.getByRole("switch", { name: "暂存全部变更" }).click();
  await page.getByRole("switch", { name: "提交后推送" }).click();
  await button("确认提交并推送").click();
  expect(await write()).toMatchObject({
    kind: "commit",
    stageAll: true,
    message: "更新",
    push: true,
    confirmed: true,
  });
  await expect(page.getByText(/未确认推送成功/)).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem("changed", "yes"));
  await page.reload();
  await expect(page.getByText("已审阅 0/1")).toBeVisible();
  await page.evaluate(() => sessionStorage.setItem("old", "yes"));
  await page.getByRole("button", { name: "更多审阅操作" }).click();
  await page.getByRole("menuitem", { name: "刷新变更" }).click();
  await expect(page.getByText("无法确认版本，仅可查看变更。")).toBeVisible();
  await expect(button("标记已审阅").or(button("取消已审阅"))).toBeVisible();
  for (const label of ["暂存", "取消暂存", "丢弃更改…", "提交…"])
    await expect(button(label)).toHaveCount(0);
});

test("first click after running a command restarts only the expired terminal", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await serveWorkspace(page);
  await page.addInitScript((initial) => {
    const calls: string[] = [];
    let notify: (view: View) => void;
    initial.terminals = { dock: "right", collapsed: true, items: [] };
    Object.assign(window, {
      calls,
      koto: {
        listen: (cb: typeof notify) => {
          notify = cb;
        },
        system: async () => ({}),
        onSystem: () => () => {},
        onTerminal: () => () => {},
        local: async () => structuredClone(initial),
        terminal: async (request: import("../src/terminal-access.ts").TerminalRequest) => {
          calls.push("id" in request ? [request.kind, request.id].join(":") : request.kind);
          if (request.kind === "scripts")
            return [
              { id: "probe", name: "检查目录", command: "pwd", directory: "", custom: false },
            ];
          if (request.kind === "open") {
            notify({
              ...initial,
              revision: ++initial.revision,
              terminals: {
                dock: "right",
                collapsed: false,
                items: [{ id: "ended", status: "expired", cols: 80, rows: 24 }],
                activeId: "ended",
              },
            });
          }
        },
      },
    });
  }, view);
  await page.goto("https://desktop.invalid/index.html");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("运行操作").click();
  // Hold any exit animation so a slow runner cannot hide a missed first click.
  const dialog = page.getByRole("dialog");
  await dialog.evaluate((element) => {
    element.style.animationPlayState = "paused";
  });
  await button("运行 检查目录").click();
  const restart = button("重启");
  await expect(restart).toBeEnabled();
  const box = await restart.boundingBox();
  if (!box) throw Error("Missing restart button");
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await dialog.evaluate((element) => {
    element.style.animationPlayState = "running";
  });
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate("calls")).toEqual(["scripts", "open", "restart:ended"]);
  await expect(restart).toBeFocused();
});

test("terminal drawer moves and collapses without replacing either shell", async ({ page }) => {
  await serveWorkspace(page);
  const violations: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") violations.push(m.text());
  });
  page.on("pageerror", (m) => violations.push(m.message));
  await page.addInitScript((initial) => {
    const calls: import("../src/terminal-access.ts").TerminalRequest[] = [];
    const state: import("@koto/client-core").TerminalLayout = {
      dock: "bottom",
      collapsed: true,
      items: [],
    };
    initial.terminals = state;
    let notify: (view: View) => void;
    let data: (frame: import("../src/terminal-access.ts").TerminalFrame) => void;
    let command: (event: import("../src/system-types.ts").SystemEvent) => void;
    Object.assign(window, {
      calls,
      shortcut: () => command({ kind: "command", command: "terminal" }),
      switchTerminalSession: (away: boolean) => {
        if (!initial.workbench) throw Error("missing workspace");
        notify({
          ...initial,
          revision: ++initial.revision,
          ...(away
            ? {
                sessionId: "other",
                workbench: { ...initial.workbench, scope: "f".repeat(64) },
                backgroundTerminals: [
                  {
                    sessionId: "session",
                    scope: initial.workbench.scope,
                    items: structuredClone(state.items),
                  },
                ],
                terminals: { dock: "right", collapsed: true, items: [] },
              }
            : { terminals: structuredClone(state) }),
        });
      },
      terminalOutput: (text: string) =>
        data({
          targetKey: "desktop",
          sessionId: "session",
          scope: "e".repeat(64),
          id: state.activeId ?? "",
          data: new TextEncoder().encode(text),
        }),
      koto: {
        listen: (cb: typeof notify) => {
          notify = cb;
        },
        onSystem: (cb: typeof command) => {
          command = cb;
        },
        onTerminal: (cb: typeof data) => {
          data = cb;
          return () => {};
        },
        system: async () => ({}),
        local: async () => structuredClone(initial),
        terminal: async (r: import("../src/terminal-access.ts").TerminalRequest) => {
          calls.push(r);
          if (r.kind === "open" || (r.kind === "toggle" && !state.items.length)) {
            const id = crypto.randomUUID();
            state.items.push({ id, status: "live", cols: 80, rows: 24 });
            state.activeId = id;
            state.collapsed = false;
            setTimeout(
              () =>
                data({
                  ...r,
                  id,
                  data: new TextEncoder().encode(`hello-${state.items.length}\r\n`),
                }),
              60,
            );
          } else if (r.kind === "dock") state.dock = r.dock;
          else if (r.kind === "toggle") state.collapsed = !state.collapsed;
          else if (r.kind === "select") state.activeId = r.id;
          else return;
          notify({ ...initial, revision: ++initial.revision, terminals: structuredClone(state) });
        },
      },
    });
  }, view);
  await page.goto("https://desktop.invalid/index.html");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await expect(button("打开终端")).toBeVisible({ timeout: 2000 });
  await page.evaluate("shortcut()");
  await expect(page.locator(".xterm-rows:visible")).toContainText("hello-1");
  await button("新建终端").click();
  await expect(page.locator(".xterm-rows:visible")).toContainText("hello-2");
  await page.evaluate("terminalOutput('before\\r\\n'.repeat(50) + 'command-2')");
  await expect(page.locator(".xterm-rows:visible")).toContainText("command-2");
  await page.keyboard.press("Enter");
  await expect
    .poll(() => page.evaluate("calls.filter(r=>r.kind==='input').map(r=>r.data)"))
    .toEqual(["\r"]);
  await page.evaluate("terminalOutput('\\r\\n' + 'row\\r\\n'.repeat(100) + 'last-row')");
  const rows = page.locator(".xterm-rows:visible");
  await expect(rows).toContainText("last-row");
  await button("移到右侧").click();
  const rightTab = page.locator("[data-workbench-terminal-tab]").last();
  await expect(rightTab).toBeVisible();
  await rightTab.click({ button: "right" });
  await page.getByRole("menuitem", { name: "移到底部" }).click();
  await expect(button("移到右侧")).toBeVisible();
  await button("收起终端").first().click();
  await expect(page.locator(".xterm-rows:visible")).toHaveCount(0);
  await button("打开终端").click();
  const firstTab = page.getByRole("tab", { name: "终端 1" });
  await firstTab.click();
  await expect(page.locator(".xterm-rows:visible")).toContainText("hello-1");
  await page.evaluate("switchTerminalSession(true)");
  await expect(page.locator(".xterm-rows:visible")).toHaveCount(0);
  await page.evaluate("terminalOutput('hidden-output')");
  await page.evaluate("switchTerminalSession(false)");
  await expect(page.locator(".xterm-rows:visible")).toContainText("hidden-output");
  await expect(page.locator(".xterm-rows:visible")).toContainText("hello-1");
  await page.keyboard.type("test");
  await expect
    .poll(() => page.evaluate("calls.filter(r=>r.kind==='input').map(r=>r.data).join('')"))
    .toEqual("\rtest");
  expect(await page.evaluate("calls.some(r=>r.kind==='resize')")).toEqual(true);
  await firstTab.hover();
  await button("关闭终端 1").click();
  expect(await page.evaluate("calls.filter(r=>r.kind==='close').map(r=>r.id)")).toEqual([
    await page.evaluate("calls.filter(r=>r.kind==='select').at(-1).id"),
  ]);
  expect(violations).toEqual([]);
});

test("setup, menu settings, protected Escape, cancel, retry and remove key", async ({
  page,
}, info) => {
  await serveWorkspace(page);
  await page.addInitScript((value) => {
    const violations: string[] = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      violations.push(event.effectiveDirective);
    });
    Object.assign(window, { violations });
    let initial = {
      ...value,
      needsSetup: true,
      assistantName: "小助",
      installationPath: "/Applications/KotoMac.app",
    };
    let assistant = {
      displayName: "小助",
      model: "model",
      provider: "anthropic",
      reasoningEffort: "high",
      soulMarkdown: "",
      providers: [],
      configured: true,
      status: "ready",
    };
    let fail = true;
    Object.assign(window, {
      koto: {
        listen: () => () => {},
        onSystem: (dispatch: unknown) => {
          Object.assign(window, { dispatch });
          return () => {};
        },
        system: async () => ({}),
        local: async ({ kind }: { kind: string }) => {
          if (kind === "finishSetup")
            initial = { ...initial, needsSetup: false, revision: initial.revision + 1 };
          return initial;
        },
        settings: async ({
          kind,
          patch,
        }: {
          kind: string;
          patch: { displayName?: string; apiKey?: string; apiKeyProvider?: string };
        }) => {
          if (kind === "updateAssistant") {
            if (patch.apiKeyProvider !== "anthropic") throw Error("wrong service");
            if (fail) {
              fail = false;
              throw Error("BAD_RESPONSE");
            }
            assistant = {
              ...assistant,
              displayName: patch.displayName ?? assistant.displayName,
              configured: patch.apiKey !== "",
            };
          } else if (kind !== "assistant") throw Error("Unexpected local operation");
          return { assistant };
        },
      },
    });
  }, view);
  await page.goto("https://desktop.invalid/index.html");
  const dialog = page.getByRole("dialog");
  const click = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
  const send = (event: object) =>
    page.evaluate((event) => Reflect.get(window, "dispatch")(event), event);
  await expect(dialog).toContainText("初始设置");
  await expect(page.locator("body")).toHaveAttribute("data-scroll-locked", "1");
  expect(await page.evaluate(() => Reflect.get(window, "violations"))).toEqual([]);
  await expect(page.locator("body")).toHaveCSS("overflow", "hidden");
  await click("下一步");
  await click("上一步");
  await click("跳过");
  await expect(dialog).toHaveCount(0);
  await send({ kind: "command", command: "settings" });
  await expect(dialog.getByRole("tab")).toHaveText([
    "通用",
    "小助",
    "智能体",
    "项目",
    "Hub 与多机",
  ]);
  await expect(dialog).toContainText("安装位置 · /Applications/KotoMac.app");
  await click("重新打开");
  await click("跳过");
  await page.getByRole("button", { name: "设置", exact: true }).click();
  const tab = dialog.getByRole("tab", { name: "小助" });
  await tab.click();
  await dialog.getByRole("tab", { name: "项目", exact: true }).click();
  await expect(dialog.getByRole("combobox", { name: "选择设备" })).toBeVisible();
  await dialog.getByRole("tab", { name: "Hub 与多机" }).click();
  await expect(dialog.getByText("已连接 Hub", { exact: true })).toBeVisible();
  await tab.click();
  await expect(dialog.getByRole("button", { name: "保存", exact: true })).toBeInViewport({
    ratio: 1,
  });
  const name = dialog.getByLabel("显示名");
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
    await page.screenshot({
      path: info.outputPath(`settings-${colorScheme}.png`),
      animations: "disabled",
      caret: "hide",
    });
  }
  await name.fill("临时改名");
  await name.dispatchEvent("compositionstart");
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await name.dispatchEvent("compositionend");
  await send({ kind: "panel", open: true });
  await page.keyboard.press("Escape");
  await expect(dialog).toBeVisible();
  await send({ kind: "panel", open: false });
  await click("取消");
  await send({ kind: "command", command: "settings" });
  await tab.click();
  await expect(name).toHaveValue("小助");
  const provider = dialog.getByLabel("模型服务");
  const key = dialog.getByLabel(/API Key/);
  await key.fill("fixture");
  await provider.fill("中文");
  await expect(key).toHaveValue("");
  await expect(key).toBeDisabled();
  await provider.fill("anthropic");
  await name.fill("新名字");
  await click("清除密钥");
  await click("保存");
  await expect(dialog.getByRole("alert")).toContainText("未保存");
  await expect(name).toHaveValue("新名字");
  await click("保存");
  await expect(dialog).toContainText("已保存");
  await expect(dialog).toContainText("未配置");
  await key.fill("fixture");
  await click("保存");
  await expect(dialog).toContainText("已配置");
  await expect(key).toHaveValue("");
  expect(await page.evaluate(() => Reflect.get(window, "violations"))).toEqual([]);
});

test("local setup re-probes permissions and tools, saves CLI arguments discretely and cancels a drain", async ({
  page,
}) => {
  await serveWorkspace(page);
  await page.addInitScript(
    (value) => {
      let changed = false;
      const commands: unknown[] = [];
      let stop: () => void;
      let tools = [{ harnessId: "codex", enabled: true, cliPath: "/old", cliArgs: ["--old"] }];
      Object.assign(window, {
        commands,
        koto: {
          listen: () => () => {},
          onSystem: () => () => {},
          system: async () => ({ browsers: ["com.browser"], browserId: "" }),
          local: async () => value,
          readStatus: async () => ({
            service: "enabled",
            disk: changed ? "granted" : "denied",
            automation: "unknown",
            browserCount: 1,
          }),
          settings: async (input: {
            kind: string;
            action: string;
            patch: (typeof tools)[number];
          }) => {
            commands.push(input);
            if (input.kind === "service") {
              if (input.action === "disable")
                await new Promise<void>((resolve) => {
                  stop = resolve;
                });
              if (input.action === "cancelDrain") stop();
              return {
                service: {
                  link: "absent",
                  message: input.action === "disable" ? "已取消停止" : "服务正在运行",
                  ok: input.action === "inspect",
                },
              };
            }
            if (input.kind === "probe") changed = true;
            if (input.kind === "tool") tools = [{ ...tools[0], ...input.patch }];
            return { tools, catalogStale: input.kind === "tool" };
          },
        },
      });
    },
    {
      ...view,
      remote: false,
      mode: "embedded",
      installationPath: "/tmp/隔离/KotoMac.app",
      harnesses: [
        {
          id: "codex",
          name: "Codex",
          models: [{ id: "x", name: "模型一", levels: [{ value: "high", label: "High" }] }],
        },
      ],
    },
  );
  await page.goto("https://desktop.invalid/index.html");
  const dialog = page.getByRole("dialog");
  const click = (name: string) => dialog.getByRole("button", { name, exact: true }).click();
  await page.getByRole("button", { name: "设置", exact: true }).click();
  await dialog.getByRole("radio", { name: "仅远程" }).click();
  await expect(dialog.getByRole("button", { name: "保存方式" })).toBeVisible();
  await click("还原");
  await expect(dialog).toContainText("安装位置 · /tmp/隔离/KotoMac.app");
  await click("关闭服务");
  await click("取消等待");
  await expect(dialog).toContainText("已取消停止");
  await dialog.getByRole("tab", { name: "智能体" }).click();
  await click("重新探测");
  await dialog.getByRole("combobox", { name: "默认模型" }).click();
  await page.getByRole("option", { name: "模型一" }).click();
  await dialog.getByRole("combobox", { name: "思考深度" }).click();
  await page.getByRole("option", { name: "高" }).click();
  await dialog.getByLabel("CLI 路径").fill("/tmp/cli");
  await dialog.getByLabel("启动参数").fill("--flag\na b");
  await click("保存");
  await expect(dialog).toContainText("已保存，智能体列表刷新失败，请重新探测。");
  await dialog.getByRole("tab", { name: "通用" }).click();
  await expect(dialog).toContainText("安装位置 · /tmp/隔离/KotoMac.app");
  await click("重新打开");
  await click("下一步");
  await expect(dialog).toContainText("完全磁盘访问权限 · 已允许");
  expect(await page.evaluate(() => Reflect.get(window, "commands"))).toContainEqual(
    expect.objectContaining({
      kind: "tool",
      patch: expect.objectContaining({
        defaultModel: "x",
        defaultThinkingLevel: "high",
        cliPath: "/tmp/cli",
        cliArgs: ["--flag", "a b"],
      }),
    }),
  );
});

test("remote setup can switch to local and continue without tools or disk access", async ({
  page,
}) => {
  await serveWorkspace(page);
  await page.addInitScript(
    (initial) => {
      Object.assign(window, {
        koto: {
          listen: () => () => {},
          onSystem: () => () => {},
          system: async () => ({}),
          local: async (input: import("../src/access.ts").Intent) => {
            if (input.kind === "mode" && input.mode === "embedded") {
              initial.mode = input.mode;
              initial.remote = false;
            }
            return { ...initial, revision: ++initial.revision };
          },
          readStatus: async () => ({
            service: "enabled",
            disk: "denied",
            automation: "unknown",
            browserCount: 0,
          }),
          settings: async () => ({ tools: [] }),
        },
      });
    },
    { ...view, needsSetup: true },
  );
  await page.goto("https://desktop.invalid/index.html");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("radio", { name: "应用托管" }).click();
  await expect(dialog).toContainText("本机后台服务");
  await dialog.getByRole("button", { name: "下一步" }).click();
  await expect(dialog).toContainText("完全磁盘访问权限 · 未允许");
  await expect(dialog).toContainText("尚未找到智能体");
  await dialog.getByRole("button", { name: "下一步" }).click();
  await expect(dialog.getByRole("button", { name: "添加项目文件夹" })).toBeVisible();
});

test("file and change trees restore both widths on live session switches and ignore late replies", async ({
  page,
}) => {
  await serveWorkspace(page);
  await page.setViewportSize({ width: 1660, height: 950 });
  await page.addInitScript(
    (initial) => {
      let id = "first";
      let notify: (next: View) => void;
      const scope = () => (id === "first" ? "a" : "b").repeat(64);
      const snapshot = (): View => ({
        ...initial,
        revision: ++initial.revision,
        sessionId: id,
        workbench: {
          scope: scope(),
          layout: JSON.parse(sessionStorage.getItem(scope()) ?? "null") ?? initial.workbench.layout,
        },
      });
      const pause = (name: string) =>
        new Promise<void>((resolve) => Reflect.set(window, name, resolve));
      Object.assign(window, {
        switchSession: (session: string) => {
          id = session;
          notify(snapshot());
        },
        koto: {
          listen: (fn: typeof notify) => {
            notify = fn;
            return () => {};
          },
          system: async () => ({}),
          onSystem: () => () => {},
          local: async (input: import("../src/access.ts").Intent) => {
            if (input.kind === "layout") {
              if (input.scope !== scope()) throw Error("stale layout");
              sessionStorage.setItem(input.scope, JSON.stringify(input.layout));
            }
            return snapshot();
          },
          files: async (request: import("../src/file-access.ts").FileRequest) => {
            if (request.kind === "cancelRead") return { kind: "cancelled" };
            if (request.kind === "list") {
              if (request.path === ".")
                return { kind: "list", entries: [{ name: "src", directory: true }] };
              if (request.sessionId === "second" && !("releaseDirectory" in window))
                await pause("releaseDirectory");
              return {
                kind: "list",
                entries: [
                  { name: request.sessionId === "first" ? "a.ts" : "b.ts", directory: false },
                ],
              };
            }
            if (request.kind !== "read") throw Error("unexpected file request");
            return {
              kind: "read",
              document: {
                kind: "text",
                path: request.path,
                text: "hello",
                byteLength: 5,
                revision: "r",
              },
            };
          },
          diff: async (request: import("../src/diff-access.ts").DiffRequest) => {
            if (request.kind === "close") {
              if (request.reviewId === "delayed")
                Reflect.set(window, "releasedReview", request.sessionId);
              return { kind: "closed" };
            }
            if (request.kind !== "summary") return { kind: "error", message: "未加载" };
            const delayed = request.sessionId === "second" && Reflect.get(window, "deferReview");
            if (delayed) await pause("releaseReview");
            return {
              kind: "summary",
              reviewId: delayed ? "delayed" : request.sessionId,
              summary: {
                branch: "main",
                sessionId: request.sessionId,
                isGitRepository: true,
                cwd: "/repo",
                files: [
                  {
                    path: request.sessionId === "first" ? "src/a.ts" : "src/b.ts",
                    diffHash: "v1",
                    additions: 1,
                    deletions: 0,
                    unstaged: true,
                    status: "modified",
                  },
                ],
              },
            };
          },
        },
      });
    },
    {
      ...view,
      workbench: {
        scope: "a".repeat(64),
        layout: { ...defaultLayout(), right: { mode: "split", size: 800 } },
      },
    },
  );
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const tree = page.getByRole("navigation", { name: "变更树" });
  const divider = (name: string) => page.getByRole("separator", { name, exact: true });
  await page.goto("https://desktop.invalid/index.html");
  await button("浏览会话文件").click();
  await button("打开 src").click();
  await button("打开 src/a.ts").click({ modifiers: ["Meta"] });
  await divider("文件树").press("ArrowLeft");
  await expect(divider("文件树")).toHaveAttribute("aria-valuenow", "170");
  await button("变更审阅").click();
  await tree.locator("summary").click();
  await expect(tree.getByText("a.ts")).toBeHidden();
  await divider("变更树").press("ArrowRight");
  await button("收起变更树").click();
  await page.getByRole("tab", { name: "a.ts" }).click();
  await expect(button("打开 src/a.ts")).toBeVisible();
  await expect(divider("文件树")).toHaveAttribute("aria-valuenow", "170");
  // Change the session in place. The device, target key and renderer stay the same.
  await page.evaluate("switchSession('second')");
  await expect(page.getByRole("tab", { name: "a.ts" })).toHaveCount(0);
  await button("浏览会话文件").click();
  await expect(button("打开 src")).toHaveAttribute("aria-expanded", "false");
  await button("打开 src").click();
  await page.waitForFunction(() => "releaseDirectory" in window);
  await page.evaluate("switchSession('first')");
  await expect(button("打开 src/a.ts")).toBeVisible();
  await page.evaluate("releaseDirectory()");
  await expect(divider("文件树")).toHaveAttribute("aria-valuenow", "170");
  await expect(button("打开 src")).toHaveAttribute("aria-expanded", "true");
  await expect(button("打开 src/b.ts")).toHaveCount(0);

  await page.evaluate("switchSession('second')");
  await expect(page.getByRole("tab", { name: "a.ts" })).toHaveCount(0);
  await button("浏览会话文件").click();
  await button("打开 src/b.ts").click({ modifiers: ["Meta"] });
  await expect(divider("文件树")).toHaveAttribute("aria-valuenow", "160");
  await divider("文件树").press("ArrowRight");
  await expect(divider("文件树")).toHaveAttribute("aria-valuenow", "150");
  await button("变更审阅").click();
  await expect(tree.getByText("b.ts")).toBeVisible();
  await expect(divider("变更树")).toHaveAttribute("aria-valuenow", "160");
  await divider("变更树").press("ArrowLeft");
  await expect(divider("变更树")).toHaveAttribute("aria-valuenow", "170");
  await page.evaluate(() => Reflect.set(window, "deferReview", true));
  await button("刷新变更").click();
  await page.waitForFunction(() => "releaseReview" in window);
  await page.evaluate("switchSession('first')");
  await expect(button("打开 src/a.ts")).toBeVisible();
  await expect(divider("文件树")).toHaveAttribute("aria-valuenow", "170");
  await button("变更审阅").click();
  await button("展开变更树").click();
  await expect(tree.locator("summary")).toBeVisible();
  await page.evaluate("releaseReview()");
  await page.waitForFunction(() => Reflect.get(window, "releasedReview") === "second");
  await expect(divider("变更树")).toHaveAttribute("aria-valuenow", "150");
  await expect(tree.getByText("a.ts")).toBeHidden();
  await tree.locator("summary").click();
  await expect(tree.getByText("a.ts")).toBeVisible();
  await expect(tree.getByText("b.ts")).toHaveCount(0);
  await tree.locator("summary").click();
  await button("收起变更树").click();

  await page.reload();
  await button("变更审阅").click();
  await button("展开变更树").click();
  await expect(divider("变更树")).toHaveAttribute("aria-valuenow", "150");
  await expect(tree.locator("summary")).toBeVisible();
  await expect(tree.getByText("a.ts")).toBeHidden();
  await page.getByRole("tab", { name: "a.ts" }).click();
  await expect(button("打开 src/a.ts")).toBeVisible();
  await expect(divider("文件树")).toHaveAttribute("aria-valuenow", "170");
  await button("收起目录").click();
  await button("变更审阅").click();
  await expect(tree.locator("summary")).toBeVisible();
});
