import { expandSelections, quoteToken } from "@koto/protocol/message-quote";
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
      const htmlSnapshot = { snapshotId: "e".repeat(64), title: "成果", height: 161 };
      const snapshots: string[] = [];
      Reflect.set(window, "snapshotRequests", snapshots);
      Object.assign(window, {
        kotoDevRuntime: { getInfo: async () => ({ harnessMode: "real" }) },
        koto: {
          files: async (req: { kind: string; scope: string; sessionId: string }) => {
            if (req.kind === "media") Reflect.set(window, "mediaScope", [req.scope, req.sessionId]);
            if (req.kind !== "snapshot") return { kind: "invalidate" };
            snapshots.push(req.scope + "/" + req.sessionId);
            return {
              kind: "html",
              payload: { title: "成果", html: "<button>已交付</button>", height: 161 },
            };
          },
          subscriptionUsage: async ({
            targetKey,
            sessionId,
          }: {
            targetKey: string;
            sessionId: string;
          }) => ({
            status: "ok",
            windows: [{ id: "one", group: targetKey + " " + sessionId, usedPercent: 43 }],
          }),
          side: async ({ draftId, lease }: { draftId: string; lease: string }) =>
            Reflect.get(window, "rejectRead")
              ? Promise.reject(new Error())
              : draftId === "another"
                ? {
                    ...initial,
                    sessionId: "sid",
                    tokenUsage: {
                      contextTokens: 250,
                      modelContextWindow: 1000,
                      totalTokens: 300,
                      inputTokens: 200,
                      outputTokens: 100,
                    },
                    targetKey: "other",
                    composer: { prompt: prompts.get("other") ?? "", attachments: [] },
                    sideLease: lease,
                    rows: [
                      {
                        id: "1",
                        seq: 1,
                        text: Reflect.get(window, "longSide")
                          ? "这是侧聊中的一段长回复。\n\n".repeat(36) + "最后一行"
                          : "只在侧聊",
                        kind: "assistant",
                      },
                      ...(Reflect.get(window, "publishedPage")
                        ? [
                            { kind: "step", id: "page", text: htmlSnapshot.title, htmlSnapshot },
                            { kind: "assistant", id: "media", text: "![演示](demo.mp4)" },
                          ]
                        : []),
                    ],
                    strategy: {
                      ...initial.strategy,
                      interactionMode: "default",
                      capabilities: { compactContext: true },
                    },
                  }
                : {
                    ...initial,
                    sideLease: lease,
                    targetKey: draftId,
                    composer: { prompt: prompts.get(draftId) ?? "", attachments: [] },
                    rows: [],
                    sessionId: undefined,
                    tokenUsage: undefined,
                    composerTarget: { projectId: "repo" },
                    session: undefined,
                  },
          subagents: async ({ sessionId, threadId }: { sessionId: string; threadId?: string }) => {
            if (Reflect.get(window, "emptyChildren")) return [];
            if (sessionId === "sid" && Reflect.get(window, "sideChild")) {
              const child = { ...summary, sessionId, status: "completed" };
              return threadId
                ? {
                    summary: child,
                    items: [
                      { id: "r", kind: "text", text: "侧聊专属记录" },
                      { id: "snap", kind: "tool", text: "", htmlSnapshot },
                    ],
                    partial: false,
                  }
                : [child];
            }
            const counter = threadId ? "childReads" : "listCount";
            Reflect.set(window, counter, (Reflect.get(window, counter) ?? 0) + 1);
            if (Reflect.get(window, "refinedTitle")) summary.title = "检查依赖版本";
            return Reflect.get(window, "rejectRead")
              ? Promise.reject(new Error())
              : threadId
                ? {
                    summary: threadId === "A" ? summary : { ...nested, status: "completed" },
                    description: threadId === "A" ? "检查依赖的版本" : undefined,
                    items:
                      threadId === "A"
                        ? [
                            ...(Reflect.get(window, "publishedPage")
                              ? [{ kind: "tool", id: "page", text: "", htmlSnapshot }]
                              : []),
                            { kind: "tool", id: "read", title: "读取文件", text: "package.json" },
                            { kind: "text", id: "r", text: "**读取完成**，正在核对。" },
                            { kind: "child", id: "b", threadId: "B" },
                            {
                              kind: "text",
                              id: "live",
                              text: Reflect.get(window, "nextChunk")
                                ? "正在核对 `koto`"
                                : "正在核对",
                            },
                          ]
                        : [
                            { kind: "text", id: "c", text: "**已核对版本**" },
                            { kind: "thinking", id: "reason", text: "检查版本号" },
                          ],
                    partial: true,
                  }
                : Reflect.get(window, "manyChildren")
                  ? [
                      summary,
                      nested,
                      ...Array.from({ length: 10 }, (_, i) => ({
                        ...summary,
                        threadId: "ended-" + i,
                        title: i ? "任务 " + i : "子会话",
                        status: "completed",
                        endedAt: new Date(Date.parse(summary.startedAt) + 11000).toISOString(),
                      })),
                    ]
                  : [summary, nested];
          },
          listen: (next: (v: View) => void) => {
            Reflect.set(window, "showQuoteHistory", (text: string) =>
              next({
                ...initial,
                revision: ++initial.revision,
                rows: [
                  { id: "same", kind: "assistant", text: "重复，重复" },
                  { id: "history", kind: "user", text },
                ],
              }),
            );
            Reflect.set(window, "setSideHistory", (state: "running" | "empty") => {
              const directory = initial.directory!;
              const sides =
                state === "empty"
                  ? []
                  : (directory.sides ?? []).map((row) => ({ ...row, status: state }));
              next({
                ...initial,
                revision: ++initial.revision,
                directory: { ...directory, sides },
              });
            });
            Reflect.set(window, "sideActivity", (ages: number[], mainRunning = false) => {
              const directory = initial.directory!;
              const parent = {
                machineId: "one",
                machine: "工作室",
                projectId: "repo",
                project: "Koto",
                path: "/workspace/koto",
                sessionId: "background",
                title: "后台对话",
                tool: "Codex",
                online: true,
                settled: false,
                running: mainRunning,
                updatedAt: new Date().toISOString(),
              };
              const sides = ages.map((age, i) => ({
                ...directory.sides![0]!,
                parentSessionId: parent.sessionId,
                sessionId: `side-${i}`,
                draftId: `draft-${i}`,
                status: age ? "running" : "idle",
                updatedAt: new Date(Date.now() - age * 1000).toISOString(),
              }));
              next({
                ...initial,
                revision: ++initial.revision,
                directory: { ...directory, items: [parent], sides },
                readProgress: {
                  background: {
                    machineId: "one",
                    sessionId: "background",
                    epochId: "epoch",
                    completedSeq: 1,
                    readSeq: 1,
                  },
                },
              });
            });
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
            if (intent.kind === "prompt" && intent.prompt.includes("#selection-")) {
              return {
                ...initial,
                revision: ++initial.revision,
                rows: [...initial.rows, { id: "sent", seq: 7, kind: "user", text: intent.prompt }],
              };
            }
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
      session: { ...view.session!, branch: "main" },
      tokenUsage: {
        contextTokens: 750,
        modelContextWindow: 1000,
        totalTokens: 900,
        inputTokens: 700,
        outputTokens: 200,
      },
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
test("跨行拖选松开后操作框才出现，正反向都对齐选区首行", async ({ page }) => {
  const text = page.getByText(/固定的页签会按/).first();
  const [start, end] = await text.evaluate((el) => {
    Object.assign((el as HTMLElement).style, { display: "block", maxWidth: "180px" });
    const range = document.createRange();
    range.selectNodeContents(el);
    const lines = Array.from(range.getClientRects()).filter((r) => r.width > 0);
    const first = lines[0]!;
    const last = lines.at(-1)!;
    return [
      { x: first.left + 45, y: first.top + first.height / 2 },
      { x: last.right - 8, y: last.top + last.height / 2 },
    ] as const;
  });
  expect(end.y).toBeGreaterThan(start.y);
  const tools = page.getByRole("toolbar", { name: "选区操作" });
  for (const [a, b] of [
    [start, end],
    [end, start],
  ] as const) {
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 10 });
    const left = await page.evaluate(
      () => window.getSelection()!.getRangeAt(0).getClientRects()[0]!.left,
    );
    await expect(tools).toHaveCount(0);
    await page.mouse.up();
    await expect(tools).toBeVisible();
    expect(Math.abs((await tools.boundingBox())!.x - left)).toBeLessThan(1);
    await page.mouse.click(b.x, b.y);
  }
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
    .poll(() => expandSelections(calls.find((x) => x.kind === "prompt")?.prompt ?? ""))
    .toContain("临时预览只在当前会话中保留。");
  const chip = page.locator('.userBubble [data-mention-kind="quote"]');
  await expect(chip).toContainText("固定的页签");
  await expect(page.locator(".userBubble blockquote")).toHaveCount(0);
  await chip.hover();
  await expect(page.locator(".quotePreview")).toContainText("临时预览只在当前会话中保留。");
  await chip.click();
  await expect.poll(() => page.evaluate(() => CSS.highlights.has("message-quote"))).toBe(true);
});
test("历史引用区分重复文字，来源缺失保留预览，手写引用块保持原样", async ({ page }) => {
  const source = JSON.stringify(["one", "session"]);
  const token = quoteToken(source, "重复", {
    start: { row: "same", offset: 3 },
    end: { row: "same", offset: 5 },
  });
  const missing = quoteToken(source, "原文仍在 fn(a[0])", { message: "gone" });
  await page.locator(".codingTranscript").first().waitFor();
  await page.evaluate(
    (text) => Reflect.get(window, "showQuoteHistory")(text),
    token + " 和 " + missing + "\n\n> 普通引用",
  );
  const chips = page.locator('.userBubble [data-mention-kind="quote"]');
  await expect(chips).toHaveCount(2);
  await expect(page.locator(".userBubble blockquote")).toHaveText("普通引用");
  await chips.first().click();
  await expect
    .poll(() =>
      page.evaluate(() => Array.from(CSS.highlights.get("message-quote") ?? [])[0]?.startOffset),
    )
    .toBe(3);
  await chips.last().hover();
  await expect(page.locator(".quotePreview")).toContainText("原文仍在");
  await chips.last().click();
  await expect(page.getByText("原消息已不可用").first()).toBeVisible();
});

test("整条消息引用可从已发送标签定位", async ({ page }) => {
  await page.locator(".userBubble").first().hover();
  await page.getByRole("button", { name: "引用此消息" }).click();
  await page.getByRole("textbox", { name: "消息", exact: true }).press("Enter");
  const chip = page.locator('.userBubble [data-mention-kind="quote"]');
  await expect(chip).toContainText("切换会话");
  await chip.click();
  await expect.poll(() => page.evaluate(() => CSS.highlights.has("message-quote"))).toBe(true);
});

test("跨消息选区仍为一个标签并高亮整个范围", async ({ page }) => {
  await page
    .getByText(/固定的页签会按/)
    .first()
    .evaluate((el) => {
      const start = document
        .createTreeWalker(document.querySelector(".userBubbleBody p")!, NodeFilter.SHOW_TEXT)
        .nextNode()!;
      window
        .getSelection()!
        .setBaseAndExtent(
          start,
          2,
          document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode()!,
          4,
        );
    });
  await page.getByRole("toolbar", { name: "选区操作" }).getByText("引用", { exact: true }).click();
  await page.getByRole("textbox", { name: "消息", exact: true }).press("Enter");
  const chip = page.locator('.userBubble [data-mention-kind="quote"]');
  await expect(chip).toHaveCount(1);
  await chip.click();
  await expect
    .poll(() =>
      page.evaluate(() => String(Array.from(CSS.highlights.get("message-quote") ?? [])[0])),
    )
    .toMatch(/^会话后.*固定的页/s);
});

test("子会话在工作台保留工具展开状态和阅读位置，支持回到底部", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 272 });
  await page.locator(".childCard").click();
  const body = page.locator(".childBody");
  await expect(body).toHaveCSS("--fade-top", "18px");
  await expect(body).toHaveCSS("--fade-bottom", "0px");
  await body.evaluate((el) => {
    el.scrollTop = 0;
  });
  await expect(body).toHaveCSS("--fade-bottom", "18px");
  await body.locator(".stepRowTrigger").click();
  await expect(body.locator(".stepDetail")).toBeVisible();
  await page.evaluate(() => Reflect.set(window, "nextChunk", true));
  await expect(body.locator(".codingProseBlock code")).toHaveText("koto");
  await expect(body).toHaveCSS("--fade-top", "0px");
  await body.locator(".childCard").evaluate((el) => (el as HTMLElement).click());
  await expect(body).toContainText("已核对版本");
  await page.getByRole("tab").filter({ hasText: "检查依赖" }).click();
  await expect(body.locator(".stepDetail")).toBeVisible();
  await expect(body).toHaveCSS("--fade-top", "0px");
  await page.locator(".childPane").getByRole("button", { name: "回到底部" }).click();
  await expect(body).toHaveCSS("--fade-bottom", "0px");
});
test("子会话异步补齐标题时原位更新页签，收起后停止详情读取", async ({ page }) => {
  await page.locator(".childCard").click();
  await expect(page.getByRole("tab", { selected: true })).toHaveText("检查依赖");
  await page.evaluate(() => Reflect.set(window, "refinedTitle", true));
  await expect(page.getByRole("tab")).toHaveText("检查依赖版本");
  await page.getByLabel("收起工作台").click();
  await expect(page.locator(".childPane")).toHaveCount(0);
  const reads = () => page.evaluate(() => Reflect.get(window, "childReads"));
  const count = await reads();
  expect(count).toBeGreaterThan(0);
  await page.evaluate(() => Reflect.set(window, "nextChunk", true));
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, "listCount")))
    .toBeGreaterThan(await page.evaluate(() => Reflect.get(window, "listCount")));
  expect(await reads()).toBe(count);
  await page.getByRole("button", { name: "工作台", exact: true }).click();
  await expect(page.locator(".childPane .codingProseBlock code")).toHaveText("koto");
});
test("只显示直接子会话，逐级打开和返回且只读", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await expect(page.getByText("验证版本")).toHaveCount(0);
  await page.getByText("检查依赖", { exact: true }).click({ timeout: 2000 });
  const dialog = page.getByRole("region", { name: "子会话详情" });
  await expect(dialog.locator(".userMessageWrap")).toContainText("检查依赖的版本");
  await expect(dialog.locator(".codingProseBlock strong")).toHaveText("读取完成");
  await dialog.locator(".stepRowTrigger").click();
  await expect(dialog.locator(".stepDetail")).toHaveText("package.json");
  await page.evaluate(() => Reflect.set(window, "nextChunk", true));
  await expect(dialog.locator(".codingProseBlock code")).toHaveText("koto");
  await expect(dialog.locator(".stepDetail")).toBeVisible();

  await dialog
    .locator(".codingProseBlock strong")
    .evaluate((el) => window.getSelection()?.selectAllChildren(el));
  await expect(page.getByRole("toolbar", { name: "选区操作" })).toBeVisible();
  await dialog.locator(".childNote").evaluate((el) => window.getSelection()?.selectAllChildren(el));
  await expect(page.getByRole("toolbar")).toHaveCount(0);
  await dialog.getByText("验证版本", { exact: true }).click();
  await expect(dialog).toContainText("已核对版本");
  await expect(dialog.locator("[contenteditable]")).toHaveCount(0);
  const tabs = page.locator('[data-wb-tab-kind="child"]');
  await expect(tabs).toHaveCount(2);
  await tabs.filter({ hasText: "检查依赖" }).hover();
  await page.getByRole("button", { name: "关闭页签 检查依赖" }).click();
  await expect(tabs).toHaveCount(1);
  await expect(dialog.locator("header")).toHaveCount(0);
  await page.getByLabel("打开工具").click();
  await page.getByRole("menuitem", { name: "子会话" }).click();
  await page
    .locator(".childPicker")
    .getByRole("button", { name: /检查依赖/ })
    .click();
  await expect(page.locator(".childPicker")).toHaveCount(0);
  await expect(tabs).toHaveCount(2);
  await expect(dialog).toContainText("读取完成");
  await page.locator(".codingTranscript .childCard").click();
  await expect(tabs).toHaveCount(2);
  await tabs.filter({ hasText: "检查依赖" }).hover();
  await page.getByRole("button", { name: "关闭页签 检查依赖" }).click();
  await expect(dialog).toContainText("已核对版本");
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
  await expect(page.locator("aside .composerFooter")).toBeVisible();
  await expect(page.locator("aside [data-usage-ring=true]")).toHaveCount(0);
  await expect(page.getByText(/首次发送时继承/)).toHaveCount(0);
  await side.press("Enter");
  await expect
    .poll(() => expandSelections(calls.find((x) => x.kind === "send")?.prompt ?? ""))
    .toContain("临时预览只在当前会话中保留。");
  expect(calls.find((x) => x.kind === "send")?.targetKey).not.toBe("desktop");
});
test("历史侧聊使用浮动输入框和上下渐变，支持引用到主会话", async ({ page }) => {
  await openSideChat(page);
  const panel = page.locator("aside");
  await expect(panel).toContainText("只在侧聊");
  const footer = panel.locator(".composerFooter");
  await expect(footer.locator(".envTag").first()).toHaveText("main");
  await expect(footer.locator(".envTag").last()).toHaveText(/.+/);
  await expect(footer.locator(".composerEnvMeta button")).toHaveCount(0);
  await expect(footer.locator("[data-usage-ring=true]")).toHaveAttribute(
    "data-usage-percent",
    "25",
  );
  await expect(
    page.locator(".chat .composerFooter [data-usage-ring=true]").first(),
  ).toHaveAttribute("data-usage-percent", "75");
  const mainFooter = page.locator(".chat .composerFooter").first();
  expect(
    Math.abs((await footer.boundingBox())!.y - (await mainFooter.boundingBox())!.y),
  ).toBeLessThan(2);
  await expect(panel.getByText(/只继承了主会话/)).toHaveCount(0);
  const surface = panel.locator("[data-side-chat]");
  await expect(surface.locator(".composerDock")).toHaveCSS("position", "absolute");
  expect(
    await surface.evaluate((el) => {
      const dock = el.querySelector(".composerDock")!;
      const scroll = el.querySelector(".sideScroll")!;
      const lane = scroll.querySelector(".lane")!;
      return (
        getComputedStyle(el, "::before").backgroundImage.includes("linear-gradient") &&
        getComputedStyle(dock, "::before").backgroundImage.includes("linear-gradient") &&
        scroll.getBoundingClientRect().bottom >= dock.getBoundingClientRect().bottom - 1 &&
        parseFloat(getComputedStyle(lane).paddingBottom) >= dock.getBoundingClientRect().height
      );
    }),
  ).toBe(true);
  await panel.getByText("只在侧聊").evaluate((el) => window.getSelection()?.selectAllChildren(el));
  await page.getByText("添加到主会话").click();
  await expect(page.getByRole("textbox", { name: "消息", exact: true })).toContainText("只在侧聊");
});
test("点击侧聊引用可重开原侧聊并定位", async ({ page }) => {
  await openSideChat(page);
  await page
    .locator("aside")
    .getByText("只在侧聊")
    .evaluate((el) => window.getSelection()?.selectAllChildren(el));
  await page.getByText("添加到主会话").click();
  await page.getByRole("tab", { selected: true }).hover();
  await page.getByLabel("关闭页签 另一条侧聊").click();
  await page.getByRole("textbox", { name: "消息", exact: true }).press("Enter");
  await page.locator('.userBubble [data-mention-kind="quote"]').click();
  await expect(page.locator("aside").getByText("只在侧聊")).toBeVisible();
  await expect.poll(() => page.evaluate(() => CSS.highlights.has("message-quote"))).toBe(true);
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
  const info = page.getByRole("dialog", { name: "会话信息" });
  await expect(info).toContainText("验证版本");
  await info.getByRole("button", { name: /验证版本/ }).click();
  await expect(page.getByRole("tab", { selected: true })).toHaveText("验证版本");
  await expect(page.locator(".childPane")).toContainText("已核对版本");
  await page.getByLabel("收起工作台").click();
  await expect(page.locator(".childPane")).toHaveCount(0);
  await page.getByRole("button", { name: "工作台", exact: true }).click();
  await expect(page.locator(".childPane")).toContainText("已核对版本");
});
test("会话信息分组展示运行中与已结束子会话，滚动时只渐隐未到边的方向", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => Reflect.set(window, "manyChildren", true));
  await page.getByRole("button", { name: "会话信息" }).click();
  const group = page.getByRole("region", { name: "子会话" });
  const count = group.locator(".sessionChildrenCount");
  await expect(count).toHaveText("2/12");
  await expect(count).toHaveAttribute("data-active", "true");
  const activeRow = group.getByRole("button", { name: /检查依赖/ });
  const nestedRow = group.getByRole("button", { name: /验证版本/ });
  const divider = group.locator(".childEndedDivider");
  const row = group.getByRole("button", { name: /子会话 3/ });
  await expect(activeRow).toHaveAttribute("data-status", "running");
  await expect(nestedRow).toHaveAttribute("data-status", "running");
  await expect(divider).toBeVisible();
  await expect(row).toHaveAttribute("data-status", "completed");
  await expect(row).toContainText("11 秒");
  await expect(row).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  expect((await activeRow.boundingBox())!.y).toBeLessThan((await divider.boundingBox())!.y);
  expect((await divider.boundingBox())!.y).toBeLessThan((await row.boundingBox())!.y);
  const scroll = group.locator(".childScroll");
  await expect(scroll).toHaveCSS("--fade-top", "0px");
  await expect(scroll).toHaveCSS("--fade-bottom", "18px");
  await row.hover();
  await expect(row).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await scroll.evaluate((el) => {
    el.scrollTop = 9;
  });
  await expect(scroll).toHaveCSS("--fade-top", "9px");
  await scroll.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await expect(scroll).toHaveCSS("--fade-bottom", "0px");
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
  const dialog = page.getByRole("region", { name: "子会话详情" });
  async function open() {
    await page.locator(".codingTranscript .childCard").click();
    await dialog.getByText("验证版本", { exact: true }).click();
  }
  await open();
  await expect(dialog).toContainText("已核对版本");
  await page.locator(".wbTab.isActive").hover();
  await page.getByRole("button", { name: "关闭页签 验证版本" }).click();
  await page.evaluate(() => Reflect.get(window, "offline")());
  await open();
  await expect(dialog).toContainText("设备已离线");
  await expect(dialog.locator("strong").filter({ hasText: "已核对版本" })).toBeVisible({
    timeout: 1000,
  });
  await expect(dialog.getByText("检查版本号")).toBeHidden();
  await dialog.locator(".thinkingTrigger").click();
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

