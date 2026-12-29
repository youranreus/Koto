import { expect, test } from "@playwright/test";
import type { View } from "../src/access.ts";
import { serveWorkspace, view } from "./workspace.fixture.ts";

test("welcome allows deferring setup, resuming and connecting", async ({ page }) => {
  await serveWorkspace(page);
  await page.addInitScript(
    (initial) => {
      const intents: unknown[] = [];
      Object.assign(window, {
        intents,
        koto: {
          listen: () => () => {},
          system: async () => ({}),
          onSystem: () => () => {},
          local: async (input: import("../src/access.ts").Intent) => {
            intents.push(input);
            return initial;
          },
        },
      });
    },
    {
      ...view,
      mode: "embedded",
      remote: false,
      connected: false,
      projects: [],
      projectId: undefined,
      session: undefined,
      sessionId: undefined,
      workbench: undefined,
      rows: [],
      detail: "idle",
    } satisfies View,
  );
  await page.goto("https://desktop.invalid/index.html");

  const card = page.locator("[data-welcome-card]");
  await expect(card).toBeVisible();
  await expect(card).toContainText("在这台 Mac 上开始");
  await expect(card.getByRole("button", { name: "连接本机", exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "启用本机后台服务", exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "稍后设置", exact: true })).toBeVisible();
  await card.getByRole("button", { name: "稍后设置", exact: true }).click();
  await expect(card.getByRole("button", { name: "继续设置", exact: true })).toBeVisible();
  await card.getByRole("button", { name: "继续设置", exact: true }).click();
  await card.getByRole("button", { name: "连接本机", exact: true }).click();
  await expect
    .poll(() =>
      page.evaluate(() =>
        (window as unknown as { intents: { kind: string }[] }).intents.some(
          (i) => i.kind === "connect",
        ),
      ),
    )
    .toBe(true);
});

