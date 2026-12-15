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