test("主会话和侧聊的同名同编号子会话独立，确认删除侧聊后只移除它的标签", async ({ page }) => {
  await page.evaluate(() => Reflect.set(window, "sideChild", true));
  await page.locator(".codingTranscript .childCard").click();
  const pane = page.locator(".childPane");
  await expect(pane).toContainText("读取完成");
  await openSideChat(page, true);
  await page.locator(".sideChat .childCard").click();
  await expect(pane).toContainText("侧聊专属记录");
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, "snapshotRequests")))
    .toEqual(["side/sid"]);
  const tabs = page.locator('[data-wb-tab-kind="child"]');
  await expect(tabs).toHaveText(["检查依赖", "检查依赖"]);
  await tabs.first().click();
  await expect(pane).toContainText("读取完成");
  await expect(pane).not.toContainText("侧聊专属记录");
  await openPicker(page, true);
  const row = page.locator(".sideHistoryRow");
  await row.hover();
  await row.getByRole("button", { name: "删除" }).click();
  await row.getByRole("button", { name: "确认删除" }).click();
  await expect(tabs).toHaveCount(1);
  await tabs.click();
  await expect(pane).toContainText("读取完成");
});

test("历史侧聊整行高亮，操作按需显示且不挤动标题", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await openPicker(page);
  const row = page.locator(".sideHistoryRow");
  const title = row.getByRole("button", { name: "另一条侧聊", exact: true });
  const actions = row.locator(".sideHistoryActions");
  await expect(actions).toHaveCSS("opacity", "0");
  const before = await title.boundingBox();
  await title.hover();
  await expect(actions).toHaveCSS("opacity", "1");
  expect(await title.boundingBox()).toEqual(before);
  await row.getByRole("button", { name: "重命名" }).hover();
  await expect(row).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  const rowBox = await row.boundingBox();
  await row.getByRole("button", { name: "重命名" }).click();
  const input = row.getByRole("textbox");
  await expect(input).toBeFocused();
  expect(await row.boundingBox()).toEqual(rowBox);
  await expect(input).toHaveCSS("border-width", "0px");
  await expect(input).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  expect((await input.boundingBox())?.x).toBe(before?.x);
  await page.keyboard.press("Escape");
  await row.hover();
  await row.getByRole("button", { name: "删除" }).click();
  await row.getByRole("button", { name: "取消" }).click();
  await page.mouse.move(0, 0);
  await title.focus();
  await page.keyboard.press("Tab");
  await expect(actions).toHaveCSS("opacity", "1");
  await expect(row.getByRole("button", { name: "重命名" })).toBeFocused();
  await page.evaluate(() => Reflect.get(window, "setSideHistory")("running"));
  await title.click();
  await expect(page.getByRole("tab", { selected: true })).toHaveText("另一条侧聊");
});

