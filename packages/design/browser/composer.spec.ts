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

test("有序列表换行续号、空项退出并按发送设置提交 Markdown", async ({ page }) => {
  await page.goto("/iframe.html?id=composer--both&viewMode=story");
  const input = page.getByRole("textbox", { name: "编码", exact: true });
  await input.pressSequentially("1. a");
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
  await input.press("Shift+Enter");
  await page.keyboard.insertText("乙");
  await expect(input.getByRole("listitem")).toHaveCount(2);
  await input.press("Shift+Enter");
  await input.press("Shift+Enter");
  await page.keyboard.insertText("正文");
  await input.press("Enter");
  await expect(page.getByTestId("编码")).toHaveText("1. a\n2. 乙\n正文");
});

test("缩进、撤销重做、退格和取消列表会重编号", async ({ page }) => {
  await page.goto("/iframe.html?id=composer--both&viewMode=story");
  const input = page.getByRole("textbox", { name: "助理", exact: true });
  await input.pressSequentially("1. a");
  await input.press("Shift+Enter");
  await input.press("b");
  await input.press("Tab");
  await expect(input.locator("ol ol")).toHaveText("b");
  await input.press("ControlOrMeta+z");
  await expect(input.locator("ol ol")).toHaveCount(0);
  await input.press("ControlOrMeta+Shift+z");
  await expect(input.locator("ol ol")).toHaveText("b");
  await input.press("Shift+Enter");
  await input.press("Shift+Tab");
  await input.press("c");
  await input.press("Home");
  await input.press("Backspace");
  await input.press("Enter");
  await expect(page.getByTestId("助理")).toHaveText("1. a\n    1. b\nc");
});

test("粘贴混排列表保留文件、技能和代码段，恢复后继续编辑", async ({ page }) => {
  await page.goto("/iframe.html?id=composer--inline-mentions&viewMode=story");
  const input = page.getByRole("textbox", { name: "内联输入" });
  await input.click();
  const draft = "1. a\n    - [app.ts](src/app.ts) $review\n2. b\n```md\n- 原样\n```";
  await input.evaluate(
    (node, text) => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", text);
      node.dispatchEvent(
        new ClipboardEvent("paste", { clipboardData, cancelable: true, bubbles: true }),
      );
    },
    draft.replace("1. a\n", "1. a\n\n"),
  );
  await expect(input.locator("ol ul [data-chip]")).toHaveCount(2);
  await expect(input.getByRole("list")).toHaveCount(2);
  await input.press("Meta+Enter");
  await expect(page.getByTestId("inline-sent")).toHaveJSProperty("textContent", draft);
  await page.getByRole("button", { name: "恢复草稿" }).click();
  await expect(input.locator("ol ul [data-chip]")).toHaveCount(2);
});

test("⌘Enter 模式下，混合列表切换项目类型并保留选词", async ({ page }) => {
  await page.goto("/iframe.html?id=composer--inline-mentions&viewMode=story");
  const input = page.getByRole("textbox", { name: "内联输入" });
  await input.pressSequentially("1. a");
  await input.press("Enter");
  await input.press("Tab");
  await input.pressSequentially("* b");
  await input.dispatchEvent("keydown", { key: "Enter", isComposing: true, bubbles: true });
  await input.dispatchEvent("keydown", { key: "Tab", isComposing: true, bubbles: true });
  await expect(input.locator("ol ul")).toHaveText("b");
  await input.press("Enter");
  await input.press("Enter");
  await page.keyboard.insertText("乙");
  await input.press("Meta+Enter");
  await expect(page.getByTestId("inline-sent")).toHaveJSProperty(
    "textContent",
    "1. a\n    - b\n2. 乙",
  );
});

test("已打开的代码围栏内粘贴保留星号和空格", async ({ page }) => {
  await page.goto("/iframe.html?id=composer--inline-mentions&viewMode=story");
  const input = page.getByRole("textbox", { name: "内联输入" });
  await input.click();
  await page.keyboard.insertText("```md");
  await input.press("Enter");
  await input.evaluate((node) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "* foo");
    node.dispatchEvent(
      new ClipboardEvent("paste", { clipboardData, cancelable: true, bubbles: true }),
    );
  });
  await expect(input.getByRole("list")).toHaveCount(0, { timeout: 500 });
  await input.press("Meta+Enter");
  await expect(page.getByTestId("inline-sent")).toHaveJSProperty("textContent", "```md\n* foo");
});
