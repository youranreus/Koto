import { expect, type Page, test } from "@playwright/test";
import { type DevServerHandle, startDevServer } from "../dev/vite-server.ts";
import type { Intent, View } from "../src/access.ts";
import { view } from "./workspace.fixture.ts";

let server: DevServerHandle;
test.beforeAll(async () => {
  server = await startDevServer({ port: 0, strictPort: false });
});
test.afterAll(() => server.close());
const calls: Intent[] = [];
test.beforeEach(async ({ page }) => {
  calls.length = 0;
  await page.exposeFunction("record", (intent: Intent) => calls.push(intent));
  await page.addInitScript(
    (initial: View) => {
      const summary = {
        sessionId: "session",
        threadId: "A",
        turnId: "t",
        title: "检查依赖",
        status: "running",
        startedAt: new Date().toISOString(),
        firstChunk: 2,
        afterSeq: 1,
      };
      const nested = { ...summary, threadId: "B", title: "验证版本", parentThreadId: "A" };
      const prompts = new Map<string, string>();
      Object.assign(window, {
        kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
        koto: {
          side: async ({ draftId, lease }: { draftId: string; lease: string }) =>
            Reflect.get(window, "rejectRead")
              ? Promise.reject(new Error())
              : draftId === "another"
                ? {
                    ...initial,
                    sessionId: "sid",
                    targetKey: "other",
                    composer: { prompt: prompts.get("other") ?? "", attachments: [] },
                    sideLease: lease,
                    rows: [{ id: "1", seq: 1, text: "只在侧聊", kind: "assistant" }],
                    strategy: { ...initial.strategy, interactionMode: "default" },
                  }
                : {
                    ...initial,
                    sideLease: lease,
                    targetKey: draftId,
                    composer: { prompt: prompts.get(draftId) ?? "", attachments: [] },
                    rows: [],
                    sessionId: undefined,
                    composerTarget: { projectId: "repo" },
                    session: undefined,
                  },
          subagents: async ({ threadId }: { threadId?: string }) =>
            Reflect.get(window, "rejectRead")
              ? Promise.reject(new Error())
              : threadId
                ? {
                    summary: threadId === "A" ? summary : nested,
                    items:
                      threadId === "A"
                        ? [{ kind: "child", id: "b", threadId: "B" }]
                        : [
                            { kind: "text", id: "c", text: "**已核对版本**" },
                            { kind: "thinking", id: "reason", text: "检查版本号" },
                          ],
                    partial: true,
                  }
                : [summary, nested],
          listen: (next: (v: View) => void) => {
            Reflect.set(window, "offline", () =>
              next({ ...initial, revision: ++initial.revision, connected: false }),
            );
            return () => {};
          },
          complete: async () => [],
          local: async (intent: Intent) => {
            if (intent.kind === "draft" && intent.targetKey)
              prompts.set(intent.targetKey, intent.prompt);
            await Reflect.get(window, "record")(intent);
            if (intent.kind === "prompt" && intent.prompt === "慢速发送") {
              await new Promise<void>((resolve) => Reflect.set(window, "finishSend", resolve));
              return { ...initial, error: "暂时无法发送" };
            }
            return { ...initial, revision: ++initial.revision };
          },
        },
      });
    },
    {
      ...view,
      rows: [
        { ...view.rows[0]!, seq: 1 },
        {
          id: "lead",
          kind: "assistant" as const,
          text: "正在委派",
          seq: 5,
          anchor: { seq: 1, chunk: 1 },
        },
        { ...view.rows[1]!, seq: 6 },
      ],
      directory: {
        locations: [],
        items: [],
        sides: [
          {
            draftId: "another",
            sessionId: "sid",
            machineId: "one",
            parentSessionId: "session",
            title: "另一条侧聊",
            status: "idle",
            pending: 0,
            limited: true,
            updatedAt: "2026-12-02",
          },
        ],
      },
      composerTarget: { projectId: "repo", sessionId: "session" },
      harnesses: [{ id: "codex", name: "Codex", models: [{ id: "m", name: "Model" }] }],
      strategy: {
        harnessId: "codex",
        model: "m",
        runtimeMode: "approval-required" as const,
        levels: [],
        settled: false,
      },
    },
  );
  await page.goto(server.url + "/app?desktop=koto");
});
test("选区原文与已有草稿一起发送", async ({ page }) => {
  const editor = page.locator("[data-lexical-editor]");
  await editor.fill("请解释");
  await page
    .getByText(/固定的页签会按/)
    .first()
    .evaluate((el) => window.getSelection()?.selectAllChildren(el));
  await page
    .getByRole("toolbar", { name: "选区操作" })
    .getByText("引用", { exact: true })
    .click({ timeout: 2500 });
  await expect(editor).toContainText("请解释");
  await expect(editor).toContainText("固定的页签");
  expect(calls.some((x) => x.kind === "prompt")).toBeFalsy();
  await editor.press("Enter");
  await expect
    .poll(() => calls.find((x) => x.kind === "prompt")?.prompt)
    .toContain("临时预览只在当前会话中保留。");
});
test("只显示直接子会话，逐级打开和返回且只读", async ({ page }) => {
  await expect(page.getByText("验证版本")).toHaveCount(0);
  await page.getByText("检查依赖", { exact: true }).click({ timeout: 2000 });
  const dialog = page.getByRole("dialog");
  await dialog.getByText("验证版本", { exact: true }).click();
  await expect(dialog).toContainText("已核对版本");
  await expect(dialog.locator("[contenteditable]")).toHaveCount(0);
  await dialog.getByText("返回上一级").click();
  await expect(dialog).toContainText("检查依赖");
});
test("发起侧聊只插入草稿，确认发送命中独立目标", async ({ page }) => {
  await page
    .getByText(/固定的页签会按/)
    .first()
    .evaluate((el) => window.getSelection()?.selectAllChildren(el));
  await page.getByText("发起侧聊", { exact: true }).click({ timeout: 2000 });
  await expect(page.getByRole("tab", { selected: true })).toHaveText("新侧聊");
  await expect(page.getByRole("tab")).toHaveCount(1);
  const side = page.locator("aside [data-lexical-editor]");
  await expect(side).toContainText("固定的页签");
  expect(calls.some((x) => x.kind === "send")).toBeFalsy();
  await page.locator("aside").getByLabel("交互模式").click({ timeout: 1800 });
  await page.getByRole("option", { name: "计划" }).click();
  await expect
    .poll(() => calls.some((i) => i.kind === "draft" && i.interactionMode === "plan"))
    .toBe(true);
  await side.press("Enter");
  await expect
    .poll(() => calls.find((x) => x.kind === "send")?.prompt)
    .toContain("临时预览只在当前会话中保留。");
  expect(calls.find((x) => x.kind === "send")?.targetKey).not.toBe("desktop");
});
test("历史侧聊可以切换计划模式和引用到主会话", async ({ page }) => {
  await openSideChat(page);
  const panel = page.locator("aside");
  await expect(panel).toContainText("只在侧聊");
  await panel.getByLabel("交互模式").click({ timeout: 1500 });
  await page.getByRole("option", { name: "计划" }).click();
  await expect
    .poll(() => calls.find((x) => x.kind === "strategy"))
    .toMatchObject({ sessionId: "sid", targetKey: "other", interactionMode: "plan" });
  await panel.getByText("只在侧聊").evaluate((el) => window.getSelection()?.selectAllChildren(el));
  await page.getByText("添加到主会话").click();
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toContainText("只在侧聊");
});
test("在主会话草稿的光标位置插入引用", async ({ page }) => {
  const editor = page.getByRole("textbox", { name: "消息", exact: true });
  await editor.click();
  await page.keyboard.insertText("甲乙");
  await editor.press("ArrowLeft");
  await page.keyboard.insertText("在此");
  await expect(editor).toHaveText("甲在此乙");
  await page
    .getByText(/固定的页签会按/)
    .first()
    .evaluate((el) => window.getSelection()?.selectAllChildren(el));
  await page.getByRole("toolbar", { name: "选区操作" }).getByText("引用", { exact: true }).click();
  await expect(editor).toHaveText(/甲在此.*固定的页签.*乙/u, { timeout: 1300 });
});

