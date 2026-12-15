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
test("两种排版保留片段边界的空格并复制原始标记", async ({ page }, info) => {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.goto("/iframe.html?id=reader--conversation&viewMode=story");
    const conversation = page.getByRole("region", { name: "消息记录" });
    await expect(conversation).toHaveCount(2);
    await expect(page.locator("html")).toHaveAttribute("data-theme", colorScheme);
    for (const view of await conversation.all()) {
      expect(await view.locator("[data-kind=assistant]").last().textContent()).toBe(" done");
      await view.getByRole("button", { name: "复制回复" }).first().click();
      await expect(page.getByRole("status")).toHaveText("**两项变更**已完成，清单已更新。");
      await expect(view.locator("pre code span").first()).toBeVisible();
    }
    await page.screenshot({ path: info.outputPath(`conversation-${colorScheme}.png`) });
  }
});