test("composer menus, file and skill completion across coding, assistant and new sessions", async ({
  page,
}) => {
  await serveWorkspace(page);
  await page.addInitScript(
    (initial: View) => {
      const intents: unknown[] = [];
      let current: View = initial;
      Object.assign(window, {
        intents,
        koto: {
          listen: () => () => {},
          system: async () => ({}),
          onSystem: () => () => {},
          complete: async (query: { kind: string; query: string }) => {
            if (query.kind === "file") {
              return [
                {
                  kind: "file",
                  label: "onboarding.tsx",
                  path: "apps/desktop/src/onboarding.tsx",
                  directory: "apps/desktop/src",
                  token: "[onboarding.tsx](apps/desktop/src/onboarding.tsx)",
                },
              ];
            }
            if (query.kind === "skill" || query.kind === "slash") {
              return [
                {
                  kind: "skill",
                  label: "tdd",
                  prefix: query.kind === "slash" ? "/skill:" : "$",
                  detail: "按红绿循环先写测试再实现",
                  scope: "project",
                  token: query.kind === "slash" ? "/skill:tdd" : "$tdd",
                },
              ];
            }
            return [];
          },
          local: async (input: import("../src/access.ts").Intent) => {
            intents.push(input);
            if (input.kind === "startSession") {
              current = {
                ...current,
                session: undefined,
                sessionId: undefined,
                workbench: undefined,
                detail: "idle",
                rows: [],
                stopTarget: undefined,
                composerTarget: { projectId: input.projectId },
              };
            }
            if (input.kind === "draft") {
              current = { ...current, composer: input };
            }
            return { ...current, revision: ++current.revision };
          },
        },
      });
    },
    {
      ...view,
      mode: "embedded",
      remote: false,
      directory: {
        locations: [
          { machineId: "one", machine: "工作室", online: true, projects: [...view.projects] },
        ],
        items: [],
      },
      stopTarget: { sessionId: "session", turnId: "t1" },
      harnesses: [
        {
          id: "codex",
          name: "Codex",
          models: [
            {
              id: "gpt-5",
              name: "GPT-5",
              levels: [
                { value: "low", label: "low" },
                { value: "high", label: "high" },
              ],
            },
            {
              id: "o3",
              name: "o3",
              levels: [{ value: "medium", label: "medium" }],
            },
          ],
        },
        {
          id: "claude",
          name: "Claude",
          models: [
            {
              id: "sonnet",
              name: "Sonnet",
              levels: [{ value: "high", label: "high" }],
            },
          ],
        },
      ],
      strategy: {
        harnessId: "codex",
        model: "gpt-5",
        thinkingLevel: "low",
        runtimeMode: "approval-required",
        levels: [
          { value: "low", label: "low" },
          { value: "high", label: "high" },
        ],
        settled: false,
      },
      rows: [
        { id: "1", kind: "user", text: "请检查工作台布局。" },
        {
          id: "2",
          kind: "step",
          title: "已工作 用时 38秒",
          text: "读取文件并校验尺寸",
          status: "success",
        },
        {
          id: "3",
          kind: "assistant",
          text: "已完成检查，所有尺寸符合规范。",
          timestamp: Date.parse("2026-12-15T10:27:00.000Z"),
          durationMs: 38_000,
        },
      ],
      assistantName: "小满",
      assistant: {
        binding: {
          bindingId: "b",
          status: "online",
          displayName: "小满",
          sessionId: "s",
          capabilities: ["kanban", "context", "dispatch", "interrupt"],
        },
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
          tasks: [],
        },
      },
    } satisfies View,
  );
  await page.goto("https://desktop.invalid/index.html");
  const article = page.getByRole("article", { name: "会话消息" });
  const timeEl = article.locator("time").first();
  const tooltip = article.getByRole("tooltip").first();
  const tooltipVisible = () =>
    tooltip.evaluate((el) => el.checkVisibility({ opacityProperty: true }));
  await expect.poll(tooltipVisible).toBe(false);
  await timeEl.hover();
  await expect.poll(tooltipVisible).toBe(true);
  await expect(tooltip).toContainText("已工作 38秒");

  const composer = page.locator("[data-composer]");
  await expect(composer).toBeVisible();
  const insideLocators = [
    composer.locator("[data-attach-button]"),
    composer.getByRole("combobox", { name: "执行权限" }),
    composer.getByRole("button", { name: "模型与思考深度", exact: true }),
    composer.locator("[data-stop-button]"),
    composer.locator("[data-send-button]"),
  ];
  for (const control of insideLocators) {
    await expect(control).toBeVisible();
  }

  // Single '+' attachment menu opens with both items
  await composer.locator("[data-attach-button]").click();
  await expect(page.getByRole("menuitem", { name: "添加文件…" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "粘贴剪贴板图片" })).toBeVisible();
  await page.keyboard.press("Escape");

  // Compact context bar below composer (workspace label + tooltip path, no raw path line)
  const contextBar = page.locator("[data-context-bar]");
  await expect(contextBar).toContainText("主工作区");
  await expect(contextBar).not.toContainText("/workspace/worktrees/sidebar");
  await expect(contextBar.locator("[data-workspace-kind]")).toHaveAttribute(
    "title",
    "/workspace/worktrees/sidebar",
  );
  await composer.getByRole("button", { name: "模型与思考深度", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "GPT-5" }).hover();
  const menus2 = page.getByRole("menu");
  await expect(menus2).toHaveCount(2);
  await page.getByRole("menuitemradio", { name: "high" }).click();

  const editor = composer.locator("[data-lexical-editor]");
  await editor.click();
  await page.keyboard.type("@on");
  const listbox = page.getByRole("listbox", { name: "补全" });
  await expect(listbox).toBeVisible();
  await expect(listbox).toContainText("onboarding.tsx");
  await expect(listbox).toContainText("apps/desktop/src");
  await page.keyboard.press("Escape");
  await expect(listbox).toBeHidden();

  await editor.click();
  await page.keyboard.press("Meta+A");
  await page.keyboard.press("Backspace");
  await page.keyboard.type("/td");
  await expect(listbox).toBeVisible();
  await expect(listbox).toContainText("/skill:");
  await expect(listbox).toContainText("tdd");
  await expect(listbox).toContainText("按红绿循环先写测试再实现");
  await expect(listbox).toContainText("项目");
  await page.keyboard.press("Escape");

  // 7. Mind Session unified floating composer
  await page.locator("aside").getByRole("button", { name: "小满" }).click();
  const mindComposer = page.locator("[data-composer][data-assistant]");
  await expect(mindComposer).toBeVisible();
  await page.locator("aside").getByRole("button", { name: "新建会话", exact: true }).click();
  await page.getByRole("button", { name: /Koto ·/ }).click();
  const newTitle = page.locator("[data-new-session-title]");
  await expect(newTitle).toBeVisible();
  await expect(newTitle).toContainText("在");
  await expect(newTitle).toContainText("Koto");
  await expect(newTitle).toContainText("中开始");
  await page.getByRole("button", { name: "模型与思考深度", exact: true }).click();
  await page.getByRole("menuitemradio", { name: "Claude" }).hover();
  await page.getByRole("menuitemradio", { name: "Sonnet" }).hover();
  const menus3 = page.getByRole("menu");
  await expect(menus3).toHaveCount(3);
  await page.getByRole("menuitemradio", { name: "high" }).click();
  await expect(page.getByRole("button", { name: "模型与思考深度", exact: true })).toContainText(
    "Claude · Sonnet · high",
  );
});
