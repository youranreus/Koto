import { expect, test } from "@playwright/test";

test("只解析安全正文、表格与代码，复制保留源文", async ({ page }) => {
  const outbound: string[] = [];
  await page.route("https://example.org/**", (route) => {
    outbound.push(route.request().url());
    return route.abort();
  });
  await page.goto("/iframe.html?id=reader--document&viewMode=story");
  await expect(page.getByRole("cell", { name: "校验" })).toBeVisible({ timeout: 10000 });
  await expect(page.locator("del")).toHaveText("旧条目");
  await expect(page.locator("article img, article iframe, article script, article a")).toHaveCount(
    0,
  );
  await expect(page.locator("pre code span").first()).toBeVisible();
  await page.locator("article pre").hover();
  await page.getByRole("button", { name: "复制代码" }).click();
  await expect(page.getByRole("status")).toHaveText("const value = 1");
  expect(outbound).toEqual([]);
});
test("运行中展开，成功收束，主动阅读、失败与待审批不收束", async ({ page }) => {
  await page.goto("/iframe.html?id=reader--steps&viewMode=story");
  const step = page.getByRole("button", { name: "读取目录" });
  await expect(step).toHaveAttribute("aria-expanded", "true");
  const manual = page.getByRole("button", { name: "运行检查" });
  await manual.click();
  await manual.click();
  await page.getByRole("button", { name: "完成" }).click();
  await expect(step).toHaveAttribute("aria-expanded", "false");
  await expect(manual).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByText("权限不足")).toBeVisible();
  await expect(page.getByText("请确认操作")).toBeVisible();
});
test("上翻后插入历史、图片与流式内容保持阅读位置，回到底部继续跟随", async ({ page }) => {
  await page.goto("/iframe.html?id=reader--history&viewMode=story");
  const viewport = page.getByRole("region", { name: "消息记录" });
  const gap = () =>
    viewport.evaluate((node) => node.scrollHeight - node.scrollTop - node.clientHeight);
  await expect.poll(gap).toBeLessThan(2);
  expect(await viewport.locator("[data-row]").count()).toBeLessThan(100);
  await viewport.hover();
  await page.mouse.wheel(0, -750);
  const back = page.getByRole("button", { name: "回到底部" });
  await expect(back).toBeVisible();
  const anchor = await viewport.evaluate((node) => {
    const y = node.getBoundingClientRect().top;
    const row = Array.from(node.querySelectorAll<HTMLElement>("[data-row]")).find(
      (row) => row.getBoundingClientRect().top >= y,
    );
    if (!row) throw Error("缺少可见消息");
    return { id: row.dataset.messageId, top: row.getBoundingClientRect().top };
  });
  for (const action of ["补入历史", "追加", "显示图片"]) {
    await page.getByRole("button", { name: action }).click();
    const item = viewport.locator(`[data-message-id="${anchor.id}"]`);
    await expect
      .poll(async () => Math.abs(((await item.boundingBox())?.y as number) - anchor.top))
      .toBeLessThan(2);
  }
  await back.click();
  await expect.poll(gap).toBeLessThan(2);
  await page.getByRole("button", { name: "追加" }).click();
  await expect(page.getByText(/流式片段/)).toBeVisible();
  await expect.poll(gap).toBeLessThan(2);
});
test("拖选跨越虚拟窗口，插入历史与图片、流式更新后复制选中的正文", async ({ page }) => {
  await page.goto("/iframe.html?id=reader--history&viewMode=story");
  const viewport = page.getByRole("region", { name: "消息记录" });
  const end = viewport.getByText("消息 299 的正文");
  await expect(end).toBeInViewport();
  const box = await end.boundingBox();
  if (!box) throw Error("最后一行不可见");
  await page.mouse.move(box.x + box.width - 1, box.y + 9);
  await page.mouse.down();
  await page.mouse.move(box.x, box.y - 90, { steps: 10 });
  await page.mouse.wheel(0, -1170);
  await expect(viewport.getByText("消息 280 的正文")).toBeInViewport();
  const start = await viewport.getByText("消息 280 的正文").boundingBox();
  if (!start) throw Error("上翻后缺少正文");
  await page.mouse.move(start.x + 1, start.y + 8, { steps: 8 });
  await page.mouse.up();
  const selected = () =>
    page.evaluate(() => window.getSelection()?.toString().split(/\n+/).filter(Boolean));
  const expected = Array.from({ length: 20 }, (_, i) => `消息 ${280 + i} 的正文`);
  await expect.poll(selected).toEqual(expected);
  for (const name of ["补入历史", "显示图片", "追加"]) {
    await page
      .getByRole("button", { name })
      .evaluate((node) => (node as HTMLButtonElement).click());
    await expect.poll(selected).toEqual(expected);
  }
  await expect(viewport.locator("pre code span").first()).toBeAttached();
  expect(
    await viewport
      .locator("img")
      .first()
      .evaluate((node) => (node as HTMLImageElement).naturalWidth),
  ).toBe(1);
  await expect.poll(selected).toEqual(expected);
  const copied = await end.evaluate((node) => {
    const clipboardData = new DataTransfer();
    node.dispatchEvent(
      new ClipboardEvent("copy", { clipboardData, bubbles: true, cancelable: true }),
    );
    return clipboardData.getData("text/plain");
  });
  expect(copied.split(/\n+/).filter(Boolean)).toEqual(expected);
  await page.getByRole("button", { name: "回到底部" }).click();
  await expect(page.getByText(/流式片段/)).toBeVisible();
});
test("两种排版保留片段边界的空格并复制原始标记", async ({ page }) => {
  await page.goto("/iframe.html?id=reader--conversation&viewMode=story");
  const conversation = page.getByRole("region", { name: "消息记录" });
  await expect(conversation).toHaveCount(2);
  for (const view of await conversation.all()) {
    expect(await view.locator("[data-kind=assistant]").last().textContent()).toBe(" done");
    await view.getByRole("button", { name: "复制回复" }).first().click();
    await expect(page.getByRole("status")).toHaveText("**两项变更**已完成，清单已更新。");
    await expect(view.locator("pre code span").first()).toBeVisible();
  }
});

