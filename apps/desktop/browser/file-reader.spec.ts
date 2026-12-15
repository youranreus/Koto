import { expect, test } from "@playwright/test";
import { build } from "esbuild";

test.beforeEach(async ({ page }, info) => {
  await page.goto(`about:blank#${info.title.split(" ")[0]}`);
  const files = await build({
    entryPoints: ["browser/file-reader.fixture.tsx"],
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
test("selects code across line 400 and quotes a frozen range in the original document", async ({
  page,
}) => {
  const code = page.getByLabel("只读源码");
  await expect(code).toHaveAttribute("contenteditable", "false");
  await expect(code.getByText("const value = 400", { exact: true })).toBeInViewport();
  const first = await code.getByText("const value = 399", { exact: true }).boundingBox();
  const last = await code.getByText("const value = 401", { exact: true }).boundingBox();
  if (!first || !last) throw Error("source missing");
  await page.mouse.move(first.x + 1, first.y + 5);
  await page.mouse.down();
  await page.mouse.move(last.x + 220, last.y + 5, { steps: 10 });
  await page.mouse.up();
  await page.getByRole("button", { name: "引用选区" }).click();
  await expect(page.locator("output")).toHaveText(
    JSON.stringify({
      start: 399,
      end: 401,
      text: "const value = 399\r\nconst value = 400\r\nconst value = 401",
    }),
  );
  await page.getByLabel("跳转到行").fill("926");
  await page.getByLabel("跳转到行").press("Enter");
  await expect(code.getByText("const value = 926", { exact: true })).toBeInViewport();
});
test("large documents search across the raw transport boundary and navigate back", async ({
  page,
}) => {
  const input = page.getByLabel("在文件中查找");
  await input.fill("尾部内容");
  await input.press("Enter");
  await expect(page.getByLabel("只读源码").getByText("尾部内容")).toBeInViewport();
  await page.getByRole("button", { name: "引用选区" }).click();
  await expect(page.locator("output")).toHaveText(
    JSON.stringify({ start: 3, end: 3, text: "尾部内容" }),
  );
  await input.fill("前端");
  await input.press("Shift+Enter");
  await expect(page.getByRole("button", { name: "引用选区" })).toBeEnabled();
  await page.getByRole("button", { name: "引用选区" }).click();
  await expect(page.locator("output")).toHaveText(
    JSON.stringify({ start: 1, end: 1, text: "前端" }),
  );
});
test("markdown previews contain no external images or active links", async ({ page }) => {
  await page.getByRole("button", { name: "预览" }).click();
  await expect(page.getByRole("heading", { name: "说明" })).toBeVisible();
  await expect(page.locator("a,img,iframe")).toHaveCount(0);
  await page.getByRole("button", { name: "源码" }).click();
  await expect(page.getByLabel("只读源码")).toBeVisible();
});