test("侧聊在面板关闭时仍显示工作状态，主会话可以独立输入", async ({ page }) => {
  const input = page.getByRole("textbox", { name: "消息", exact: true });
  await expect(input).toBeVisible();
  await page.evaluate(() => Reflect.get(window, "setSideHistory")("running"));
  const row = page.locator('[data-session-group="工作中"] [data-session-id="session"]');
  await expect(row.locator(".sessionWorkingSpinner")).toBeVisible();
  await input.fill("主会话继续");
  await expect(input).toContainText("主会话继续");
  await row.hover();
  await expect(row.locator(".sessionStatusAction")).toBeEnabled();
  await expect(row.locator(".sessionWorkingTime")).toHaveCSS("opacity", "0");
});

test("后台侧聊与主会话共用左栏计时，最后一个侧聊结束后提醒", async ({ page }) => {
  await expect(page.locator('[data-session-id="session"]').first()).toBeVisible();
  const update = (ages: number[], main = false) =>
    page.evaluate(({ ages, main }) => Reflect.get(window, "sideActivity")(ages, main), {
      ages,
      main,
    });
  const working = page.locator('[data-session-group="工作中"] [data-session-id="background"]');
  await update([130, 0]);
  await expect(working).toContainText("工作中 2 分钟");
  await update([130, 5], true);
  await expect(working).toContainText("工作中 2 分钟");
  await update([0, 6]);
  await expect(working).toContainText("工作中 2 分钟");
  await update([0, 0]);
  await expect(working).toHaveCount(0);
  const row = page.locator('[data-session-id="background"]');
  await expect(row).toContainText("已生成");
  await row.click();
  await expect(row).not.toContainText("已生成");
});

