import { expect, test } from "@playwright/test";
import { build } from "esbuild";

test.beforeAll(async () => {
  await build({
    entryPoints: ["browser/diff-review.fixture.tsx"],
    bundle: true,
    platform: "browser",
    outdir: "test-results/review",
    minify: true,
  });
});
test.beforeEach(async ({ page }) => {
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.host !== "review.invalid") return route.abort();
    if (url.pathname === "/")
      return route.fulfill({
        contentType: "text/html",
        body: '<!doctype html><link rel="stylesheet" href="/app.css"><main></main><script src="/app.js"></script>',
        headers: {
          "Content-Security-Policy":
            "default-src 'none'; script-src 'self'; style-src 'self'; img-src data:",
        },
      });
    return route.fulfill({
      path: `test-results/review/diff-review.fixture${url.pathname.endsWith("css") ? ".css" : ".js"}`,
    });
  });
  await page.goto("https://review.invalid/");
});
test("compact review exposes statistics and the complete patch only when expanded", async ({
  page,
}) => {
  const inline = page.locator("details").first();
  await expect(inline).toContainText("+2");
  await expect(inline.locator("diffs-container")).toHaveCount(0);
  await inline.locator("summary").click();
  await expect(inline.getByText("after", { exact: true })).toBeVisible();
});
test("scoped progress survives reopening, while a changed file requires a fresh review", async ({
  page,
}) => {
  const section = page.locator('section[data-path="src/a.txt"]');
  await expect(section.getByText("after", { exact: true })).toBeVisible();
  await expect(page.getByText("此文件的变更未能加载。")).toBeVisible();
  await section.getByRole("button", { name: "标记已审阅" }).click();
  await expect(page.getByText("已审阅 1/2")).toBeVisible();
  await page.getByText("重新打开").click();
  await expect(page.getByText("已审阅 1/2")).toBeVisible();
  await page.getByText("已暂存", { exact: true }).click();
  await expect(page.getByText("已审阅 0/1")).toBeVisible();
  await page.getByText("全部", { exact: true }).click();
  await expect(page.getByText("已审阅 1/2")).toBeVisible();
  await page.getByText("更新文件").click();
  await expect(page.getByText("已审阅 0/2")).toBeVisible();
});
test("expands context, quotes a line, and keeps the snapshot on a new version", async ({
  page,
}) => {
  const section = page.locator('section[data-path="src/a.txt"]');
  await section.getByRole("button", { name: "展开上下文" }).click();
  await expect(section.getByText("context", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "双栏" }).click();
  await expect(section.locator("[data-diff-type=split]")).toBeVisible();
  await section.locator('code[data-additions] [data-column-number="3"]').click();
  await section.getByRole("button", { name: "引用追问" }).click();
  await page.getByText("更新文件").click();
  await expect(page.locator("output")).toHaveText(JSON.stringify(["src/a.txt", 3, 3, "next"]));
});
test("a multi-megabyte file supports full search, line jump and restored review position", async ({
  page,
}) => {
  await page.goto("https://review.invalid/#large");
  await page.reload();
  const section = page.locator('section[data-path="src/a.txt"]');
  await expect(section.getByText("000001 ", { exact: false })).toBeVisible();
  await section.getByLabel("查找变更").fill("024000");
  await section.getByLabel("查找变更").press("Enter");
  await expect(section.getByText("024000 ", { exact: false })).toBeInViewport();
  expect(await section.locator("[data-line]").count()).toBeLessThan(300);
  await section.getByLabel("跳转到行").fill("14500");
  await section.getByLabel("跳转到行").press("Enter");
  await expect(section.locator('[data-line="14500"]')).toBeInViewport();
  await page.getByText("重新打开").click();
  await expect(section.locator('[data-line="14500"]')).toBeInViewport();
});
test("tree navigation, folding and filtering preserve the other file when one fails", async ({
  page,
}) => {
  const tree = page.getByRole("navigation", { name: "变更树" });
  await expect(tree.locator("summary svg")).toBeVisible();
  await tree.locator("summary").getByText("src").click();
  await expect(tree.getByText("a.txt")).toBeHidden();
  await tree.locator("summary").getByText("src").click();
  await tree.getByText("a.txt").click();
  await page.getByText("下一未审阅").click();
  await expect(tree.locator('[aria-current="true"]')).toHaveText("bad");
  await page.getByRole("button", { name: "标记已审阅", exact: true }).first().click();
  await page.getByText("只看未审阅").click();
  await expect(tree.getByText("a.txt")).toHaveCount(0);
  await expect(page.getByText("此文件的变更未能加载。")).toBeVisible();
});
test("quotes the original file inline and the index path after a staged rename", async ({
  page,
}) => {
  const inline = page.locator("details").first();
  await inline.locator("summary").click();
  for (const [container, path] of [
    [inline, "src/old.txt"],
    [page.locator('section[data-path="src/a.txt"]'), "src/a.txt"],
  ] as const) {
    if (path === "src/a.txt") await page.getByText("未暂存", { exact: true }).click();
    await container.getByLabel("查找变更").fill("before");
    await container.getByLabel("查找变更").press("Enter");
    await container.getByRole("button", { name: "引用追问" }).click({ timeout: 2500 });
    await expect(page.locator("output")).toHaveText(JSON.stringify([path, 1, 1, "before"]), {
      timeout: 2000,
    });
  }
});
test("search reaches the next file across a failed transfer", async ({ page }) => {
  await page.goto("https://review.invalid/#search");
  await page.reload();
  const query = page.locator('section[data-path="src/a.txt"]').getByLabel("查找变更");
  await query.fill("b-only");
  await query.press("Enter");
  const section = page.locator('section[data-path="src/b.txt"]');
  await section.getByRole("button", { name: "引用追问" }).click({ timeout: 2000 });
  await expect(page.locator("output")).toHaveText(JSON.stringify(["src/b.txt", 1, 1, "b-only"]));
  await query.press("Enter");
  await section.getByRole("button", { name: "引用追问" }).click();
  await expect(page.locator("output")).toHaveText(
    JSON.stringify(["src/b.txt", 2, 2, "b-only again"]),
    { timeout: 1500 },
  );
});
test("context toggles reuse the current version only", async ({ page }) => {
  const section = page.locator('section[data-path="src/a.txt"]');
  for (const name of ["展开上下文", "收起上下文", "展开上下文"]) {
    await section.getByRole("button", { name }).click();
  }
  await expect(section.getByText("context", { exact: true })).toBeVisible();
  const count = () => page.evaluate(() => sessionStorage.getItem("src/a.txtalltrue"));
  expect(await count()).toEqual("1");
  await page.getByText("更新文件").click();
  await section.getByRole("button", { name: "展开上下文" }).click();
  await expect.poll(count).toEqual("2");
});
test("revoked cached context and folded patches stay hidden until validated", async ({ page }) => {
  const section = page.locator('section[data-path="src/a.txt"]');
  const button = (name: string) => section.getByRole("button", { name });
  await button("展开上下文").click();
  await button("收起上下文").click();
  await button("展开上下文").waitFor();
  await page.evaluate(() => sessionStorage.setItem("revoked", "true"));
  await button("展开上下文").click();
  await expect(section.getByRole("alert")).toBeVisible({ timeout: 1500 });
  await expect(section.getByText("context", { exact: true })).toHaveCount(0);
  await page.evaluate(() => sessionStorage.removeItem("revoked"));
  await button("重试").click();
  await expect(section.getByText("context", { exact: true })).toBeVisible();
  await button("src/a.txt").click();
  await page.evaluate(() => sessionStorage.setItem("revoked", "true"));
  await button("src/a.txt").click();
  await expect(section.getByRole("alert")).toBeVisible({ timeout: 1500 });
  await expect(section.getByText("context", { exact: true })).toHaveCount(0);
});