test("跨消息截取原文，完整保留粗体与相对链接，仅派发安全路径", async ({ page }) => {
  await page.goto("/iframe.html?id=reader--sources&viewMode=story");
  const viewport = page.getByRole("region", { name: "消息记录" });
  await expect(viewport.getByText("示例")).toBeVisible();
  const copied = await viewport.evaluate((view) => {
    const start = view.querySelector('[data-message-id="src"] p > span')?.firstChild;
    const end = view.querySelector('[data-message-id="dst"] p > span:last-child')?.lastChild;
    if (!start || !end) throw Error("未显示消息正文");
    document.getSelection()?.setBaseAndExtent(start, 1, end, 2);
    const clipboardData = new DataTransfer();
    view.dispatchEvent(
      new ClipboardEvent("copy", { clipboardData, bubbles: true, cancelable: true }),
    );
    return clipboardData.getData("text/plain");
  });
  expect(copied).toBe(
    "参考 **示例** [app.ts](src/app.ts) $lint $PATH\n还有 [文档](https://example.org/doc) 和",
  );
  await expect(viewport.locator("[data-skill]")).toHaveText("$lint");
  await viewport.getByRole("button", { name: "app.ts" }).click();
  await expect(page.getByRole("status")).toHaveText("src/app.ts");
  await expect(viewport.getByRole("button", { name: /越界|非法/ })).toHaveCount(0);
});

test("超大代码块保留全文且不分词，后续小块仍可高亮", async ({ page }) => {
  await page.goto("/iframe.html?id=reader--big-block&viewMode=story");
  const blocks = page.locator("#storybook-root pre code");
  await expect(blocks.last().locator("span").first()).toBeVisible();
  await expect(blocks.first()).toHaveText(`//${"x".repeat(65537)}\nconst sample = 2;`);
  await expect(blocks.first().locator("span")).toHaveCount(0, { timeout: 300 });
});