test("空历史直接新建侧聊", async ({ page }) => {
  await openPicker(page);
  await page.evaluate(() => Reflect.get(window, "setSideHistory")("empty"));
  await expect(page.getByText("还没有侧聊记录")).toBeVisible();
  await page.getByRole("button", { name: "新建侧聊" }).click();
  await expect(page.getByRole("tab", { selected: true })).toHaveText("新侧聊");
});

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

test("侧聊长回复滚到末尾时不会被多行输入框挡住", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.evaluate(() => Reflect.set(window, "longSide", true));
  await openSideChat(page);
  const panel = page.locator("[data-side-chat]");
  const editor = panel.getByRole("textbox", { name: "侧聊输入框" });
  const dock = panel.locator(".composerDock");
  const last = panel.getByText("最后一行", { exact: true });
  await expect(last).toBeVisible();
  const before = (await dock.boundingBox())!.height;
  await editor.fill("第一行\n第二行\n第三行\n第四行");
  await expect.poll(async () => (await dock.boundingBox())!.height).toBeGreaterThan(before);
  await expect
    .poll(async () => {
      const bounds = (await last.boundingBox())!;
      return (await dock.boundingBox())!.y - bounds.y - bounds.height;
    })
    .toBeGreaterThan(0);
  await expect
    .poll(async () =>
      panel.evaluate((el) => {
        const dock = el.querySelector(".composerDock")!;
        const transcript = el.querySelector(".codingTranscript")!;
        return (
          dock.getBoundingClientRect().bottom -
          parseFloat(getComputedStyle(dock, "::before").height) -
          transcript.getBoundingClientRect().bottom
        );
      }),
    )
    .toBeGreaterThanOrEqual(19);
  await panel.locator(".sideScroll").evaluate((el) => {
    el.scrollTop -= 180;
  });
  await expect
    .poll(async () => (await last.boundingBox())!.y)
    .toBeGreaterThan((await dock.boundingBox())!.y);
  expect(
    await dock.evaluate(
      (el) =>
        parseFloat(getComputedStyle(el, "::before").height) > el.getBoundingClientRect().height,
    ),
  ).toBe(true);
});

