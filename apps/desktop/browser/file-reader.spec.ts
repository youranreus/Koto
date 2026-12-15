import { expect, test } from "@playwright/test";
import { build } from "esbuild";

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
    { data: samplePdf(), type: sample === "broken" ? "text/html" : "application/pdf" },
  );
  const files = await build({
    entryPoints: ["browser/file-reader.fixture.tsx"],
    bundle: true,
    platform: "browser",
    outdir: "fixture",
    write: false,
  });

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
function samplePdf() {
  const draw = "1 0 0 rg 0 0 100 100 re f";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /OpenAction 5 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents 4 0 R /Annots [6 0 R] >>",
    `<< /Length ${draw.length} >>\nstream\n${draw}\nendstream`,
    "<< /Type /Action /S /JavaScript /JS (app.alert\\(1\\)) >>",
    "<< /Type /Annot /Subtype /Link /Rect [0 0 100 100] /A << /S /URI /URI (https://example.invalid) >> >>",
  ];
  let pdf = "%PDF-1.6\n";
  let xref = "xref\n0 7\n0000000000 65535 f \n";
  for (const [i, body] of objects.entries()) {
    xref += `${String(pdf.length).padStart(10, "0")} 00000 n \n`;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
  }
  return `${pdf}${xref}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}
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