test("a truncated patch stays isolated while a sibling switches back to unified lines", async ({
  page,
}) => {
  await page.goto("https://review.invalid/#truncated");
  await page.reload();
  const section = page.locator('section[data-path="src/a.txt"]');
  const failed = page.locator('section[data-path="bad"]');
  await expect(failed.getByRole("alert")).toBeVisible();
  await expect(failed.locator("diffs-container")).toHaveCount(0);
  await page.getByRole("button", { name: "双栏" }).click();
  await expect(section.locator("[data-diff-type=split]")).toBeVisible();
  await page.getByRole("button", { name: "单栏" }).click();
  await expect(section.locator("[data-diff-type=single]")).toBeVisible();
  await expect(section.getByText("after", { exact: true })).toBeVisible();
  await expect(section.locator('[data-column-number="2"]')).toBeVisible();
});

test("one scroll viewport crosses files and pins the active file header", async ({ page }) => {
  await page.goto("https://review.invalid/#scroll");
  await page.reload();
  const first = page.locator('section[data-path="src/a.txt"]');
  const last = page.locator('section[data-path="src/b.txt"]');
  await expect(first.getByText("000001 ", { exact: false })).toBeVisible();
  const header = first.locator("header");
  const top = await header.evaluate((el) => el.getBoundingClientRect().top);
  await first.hover({ position: { x: 40, y: 200 } });
  await page.mouse.wheel(0, 800);
  await expect.poll(() => first.evaluate((el) => el.getBoundingClientRect().top)).toBeLessThan(0);
  await expect(header).toBeInViewport({ ratio: 1 });
  expect(await header.evaluate((el) => el.getBoundingClientRect().top)).toBeCloseTo(top, 0);
  await page.mouse.wheel(0, 1000000);
  await expect(last.getByText("b-only", { exact: true })).toBeInViewport();
  await expect(last.locator("header")).toBeInViewport({ ratio: 1 });
  // Both headers can fit when the second patch is short.
  const secondTop = await last.locator("header").evaluate((el) => el.getBoundingClientRect().top);
  expect(await header.evaluate((el) => el.getBoundingClientRect().bottom)).toBeLessThanOrEqual(
    secondTop,
  );
});