test("侧聊命令使用自己的上下文、订阅用量和压缩目标", async ({ page }) => {
  await openSideChat(page);
  const input = page.getByRole("textbox", { name: "侧聊输入框" });
  await input.fill("草稿 /context");
  await input.press("Enter");
  await expect(page.getByText(/250.*25%/)).toBeVisible();
  await input.press("Escape");
  await page.keyboard.insertText("/usage");
  await input.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "会话信息" }).getByRole("region", { name: "订阅用量" }),
  ).toContainText("other sid");
  await input.press("Escape");
  await page.keyboard.insertText("/compact");
  await input.press("Enter");
  await expect
    .poll(() => calls.find((i) => i.kind === "compact"))
    .toMatchObject({ targetKey: "other", sessionId: "sid" });
  await expect(input).toHaveText("草稿 ");
  expect(calls.some((i) => i.kind === "send" || i.kind === "prompt")).toBe(false);
});

test("侧聊和只读子会话使用各自的会话读取快照，展开到宿主工作台", async ({ page }) => {
  await page.evaluate(() => Reflect.set(window, "publishedPage", true));
  await page.getByText("检查依赖", { exact: true }).click();
  const child = page.locator('.childBody [data-html-surface="inline"]');
  await expect(child.frameLocator("iframe").getByText("已交付")).toBeVisible();
  await child.hover();
  await child.getByRole("button", { name: "展开", exact: true }).click();
  await expect(page.locator(".childBody")).toHaveCount(0);
  await expect(page.frameLocator("aside iframe").getByText("已交付")).toBeVisible();
  await openSideChat(page, true);
  const side = page.locator('.sideScroll [data-html-surface="inline"]');
  await expect(side.frameLocator("iframe").getByText("已交付")).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "snapshotRequests"))).toEqual([
    "session/session",
    "side/sid",
  ]);
  await expect
    .poll(() => page.evaluate(() => Reflect.get(window, "mediaScope")))
    .toEqual(["side", "sid"]);
  await side.hover();
  await side.getByRole("button", { name: "展开", exact: true }).click();
  await expect(page.locator("aside [data-html-workbench-tab]")).toBeVisible();
});

