import { expect, test } from "@playwright/test";

test("中文组词、候选确认、撤销重做与换行按序处理", async ({ page }) => {
  await page.goto("/iframe.html?id=composer--both&viewMode=story");
  for (const name of ["助理", "编码"]) {
    const input = page.getByRole("textbox", { name, exact: true });
    await input.click({ timeout: 5000 });
    await page.keyboard.insertText("请看@src");
    await expect(page.getByRole("option").first()).toBeVisible();
    await input.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
    await expect(input).toHaveText("请看@src");
    await input.press("Enter");
    await expect(input).toHaveText("请看[app.ts](src/app.ts) ");
    await input.press("ControlOrMeta+z");
    await expect(input).toHaveText("请看@src");
    await input.press("ControlOrMeta+Shift+z");
    await expect(input).toHaveText("请看[app.ts](src/app.ts) ");
    await input.press("Shift+Enter");
    await page.keyboard.insertText("$te");
    await expect(page.getByRole("option").first()).toBeVisible();
    await input.press("Escape");
    await expect(input).toBeFocused();
    await expect(page.getByRole("option")).toHaveCount(0);
    await input.press("Meta+Enter");
    await expect(page.getByTestId(name)).toHaveText("请看[app.ts](src/app.ts) \n$te");
  }
});

test("恢复的相对路径与已发现技能仍是原子节点，普通变量仍可逐字编辑", async ({ page }) => {
  await page.goto("/iframe.html?id=composer--restored&viewMode=story");
  const input = page.getByRole("textbox", { name: "恢复消息" });
  await page.getByRole("button", { name: "加载技能" }).click();
  await input.click();
  await input.press("End");
  await input.press("Backspace");
  await expect(input).toHaveText("$PATH $review ");
  await input.press("Backspace");
  await input.press("Backspace");
  await expect(input).toHaveText("$PATH ");
  await input.press("Backspace");
  await input.press("Backspace");
  await expect(input).toHaveText("$PAT");
});