test("流式片段合并时暂留选中节点，取消选择后显示正式回复", async ({ page }) => {
  await page.goto("/iframe.html?id=reader--finalize&viewMode=story");
  const view = page.getByRole("region", { name: "消息记录" });
  await expect(view.getByText("开始的内容")).toBeVisible();
  await view.evaluate((node) => {
    const range = document.createRange();
    range.selectNodeContents(node);
    document.getSelection()?.removeAllRanges();
    document.getSelection()?.addRange(range);
  });
  await expect(page.getByRole("button", { name: "回到底部" })).toBeVisible();
  await page
    .getByRole("button", { name: "收到正式回复" })
    .evaluate((node) => (node as HTMLButtonElement).click());
  await expect(view.getByText("开始的内容")).toBeVisible({ timeout: 500 });
  expect(await view.evaluate(() => document.getSelection()?.toString())).toContain("后续的内容");
  await page.evaluate(() => document.getSelection()?.removeAllRanges());
  await expect(view.getByText("合并后的正文")).toBeVisible();
});
test("选中文件名的一部分不夹带残缺标记", async ({ page }) => {
  await page.goto("/iframe.html?id=reader--sources&viewMode=story");
  const label = page.getByRole("button", { name: "app.ts" });
  const copy = await label.evaluate((node) => {
    const text = node.querySelector("span[data-md-start]")?.firstChild;
    if (!text) throw Error("缺少文件名");
    return (
      [
        [0, 3],
        [3, 6],
        [0, 6],
      ] as const
    ).map(([from, to]) => {
      document.getSelection()?.setBaseAndExtent(text, from, text, to);
      const clipboardData = new DataTransfer();
      node.dispatchEvent(
        new ClipboardEvent("copy", { clipboardData, bubbles: true, cancelable: true }),
      );
      return clipboardData.getData("text/plain");
    });
  });
  expect(copy).toEqual(["app", ".ts", "[app.ts](src/app.ts)"]);
});

test("跨消息选区根据解码后的字符定位实体和转义", async ({ page }) => {
  await page.goto("/iframe.html?id=reader--sources&viewMode=story");
  const view = page.getByRole("region", { name: "消息记录" });
  await expect(view.getByText("A & B")).toBeVisible();
  const parts = await view.evaluate((node) => {
    const a = node.querySelector('[data-message-id="entity"] p > span')?.firstChild;
    const b = node.querySelector('[data-message-id="escaped"] p > span')?.firstChild;
    if (!a || !b) throw Error("未显示正文");
    return [
      [4, 5],
      [2, 3],
      [1, 4],
    ].map(([start, end]) => {
      document.getSelection()?.setBaseAndExtent(a, start ?? 0, b, end ?? 0);
      const clipboardData = new DataTransfer();
      node.dispatchEvent(
        new ClipboardEvent("copy", { clipboardData, cancelable: true, bubbles: true }),
      );
      return clipboardData.getData("text/plain");
    });
  });
  expect(parts).toEqual(["B\nC \\* D", "&amp; B\nC \\*", " &amp; B\nC \\* "]);
});

test("反引号路径保留行内代码，显式链接跳到行号", async ({ page }) => {
  await page.goto("/iframe.html?id=reader--inline-links&viewMode=story");
  await expect(page.locator("p code").filter({ hasText: "src/a.ts:42" })).toHaveCSS(
    "border-radius",
    "4px",
  );
  await page.getByRole("button", { name: "文件" }).click();
  await expect(page.getByRole("status")).toHaveText("src/a.ts:42");
  const link = page.getByRole("button", { name: "链接" });
  await expect(link).toHaveCSS("padding-inline-start", "4px");
  const before = await link.boundingBox();
  await link.hover();
  expect(await link.boundingBox()).toEqual(before);
});
