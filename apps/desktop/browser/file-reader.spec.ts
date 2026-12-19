import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import { samplePdf } from "./sample-pdf.ts";

let files: { outputFiles: { path: string; text: string }[] };
test.beforeAll(async () => {
  files = await build({
    entryPoints: ["browser/file-reader.fixture.tsx"],
    bundle: true,
    platform: "browser",
    outdir: "fixture",
    write: false,
  });
});

test.beforeEach(async ({ page }, info) => {
  const sample = info.title.split(" ")[0];
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.host !== "reader.invalid") return route.abort();
    if (url.pathname === "/pdf.worker.mjs")
      return route.fulfill({
        path: "dist/app/renderer/pdf.worker.mjs",
        contentType: "text/javascript",
      });
    return route.fulfill({ body: "<main></main>", contentType: "text/html" });
  });
  await page.goto(`https://reader.invalid/#${sample}`);
  await page.evaluate(
    ({ data, type }) => {
      window.fetch = async (input) => {
        if (String(input) !== "koto-preview://document/12233445-0000-4111-a222-000000000001")
          throw Error();
        return new Response(data, { headers: { "content-type": type } });
      };
    },
    {
      data: samplePdf(info.title.includes("remembers")),
      type: sample === "broken" ? "text/html" : "application/pdf",
    },
  );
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
  await page.getByRole("button", { name: "引用追问" }).click();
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
  await page.getByRole("button", { name: "引用追问" }).click();
  await expect(page.locator("output")).toHaveText(
    JSON.stringify({ start: 3, end: 3, text: "尾部内容" }),
  );
  await input.fill("前端");
  await input.press("Shift+Enter");
  await expect(page.getByRole("button", { name: "引用追问" })).toBeEnabled();
  await page.getByRole("button", { name: "引用追问" }).click();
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
test("pdf paints a static page without actions or links", async ({ page }) => {
  const canvas = page.locator("canvas");
  await expect(canvas).toBeVisible();
  await expect
    .poll(() =>
      canvas.evaluate((el) =>
        Array.from((el as HTMLCanvasElement).getContext("2d")?.getImageData(2, 2, 1, 1).data ?? []),
      ),
    )
    .toEqual([255, 0, 0, 255]);
  await expect(page.locator("a,embed,object,iframe")).toHaveCount(0);
});
for (const name of ["bad URL", "broken MIME"])
  test(`${name} stays local`, async ({ page }) => {
    await expect(page.getByRole("alert")).toContainText("无法预览");
    await expect(page.locator("canvas,img,object,iframe")).toHaveCount(0);
  });
test("svg rebuilds static geometry without document actions, CSS or references", async ({
  page,
}) => {
  await page.getByRole("button", { name: "预览" }).click();
  const preview = page.getByRole("img", { name: "静态图形" });
  await expect(preview.locator("path")).toHaveAttribute("fill", "red");
  await expect(preview.locator("script,image,foreignObject,[stroke]")).toHaveCount(0);
  expect(await preview.getAttribute("onload")).toBeNull();
});
test("entities keep the SVG in text mode", async ({ page }) => {
  await page.getByRole("button", { name: "预览" }).click();
  await expect(page.getByRole("alert")).toContainText("无法预览");
  await expect(page.getByRole("img")).toHaveCount(0);
});
test("large selection copies the entire raw text through off-screen viewport gaps", async ({
  page,
}) => {
  const code = page.getByLabel("只读源码");
  await code.focus();
  await code.press("Meta+a");
  const result = await code.evaluate((el) => {
    const data = new DataTransfer();
    el.dispatchEvent(
      new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }),
    );
    const text = data.getData("text/plain");
    return {
      length: text.length,
      first: text.startsWith(`${"a".repeat(70000)}前端\n`),
      last: text.endsWith("尾部内容"),
    };
  });
  expect(result).toEqual({ length: 70000 + 2 + 1 + 12 * 210000 + 1 + 4, first: true, last: true });
  await code.press("Meta+f");
  await expect(page.getByLabel("在文件中查找")).toBeFocused();
});
test("book previews mount only nearby Markdown blocks while keeping the end reachable", async ({
  page,
}) => {
  await page.getByRole("button", { name: "预览" }).click();
  const article = page.locator("[data-file-preview]");
  await expect(article.getByRole("heading", { name: "首节" })).toBeVisible();
  expect(await article.getByRole("heading").count()).toBeLessThan(80);
  await article.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(article.getByRole("heading", { name: "末节" })).toBeVisible();
});

test("pdf remembers the current page when remounted", async ({ page }) => {
  await page.getByText("下一页").click();
  await expect(page.getByLabel("第 2 页")).toBeVisible();
  await page.getByText("重建").click();
  await expect(page.getByLabel("第 2 页")).toBeVisible();
});
test("book remembers the preview scroll position after remount", async ({ page }) => {
  await page.getByText("预览").click();
  const article = page.locator("[data-file-preview]");
  await expect(article.getByRole("heading", { name: "首节" })).toBeVisible();
  await article.evaluate((el) => (el.scrollTop = 1200));
  await page.getByText("重建").click();
  await expect(page.getByText("源码", { exact: true })).toBeVisible();
  await expect.poll(() => article.evaluate((el) => el.scrollTop)).toBeGreaterThan(1000);
});

test("dense Markdown restores the paragraph at the bottom despite collapsed estimates", async ({
  page,
}) => {
  await page.getByText("预览").click();
  const article = page.locator("[data-file-preview]");
  await expect(article.getByRole("heading", { name: "标题 0", exact: true })).toBeInViewport();
  const last = article.getByRole("heading", { name: "标题 649", exact: true });
  await expect
    .poll(async () => {
      await article.evaluate((el) => (el.scrollTop = el.scrollHeight));
      return last.evaluateAll(([el]) => {
        const box = el?.closest("[data-file-preview]");
        return (
          !!el && !!box && el.getBoundingClientRect().bottom <= box.getBoundingClientRect().bottom
        );
      });
    })
    .toBe(true);
  await expect(last).toBeInViewport();
  const y = await last.evaluate((el) => el.getBoundingClientRect().top);
  await page.getByText("重建").click();
  await expect(last).toBeInViewport();
  await expect
    .poll(async () => Math.abs((await last.evaluate((el) => el.getBoundingClientRect().top)) - y))
    .toBeLessThan(2);
});
