import { expect, test } from "@playwright/test";
import { type DevServerHandle, startDevServer } from "../dev/vite-server.ts";

let server: DevServerHandle;

test.beforeAll(async () => {
  server = await startDevServer({ port: 0, strictPort: false });
});

test.afterAll(async () => {
  await server.close();
});

test("开发首页列出全部可交互模拟场景，并支持独立链接指定场景与主题", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${server.url}/`);
  for (const id of ["default", "streaming", "approval", "offline", "failure", "workbench"]) {
    await expect(page.getByTestId(`scenario-card-${id}`)).toBeVisible();
  }

  await page.goto(`${server.url}/app?scenario=approval&theme=dark`);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByText("运行模拟验证命令")).toBeVisible();

  // Switch theme in scenario control bar and verify URL query sync.
  const themeGroup = page.getByRole("radiogroup", { name: "场景外观" });
  await themeGroup.getByRole("radio", { name: "浅色" }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await expect.poll(() => new URL(page.url()).searchParams.get("theme")).toBe("light");
  expect(errors).toEqual([]);
});

test("支持切换项目、新建会话并发送消息观察完整流式回复", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${server.url}/app?scenario=default&theme=light`);
  await expect(page.getByText("本地开发环境验证").first()).toBeVisible();

  await page.getByRole("button", { name: "新建会话" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: /Koto/ }).click();

  // Switch project directly from the New Session header dropdown (exercises newSession intent).
  const projectSwitcher = page.getByRole("button", { name: "切换项目" });
  await expect(projectSwitcher).toContainText("Koto");
  await projectSwitcher.click();
  await page.getByRole("menuitem", { name: "设计文档" }).click();
  await expect(projectSwitcher).toContainText("设计文档");

  const editor = page.locator("[data-lexical-editor]");
  await editor.click();
  await page.keyboard.type("请核对模拟场景的设计文档");
  await page.getByRole("button", { name: "发送" }).click();

  await expect(
    page.getByRole("region", { name: "消息记录" }).getByText("请核对模拟场景的设计文档"),
  ).toBeVisible();
  await expect(
    page.getByText("正在基于本地模拟工作区整理结论（未调用真实模型或执行系统命令）。"),
  ).toBeVisible({ timeout: 5000 });
  expect(errors).toEqual([]);
});

test("支持权限审批允许、重放回到待审批以及拒绝路径", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${server.url}/app?scenario=approval&theme=light`);
  await expect(page.getByRole("heading", { name: "运行模拟验证命令" })).toBeVisible();

  // Approve path
  await page.getByRole("button", { name: "允许本次" }).click();
  await expect(page.getByRole("heading", { name: "运行模拟验证命令" })).toBeHidden();
  await expect(page.getByText("已按「允许本次」继续执行模拟验证。")).toBeVisible({
    timeout: 5000,
  });

  // Replay restores the pending approval card cleanly
  await page.getByTestId("scenario-replay").click();
  await expect(page.getByRole("heading", { name: "运行模拟验证命令" })).toBeVisible();

  // Decline path
  await page.getByRole("button", { name: "拒绝", exact: true }).click();
  await expect(page.getByRole("heading", { name: "运行模拟验证命令" })).toBeHidden();
  await expect(page.getByText("已按你的选择拒绝本次权限请求", { exact: false })).toBeVisible();
  expect(errors).toEqual([]);
});

test("支持离线期间编辑草稿，并在重连后保留草稿并恢复发送", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${server.url}/app?scenario=offline&theme=dark`);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(page.getByText("当前离线，可继续编辑草稿")).toBeVisible();
  await expect(page.getByRole("button", { name: "发送" })).toBeDisabled();

  const editor = page.locator("[data-lexical-editor]");
  await editor.click();
  await editor.fill("离线编辑后的待发送草稿");
  await expect(editor).toContainText("离线编辑后的待发送草稿");

  // Reconnect preserves draft and enables sending
  await page.getByRole("button", { name: "重新连接" }).first().click();
  await expect(page.getByText("当前离线，可继续编辑草稿")).toBeHidden();
  await expect(editor).toContainText("离线编辑后的待发送草稿");
  await expect(page.getByRole("button", { name: "发送" })).toBeEnabled();

  await page.getByRole("button", { name: "发送" }).click();
  await expect(page.getByText("模拟回复：已收到「离线编辑后的待发送草稿」。")).toBeVisible({
    timeout: 5000,
  });
  expect(errors).toEqual([]);
});

