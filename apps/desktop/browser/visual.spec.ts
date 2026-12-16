import { expect, type Page, test } from "@playwright/test";
import type { View } from "../src/access.ts";
import { serveWorkspace, view } from "./workspace.fixture.ts";

async function openWorkspace(page: Page) {
  await serveWorkspace(page);
  await page.addInitScript(
    (initial) => {
      Object.assign(window, {
        koto: {
          listen: () => () => {},
          onSystem: (dispatch: unknown) => {
            Object.assign(window, { dispatch });
            return () => {};
          },
          system: async () => ({}),
          local: async () => initial,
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
            settled: false,
            updatedAt: "2026-12-15T01:01:01Z",
          },
        ],
      },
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
    } satisfies View,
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
  test(`19.01 / 19.13 fixed desktop and reduced motion • ${colorScheme}`, async ({
    page,
  }, info) => {
    await page.emulateMedia({ colorScheme, reducedMotion: "no-preference" });
    await openWorkspace(page);
    const button = (name: string) => page.getByRole("button", { name, exact: true });
    await button("设置").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).not.toHaveCSS("animation-name", "none");
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    await expect(dialog).toHaveCSS("animation-name", "none");
    await expect(dialog.getByRole("button").first()).toHaveCSS("transition-duration", "0s");
    await page.keyboard.press("Escape");
    await expect(button("设置")).toBeFocused();
    await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
    async function capture(scene: string) {
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.fonts.ready.then(() => {}));
      const name = `${scene}-${colorScheme}.png`;
      await page.screenshot({ path: info.outputPath(name), animations: "disabled", caret: "hide" });
      if (process.env.KOTO_COMPARE_VISUAL === "1") await expect(page).toHaveScreenshot(name);
    }
    await expect(page.getByText("固定的页签会按原来的顺序恢复")).toBeVisible();
    await capture("coding");
    await button("展开工作台").click();
    await checkPanes(page);
    await capture("workbench");
    await button("收起工作台").first().click();
    await openSettings(page);
    await expect(dialog).toHaveCSS("animation-name", "none");
    await capture("settings");
    await page.keyboard.press("Escape");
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
