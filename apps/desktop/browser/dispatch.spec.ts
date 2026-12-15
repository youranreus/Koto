import { expect, test } from "@playwright/test";
import { build } from "esbuild";

test.beforeEach(async ({ page }) => {
  const files = await build({
    entryPoints: ["browser/dispatch.fixture.tsx"],
    bundle: true,
    platform: "browser",
    outdir: "fixture",
    write: false,
  });
  await page.setContent("<main></main>");
  for (const file of files.outputFiles)
    if (file.path.endsWith(".css")) await page.addStyleTag({ content: file.text });
    else await page.addScriptTag({ content: file.text });
});
test("checks edited inputs and clamps the permission choice before approval", async ({ page }) => {
  await expect(page.getByText("小李派发请求")).toBeVisible();
  await expect(page.getByText(/工作区干净/)).toBeVisible({ timeout: 500 });
  await page.getByLabel("任务内容").fill("更改内容");
  await page.getByRole("button", { name: "批准", exact: true }).click();
  await expect(page.locator("output")).toContainText("更改内容");
  await expect(page.locator("output")).toContainText("approval-required");
  await page.getByText("模拟锁定").click();
  await expect(page.getByRole("button", { name: "批准", exact: true })).toBeDisabled();
  await page.getByText("拒绝", { exact: true }).click();
  await expect(page.locator("output")).toContainText("reject");
});
test("confirms a single machine without implicitly stopping all devices", async ({ page }) => {
  await page.getByRole("button", { name: "紧急停止", exact: true }).click();
  await page.getByRole("button", { name: "停止工作室" }).click();
  await expect(page.locator("output")).toBeEmpty();
  await page.getByRole("button", { name: "确认停止" }).click();
  await expect(page.locator("output")).toContainText('"scope":"machine"');
});
test("shows Git warnings before handoff and lets the user cancel", async ({ page }) => {
  await page.getByRole("button", { name: "交接会话" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("未提交");
  await expect(dialog).toContainText("未推送");
  await expect(dialog).toContainText("不会同步源码");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(page.locator("output")).not.toContainText('"kind":"handoff"');
});
test("does not convert a pending stop confirmation into an unlock if another device locks first", async ({
  page,
}) => {
  await page.getByRole("button", { name: "紧急停止", exact: true }).click();
  await page.getByRole("button", { name: "全局紧急停止" }).click();
  await page
    .locator("main button")
    .first()
    .evaluate((button) => (button as HTMLButtonElement).click());
  await expect(page.getByRole("button", { name: "确认停止" })).toBeDisabled({ timeout: 1000 });
  await expect(page.getByRole("button", { name: "确认解除" })).toHaveCount(0);
});
test("disables both decisions on expiry", async ({ page }) => {
  await page.clock.install();
  await page.clock.fastForward(65000);
  await expect(page.getByRole("button", { name: "批准", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "拒绝", exact: true })).toBeDisabled();
});

test("reviews the prepared brief before handing off to a selected worktree", async ({ page }) => {
  await page.getByRole("button", { name: "交接会话" }).click();
  await expect(page.locator("output")).toContainText('"kind":"preview"');
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("目标设备与项目").click();
  await page.getByRole("option").first().click();
  await dialog.getByText("已有 Worktree", { exact: true }).first().click();
  await dialog.getByLabel("交接后立即开始").uncheck();
  await dialog.getByText("预览简报").click();
  await expect(page.locator("output")).toContainText('"autoStartTurn":false');
  await expect(page.locator("output")).toContainText('"worktreeId":"w"');
  await expect(dialog).toContainText("完整简报示例");
  await dialog.getByText("确认交接").click();
  await expect(page.locator("output")).toContainText('"confirmationId":"confirmed"');
});

test("shows the existing child and requires acknowledgement after an unverified handoff", async ({
  page,
}) => {
  await page.getByRole("button", { name: "交接会话" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("目标设备与项目").click();
  await page.getByRole("option").first().click();
  await dialog.getByLabel("交接备注").fill("fail");
  await dialog.getByText("预览简报").click();
  await dialog.getByText("确认交接").click();
  await expect(dialog).toContainText("请先核对派生会话", { timeout: 1000 });
  await expect(dialog.getByRole("button", { name: "确认交接", exact: true })).toHaveCount(0);
  await expect(dialog.getByText("重新读取")).toHaveCount(0);
  await dialog.getByRole("button", { name: /已建会话/ }).click();
  await expect(page.locator("output")).toHaveText("m/repo/child");
  await page.getByRole("button", { name: "交接会话" }).click();
  await expect(page.locator("output")).toHaveText("m/repo/child");
  await dialog.getByRole("button", { name: "已核对，重新预览" }).click();
  await expect(page.locator("output")).toContainText('"reviewedId":"attempt"');
});

test("recent dispatch opens the created session on its own device and project", async ({
  page,
}) => {
  await page.getByText("近期派发").click();
  await page.getByRole("button", { name: "打开会话", exact: true }).click();
  await expect(page.locator("output")).toHaveText("m/repo/target");
});