test("启动卡片在委派处显示，信息面板含下级", async ({ page }) => {
  const transcript = page.locator(".codingTranscript");
  await expect(transcript).toHaveText(/切换会话.*正在委派.*检查依赖.*固定的页签/s, {
    timeout: 1800,
  });
  await page.getByRole("button", { name: "会话信息" }).click();
  await expect(page.getByRole("dialog", { name: "会话信息" })).toContainText("验证版本");
});
test("深色窄面板收起后恢复历史，侧聊引用只进入当前草稿", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.setViewportSize({ width: 760, height: 700 });
  await openSideChat(page);
  const panel = page.locator("aside");
  await expect(panel).toContainText("只在侧聊");
  await page
    .getByText(/固定的页签会按/)
    .first()
    .evaluate((el) => window.getSelection()?.selectAllChildren(el));
  await page.getByText("添加到侧聊", { exact: true }).click();
  await expect(panel.getByRole("textbox")).toContainText("固定的页签");
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).not.toContainText(
    "固定的页签",
  );
  await panel.getByLabel("收起工作台").click();
  await expect(page.getByText("只在侧聊")).toHaveCount(0);
  await page.getByRole("button", { name: "工作台", exact: true }).click();
  await expect(panel).toContainText("只在侧聊");
  expect(calls.some((i) => i.kind === "send" || i.kind === "prompt")).toBeFalsy();
});

