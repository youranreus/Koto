import { expect, test } from "@playwright/test";

test("分栏在松开前实时随动，收起与最大化还原原尺寸", async ({ page }) => {
  await page.goto("/iframe.html?id=design--layout&viewMode=story");
  const splitter = page.getByRole("separator", { name: "工作台" });
  const panel = page.getByRole("region", { name: "工作台" });
  await expect(panel).toHaveCSS("width", "320px");
  await splitter.hover();
  await page.mouse.down();
  await page.mouse.move(624, 384);
  await expect(panel).toHaveCSS("width", "400px");
  await page.mouse.up();
  await page.getByRole("button", { name: "收起" }).click();
  await expect(panel).toBeHidden();
  await page.getByRole("button", { name: "展开" }).click();
  await page.getByRole("button", { name: "最大化" }).click();
  await expect(panel).toHaveCSS("width", "1024px");
  await page.getByRole("button", { name: "还原" }).click();
  await expect(panel).toHaveCSS("width", "400px");
});

test("非模态浮层外点穿透且焦点跟随新目标，菜单支持键盘", async ({ page }) => {
  await page.goto("/iframe.html?id=design--layers&viewMode=story");
  const behind = page.getByRole("textbox", { name: "搜索" });
  const actions = page.getByRole("button", { name: "更多" });
  for (const [label, role] of [
    ["更多", "menu"],
    ["信息", "dialog"],
  ] as const) {
    await page.getByRole("button", { name: label }).click();
    await expect(page.getByRole(role)).toBeVisible();
    await behind.click();
    await expect(page.getByRole(role)).toBeHidden();
    await expect(behind).toBeFocused();
  }
  await actions.focus();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "打开" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "固定" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("已选中固定")).toBeVisible();
  await expect(actions).toBeFocused();
});

test("模态阻隔外点，组词和系统面板期间不抢 Esc，逐层关闭恢复焦点", async ({ page }) => {
  await page.goto("/iframe.html?id=design--layers&viewMode=story");
  const trigger = page.getByRole("button", { name: "设置" });
  const inner = page.getByRole("button", { name: "选择项目" });
  const close = page.getByRole("button", { name: "完成" });
  await trigger.click();
  await expect(inner).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await expect(close).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(inner).toBeFocused();
  await inner.click();
  await expect(page.getByRole("dialog")).toHaveCount(2);
  await expect(page.getByRole("button", { name: "Koto" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(1);
  await expect(inner).toBeFocused();
  await inner.dispatchEvent("keydown", { key: "Escape", isComposing: true, bubbles: true });
  await expect(close).toBeVisible();
  const system = page.getByRole("checkbox", { name: "系统面板已打开" });
  await system.check();
  await page.keyboard.press("Escape");
  await expect(close).toBeVisible();
  await system.uncheck();
  await page.mouse.click(12, 12);
  await expect(close).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(trigger).toBeFocused();
  await page.getByRole("button", { name: "移除", exact: true }).click();
  await page.mouse.click(12, 12);
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await expect(page.getByRole("button", { name: "取消" })).toBeFocused();
  await page.getByRole("button", { name: "取消" }).click();
  await expect(page.getByRole("button", { name: "移除", exact: true })).toBeFocused();
});

test("工具栏、页签、开关、选择器和右键菜单可独立操作", async ({ page }) => {
  await page.goto("/iframe.html?id=design--controls&viewMode=story");
  const copy = page.getByRole("button", { name: "复制", exact: true });
  await copy.focus();
  await expect(page.getByRole("tooltip")).toBeVisible();
  await expect(copy).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toBeHidden();
  await page.getByRole("switch", { name: "登录时启动" }).click();
  await expect(page.getByRole("switch", { name: "登录时启动" })).toBeChecked();
  await page.getByRole("combobox").click();
  await page.getByRole("option", { name: "计划" }).click();
  await expect(page.getByRole("combobox")).toHaveText("计划");
  await page.getByRole("tab", { name: "文件" }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "变更" })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tabpanel").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "关闭" })).toBeVisible();
  const masks = await page.locator("svg mask").evaluateAll((nodes) => nodes.map((node) => node.id));
  expect(masks.length).toBeGreaterThan(1);
  expect(new Set(masks).size).toEqual(masks.length);
});

test("焦点尚未移动时回车不会触发上一项", async ({ page }) => {
  await page.goto("/iframe.html?id=design--layers&viewMode=story");
  await page.getByRole("button", { name: "更多" }).press("ArrowDown");
  const item = page.getByRole("menuitem", { name: "打开" });
  await expect(item).toBeFocused();
  await item.evaluate((node) => {
    for (const key of ["ArrowDown", "Enter"])
      node.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
  });
  await expect(page.getByText("已选中打开")).toHaveCount(0);
  await expect(page.getByRole("menuitem", { name: "固定" })).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByText("已选中固定")).toBeVisible();
});

test("窄窗口恢复首选宽度，收起不移除面板状态，纵向分栏响应键盘", async ({ page }) => {
  await page.goto("/iframe.html?id=design--layout&viewMode=story");
  const panel = page.getByRole("region", { name: "工作台" });
  const file = page.getByRole("textbox", { name: "查找文件" });
  await file.fill("index.ts");
  await page.setViewportSize({ width: 380, height: 600 });
  await expect(panel).toHaveCSS("width", "220px");
  await expect(file).toBeFocused();
  await page.setViewportSize({ width: 1024, height: 768 });
  await expect(panel).toHaveCSS("width", "320px");
  await page.getByRole("button", { name: "收起" }).click();
  await page.getByRole("button", { name: "展开" }).click();
  await expect(file).toHaveValue("index.ts");
  await page.getByRole("separator", { name: "终端" }).press("ArrowUp");
  await expect(page.getByRole("region", { name: "终端" })).toHaveCSS("height", "210px");
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`跟随系统外观与减少动态效果 ${colorScheme}`, async ({ page }, testInfo) => {
    await page.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    for (const example of ["layout", "controls", "layers"]) {
      await page.goto(`/iframe.html?id=design--${example}&viewMode=story`);
      await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
      if (example === "layers") {
        await page.getByRole("button", { name: "设置" }).click();
        await expect(page.getByRole("dialog")).toHaveCSS("animation-name", "none");
      } else if (example === "layout") {
        await expect(page.getByRole("region", { name: "工作台" })).toHaveCSS("width", "320px");
      } else {
        await expect(page.getByRole("button", { name: "新建会话" })).toHaveCSS(
          "transition-duration",
          "0s",
        );
      }
      const name = `${example}-${colorScheme}.png`;
      await page.evaluate(() => document.fonts.ready);
      const image = await page.screenshot({
        path: testInfo.outputPath(name),
        animations: "disabled",
      });
      await testInfo.attach(name, { body: image, contentType: "image/png" });
      if (process.env.KOTO_COMPARE_VISUAL === "1") expect(image).toMatchSnapshot(name);
    }
  });
}
