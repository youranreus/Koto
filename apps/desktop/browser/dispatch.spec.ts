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