test("离线重开仍显示已读子会话的格式化正文和折叠思考", async ({ page }) => {
  const dialog = page.getByRole("dialog");
  async function open() {
    await page.getByText("检查依赖", { exact: true }).click();
    await dialog.getByText("验证版本", { exact: true }).click();
  }
  await open();
  await expect(dialog).toContainText("已核对版本");
  await dialog.getByText("关闭", { exact: true }).click();
  await page.evaluate(() => Reflect.get(window, "offline")());
  await open();
  await expect(dialog).toContainText("设备已离线");
  await expect(dialog.locator("strong").filter({ hasText: "已核对版本" })).toBeVisible({
    timeout: 1000,
  });
  await expect(dialog.getByText("检查版本号")).toBeHidden();
  await dialog.getByText("思考", { exact: true }).click();
  await expect(dialog.getByText("检查版本号")).toBeVisible();
});

test("侧聊等待回执时先显示用户消息，未受理时恢复草稿", async ({ page }) => {
  await openSideChat(page);
  const panel = page.locator("aside");
  const editor = panel.locator("[data-lexical-editor]");
  await editor.fill("慢速发送");
  await editor.press("Enter");
  await expect(panel.locator(".codingTranscript")).toContainText("慢速发送", { timeout: 1200 });
  await expect(editor).toHaveText("");
  await page.evaluate(() => Reflect.get(window, "finishSend")());
  await expect(editor).toHaveText("慢速发送");
  await expect(panel.locator(".codingTranscript")).not.toContainText("慢速发送");
});

async function openPicker(page: Page, fromMenu = false) {
  if (fromMenu) {
    await page.getByLabel("打开工具").click();
    await page.getByRole("menuitem", { name: /侧聊/ }).click();
  } else {
    await page.getByRole("button", { name: "工作台", exact: true }).click();
    await page.getByRole("button", { name: "侧聊", exact: true }).click();
  }
  await expect(page.getByRole("tab", { selected: true })).toHaveText("侧聊");
  await expect(page.getByRole("button", { name: "新建侧聊" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "侧聊输入框" })).toHaveCount(0);
}

async function openSideChat(page: Page, fromMenu = false) {
  await openPicker(page, fromMenu);
  await page.getByRole("button", { name: /^另一条侧聊/ }).click();
  await expect(page.getByRole("tab", { selected: true })).toHaveText("另一条侧聊");
}

test("历史侧聊复用已有页签，关闭重开保留草稿", async ({ page }) => {
  await expect(page.getByRole("button", { name: "侧聊", exact: true })).toHaveCount(0);
  await openSideChat(page);
  const editor = page.getByRole("textbox", { name: "侧聊输入框" });
  await editor.fill("还未发送");
  await expect(page.getByRole("tab")).toHaveCount(1);
  await page.getByLabel("打开工具").click();
  await page.getByRole("menuitem", { name: /更改/ }).click();
  await expect(editor).toHaveCount(0);
  await openSideChat(page, true);
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(editor).toHaveText("还未发送");
  await page.getByRole("tab", { selected: true }).hover();
  await page.getByLabel("关闭页签 另一条侧聊").click();
  await expect(editor).toHaveCount(0);
  await expect(page.getByRole("tab", { selected: true })).toHaveText("更改");
  await openSideChat(page, true);
  await expect(editor).toHaveText("还未发送");
});

test("每个新侧聊独占一个页签，切换和关闭不覆盖其他草稿", async ({ page }) => {
  const tabs = page.getByRole("tab");
  const editor = page.getByRole("textbox", { name: "侧聊输入框" });
  await openPicker(page);
  await page.getByRole("button", { name: "新建侧聊" }).click();
  await expect(tabs).toHaveText(["新侧聊"]);
  await expect(page.locator("aside").getByRole("button", { name: /^(新建|历史)$/ })).toHaveCount(0);
  await editor.fill("第一份草稿");
  await openPicker(page, true);
  await page.getByRole("button", { name: "新建侧聊" }).click();
  await expect(tabs).toHaveText(["新侧聊", "新侧聊"]);
  await expect(editor).toHaveText("");
  await editor.fill("第二份草稿");
  await tabs.first().click();
  await expect(editor).toHaveText("第一份草稿");
  await tabs.last().click();
  await expect(editor).toHaveText("第二份草稿");
  await tabs.last().hover();
  await tabs
    .last()
    .getByRole("button", { name: /关闭页签/ })
    .click();
  await expect(tabs).toHaveCount(1);
  await expect(editor).toHaveText("第一份草稿");
  expect(calls.some((i) => i.kind === "send" || i.kind === "prompt")).toBeFalsy();
});

test("读取失败仍可编辑侧聊，重新连接保留草稿", async ({ page }) => {
  await page.evaluate(() => Reflect.set(window, "rejectRead", true));
  await openSideChat(page);
  const editor = page.locator("[data-side-chat] [data-lexical-editor]");
  await expect(page.getByText("重试连接")).toBeVisible();
  await editor.fill("离线草稿");
  await expect(page.getByText("重新读取子会话")).toHaveCount(0);
  await page.evaluate(() => Reflect.set(window, "rejectRead", false));
  await page.getByText("重试连接").click();
  await expect(page.getByText("只在侧聊")).toBeVisible();
  await expect(editor).toHaveText("离线草稿");
});
