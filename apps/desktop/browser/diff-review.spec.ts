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
  await page.getByRole("button", { name: "选择审阅范围" }).click();
  await page.getByRole("menuitem", { name: /已暂存/ }).click();
  await expect(page.getByText("已审阅 0/1")).toBeVisible();
  await page.getByRole("button", { name: "选择审阅范围" }).click();
  await page.getByRole("menuitem", { name: /全部未提交/ }).click();
  await expect(page.getByText("已审阅 1/2")).toBeVisible();
  await page.getByText("更新文件").click();
  await expect(page.getByText("已审阅 0/2")).toBeVisible();
});
test("expands context, quotes a line, and keeps the snapshot on a new version", async ({
  page,
}) => {
  const section = page.locator('section[data-path="src/a.txt"]');
  await section.getByRole("button", { name: "展开上下文" }).click();
  await expect(section.getByText("context", { exact: true }).first()).toBeVisible();
  await page.getByRole("button", { name: "更多审阅操作" }).click();
  await page.getByRole("menuitem", { name: "双栏" }).click();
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
  await page.getByRole("button", { name: "下一未审阅" }).click();
  await expect(tree.locator('[aria-current="true"]')).toHaveText("bad");
  await page.getByRole("button", { name: "标记已审阅", exact: true }).first().click();
  await page.getByRole("button", { name: "仅看未审阅" }).click();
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
    if (path === "src/a.txt") {
      await page.getByRole("button", { name: "选择审阅范围" }).click();
      await page.getByRole("menuitem", { name: /未暂存/ }).click();
    }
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
  await expect(section.getByText("context", { exact: true }).first()).toBeVisible();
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
  await expect(section.getByText("context", { exact: true }).first()).toBeVisible();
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
  await page.getByRole("button", { name: "更多审阅操作" }).click();
  await page.getByRole("menuitem", { name: "双栏" }).click();
  await expect(section.locator("[data-diff-type=split]")).toBeVisible();
  await page.getByRole("button", { name: "更多审阅操作" }).click();
  await page.getByRole("menuitem", { name: "单栏" }).click();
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

test("44pt toolbar progressively reveals controls across all 8 breakpoints with zero overflow and read-only branch compare", async ({
  page,
}) => {
  await page.goto("https://review.invalid/#responsive");
  await page.reload();
  const toolbar = page.locator("[data-review-toolbar]");
  await expect(toolbar).toBeVisible();

  for (const width of [340, 479, 480, 619, 620, 719, 720, 960]) {
    await page.getByRole("button", { name: `w:${width}`, exact: true }).click();
    await expect
      .poll(() =>
        page
          .locator("[data-panel-frame]")
          .evaluate((el) => Math.round(el.getBoundingClientRect().width)),
      )
      .toBe(width);

    await expect
      .poll(() =>
        toolbar.evaluate((el) => ({
          height: Math.round(el.getBoundingClientRect().height),
          overflow: el.scrollWidth > el.clientWidth,
        })),
      )
      .toEqual({ height: 44, overflow: false });

    const baseTrigger = toolbar.getByRole("combobox", { name: "比较分支" });
    const nextUnreviewed = toolbar.getByRole("button", { name: "下一未审阅" });
    const filterUnreviewed = toolbar.getByRole("button", { name: "仅看未审阅" });
    const refreshBtn = toolbar.getByRole("button", { name: "刷新变更" });

    if (width < 480) {
      await expect(baseTrigger).toBeHidden();
      await expect(nextUnreviewed).toBeHidden();
      await expect(filterUnreviewed).toBeHidden();
      await expect(refreshBtn).toBeHidden();
    } else if (width < 620) {
      await expect(baseTrigger).toBeVisible();
      await expect(nextUnreviewed).toBeVisible();
      await expect(filterUnreviewed).toBeHidden();
      await expect(refreshBtn).toBeHidden();
    } else {
      await expect(baseTrigger).toBeVisible();
      await expect(nextUnreviewed).toBeVisible();
      await expect(filterUnreviewed).toBeVisible();
      await expect(refreshBtn).toBeVisible();
    }
  }

  // Switch to read-only branch compare and verify all write actions disappear
  await page.getByRole("button", { name: "w:960", exact: true }).click();
  await expect(page.getByRole("button", { name: "提交…" })).toBeVisible();
  await expect(
    page
      .locator('section[data-path="src/a.txt"] header')
      .getByRole("button", { name: "暂存", exact: true }),
  ).toBeVisible();
  await toolbar.getByRole("combobox", { name: "比较分支" }).click();
  await page.getByRole("option", { name: /与 main 比较/ }).click();
  await expect(page.getByRole("button", { name: "提交…" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "暂存", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "取消暂存", exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "丢弃更改…", exact: true })).toHaveCount(0);
});

test("36pt sticky headers, 28pt right list rows, click-to-scroll keeps all patches, and <480pt uses right overlay", async ({
  page,
}) => {
  await page.goto("https://review.invalid/#responsive");
  await page.reload();
  await page.getByRole("button", { name: "w:720", exact: true }).click();

  const headerA = page.locator('section[data-path="src/a.txt"] header');
  const headerB = page.locator('section[data-path="src/b.txt"] header');
  await expect(headerA).toBeVisible();
  await expect(headerB).toBeVisible();
  expect(await headerA.evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(36);
  expect(await headerB.evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(36);

  // Right list rows are 28pt tall
  const tree = page.getByRole("navigation", { name: "变更树" });
  const rowA = tree.getByRole("button", { name: "a.txt" });
  const rowB = tree.getByRole("button", { name: "b.txt" });
  expect(await rowA.evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(28);
  expect(await rowB.evaluate((el) => Math.round(el.getBoundingClientRect().height))).toBe(28);

  // Clicking a file in the right list scrolls to it without hiding the other file
  await rowB.click();
  await expect(page.locator('section[data-path="src/a.txt"]')).toBeVisible();
  await expect(page.locator('section[data-path="src/b.txt"]')).toBeVisible();
  await expect(rowB).toHaveAttribute("aria-current", "true");

  // Below 480pt: split separator disappears and right list becomes an overlay drawer (<= 80% width)
  await page.getByRole("button", { name: "w:479", exact: true }).click();
  await expect(page.getByRole("separator", { name: "变更树" })).toHaveCount(0);
  await expect(page.locator("[data-change-tree-overlay]")).toHaveCount(0);

  await page.getByRole("button", { name: "展开变更树" }).click();
  const overlay = page.locator("[data-change-tree-overlay]");
  await expect(overlay).toBeVisible();
  const overlayWidth = await overlay.evaluate((el) => el.getBoundingClientRect().width);
  expect(overlayWidth).toBeLessThanOrEqual(479 * 0.8 + 1);
  // Clicking a file in the overlay jumps and closes the overlay
  await overlay.getByRole("button", { name: "a.txt" }).click();
  await expect(overlay).toHaveCount(0);
  await expect(page.locator('section[data-path="src/a.txt"]')).toBeVisible();
  await expect(page.locator('section[data-path="src/b.txt"]')).toBeVisible();
});

test("auto split requires panel >= 720pt AND diff body >= 560pt, and manual override takes precedence", async ({
  page,
}) => {
  await page.goto("https://review.invalid/#responsive");
  await page.reload();
  const diffBody = page.locator("[data-diff-layout]");
  const section = page.locator('section[data-path="src/a.txt"]');

  // At 719pt: stays unified even if right change tree is collapsed (body = 719 >= 560, but panel < 720)
  await page.getByRole("button", { name: "w:719", exact: true }).click();
  await page.getByRole("button", { name: "收起变更树" }).click();
  await expect(diffBody).toHaveAttribute("data-diff-layout", "unified");
  await expect(section.locator("[data-diff-type=single]")).toBeVisible();

  // At 720pt with right change tree collapsed (body = 720 >= 560): auto switches to split
  await page.getByRole("button", { name: "w:720", exact: true }).click();
  await expect(diffBody).toHaveAttribute("data-diff-layout", "split");
  await expect(section.locator("[data-diff-type=split]")).toBeVisible();

  // Expanding right change tree at default 160px leaves 560px body (still >= 560 -> split)
  // Widening right change tree so body < 560pt automatically falls back to unified
  await page.getByRole("button", { name: "展开变更树" }).click();
  await expect(diffBody).toHaveAttribute("data-diff-layout", "split");
  await page.getByRole("separator", { name: "变更树" }).press("ArrowLeft");
  await expect(diffBody).toHaveAttribute("data-diff-layout", "unified");
  await expect(section.locator("[data-diff-type=single]")).toBeVisible();

  // At 960pt with 160px right change tree (body ~ 799 >= 560): auto switches to split
  await page.getByRole("button", { name: "w:960", exact: true }).click();
  await expect(diffBody).toHaveAttribute("data-diff-layout", "split");

  // Manual override to unified overrides auto even at 960pt
  await page.getByRole("button", { name: "更多审阅操作" }).click();
  await page.getByRole("menuitem", { name: "单栏" }).click();
  await expect(diffBody).toHaveAttribute("data-diff-layout", "unified");
  await expect(section.locator("[data-diff-type=single]")).toBeVisible();

  // Manual override to split overrides auto even at 480pt
  await page.getByRole("button", { name: "w:480", exact: true }).click();
  await page.getByRole("button", { name: "更多审阅操作" }).click();
  await page.getByRole("menuitem", { name: "双栏" }).click();
  await expect(diffBody).toHaveAttribute("data-diff-layout", "split");
  await expect(section.locator("[data-diff-type=split]")).toBeVisible();

  // Restoring auto layout returns to unified at 480pt
  await page.getByRole("button", { name: "更多审阅操作" }).click();
  await page.getByRole("menuitem", { name: "自动布局" }).click();
  await expect(diffBody).toHaveAttribute("data-diff-layout", "unified");
});

test("selection quote adds (old) tag on old side, preserves draft, and blocks cross-side, cross-file, and cross-hidden-context selections", async ({
  page,
}) => {
  await page.goto("https://review.invalid/#responsive");
  await page.reload();
  await page.getByRole("button", { name: "w:960", exact: true }).click();
  const sectionA = page.locator('section[data-path="src/a.txt"]');
  const sectionB = page.locator('section[data-path="src/b.txt"]');
  const draft = page.getByLabel("草稿");
  await expect(sectionA.locator("[data-diff-type=split]")).toBeVisible();

  // 1. Click old-side line number -> quotes with (old) tag and preserves existing draft
  await sectionA.locator('code[data-deletions] [data-column-number="2"]').click();
  await expect(sectionA.locator("[data-diff-quote]")).toContainText("(old)");
  await sectionA.getByRole("button", { name: "引用追问" }).click();
  await expect(draft).toHaveValue(/请帮我看下：/);
  await expect(draft).toHaveValue(/#L2\) \(old\)/);
  await expect(draft).toHaveValue(/old-line-2/);

  // 2. Same-side drag on new side (lines 2..3) -> quotes range without (old) tag and appends to draft
  const newLine2 = sectionA.locator('code[data-additions] [data-line="2"]').first();
  const newLine3 = sectionA.locator('code[data-additions] [data-line="3"]').first();
  const n2Box = await newLine2.boundingBox();
  const n3Box = await newLine3.boundingBox();
  if (!n2Box || !n3Box) throw Error("missing boxes for same-side drag test");
  await page.mouse.move(n2Box.x + 20, n2Box.y + n2Box.height / 2);
  await page.mouse.down();
  await page.mouse.move(n3Box.x + 20, n3Box.y + n3Box.height / 2);
  await page.mouse.up();
  await expect(sectionA.locator("[data-diff-quote]")).not.toContainText("(old)");
  await sectionA.getByRole("button", { name: "引用追问" }).click();
  await expect(draft).toHaveValue(/#L2-L3\)\n/);
  await expect(draft).toHaveValue(/new-line-2\nnew-line-3/);

  // 3. Cross-side drag (deletions -> additions) must NOT trigger quote bar
  const oldLine = sectionA.locator('code[data-deletions] [data-line="2"]').first();
  const newLine = sectionA.locator('code[data-additions] [data-line="2"]').first();
  const oldBox = await oldLine.boundingBox();
  const newBox = await newLine.boundingBox();
  if (!oldBox || !newBox) throw Error("missing boxes for cross-side test");
  await page.mouse.move(oldBox.x + 20, oldBox.y + oldBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(newBox.x + 20, newBox.y + newBox.height / 2);
  await page.mouse.up();
  await expect(page.locator("[data-diff-quote]")).toHaveCount(0);

  // 4. Cross-hidden-context drag (hunk 1 line 2 -> hunk 2 line 21) must NOT trigger quote bar
  const hunk1Line = sectionA.locator('code[data-additions] [data-line="2"]').first();
  const hunk2Line = sectionA.locator('code[data-additions] [data-line="21"]').first();
  const h1Box = await hunk1Line.boundingBox();
  const h2Box = await hunk2Line.boundingBox();
  if (!h1Box || !h2Box) throw Error("missing boxes for cross-hunk test");
  await page.mouse.move(h1Box.x + 20, h1Box.y + h1Box.height / 2);
  await page.mouse.down();
  await page.mouse.move(h2Box.x + 20, h2Box.y + h2Box.height / 2);
  await page.mouse.up();
  await expect(page.locator("[data-diff-quote]")).toHaveCount(0);

  // 5. Cross-file drag (src/a.txt -> src/b.txt) must NOT trigger quote bar
  const fileALine = sectionA.locator('code[data-additions] [data-line="21"]').first();
  const fileBLine = sectionB.locator('code[data-additions] [data-line="1"]').first();
  const aBox = await fileALine.boundingBox();
  const bBox = await fileBLine.boundingBox();
  if (!aBox || !bBox) throw Error("missing boxes for cross-file test");
  await page.mouse.move(aBox.x + 20, aBox.y + aBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(bBox.x + 20, bBox.y + bBox.height / 2);
  await page.mouse.up();
  await expect(page.locator("[data-diff-quote]")).toHaveCount(0);
});

test("resizing across 480pt keeps SplitPane and Virtualizer mounted and preserves scroll position", async ({
  page,
}) => {
  await page.goto("https://review.invalid/#responsive");
  await page.reload();
  await page.locator("[data-panel-frame]").evaluate((el) => {
    (el as HTMLElement).style.height = "240px";
  });
  await page.getByRole("button", { name: "w:480", exact: true }).click();
  const scroller = page.locator("[data-diff-layout] > *").first();
  await expect(page.locator('section[data-path="src/a.txt"] [data-diff-type]')).toBeVisible();
  await expect(page.locator('section[data-path="src/b.txt"] [data-diff-type]')).toBeVisible();

  const initialTop = await scroller.evaluate((el) => {
    el.setAttribute("data-scroll-sentinel", "kept");
    el.scrollTop = Math.max(80, Math.floor((el.scrollHeight - el.clientHeight) / 2));
    return el.scrollTop;
  });
  expect(initialTop).toBeGreaterThan(0);

  await page.getByRole("button", { name: "w:479", exact: true }).click();
  await expect(page.getByRole("separator", { name: "变更树" })).toHaveCount(0);
  await expect(scroller).toHaveAttribute("data-scroll-sentinel", "kept");
  const narrowTop = await scroller.evaluate((el) => el.scrollTop);
  expect(narrowTop).toBeGreaterThan(0);

  await page.getByRole("button", { name: "w:480", exact: true }).click();
  await expect(page.getByRole("separator", { name: "变更树" })).toHaveCount(1);
  await expect(scroller).toHaveAttribute("data-scroll-sentinel", "kept");
  const restoredTop = await scroller.evaluate((el) => el.scrollTop);
  expect(restoredTop).toBeGreaterThan(0);
});
