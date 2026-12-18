import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, type Page, test } from "@playwright/test";
import { buildAppPreview } from "../dev/build-preview.ts";
import { type DevServerHandle, startDevServer } from "../dev/vite-server.ts";

const evidence = resolve(import.meta.dirname, "../dist/preview/evidence-132");
let server: DevServerHandle;
test.beforeAll(async () => {
  server = await startDevServer({ port: 0, strictPort: false });
});
test.afterAll(async () => {
  await server.close();
});
test.beforeEach(async ({ page }) => {
  await page.goto(`${server.url}/design`);
  await expect(page.getByLabel("消息", { exact: true })).toBeVisible();
});
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
async function choose(page: Page, label: string, value: string) {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: value, exact: true }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
}
const controls = (page: Page) => page.keyboard.press("Control+Shift+d");
const esc = (page: Page) => page.keyboard.press("Escape");
test("从无项目添加同名项目并按设备创建、搜索、重置", async ({ page }) => {
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await controls(page);
  await choose(page, "场景", "无项目");
  await esc(page);
  for (const device of ["林间的 MacBook", "工作室 Mac mini"]) {
    await button(page, "添加项目文件夹").first().click();
    await button(page, `潮汐 · ${device}`).click();
    await page.getByLabel("新建会话", { exact: true }).click();
    await button(page, "选择机器").click();
    await page.getByRole("menuitem", { name: device }).click();
    const input = page.getByLabel("消息", { exact: true });
    await input.fill("同名会话");
    await input.press("Enter");
    await button(page, "会话信息").click();
    await expect(page.getByRole("dialog")).toContainText(device);
    await esc(page);
  }
  await button(page, "搜索会话").click();
  await page.getByRole("combobox", { name: "搜索对话" }).fill("Mac mini");
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.keyboard.press("Enter");
  await expect(page.locator(".session[aria-current=true]")).toContainText("Mac mini");
  await controls(page);
  await button(page, "重置演示数据").click();
  await expect(page.locator(".session")).toHaveCount(5);
});
test("定位、草稿、引用和 HTML 页签按会话恢复", async ({ page }) => {
  const input = page.getByLabel("消息", { exact: true });
  await input.fill("检查刻度");
  await button(page, "src/chart.ts:18").click();
  await button(page, "引用到对话").click();
  await expect(input).toBeFocused();
  await button(page, "预览 HTML").click();
  await expect(page.getByText("潮汐预报")).toBeVisible();
  await page.locator(".mind").click();
  await expect(page.getByRole("complementary")).toHaveCount(0);
  await page.locator(".session").nth(1).click();
  await expect(input).toHaveValue("");
  await expect(page.locator(".composer")).not.toContainText("chart");
  await page.locator(".session").first().click();
  await expect(input).toHaveValue("检查刻度");
  await expect(page.locator(".composer")).toContainText("chart");
  await expect(page.getByText("潮汐预报")).toBeVisible();
  await controls(page);
  await choose(page, "回放速度", "4×");
  await esc(page);
  await input.press("Enter");
  await page.locator(".mind").click();
  await expect(input).toHaveValue("");
  await page.locator(".session").first().click();
  await expect(page.getByText("已收到，我会继续整理。")).toBeVisible();
});
test("设置分类、覆盖、失焦回滚、验证和确认", async ({ page }) => {
  await button(page, "设置").click();
  const dialog = page.getByRole("dialog");
  for (const name of [
    "常规",
    "对话",
    "工作台",
    "编码工具",
    "助理",
    "设备",
    "项目",
    "关于",
    "外观",
  ]) {
    await dialog.getByRole("button", { name, exact: true }).click();
    await expect(dialog.getByRole("heading", { name, exact: true })).toBeVisible();
  }
  const size = page.getByLabel("消息字号", { exact: true });
  await size.fill("18");
  await expect(dialog.locator(".assistant")).toHaveCSS("font-size", "18px");
  await page.getByLabel("仅在本机覆盖排版").check();
  await size.fill("20");
  await expect(dialog).toContainText("消息 18");
  await page.getByLabel("自动行高").uncheck();
  await page.getByLabel("消息行高").fill("32");
  await expect(dialog.locator(".assistant")).toHaveCSS("line-height", "32px");
  await page.getByLabel("仅在本机覆盖排版").uncheck();
  await expect(size).toHaveValue("18");
  await size.fill("1");
  await size.blur();
  await expect(size).toHaveValue("18");
  await expect(dialog.getByRole("button", { name: "重置", exact: true })).toHaveCount(0);
  await dialog.getByRole("button", { name: "恢复默认排版" }).click();
  await expect(size).toHaveValue("15");
  await button(page, "快捷键").click();
  await dialog.getByRole("textbox").fill("J");
  await button(page, "保存快捷键").click();
  await expect(dialog).toContainText("未占用");
  await button(page, "服务连接").click();
  await page.getByLabel("服务地址").fill("invalid");
  await button(page, "验证并保存").click();
  await expect(dialog).toContainText("连接失败");
  await page.getByLabel("服务地址").fill("https://studio.example");
  await button(page, "验证并保存").click();
  await expect(dialog.getByRole("status")).toHaveText("已保存");
  await button(page, "执行权限").click();
  await choose(page, "设备上限", "自动执行");
  await button(page, "申请授权").click();
  await esc(page);
  await expect(dialog).toContainText("已保存 · 需审批");
  await button(page, "申请授权").click();
  await button(page, "确认授权").click();
  await expect(dialog).toContainText("已保存 · 自动执行");
  await esc(page);
  await expect(button(page, "设置")).toBeFocused();
});
test("拖动两侧分栏，最小窗口返回输入与设置目录", async ({ page }) => {
  await button(page, "工作台").click();
  for (const [name, x] of [
    ["导航宽度", 30],
    ["工作台宽度", 200],
  ] as const) {
    const slider = page.getByLabel(name);
    const box = await slider.boundingBox();
    if (!box) throw Error(name);
    await page.mouse.move(box.x + 4, 150);
    await page.mouse.down();
    await page.mouse.move(box.x + 4 + x, 150, { steps: 5 });
    await page.mouse.up();
    await expect(slider).toHaveValue(x === 30 ? "298" : "340");
  }
  await page.setViewportSize({ width: 440, height: 400 });
  await button(page, "返回对话").click();
  await expect(page.getByLabel("消息", { exact: true })).toBeFocused();
  await button(page, "工作台").click();
  await esc(page);
  await expect(page.getByLabel("消息", { exact: true })).toBeFocused();
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("combobox", { name: "搜索对话" })).toBeFocused();
  await esc(page);
  await page.getByTitle("会话导航").click();
  await button(page, "设置").click();
  await button(page, "外观").click();
  await button(page, "返回设置").click();
  await expect(button(page, "外观")).toBeFocused();
  await esc(page);
  await controls(page);
  await choose(page, "异常", "连接中断");
  await esc(page);
  await button(page, "重新连接").click();
  await expect(page.getByText("连接中断")).toHaveCount(0);
});
test("离线双主题窗口矩阵与面板动效", async ({ page }) => {
  test.setTimeout(45000);
  const { outFile } = await buildAppPreview();
  await page.goto(pathToFileURL(outFile).href);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await button(page, "工作台").click();
  await expect(page.locator("aside")).toHaveCSS("transition-duration", "0.2s");
  for (const theme of ["浅色", "深色"]) {
    await controls(page);
    await choose(page, "主题", theme);
    await esc(page);
    for (const size of [15, 18]) {
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.keyboard.press("Control+,");
      await page.getByRole("dialog").getByRole("button", { name: "外观" }).click();
      await page.getByLabel("消息字号", { exact: true }).fill(String(size));
      await page.screenshot({ path: resolve(evidence, `${theme}-${size}-settings.png`) });
      await esc(page);
      for (const [width, height] of [
        [1920, 1080],
        [1440, 900],
        [1280, 800],
        [1024, 768],
        [800, 600],
        [440, 400],
      ] as const) {
        await page.setViewportSize({ width, height });
        const expected = width < 700 ? width : Math.min(480, width - (width < 920 ? 0 : 268) - 360);
        await expect(page.locator("aside")).toHaveCSS("width", `${expected}px`);
        await expect(page.locator(".chat .message").first()).toHaveCSS("font-size", `${size}px`);
        await expect(page.locator(".chat")).toHaveCSS(
          "width",
          `${width === 440 ? 440 : width - expected - (width < 920 ? 0 : 268)}px`,
        );
        await page.screenshot({ path: resolve(evidence, `${theme}-${size}-${width}.png`) });
      }
    }
  }
});
test("异常恢复保留草稿，单次允许不提升长期权限", async ({ page }) => {
  const input = page.getByLabel("消息", { exact: true });
  await input.fill("保留这段草稿");
  await button(page, "仅允许这次").click();
  for (const fault of ["离线", "执行失败", "权限不足"]) {
    await controls(page);
    await choose(page, "异常", fault);
    await esc(page);
    await expect(button(page, "发送")).toBeDisabled();
    if (fault === "权限不足") {
      await button(page, "前往设置").click();
      await expect(page.getByRole("dialog")).toContainText("已保存 · 需审批 / 需审批 / 需审批");
      await button(page, "申请授权").click();
      await button(page, "确认授权").click();
      await esc(page);
    } else await button(page, fault === "离线" ? "重新连接" : "重试").click();
    await expect(input).toHaveValue("保留这段草稿");
    await expect(button(page, "发送")).toBeEnabled();
  }
});
test("框架与设置的双主题状态、共享选择器和键盘层级", async ({ page }) => {
  test.setTimeout(60000);
  for (const theme of ["浅色", "深色"]) {
    const capture = async (name: string) => {
      await page.mouse.move(0, 0);
      await page.screenshot({
        path: resolve(evidence, `${theme}-${name}.png`),
        animations: "disabled",
      });
    };
    await controls(page);
    await choose(page, "主题", theme);
    await esc(page);
    await expect(page.locator("footer")).not.toContainText("林间");
    await expect(page.getByRole("combobox", { name: "搜索对话" })).toHaveCount(0);
    await expect(page.locator(".navTools button")).toHaveCount(2);
    await capture("桌面");
    await page.locator(".mind").click();
    await capture("助理");
    await page.locator(".session").first().click();
    await expect(page.getByRole("button", { name: "工作台", exact: true })).toBeVisible();
    for (const name of ["会话信息", "添加项目文件夹"]) {
      await button(page, name).click();
      await expect(page.getByRole("dialog", { name })).toBeVisible();
      await capture(name);
      await esc(page);
    }
    await button(page, "新建会话").click();
    await expect(button(page, "选择项目")).toBeVisible();
    await capture("新建会话");
    await button(page, "设置").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.locator("select")).toHaveCount(0);
    await expect(dialog.locator("nav button")).toHaveCount(12);
    for (const item of await dialog.locator("nav button").all()) {
      const name = (await item.textContent())?.trim() ?? "";
      await item.click();
      await expect(item).toHaveAttribute("aria-current", "true");
      await expect(dialog.locator("h3")).toHaveText(name);
      await expect(dialog.locator("section")).toHaveJSProperty("scrollLeft", 0);
      expect(
        await dialog.locator("section").evaluate((el) => el.scrollWidth <= el.clientWidth),
      ).toBeTruthy();
      await capture(`设置-${name}`);
    }
    await button(page, "常规").click();
    await dialog.getByRole("combobox", { name: "主题" }).click();
    await expect(page.getByRole("listbox")).toBeVisible();
    await capture("选择器");
    await esc(page);
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(dialog).toBeVisible();
    await esc(page);
    await expect(button(page, "设置")).toBeFocused();
  }
});
test("最小窗口的设置、异常与搜索空状态", async ({ page }) => {
  await page.setViewportSize({ width: 440, height: 400 });
  await page.keyboard.press("Control+,");
  const dialog = page.getByRole("dialog");
  await expect(dialog.locator("nav button")).toHaveCount(12);
  const names = await dialog.locator("nav button").allTextContents();
  expect(names).toHaveLength(12);
  for (const name of names) {
    await button(page, name).click();
    await expect(dialog.locator("h3")).toHaveText(name);
    expect(
      await dialog.locator("section").evaluate((el) => el.scrollWidth <= el.clientWidth),
    ).toBeTruthy();
    if (name === "常规") {
      await choose(page, "滚动条", "始终显示");
      await expect(page.locator("html")).toHaveAttribute("data-scrollbar", "always");
      await choose(page, "减少动态效果", "始终减少");
      await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "reduce");
    }
    await button(page, "返回设置").click();
  }
  await esc(page);
  await page.keyboard.press("Control+k");
  await page.getByRole("combobox", { name: "搜索对话" }).fill("没有这个项目");
  await expect(button(page, "清除搜索")).toBeVisible();
  await page.screenshot({ path: resolve(evidence, "窄窗搜索.png") });
  await button(page, "清除搜索").click();
  await esc(page);
  await controls(page);
  await choose(page, "场景", "无项目");
  await esc(page);
  await expect(page.getByText("还没有项目", { exact: true })).toBeVisible();
  await page.screenshot({ path: resolve(evidence, "窄窗无项目.png") });
  await controls(page);
  await choose(page, "异常", "离线");
  await esc(page);
  await page.screenshot({ path: resolve(evidence, "窄窗离线.png") });
  await button(page, "重新连接").click();
});
test("对话搜索支持键盘选择、消息匹配和焦点恢复", async ({ page }) => {
  const input = page.getByRole("combobox", { name: "搜索对话" });
  const message = page.getByRole("textbox", { name: "消息", exact: true });
  await message.fill("查询下次满潮");
  await message.press("Enter");
  await controls(page);
  await choose(page, "主题", "深色");
  await esc(page);
  await button(page, "搜索会话").click();
  await expect(input).toBeFocused();
  await expect(page.getByRole("option")).toHaveCount(6);
  await page.screenshot({ path: resolve(evidence, "深色-搜索对话.png") });
  await input.press("ArrowDown");
  await input.press("ArrowDown");
  await input.press("Enter");
  await expect(page.locator(".session[aria-current=true]")).toContainText("Mac mini");
  await expect(page.locator(".identity")).not.toContainText("Mac mini");
  await expect(message).toBeFocused();
  await page.keyboard.press("Control+k");
  await input.fill("满潮");
  await expect(page.getByRole("option")).toHaveCount(1);
  await page.getByRole("option").click();
  await expect(page.locator(".session[aria-current=true]")).toContainText("MacBook");
  await page.keyboard.press("Control+k");
  await input.press("Control+1");
  await expect(page.locator(".assistantBar .identity")).toHaveText("助理");
  await button(page, "搜索会话").click();
  await esc(page);
  await expect(button(page, "搜索会话")).toBeFocused();
  await button(page, "设置").click();
  await button(page, "外观").click();
  const numbers = page.getByRole("spinbutton");
  await expect(numbers.first()).toBeVisible();
  for (const number of await numbers.all())
    await expect(number).toHaveCSS("appearance", "textfield");
});
