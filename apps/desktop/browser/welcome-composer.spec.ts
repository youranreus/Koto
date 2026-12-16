import { expect, test } from "@playwright/test";
import type { View } from "../src/access.ts";
import { serveWorkspace, view } from "./workspace.fixture.ts";

for (const colorScheme of ["light", "dark"] as const) {
  test(`centered welcome card • ${colorScheme}`, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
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
    await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);

    const card = page.locator("[data-welcome-card]");
    const header = page.locator("header");
    await expect(card).toBeVisible();
    await expect(card).toHaveCSS("border-top-width", "0px");
    await expect(card).toContainText("在这台 Mac 上开始");
    await expect(card.getByRole("button", { name: "连接本机", exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: "启用本机后台服务", exact: true })).toBeVisible();
    await expect(card.getByRole("button", { name: "稍后设置", exact: true })).toBeVisible();

    const cardBox = await card.boundingBox();
    const headerBox = await header.boundingBox();
    if (!cardBox || !headerBox) throw Error("Missing welcome card or canvas header");
    const canvasCenterX = headerBox.x + headerBox.width / 2;
    const cardCenterX = cardBox.x + cardBox.width / 2;
    const cardCenterY = cardBox.y + cardBox.height / 2;
    expect(Math.abs(cardCenterX - canvasCenterX)).toBeLessThanOrEqual(24);
    expect(Math.abs(cardCenterY - 400)).toBeLessThanOrEqual(80);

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

  test(`clean conversation stream, unified composer, CascadeMenu, 8px completion popover, and Mind composer • ${colorScheme}`, async ({
    page,
  }) => {
    await page.emulateMedia({ colorScheme });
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
    await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);

    // 1. Clean conversation stream: no redundant H2 heading, <= 740px reading lane
    await expect(page.locator("h2")).toHaveCount(0);
    const article = page.getByRole("article", { name: "会话消息" });
    const articleBox = await article.boundingBox();
    if (!articleBox) throw Error("Missing transcript article");
    expect(articleBox.width).toBeLessThanOrEqual(740.5);

    // 2. Work summary hover: no grey background or shadow
    const stepButton = page.locator('[data-kind="step"]');
    await stepButton.hover();
    await expect(stepButton).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(stepButton).toHaveCSS("box-shadow", "none");

    // 3. 0ms timestamp hover tooltip with absolute time and duration
    const timeEl = article.locator("time").first();
    await timeEl.hover();
    const tooltip = article.getByRole("tooltip").first();
    await expect(tooltip).toHaveCSS("opacity", "1");
    await expect(tooltip).toContainText("已工作 38秒");

    // 4. Unified floating composer card: single ring (no border), 22px radius, all controls inside
    const composer = page.locator("[data-composer]");
    await expect(composer).toBeVisible();
    await expect(composer).toHaveCSS("border-top-width", "0px");
    await expect(composer).toHaveCSS("border-radius", "22px");
    const composerBox = await composer.boundingBox();
    if (!composerBox) throw Error("Missing composer");

    const insideLocators = [
      composer.locator("[data-attach-button]"),
      composer.getByRole("combobox", { name: "执行权限" }),
      composer.getByRole("button", { name: "模型与思考深度", exact: true }),
      composer.locator("[data-stop-button]"),
      composer.locator("[data-send-button]"),
    ];
    for (const control of insideLocators) {
      await expect(control).toBeVisible();
      const box = await control.boundingBox();
      if (!box) throw Error("Missing composer control boundingBox");
      expect(box.x).toBeGreaterThanOrEqual(composerBox.x - 1);
      expect(box.y).toBeGreaterThanOrEqual(composerBox.y - 1);
      expect(box.x + box.width).toBeLessThanOrEqual(composerBox.x + composerBox.width + 1);
      expect(box.y + box.height).toBeLessThanOrEqual(composerBox.y + composerBox.height + 1);
    }

    // Zero native ▼ triangle in approval mode selector
    await expect(composer.getByRole("combobox", { name: "执行权限" })).not.toContainText("▼");

    // Single '+' attachment menu opens with both items
    await composer.locator("[data-attach-button]").click();
    await expect(page.getByRole("menuitem", { name: "添加文件…" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: "粘贴剪贴板图片" })).toBeVisible();
    await page.keyboard.press("Escape");

    // Circular 26x26 send and stop buttons
    const sendBox = await composer.locator("[data-send-button]").boundingBox();
    const stopBox = await composer.locator("[data-stop-button]").boundingBox();
    if (!sendBox || !stopBox) throw Error("Missing send/stop boxes");
    expect(Math.abs(sendBox.width - 26)).toBeLessThanOrEqual(1);
    expect(Math.abs(sendBox.height - 26)).toBeLessThanOrEqual(1);
    expect(Math.abs(stopBox.width - 26)).toBeLessThanOrEqual(1);
    expect(Math.abs(stopBox.height - 26)).toBeLessThanOrEqual(1);

    // Compact context bar below composer (workspace label + tooltip path, no raw path line)
    const contextBar = page.locator("[data-context-bar]");
    await expect(contextBar).toContainText("主工作区");
    await expect(contextBar).not.toContainText("/workspace/worktrees/sidebar");
    await expect(contextBar.locator("[data-workspace-kind]")).toHaveAttribute(
      "title",
      "/workspace/worktrees/sidebar",
    );
    const contextBox = await contextBar.boundingBox();
    if (!contextBox) throw Error("Missing context bar");
    expect(contextBox.y).toBeGreaterThanOrEqual(composerBox.y + composerBox.height - 1);

    // 5. 2-level CascadeMenu (existing session: Model -> Thinking Level) without overlap
    await composer.getByRole("button", { name: "模型与思考深度", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "GPT-5" }).hover();
    const menus2 = page.getByRole("menu");
    await expect(menus2).toHaveCount(2);
    const m0 = await menus2.nth(0).boundingBox();
    const m1 = await menus2.nth(1).boundingBox();
    if (!m0 || !m1) throw Error("Missing 2-level cascade menus");
    expect(m0.x + m0.width <= m1.x + 1 || m1.x + m1.width <= m0.x + 1).toBe(true);
    await page.getByRole("menuitemradio", { name: "高" }).click();

    // 6. Full-width 8px-above completion popover for @ (file) and / (skill)
    const editor = composer.locator("[data-lexical-editor]");
    await editor.click();
    await page.keyboard.type("@on");
    const listbox = page.getByRole("listbox", { name: "补全" });
    await expect(listbox).toBeVisible();
    await expect(listbox).toContainText("onboarding.tsx");
    await expect(listbox).toContainText("apps/desktop/src");
    const fileMenuBox = await listbox.boundingBox();
    const composerBoxNow = await composer.boundingBox();
    if (!fileMenuBox || !composerBoxNow) throw Error("Missing file completion box");
    expect(Math.abs(fileMenuBox.width - composerBoxNow.width)).toBeLessThanOrEqual(2);
    expect(
      Math.abs(composerBoxNow.y - (fileMenuBox.y + fileMenuBox.height) - 8),
    ).toBeLessThanOrEqual(2);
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
    await expect(mindComposer).toHaveCSS("border-top-width", "0px");
    await expect(mindComposer).toHaveCSS("border-radius", "22px");
    const mindSendBox = await mindComposer.locator("[data-send-button]").boundingBox();
    if (!mindSendBox) throw Error("Missing mind send button");
    expect(Math.abs(mindSendBox.width - mindSendBox.height)).toBeLessThanOrEqual(1);

    // 8. New session centered canvas (.new + "在 <Project> 中开始") and 3-level CascadeMenu
    await page.locator("aside").getByRole("button", { name: "新建会话", exact: true }).click();
    await page.getByRole("button", { name: /Koto ·/ }).click();
    const newTitle = page.locator("[data-new-session-title]");
    await expect(newTitle).toBeVisible();
    await expect(newTitle).toContainText("在");
    await expect(newTitle).toContainText("Koto");
    await expect(newTitle).toContainText("中开始");
    const newComposer = page.locator("[data-composer]");
    const newComposerBox = await newComposer.boundingBox();
    if (!newComposerBox) throw Error("Missing new session composer");
    // Vertically centered in the 800px canvas (not pinned to top)
    expect(newComposerBox.y).toBeGreaterThan(220);
    expect(newComposerBox.y).toBeLessThan(520);
    await page.getByRole("button", { name: "模型与思考深度", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "Claude" }).hover();
    await page.getByRole("menuitemradio", { name: "Sonnet" }).hover();
    const menus3 = page.getByRole("menu");
    await expect(menus3).toHaveCount(3);
    await page.getByRole("menuitemradio", { name: "高" }).click();
    await expect(page.getByRole("button", { name: "模型与思考深度", exact: true })).toContainText(
      "Claude · Sonnet · 高",
    );
  });
}
