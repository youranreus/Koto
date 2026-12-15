import { readFile } from "node:fs/promises";
import { expect, test } from "@playwright/test";
import type { View } from "../src/access.ts";
import { serveAsset } from "../src/assets.ts";
import { defaultLayout } from "../src/layout.ts";

const view: View = {
  mode: "remote",
  remote: true,
  targetKey: "desktop",
  revision: 1,
  hubStatus: "connected",
  machineId: "one",
  machines: [{ machineId: "one", local: false, connected: true, name: "工作室" }],
  projects: [{ id: "repo", name: "Koto", path: "/workspace/koto" }],
  projectId: "repo",
  sessionId: "session",
  session: { title: "恢复工作台", cwd: "/workspace/worktrees/sidebar" },
  connected: true,
  pending: false,
  detail: "ready",
  harnesses: [],
  rows: [
    { kind: "user", text: "切换会话后，请保留我打开的页签。", id: "1" },
    {
      kind: "assistant",
      text: "固定的页签会按原来的顺序恢复，临时预览只在当前会话中保留。",
      id: "2",
    },
  ],
  workbench: { scope: "e".repeat(64), layout: defaultLayout() },
};
for (const colorScheme of ["light", "dark"] as const) {
  test(`desktop shell • ${colorScheme}`, async ({ page }, info) => {
    await page.emulateMedia({ colorScheme });
    await page.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== "https://desktop.invalid") return route.abort();
      const response = await serveAsset(new Request(`koto-app://desktop${url.pathname}`), (name) =>
        readFile(`dist/app/renderer/${name}`),
      );
      await route.fulfill({
        status: response.status,
        headers: Object.fromEntries(response.headers),
        body: Buffer.from(await response.arrayBuffer()),
      });
    });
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
    await button("固定页签").click();
    await button("打开项目信息").click({ modifiers: ["Meta"] });
    await button("向左移动").click();
    await expect(page.getByRole("tab")).toHaveText(["项目", "会话"]);
    const input = page.locator("textarea");
    await input.fill("尚未发送");
    const divider = page.getByRole("separator", { name: "工作台" });
    const box = await divider.boundingBox();
    if (!box) throw Error("No divider");
    await page.mouse.move(box.x + 3, box.y + 30);
    await page.mouse.down();
    await page.mouse.move(box.x + 63, box.y + 30);
    await expect(divider).toHaveAttribute("aria-valuenow", "360");
    await expect(input).toBeFocused();
    await page.mouse.up();
    await page.setViewportSize({ width: 680, height: 680 });
    await expect(input).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 800 });
    await expect(divider).toHaveAttribute("aria-valuenow", "360");
    await button("最大化工作台").click();
    await expect(input).toBeHidden();
    await button("还原工作台").click();
    await expect(input).toHaveValue("尚未发送");
    await button("项目与会话信息").click();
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
