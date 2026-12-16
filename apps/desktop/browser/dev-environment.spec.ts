import { expect, test } from "@playwright/test";
import { type DevServerHandle, startDevServer } from "../dev/vite-server.ts";

let server: DevServerHandle;

test.beforeAll(async () => {
  server = await startDevServer({ port: 0, strictPort: false });
});

test.afterAll(async () => {
  await server.close();
});

test("开发首页显示 Electron 实时连接状态，并提供原型、整窗与审查页入口", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${server.url}/`);
  await expect(page.getByRole("heading", { name: "Koto 本地开发首页" })).toBeVisible();
  await expect(page.getByTestId("electron-status")).toHaveText("未连接");
  await expect(page.getByTestId("electron-windows")).toHaveText("0");

  await expect(page.getByRole("link", { name: "打开整窗场景" })).toHaveAttribute("href", "/app");
  await expect(page.getByRole("link", { name: "打开组件审查页" })).toHaveAttribute(
    "href",
    "/review",
  );
  await expect(page.locator('a[href="/prototypes/koto-design.html"]')).toBeVisible();
  await expect(page.locator('a[href="/prototypes/swiftui-97-prototype.html"]')).toBeVisible();

  const holdController = new AbortController();
  const holdRes = await fetch(
    `${server.url}/__koto_dev/electron/hold?id=pw-electron&mode=desktop:mock&windows=1`,
    { signal: holdController.signal },
  );
  expect(holdRes.status).toBe(200);

  await expect(page.getByTestId("electron-status")).toHaveText("已连接");
  await expect(page.getByTestId("electron-windows")).toHaveText("1");

  holdController.abort();
  await holdRes.body?.cancel().catch(() => {});

  await expect(page.getByTestId("electron-status")).toHaveText("未连接");
  await expect(page.getByTestId("electron-windows")).toHaveText("0");
  expect(errors).toEqual([]);
});

test("整窗场景与两份冻结原型均可独立打开", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${server.url}/app`);
  await expect(page.getByText("本地开发环境验证").first()).toBeVisible();
  await expect(
    page.getByText("请确认浏览器与桌面窗口共用同一套界面和初始模拟数据。"),
  ).toBeVisible();

  const designProto = await page.request.get(`${server.url}/prototypes/koto-design.html`);
  expect(designProto.status()).toBe(200);
  const windowProto = await page.request.get(`${server.url}/prototypes/swiftui-97-prototype.html`);
  expect(windowProto.status()).toBe(200);

  expect(errors).toEqual([]);
});

test("组件审查页可操作真实基础控件与桌面组合，并支持浅深色切换", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${server.url}/review`);
  await expect(page.getByRole("heading", { name: "React 组件审查页" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  // Switch theme to dark and back to light.
  const themeGroup = page.getByRole("radiogroup", { name: "审查外观" });
  await themeGroup.getByRole("radio", { name: "深色" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await themeGroup.getByRole("radio", { name: "浅色" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

  // Operate shared @koto/design basic controls.
  const launchSwitch = page.getByRole("switch", { name: "登录时启动" });
  await launchSwitch.click();
  await expect(launchSwitch).toBeChecked();
  await page.getByRole("button", { name: "新建会话" }).click();
  await expect(page.getByText("已点击「新建会话」主按钮")).toBeVisible();

  // Operate real desktop composite (Onboarding new-session workspace).
  const composite = page.getByTestId("desktop-composite");
  const modeTrigger = composite.getByRole("combobox", { name: "执行权限" });
  await modeTrigger.click();
  await page.getByRole("option", { name: "自动改文件" }).click();
  await expect(modeTrigger).toContainText("自动改文件");
  await expect(page.getByTestId("composite-status")).toContainText("自动改文件");

  const editor = composite.locator("[data-lexical-editor]");
  await editor.click();
  await page.keyboard.type("审查页发送模拟消息");
  await composite.getByRole("button", { name: "发送" }).click();
  await expect(composite.getByText("审查页模拟回复：已收到「审查页发送模拟消息」。")).toBeVisible();

  await page.getByRole("button", { name: "重置组合状态" }).click();
  await expect(page.getByTestId("composite-status")).toContainText("已重置桌面组合状态");
  expect(errors).toEqual([]);
});
