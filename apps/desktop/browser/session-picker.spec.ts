import { expect, type Page, test } from "@playwright/test";
import { build } from "esbuild";

async function picker(page: Page) {
  const { outputFiles } = await build({
    entryPoints: ["browser/session-picker.fixture.tsx"],
    bundle: true,
    platform: "browser",
    outdir: "fixture",
    write: false,
  });
  await page.setContent("<main></main>");
  for (const file of outputFiles) {
    if (file.path.endsWith(".css")) await page.addStyleTag({ content: file.text });
    else await page.addScriptTag({ content: file.text });
  }
  await page.getByRole("button", { name: "搜索会话" }).click();
  return page.getByRole("combobox");
}

test("jumps across groups with the first nine command shortcuts, guards composition and missing results", async ({
  page,
}) => {
  const input = await picker(page);
  await expect(input).toBeFocused();
  const options = page.getByRole("option");
  await expect(options).toHaveCount(11);
  await expect(options.nth(8)).toContainText("⌘9");
  await expect(options.nth(9)).not.toContainText("⌘");
  await input.fill("不存在");
  await expect(page.getByText("没有匹配的会话")).toBeVisible();
  await input.press("Enter");
  await input.fill("codex");
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true });
  await expect(input).toBeFocused();
  await input.press("Meta+9");
  await expect(page.locator("output")).toHaveText("打开 8");
});

test("wraps keyboard focus, keeps selection scoped, opens settled rows and exposes management only online", async ({
  page,
}) => {
  const input = await picker(page);
  await input.press("ArrowUp");
  await input.press("Enter");
  await expect(page.locator("output")).toHaveText("打开 10");
  const sidebar = page.getByRole("navigation", { name: "会话" });
  await expect(sidebar.getByText("方案 10")).toBeHidden();
  await sidebar.getByText("已完成", { exact: true }).click();
  await sidebar.getByText("方案 10").click({ button: "right" });
  await page.getByRole("menuitem", { name: "重新打开" }).click();
  await expect(page.locator("output")).toHaveText("reopen 10");
  await expect(sidebar.getByRole("button", { name: "管理方案 2" })).toBeDisabled();
  await sidebar.getByRole("button", { name: "管理方案 1", exact: true }).click();
  await page.getByRole("menuitem", { name: "重命名" }).click();
  await expect(page.locator("output")).toHaveText("rename 1");
});

test("does not jump to a replacement result under a stale selection", async ({ page }) => {
  const input = await picker(page);
  await page.evaluate(() => Reflect.get(window, "removeFirst")());
  await expect(page.getByRole("option")).toHaveCount(10);
  await input.press("Enter");
  await expect(input).toBeVisible({ timeout: 1000 });
  await input.press("ArrowDown");
  await page.evaluate(() => Reflect.get(window, "switchDevice")());
  await expect(input).toBeHidden({ timeout: 1000 });
  await expect(page.locator("output")).toHaveText("");
});

test("does not jump while switching sessions", async ({ page }) => {
  const input = await picker(page);
  await page.evaluate(() => Reflect.get(window, "block")());
  await expect(page.getByRole("option").first()).toBeDisabled();
  await input.press("Meta+1");
  await input.press("Enter");
  await input.press("Escape");
  await expect(page.locator("output")).toHaveText("");
});

test("opens the origin of a dispatched conversation via its named badge", async ({ page }) => {
  const input = await picker(page);
  await input.press("Escape");
  await page.getByRole("button", { name: "小美派发" }).click({ timeout: 1000 });
  await expect(page.locator("output")).toHaveText("回到 main");
});
