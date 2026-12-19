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
  await expect(input).toHaveText("$PATH $ns:review ");
  await input.press("Backspace");
  await input.press("Backspace");
  await expect(input).toHaveText("$PATH ");
  await input.press("Backspace");
  await input.press("Backspace");
  await expect(input).toHaveText("$PAT");
});

test("目录就绪后粘贴 Markdown 文件和技能，不用重开就能整体删除", async ({ page }) => {
  await page.goto("/iframe.html?id=composer--restored&viewMode=story");
  await page.getByRole("button", { name: "加载技能" }).click();
  const input = page.getByRole("textbox", { name: "恢复消息" });
  await input.click();
  await input.press("ControlOrMeta+a");
  await input.evaluate((node) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "请看 [a.ts](src/a.ts) $lint");
    node.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, cancelable: true, bubbles: true }),
    );
  });
  await expect(input).toHaveText("请看 [a.ts](src/a.ts) $lint");
  await input.press("End");
  await input.press("Backspace");
  await expect(input).toHaveText("请看 [a.ts](src/a.ts) ");
  await input.press("Backspace");
  await input.press("Backspace");
  await expect(input).toHaveText("请看 ");
});

test("inline 模式支持 @ 目录引用、$ 技能与 / 命令内联补全", async ({ page }) => {
  await page.goto("/iframe.html?id=composer--inline-mentions&viewMode=story");
  const input = page.getByRole("textbox", { name: "内联输入" });
  await input.click();
  await page.keyboard.insertText("检查 @");
  const dirOpt = page.getByRole("option", { name: "src", exact: true });
  await expect(dirOpt).toBeVisible();
  await dirOpt.click();
  await expect(input.locator('[data-chip="src"]')).toHaveAttribute(
    "data-mention-kind",
    "directory",
  );
  await page.keyboard.insertText(" $rev");
  const skillOpt = page.getByRole("option", { name: /Code Review/ });
  await expect(skillOpt).toBeVisible();
  await skillOpt.click();
  await expect(input.locator('[data-chip="Code Review"]')).toHaveAttribute(
    "data-mention-kind",
    "skill",
  );
  await page.keyboard.insertText(" /comp");
  const cmdOpt = page.getByRole("option", { name: /\/compact/ });
  await expect(cmdOpt).toBeVisible();
  await cmdOpt.click();
  await input.press("Meta+Enter");
  await expect(page.getByTestId("inline-sent")).toHaveText("检查 [src/](src/)  $review  /compact ");
});
