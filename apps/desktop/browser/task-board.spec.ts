import { expect, test } from "@playwright/test";
import { build } from "esbuild";

test.beforeEach(async ({ page }) => {
  const { outputFiles } = await build({
    entryPoints: ["browser/task-board.fixture.tsx"],
    bundle: true,
    platform: "browser",
    outdir: "fixture",
    write: false,
  });
  await page.setContent("<main></main>");
  for (const file of outputFiles)
    if (file.path.endsWith(".css")) await page.addStyleTag({ content: file.text });
    else await page.addScriptTag({ content: file.text });
});
test("three columns filter closed work separately and resolve only a matching source", async ({
  page,
}) => {
  await expect(page.getByRole("heading", { level: 3 })).toHaveCount(3);
  await expect(page.getByText("事项 3")).toBeHidden();
  await expect(page.getByText("事项 4")).toBeHidden();
  await page.getByRole("switch", { name: "显示已完成" }).click();
  await expect(page.getByText("事项 3")).toBeVisible();
  await expect(page.getByText("事项 4")).toBeHidden();
  await page.getByRole("switch", { name: "显示已取消" }).click();
  await expect(page.getByText("事项 4")).toBeVisible();
  await page.getByLabel("筛选任务").fill("待办");
  await expect(page.getByText("事项 4")).toBeHidden();
  await page.getByText("过期来源").click();
  await expect(page.getByRole("alert")).toHaveText("未找到此任务，可能已被删除。");
  await page.getByText("取消来源").click();
  await expect(page.getByLabel("标题")).toHaveValue("事项 4");
});

test("keeps failed edits, cancels deletion, attaches without prompting and disables offline writes", async ({
  page,
}) => {
  await page.getByText("新建任务").click();
  await page.getByLabel("标题").fill("失败");
  await page.getByText("创建任务").click();
  await expect(page.getByRole("alert")).toBeVisible();
  await expect(page.getByLabel("标题")).toHaveValue("失败");
  await page.getByLabel("标题").fill("修正");
  await page.getByText("创建任务").click();
  await expect(page.locator("output")).toContainText("修正");
  await page.getByText("事项 2").click();
  await page.getByText("删除任务").click();
  await page.getByRole("button", { name: "取消", exact: true }).click();
  await expect(page.locator("output")).not.toContainText("delete");
  await page.getByText("转入小树").click();
  await expect(page.locator("output")).toContainText("attach");
  await expect(page.locator("output")).toContainText("已转入");
  await page.getByText("断开").click();
  await expect(page.getByText("新建任务")).toBeDisabled();
  await page.getByText("事项 2").click();
  await expect(page.getByText("删除任务")).toBeDisabled();
});
