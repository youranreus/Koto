import { expect, type Page, test } from "@playwright/test";
import { type DevServerHandle, startDevServer } from "../dev/vite-server.ts";
import type { Intent, View } from "../src/access.ts";

let server: DevServerHandle;
test.beforeAll(async () => {
  server = await startDevServer({ port: 0, strictPort: false });
});
test.afterAll(() => server.close());
test.use({ reducedMotion: "no-preference" });

async function conversation(
  page: Page,
  lines = 40,
  mode: "coding" | "assistant" | "creation" | "attachment" | "receipt" = "coding",
) {
  await page.addInitScript(
    ({ lines, mode }) => {
      let checks = 0;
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
      if (mode === "assistant") {
        view.assistant = {
          binding: { bindingId: "b", status: "online", displayName: "助理", capabilities: [] },
          connected: true,
          busy: false,
          checked: false,
          status: "idle",
          sessionId: "mind",
          draft: { text: "", references: [], attachments: [] },
          pending: undefined,
          failed: undefined,
          pinnedFocus: [],
          groups: [],
          stream: undefined,
          unknown: undefined,
          tasks: { scope: "hub", connected: true, busy: false, stale: false, tasks: [] },
          dispatch: {
            token: "test",
            connected: true,
            pending: [],
            notice: "",
            machines: [],
            globalLocked: false,
            links: [],
            proposals: [],
          },
        };
      }
      if (mode === "attachment") {
        view.composer = {
          projectId: "p",
          sessionId: "s",
          prompt: "",
          attachments: [{ id: "attach1", filename: "路线.pdf", sizeBytes: 124 }],
        };
        view.attachmentUploads = { attach1: "ready" };
      }
      if (mode === "creation") {
        delete view.sessionId;
        delete view.session;
        delete view.strategy;
        view.composerTarget = { projectId: "p" };
        view.composer = { projectId: "p", prompt: "", harnessId: "codex", model: "m" };
        view.detail = "idle";
        view.rows = [];
      }
      Object.assign(window, {
        kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
        koto: {
          listen(fn: typeof publish) {
            publish = fn;
            return () => {};
          },
          async local(intent: Intent) {
            if (mode === "receipt" && intent.kind === "prompt") {
              view = {
                ...view,
                revision: view.revision + 1,
                pending: true,
                pendingId: "sent-once",
                rows: [...view.rows, { id: "pending", kind: "user", text: intent.prompt }],
              };
              return view;
            }
            if (
              mode === "receipt" &&
              intent.kind === "refresh" &&
              intent.pendingId === "sent-once" &&
              ++checks === 2
            ) {
              view = {
                ...view,
                revision: view.revision + 1,
                pending: false,
                pendingId: undefined,
                turnActive: true,
                rows: [
                  ...view.rows.slice(0, 2),
                  { id: "3", kind: "user", text: "周六上午出发", seq: 3 },
                ],
              };
              return view;
            }
            if (intent.kind === "assistant" && view.assistant && intent.action.kind === "draft") {
              view = {
                ...view,
                revision: view.revision + 1,
                assistant: {
                  ...view.assistant,
                  draft: { ...view.assistant.draft, text: intent.action.text },
                },
              };
            }
            if (
              intent.kind === "prompt" ||
              intent.kind === "send" ||
              (intent.kind === "assistant" && intent.action.kind === "send")
            )
              return new Promise(() => {});
            return view;
          },
        },
        online(connected: boolean) {
          view = { ...view, revision: view.revision + 1, connected };
          publish(view);
        },
        reply(text: string) {
          if (mode === "assistant" && view.assistant) {
            view = {
              ...view,
              revision: view.revision + 1,
              assistant: {
                ...view.assistant,
                status: "running",
                stream: { turnId: "turn", reasoning: "", text },
              },
            };
            publish(view);
            return;
          }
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
    },
    { lines, mode },
  );
  await page.goto(`${server.url}/app?desktop=koto`);
  if (mode === "assistant") await page.locator("button.mind").click();
  if (mode === "coding") await expect(page.getByText(/第 1 站/).first()).toBeVisible();
  const editor = page.locator("[data-lexical-editor]").first();
  await editor.click();
  if (mode !== "attachment") await page.keyboard.insertText("周六上午出发");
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

test("助理首发原位等待，回复到达后只显示一次", async ({ page }) => {
  const scroll = await conversation(page, 1, "assistant");
  await page.getByRole("button", { name: "发送给助理" }).click();
  await expect(scroll.getByText("周六上午出发", { exact: true })).toHaveCount(1);
  await expect(scroll.getByRole("status", { name: "助理正在后台处理" })).toBeVisible();
  await expect(page.getByRole("button", { name: "回到底部" })).toBeHidden();
  await page.evaluate(() =>
    (window as unknown as { reply: (text: string) => void }).reply("周六上午见，记得带上防晒霜。"),
  );
  await expect(scroll.getByText("周六上午见，记得带上防晒霜。")).toBeVisible();
  await expect(scroll.getByRole("status", { name: "助理正在后台处理" })).toBeHidden();
  await page.waitForTimeout(250);
});
test("新开发会话首发显示一次，空白处呈现工作进度", async ({ page }) => {
  const scroll = await conversation(page, 1, "creation");
  await page.keyboard.press("Enter");
  await expect(scroll.getByText("周六上午出发", { exact: true })).toHaveCount(1);
  await expect(scroll.getByText("正在启动 Codex")).toBeVisible();
  await expect(page.getByRole("button", { name: "回到底部" })).toBeHidden();
});

test("只剩一条消息的空间时飞行预览落下后保持遮挡，手动查看才显示正文", async ({ page }) => {
  const scroll = await conversation(page, 12);
  await page.keyboard.press("Enter");
  await page.waitForTimeout(550);
  const bubble = scroll.getByText("周六上午出发", { exact: true });
  const jump = page.getByRole("button", { name: "回到底部" });
  await expect(jump.locator(".dot")).toHaveCount(3);
  expect(
    await bubble.evaluate((node) => {
      const box = document.querySelector(".composer")?.getBoundingClientRect();
      const row = node.closest("[data-user-message]") as HTMLElement;
      return (
        row.getBoundingClientRect().top >= (box?.top ?? 0) || getComputedStyle(row).opacity === "0"
      );
    }),
  ).toBe(true);
  await jump.click();
  await expect(jump).toBeHidden();
  await expect(bubble.locator("xpath=ancestor::*[@data-user-message]")).toHaveCSS("opacity", "1");
});

test("只发文件的预览使用文件名，正文只保留一份", async ({ page }) => {
  const scroll = await conversation(page, 40, "attachment");
  await expect.poll(() => scroll.evaluate((el) => el.scrollTop)).toBeGreaterThan(500);
  await page.getByRole("button", { name: "发送", exact: true }).click();
  await expect(
    page.locator('.chat [aria-hidden="true"]').filter({ hasText: "路线.pdf" }).first(),
  ).toBeVisible({ timeout: 800 });
  await page.waitForTimeout(450);
  await expect(scroll.getByText("路线.pdf", { exact: true })).toHaveCount(1);
});

test("快速回复不闪等待提示，飞行中的预览和正式消息从不重叠", async ({ page }) => {
  const scroll = await conversation(page, 12);
  await page.evaluate(() => {
    const visible = (node: Element) =>
      node.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    const frames: { duplicates: boolean; waiting: boolean }[] = [];
    function sample() {
      const bubbles = Array.from(document.querySelectorAll(".chat .userBubble")).filter(
        (el) => el.textContent?.includes("周六上午出发") && visible(el),
      );
      frames.push({
        duplicates: bubbles.length > 1,
        waiting: Array.from(
          document.querySelectorAll(".chat [data-tail-status],.chat .threeDots"),
        ).some(visible),
      });
      if (frames.length < 80) requestAnimationFrame(sample);
    }
    Object.assign(window, { framesSeen: frames });
    sample();
  });
  await page.keyboard.press("Enter");
  await page.evaluate(async () => {
    await new Promise(requestAnimationFrame);
    (window as unknown as { reply: (text: string) => void }).reply("好。");
  });
  await expect(scroll.getByText("好。")).toBeVisible();
  await page.waitForTimeout(380);
  const frames = await page.evaluate(
    () =>
      (window as unknown as { framesSeen: { duplicates: boolean; waiting: boolean }[] }).framesSeen,
  );
  expect(frames.filter((frame) => frame.duplicates || frame.waiting)).toEqual([]);
});

test("五分钟断线及重复核对不打断进度，收到回执后原消息菜单和输入框恢复", async ({ page }) => {
  await page.clock.install();
  const scroll = await conversation(page, 1, "receipt");
  await page.keyboard.press("Enter");
  const bubble = scroll.getByText("周六上午出发", { exact: true });
  const progress = scroll.getByRole("status").last();
  await expect(progress).toBeVisible();
  const label = await progress.textContent();
  const setOnline = (value: boolean) =>
    page.evaluate(
      (value) => (window as unknown as { online: (value: boolean) => void }).online(value),
      value,
    );
  await setOnline(false);
  await page.clock.fastForward(300_000);
  await expect(bubble).toHaveCount(1);
  await expect(progress).toHaveText(label ?? "");
  await setOnline(true);
  const menu = page.getByRole("menuitem", { name: "核对发送结果" });
  for (let i = 0; i < 2; i++) {
    await bubble.click({ button: "right" });
    await menu.click();
    await expect(progress).toBeVisible();
  }
  await bubble.click({ button: "right" });
  await expect(menu).toHaveCount(0);
  await page.keyboard.press("Escape");
  await page.evaluate(() =>
    (window as unknown as { reply: (text: string) => void }).reply("已收到。"),
  );
  await expect(scroll.getByText("已收到。")).toBeVisible();
  await expect(bubble).toHaveCount(1);
  await expect(page.locator("[data-lexical-editor]").first()).toHaveAttribute(
    "contenteditable",
    "true",
  );
});

test("减少动态效果只淡入淡出，离底收到正文后三点恢复成箭头", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const scroll = await conversation(page);
  await scroll.hover();
  await page.mouse.wheel(0, -430);
  const jump = page.getByRole("button", { name: "回到底部" });
  await expect(jump).toBeVisible();
  const top = await scroll.evaluate((el) => el.scrollTop);
  await page.keyboard.press("Enter");
  const preview = page
    .locator('.chat [aria-hidden="true"]')
    .filter({ hasText: "周六上午出发" })
    .first();
  await expect(preview).toHaveCSS("transform", "none", { timeout: 600 });
  await expect(jump.locator(".dot")).toHaveCount(3);
  const original = await jump.elementHandle();
  await page.evaluate(() =>
    (window as unknown as { reply: (text: string) => void }).reply("带上防晒霜。"),
  );
  await expect(scroll.getByText("带上防晒霜。")).toBeVisible();
  await expect(jump.locator(".dot")).toHaveCount(0);
  await expect(jump.locator("svg")).toBeVisible();
  expect(await original?.evaluate((el) => el.isConnected)).toBe(true);
  expect(await scroll.evaluate((el) => el.scrollTop)).toBe(top);
});