test("子会话列表按归属打开同编号任务，重复选择聚焦原标签", async ({ page }) => {
  await page.evaluate(() => Reflect.set(window, "sideChild", true));
  await page.getByRole("button", { name: "工作台", exact: true }).click();
  await page.getByRole("button", { name: "子会话", exact: true }).click();
  const picker = page.getByRole("region", { name: "子会话列表" });
  const rows = picker.locator(".childRow");
  await expect(rows).toHaveCount(3);
  await expect(rows.last()).toHaveAttribute("data-status", "completed");
  await expect(picker.getByRole("button")).toHaveCount(3);
  await expect(page.locator(".codingTranscript .childCard")).toHaveCSS("box-shadow", "none");
  await rows.last().click();
  await expect(page.locator(".childPane")).toContainText("侧聊专属记录");
  await expect(page.getByRole("tab")).toHaveCount(1);
  await page.locator(".codingTranscript .childCard").click();
  await expect(page.locator(".childPane")).toContainText("读取完成");
  await page.getByLabel("打开工具").click();
  await page.getByRole("menuitem", { name: "子会话" }).click();
  await picker.locator('[data-status="completed"]').click();
  await expect(page.getByRole("tab")).toHaveCount(2);
  await expect(page.locator(".childPane")).toContainText("侧聊专属记录");
});

test("没有子会话时只显示空状态", async ({ page }) => {
  await page.evaluate(() => Reflect.set(window, "emptyChildren", true));
  await page.getByRole("button", { name: "工作台", exact: true }).click();
  await page.getByRole("button", { name: "子会话", exact: true }).click();
  const picker = page.getByRole("region", { name: "子会话列表" });
  await expect(picker).toHaveText("暂无子会话");
  await expect(picker.getByRole("button")).toHaveCount(0);
});