test("支持发送失败重试恢复，重放后也可丢弃失败消息", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${server.url}/app?scenario=failure&theme=light`);
  await expect(page.getByText("消息未发送，草稿已保留。")).toBeVisible();
  await expect(page.getByText("请整理当前分支的模拟变更摘要")).toBeVisible();

  await page.getByRole("button", { name: "重试发送" }).click();
  await expect(page.getByText("消息未发送，草稿已保留。")).toBeHidden();
  await expect(
    page.getByText("已完成重试并收到消息：「请整理当前分支的模拟变更摘要」。"),
  ).toBeVisible({ timeout: 5000 });

  // Replay restores failed state, then discard unblocks composer
  await page.getByTestId("scenario-replay").click();
  await expect(page.getByText("消息未发送，草稿已保留。")).toBeVisible();
  await page.getByRole("button", { name: "丢弃消息" }).click();
  await page.getByRole("button", { name: "确认丢弃" }).click();
  await expect(page.getByText("消息未发送，草稿已保留。")).toBeHidden();
  expect(errors).toEqual([]);
});

test("流式回复中途切换场景或重置后，旧事件不会写回新场景，重放可恢复流程", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${server.url}/app?scenario=streaming&theme=light`);
  await expect(page.getByText("流式回复与中途重置验证").first()).toBeVisible();

  // Switch mid-stream to offline scenario
  await page.getByTestId("scenario-select").click();
  await page.getByRole("option", { name: "离线编辑与重连" }).click();

  await expect(page.getByText("当前离线，可继续编辑草稿")).toBeVisible();
  await expect.poll(() => new URL(page.url()).searchParams.get("scenario")).toBe("offline");

  // Wait past old stream timers; old streaming reply must never bleed into offline view.
  await page.waitForTimeout(900);
  await expect(page.getByText("已完成第一阶段分析")).toHaveCount(0);
  await expect(page.getByText("当前离线，可继续编辑草稿")).toBeVisible();

  // Switch back to streaming, reset mid-stream, then verify full replay completes
  await page.getByTestId("scenario-select").click();
  await page.getByRole("option", { name: "流式回复中" }).click();
  await page.getByTestId("scenario-reset").click();
  await expect(
    page.getByText("因此即便在流式回复中途重置或切换场景，旧订阅与延迟事件也不会写回新场景。"),
  ).toBeVisible({ timeout: 5000 });

  await page.getByTestId("scenario-replay").click();
  await expect(
    page.getByText("因此即便在流式回复中途重置或切换场景，旧订阅与延迟事件也不会写回新场景。"),
  ).toBeVisible({ timeout: 5000 });
  expect(errors).toEqual([]);
});

test("无需真实项目即可查看模拟文件、Diff 变更审阅与模拟终端输出", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await page.goto(`${server.url}/app?scenario=workbench&theme=dark`);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

  // Diff panel is open by default with 2 mock files
  await expect(page.locator('section[data-path="packages/design/src/index.tsx"]')).toBeVisible({
    timeout: 5000,
  });
  await expect(
    page.locator('section[data-path="apps/desktop/src/workspace-ui.tsx"]'),
  ).toBeVisible();

  // Stage the unstaged mock file
  const unstagedSection = page.locator('section[data-path="packages/design/src/index.tsx"]');
  await unstagedSection.getByRole("button", { name: "暂存" }).click();
  await expect(page.getByText("文件变更已更新。")).toBeVisible();

  // Switch to Files tab and read a mock file
  await page.getByRole("tab", { name: "文件" }).click();
  await page.getByRole("button", { name: "打开 README.md" }).click();
  await expect(page.getByText("Koto 本地模拟工作区", { exact: true })).toBeVisible({
    timeout: 5000,
  });

  // Verify User Terminal is open and renders simulated output without real commands
  const terminalHost = page.locator('[data-terminal-host="term-1"]');
  await expect(terminalHost).toBeVisible();
  await expect(terminalHost).toContainText("Koto 模拟终端", { timeout: 5000 });

  // Send a simulated command into the terminal and verify output
  const terminalInput = terminalHost.getByLabel("终端输入");
  await terminalInput.focus();
  await page.keyboard.type("ls");
  await page.keyboard.press("Enter");
  await expect(terminalHost).toContainText("README.md", { timeout: 5000 });

  expect(errors).toEqual([]);
});