test("reload during scrolling restores the latest viewport before scrollend", async ({ page }) => {
  await page.addInitScript(() => {
    window.addEventListener("scrollend", (event) => event.stopImmediatePropagation(), true);
  });
  await page.goto("https://review.invalid/#large");
  await page.reload();
  const section = page.locator('section[data-path="src/a.txt"]');
  await expect(section.getByText("000001 ", { exact: false })).toBeVisible();
  await section.hover({ position: { x: 40, y: 200 } });
  await page.mouse.wheel(0, 2400);
  const top = () => section.evaluate((el) => el.getBoundingClientRect().top);
  await expect.poll(top).toBeLessThan(-2000);
  const expected = await top();
  await page.reload();
  await expect.poll(top, { timeout: 3000 }).toBeCloseTo(expected, 0);
});

test("an unavailable file version cannot restore or record review progress", async ({ page }) => {
  await page.goto("https://review.invalid/#unknown");
  await page.evaluate(() =>
    sessionStorage.setItem(
      "review",
      JSON.stringify({
        scope: "all",
        split: false,
        pendingOnly: false,
        reviewed: [],
        path: "src/a.txt",
        version: "unavailable",
        y: 2400,
      }),
    ),
  );
  await page.reload();
  const section = page.locator('section[data-path="src/a.txt"]');
  await expect(section.getByRole("button", { name: "展开上下文" })).toBeVisible();
  await expect(section.getByRole("button", { name: "标记已审阅" })).toBeDisabled();
  await expect(section.getByText("000001 ", { exact: false })).toBeInViewport();
  await page.getByRole("navigation", { name: "变更树" }).getByText("a.txt").click();
  await expect(section.getByText("000001 ", { exact: false })).toBeInViewport();
  await section.hover({ position: { x: 40, y: 200 } });
  await page.mouse.wheel(0, 2400);
  await expect
    .poll(() => section.evaluate((el) => el.getBoundingClientRect().top))
    .toBeLessThan(-2000);
  await page.reload();
  await expect(section.getByText("000001 ", { exact: false })).toBeInViewport({ timeout: 2000 });
  expect(
    await page.evaluate(() => JSON.parse(sessionStorage.getItem("review") ?? "{}")),
  ).not.toHaveProperty("version");
});
