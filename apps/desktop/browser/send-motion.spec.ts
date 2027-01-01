import { expect, type Page, test } from "@playwright/test";
import { type DevServerHandle, startDevServer } from "../dev/vite-server.ts";
import type { Intent, View } from "../src/access.ts";

let server: DevServerHandle;
test.beforeAll(async () => {
  server = await startDevServer({ port: 0, strictPort: false });
});
test.afterAll(() => server.close());
test.use({ reducedMotion: "no-preference" });

async function conversation(page: Page, lines = 40) {
  await page.addInitScript((lines) => {
    let publish: (view: View) => void;
    let view: View = {
      revision: 1,
      connected: true,
      targetKey: "local",
      machineId: "local",
      projects: [{ id: "p", name: "Koto", path: "/repo" }],
      projectId: "p",
      sessionId: "s",
      session: { title: "周末路线", cwd: "/repo" },
      composerTarget: { projectId: "p", sessionId: "s" },
      harnesses: [{ id: "codex", name: "Codex", models: [{ id: "m", name: "Codex" }] }],
      strategy: {
        harnessId: "codex",
        model: "m",
        runtimeMode: "approval-required",
        levels: [],
        settled: false,
      },
      rows: [
        { id: "1", kind: "user", text: "帮我整理行程", seq: 1 },
        {
          id: "2",
          kind: "assistant",
          text: Array.from(
            { length: lines },
            (_, i) => `第 ${i + 1} 站，沿海边步道向东步行十分钟。`,
          ).join("\n\n"),
          seq: 2,
        },
      ],
      detail: "ready",
      pending: false,
    };
    Object.assign(window, {
      kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
      koto: {
        listen(fn: typeof publish) {
          publish = fn;
          return () => {};
        },
        async local(intent: Intent) {
          if (intent.kind === "prompt") return new Promise(() => {});
          return view;
        },
      },
      reply(text: string) {
        view = {
          ...view,
          revision: view.revision + 1,
          turnActive: true,
          rows: [
            ...view.rows.slice(0, 2),
            { id: "3", seq: 3, kind: "user", text: "周六上午出发" },
            { id: "4", seq: 4, kind: "assistant", text, status: "running" },
          ],
        };
        publish(view);
      },
    });
  }, lines);
  await page.goto(`${server.url}/app?desktop=koto`);
  await expect(page.getByText(/第 1 站/).first()).toBeVisible();
  const editor = page.locator("[data-lexical-editor]").first();
  await editor.click();
  await page.keyboard.insertText("周六上午出发");
  return page.locator(".chat .scroll");
}

test("发送与等待不移动历史，正文开始后才跟随", async ({ page }) => {
  const scroll = await conversation(page);
  const position = () => scroll.evaluate((el) => el.scrollTop);
  await expect.poll(position).toBeGreaterThan(500);
  const top = await position();
  await page.keyboard.press("Enter");
  await expect(page.getByText("周六上午出发", { exact: true }).first()).toBeVisible();
  await page.waitForTimeout(550);
  expect(await position()).toBe(top);
  const jump = page.getByRole("button", { name: "回到底部" });
  await expect(jump).toBeVisible();
  await expect(jump.locator(".dot")).toHaveCount(3);
  await page.evaluate(() =>
    (window as unknown as { reply: (text: string) => void }).reply(
      "周六上午八点出发，带上防晒霜。",
    ),
  );
  await expect.poll(position).toBeGreaterThan(top);
});

test("离底发送只播放短预览，等待中点回到底部可查看原位进度", async ({ page }) => {
  const scroll = await conversation(page);
  await scroll.hover();
  await page.mouse.wheel(0, -500);
  await expect(page.getByRole("button", { name: "回到底部" })).toBeVisible();
  const top = await scroll.evaluate((el) => el.scrollTop);
  await page.keyboard.press("Enter");
  await expect(
    page.locator('.chat [aria-hidden="true"]').filter({ hasText: "周六上午出发" }).first(),
  ).toBeVisible({ timeout: 800 });
  await page.waitForTimeout(420);
  expect(await scroll.evaluate((el) => el.scrollTop)).toBe(top);
  const jump = page.getByRole("button", { name: "回到底部" });
  await expect(jump.locator(".dot")).toHaveCount(3);
  await jump.click();
  await expect(jump).toBeHidden();
  await expect(scroll.getByText("周六上午出发", { exact: true })).toBeInViewport();
  await expect(scroll.getByRole("status").last()).toBeVisible();
});

test("有空间时分批呈现开发回复，追加时保留已显示的正文", async ({ page }) => {
  const scroll = await conversation(page, 1);
  await page.keyboard.press("Enter");
  await expect(scroll.getByText("周六上午出发", { exact: true })).toBeVisible();
  const sendChunk = async (text: string) =>
    page.evaluate(
      (text) => (window as unknown as { reply: (text: string) => void }).reply(text),
      text,
    );
  const first = "周六上午八点出发，带上防晒霜，先去海边。";
  await sendChunk(first);
  const reply = scroll.locator(".codingProseBlock").last();
  await expect(reply).toContainText("周");
  expect(await reply.textContent()).not.toContain(first);
  await expect(reply).toHaveText(first);
  await sendChunk(first + "\n\n**注意**海风。");
  await expect(reply).toContainText(first);
  await expect(reply.locator("strong")).toHaveText("注意");
  await expect(page.getByRole("button", { name: "回到底部" })).toBeHidden();
});

test("核对送达时原消息保持原位，上翻后正文到达不追赶", async ({ page }) => {
  const scroll = await conversation(page);
  await page.keyboard.press("Enter");
  const bubble = scroll.getByText("周六上午出发", { exact: true });
  await expect(bubble).toHaveCount(1);
  const original = await bubble.elementHandle();
  await scroll.hover();
  await page.mouse.wheel(0, -400);
  await page.waitForTimeout(350);
  const top = await scroll.evaluate((el) => el.scrollTop);
  await page.evaluate(() =>
    (window as unknown as { reply: (text: string) => void }).reply(
      "我已经查过天气，周六适合出行。",
    ),
  );
  await expect(scroll.getByText("我已经查过天气，周六适合出行。")).toBeVisible();
  expect(await scroll.evaluate((el) => el.scrollTop)).toBe(top);
  await expect(bubble).toHaveCount(1);
  expect(await original?.evaluate((el) => el.isConnected)).toBe(true);
  await expect(page.getByRole("button", { name: "回到底部" }).locator(".dot")).toHaveCount(0);
});
