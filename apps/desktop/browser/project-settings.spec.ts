import { expect, test } from "@playwright/test";
import { build } from "esbuild";

test.beforeEach(async ({ page }) => {
  const files = await build({
    entryPoints: ["browser/project-settings.fixture.tsx"],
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
test("project drafts survive failed saves and destructive actions require a second click", async ({
  page,
}) => {
  const script = page.getByLabel("Worktree 初始化脚本");
  await script.fill("pnpm install");
  await page.getByText("取消", { exact: true }).click();
  await expect(script).toHaveValue("");
  await script.fill("pnpm install");
  await page.getByLabel(/允许小李在主目录/).click();
  await page.getByText("保存项目").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(script).toHaveValue("pnpm install");
  await page.getByText("保存项目").click();
  await expect(page.getByRole("status")).toContainText("已保存");
  await page.getByText("移除项目", { exact: true }).click();
  await page.getByText("取消", { exact: true }).click();
  await expect(script).toHaveValue("pnpm install");
  await page.getByText("移除项目", { exact: true }).click();
  await page.getByText("确认移除").click();
  await expect(script).toHaveCount(0);
});
test("local ceilings are hidden for remote devices and unpair can be cancelled", async ({
  page,
}) => {
  await page.getByText("显示多机").click();
  await expect(page.getByText("本机安全上限", { exact: true })).toBeVisible();
  await page.getByRole("combobox", { name: "选择设备" }).click();
  await page.getByRole("option", { name: /另一台设备/ }).click();
  await expect(page.getByText("本机安全上限", { exact: true })).toHaveCount(0);
  await page.getByText("解除配对", { exact: true }).click();
  await page.getByText("取消", { exact: true }).click();
  await expect(page.getByText("已连接 Hub")).toBeVisible();
  await page.getByText("解除配对", { exact: true }).click();
  await page.getByText("确认解除").click();
  await expect(page.getByText("粘贴配对链接")).toBeVisible();
});
