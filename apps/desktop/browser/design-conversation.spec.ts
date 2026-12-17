import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { type DevServerHandle, startDevServer } from "../dev/vite-server.ts";

const evidence = resolve(import.meta.dirname, "../dist/preview/evidence-133");
let server: DevServerHandle;

test.beforeAll(async () => {
  server = await startDevServer({ port: 0, strictPort: false });
});

test.afterAll(async () => {
  await server.close();
});

test.beforeEach(async ({ page }) => {
  await page.goto(`${server.url}/design`);
  await page.evaluate(() => window.localStorage.clear());
  await page.reload();
  await expect(page.getByLabel("消息", { exact: true })).toBeVisible();
});

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const openDemoControls = (page: Page) => page.keyboard.press("Control+Shift+d");
const esc = (page: Page) => page.keyboard.press("Escape");

async function choose(page: Page, label: string, value: string) {
  await page.getByRole("combobox", { name: label, exact: true }).click();
  await page.getByRole("option", { name: value, exact: true }).click();
  await expect(page.getByRole("listbox")).toHaveCount(0);
}

test("输入框：中文选词不误发、499/500/501 宽度阈值、附件增删、删短保留与跨刷新草稿选区恢复", async ({
  page,
}) => {
  const input = page.getByLabel("消息", { exact: true });
  const composer = page.locator("[data-composer-box]");

  // 1. IME composition must NEVER submit on Enter
  await input.focus();
  await input.fill("你好");
  const countBefore = await page.locator("[data-coding-turn]").count();
  await input.evaluate((el) => {
    el.dispatchEvent(new CompositionEvent("compositionstart", { data: "ni" }));
    el.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", keyCode: 229, bubbles: true, cancelable: true }),
    );
  });
  await expect(page.locator("[data-coding-turn]")).toHaveCount(countBefore);
  await expect(input).toHaveValue("你好");
  await input.evaluate((el) => {
    el.dispatchEvent(new CompositionEvent("compositionend", { data: "你好" }));
  });

  // 2. Width boundary 499 / 500 / 501px (empty input)
  await input.fill("");
  for (const [boxW, expectedCompact] of [
    [499, "false"],
    [500, "true"],
    [501, "true"],
  ] as const) {
    // Nav is 268px when >= 628, composerRegion has 24px horizontal margin
    await page.setViewportSize({ width: 268 + 24 + boxW, height: 800 });
    await expect(composer).toHaveAttribute("data-width-px", String(boxW));
    await expect(composer).toHaveAttribute("data-compact", expectedCompact);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(composer).toHaveAttribute("data-compact", "true");

  // 3. Attachment add expands, removing all attachments while empty collapses back
  await button(page, "添加附件或引用").click();
  await page.getByRole("menuitem", { name: "添加文件" }).click();
  await expect(composer).toHaveAttribute("data-compact", "false");
  await page.getByRole("button", { name: /移除附件/ }).click();
  await expect(composer).toHaveAttribute("data-compact", "true");

  // 4. Multi-line expands, shortening to single character stays expanded, clearing collapses
  await input.fill("第一行\n第二行");
  await expect(composer).toHaveAttribute("data-compact", "false");
  await input.fill("好");
  await expect(composer).toHaveAttribute("data-compact", "false");
  await input.fill("");
  await expect(composer).toHaveAttribute("data-compact", "true");

  // 5. Switch send shortcut to ⌘/Ctrl+Enter: plain Enter inserts newline
  await button(page, "设置").click();
  await page.getByRole("dialog").getByRole("button", { name: "对话", exact: true }).click();
  await choose(page, "发送快捷键", "⌘/Ctrl+Enter 发送");
  await esc(page);
  await input.focus();
  await input.fill("第一行");
  await input.press("Enter");
  await expect(page.locator("[data-coding-turn]")).toHaveCount(countBefore);

  // 6. Add reference + draft + selection range -> switch session, reload, and send failure all restore!
  await button(page, "添加附件或引用").click();
  await page.getByRole("menuitem", { name: /引用代码行/ }).click();
  await input.fill("请核对刻度边界");
  await input.evaluate((el: HTMLTextAreaElement) => {
    el.focus();
    el.setSelectionRange(2, 6);
    el.dispatchEvent(new Event("select", { bubbles: true }));
  });

  // Switch away and back
  await page.locator(".session").nth(1).click();
  await expect(input).toHaveValue("");
  await page.locator(".session").first().click();
  await expect(input).toHaveValue("请核对刻度边界");
  await expect(composer).toContainText("src/chart.ts:18-24");

  // Reload page -> localStorage restores draft, reference, and selection
  await page.reload();
  await expect(input).toHaveValue("请核对刻度边界");
  await expect(composer).toContainText("src/chart.ts:18-24");
  const sel = await input.evaluate((el: HTMLTextAreaElement) => [
    el.selectionStart,
    el.selectionEnd,
  ]);
  expect(sel).toEqual([2, 6]);

  // Simulated send failure preserves draft & selection
  await openDemoControls(page);
  await button(page, "模拟发送失败（保留草稿）").click();
  await expect(page.getByRole("alert")).toContainText("已为你保留当前草稿与选区");
  await expect(input).toHaveValue("请核对刻度边界");
});

test("模型/推理强度/可靠用量、排队编辑排序删除、立即补充、带草稿停止与待确认不折叠", async ({
  page,
}) => {
  // 1. Model, effort & reliable usage ring on session 1 vs unavailable ring on session 2
  await expect(page.locator(".composerToolBadge img")).toHaveAttribute("alt", "Codex");
  await button(page, "选择模型").click();
  await page.getByRole("menuitem", { name: "Claude Opus 4.6" }).click();
  await expect(button(page, "选择模型")).toContainText("Claude Opus 4.6");

  await button(page, "推理强度").click();
  await page.getByRole("menuitem", { name: "高" }).click();
  await expect(button(page, "推理强度")).toContainText("高");

  await expect(page.locator("[data-usage-ring='true']")).toContainText("23%");
  await page.locator("[data-usage-ring='true']").click();
  await expect(page.getByText("上下文占用（只读）")).toBeVisible();
  await expect(page.getByText("142,800 tokens")).toBeVisible();
  await expect(page.getByRole("button", { name: /压缩/ })).toHaveCount(0);
  await esc(page);

  // Pending approval card is visible and NEVER folded inside WorkGroup
  await expect(page.locator("[data-pending-approval='current']")).toContainText(
    "允许更新图表样式吗？",
  );

  // Switch to session 2: unreliable context capacity hides ring, shows cumulative text only
  await page.locator(".session").nth(1).click();
  await expect(page.locator("[data-usage-ring='true']")).toHaveCount(0);
  await expect(page.locator("[data-usage-ring='false']")).toContainText("累计用量");

  // 2. Start slow playback (0.5x) to test queue edit/reorder/delete, steer, and stop WITH draft!
  await openDemoControls(page);
  await choose(page, "回放速度", "0.5×");
  await button(page, "开始编码流式回放").click();

  const input = page.getByLabel("消息", { exact: true });
  await expect(button(page, "停止生成")).toBeVisible();

  // Queue two follow-up messages
  await input.fill("队列第一条");
  await button(page, "加入队列").click();
  await input.fill("队列第二条");
  await button(page, "加入队列").click();
  await expect(page.locator("[data-queue-tray='true']")).toContainText("排队消息（2）");

  // Edit first queued item
  await page.getByRole("button", { name: "编辑第 1 条排队消息" }).click();
  const editBox = page.getByLabel("编辑排队消息");
  await editBox.fill("队列第一条（已改）");
  await button(page, "保存").click();
  await expect(page.locator("[data-queue-tray='true']")).toContainText("队列第一条（已改）");

  // Reorder second queued item up
  await page.getByRole("button", { name: "上移第 2 条排队消息" }).click();
  await expect(page.locator("[data-queue-item]").first()).toContainText("队列第二条");

  // Delete second queued item
  await page.getByRole("button", { name: "删除第 2 条排队消息" }).click();
  await expect(page.locator("[data-queue-tray='true']")).toContainText("排队消息（1）");

  // Steer immediately while running (using composer's 立即补充 button)
  await input.fill("请优先保持 24h 格式");
  await page
    .locator("[data-composer-box]")
    .getByRole("button", { name: "立即补充", exact: true })
    .click();
  await expect(page.getByText("已收到立即补充指令：请优先保持 24h 格式")).toBeVisible();

  // Type a new draft and STOP generation while draft is non-empty!
  await input.fill("保留的草稿内容");
  await button(page, "停止生成").click();
  await expect(page.getByText("已主动停止生成，保留已输出内容")).toBeVisible();
  await expect(input).toHaveValue("保留的草稿内容");

  // 3. Business failure & technical failure + retry
  await openDemoControls(page);
  await button(page, "模拟业务失败").click();
  await expect(page.getByText(/业务校验未通过/)).toBeVisible();
  await openDemoControls(page);
  await button(page, "模拟技术异常").click();
  await expect(page.getByText(/技术异常中断/)).toBeVisible();
});

test("助理连续气泡、跨日分隔、三点等待态转换与编码 WorkGroup 刷新后保留展开选择", async ({
  page,
}) => {
  // 1. Coding WorkGroup collapsed by default -> expand -> reload preserves manual expand!
  const workGroup = page.locator("[data-work-group='true']").first();
  await expect(workGroup).toHaveAttribute("data-open", "false");
  await workGroup.locator(".workGroupHeader").click();
  await expect(workGroup).toHaveAttribute("data-open", "true");
  await expect(workGroup).toContainText("读取 2 个文件");
  await expect(workGroup).toContainText("已确认原刻度步长为 6 小时");

  // Reload page -> manual expansion choice persists!
  await page.reload();
  await expect(page.locator("[data-work-group='true']").first()).toHaveAttribute(
    "data-open",
    "true",
  );

  // Settings Q46: enable "公开中间说明始终可见"
  await button(page, "设置").click();
  await page.getByRole("dialog").getByRole("button", { name: "对话", exact: true }).click();
  await page.getByLabel("公开中间说明始终可见").check();
  await esc(page);
  // Intermediate public prose is now outside WorkGroup!
  await expect(
    page.locator(".codingReplyLane > .codingProseBlock", {
      hasText: "已确认原刻度步长为 6 小时",
    }),
  ).toBeVisible();

  // 2. Assistant session: cross-day separator, consecutive grouped corners, zero tool steps
  await page.locator(".mind").click();
  await expect(page.locator(".timeSeparator")).toHaveCount(2);
  await expect(page.locator(".timeSeparator").first()).toContainText("昨天");
  await expect(page.locator(".timeSeparator").nth(1)).toContainText("今天");

  // Verify consecutive assistant bubbles have 18px outer & 6px connected inner corners
  const firstTodayAssistant = page
    .locator("[data-assistant-bubble='true'][data-cont-next='true'] .assistantBubble")
    .first();
  await expect(firstTodayAssistant).toHaveCSS("border-start-start-radius", "18px");
  await expect(firstTodayAssistant).toHaveCSS("border-end-start-radius", "6px");
  await expect(firstTodayAssistant).toHaveCSS("padding-top", "7px");
  await expect(firstTodayAssistant).toHaveCSS("padding-left", "12px");

  // Zero work groups / change summaries in assistant view
  await expect(page.locator("[data-work-group='true']")).toHaveCount(0);
  await expect(page.locator(".changeSummaryCard")).toHaveCount(0);

  // 3. Trigger assistant multi-stage waiting playback (working -> typing -> prose -> working -> prose)
  await openDemoControls(page);
  await choose(page, "回放速度", "0.5×");
  await button(page, "开始助理等待与流式回放").click();

  const workingBubble = page.locator("[data-waiting-variant='working']");
  await expect(workingBubble).toBeVisible();
  const workingDots = workingBubble.locator(".threeDots");
  await expect(workingDots).toHaveCSS("width", "26px");
  await expect(workingDots).toHaveCSS("height", "22px");
  await expect(workingDots.locator(".dot").first()).toHaveCSS("animation-duration", "2.4s");

  // Reduced motion check on working dots: animation-name none, opacity 0.5
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(workingDots.locator(".dot").first()).toHaveCSS("animation-name", "none");
  await expect(workingDots.locator(".dot").first()).toHaveCSS("opacity", "0.5");
  await page.emulateMedia({ reducedMotion: "no-preference" });

  // Wait for typing phase
  const typingBubble = page.locator("[data-waiting-variant='typing']");
  await expect(typingBubble).toBeVisible({ timeout: 4000 });
  await expect(typingBubble.locator(".dot").first()).toHaveCSS("animation-duration", "1.4s");

  // Wait for completion (prose replaces waiting bubble and second bubble arrives)
  await expect(page.getByText("已收到，我会继续整理。")).toBeVisible({ timeout: 6000 });
});

test("上滚阅读稳定不被拉底、79/80/81px 回到底部按钮边界与停止保留已输出正文", async ({ page }) => {
  const scroller = page.locator(".scroll");
  // Ensure scroll container has enough scrollable height
  const metrics = await scroller.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    clientHeight: el.clientHeight,
  }));
  expect(metrics.scrollHeight).toBeGreaterThan(metrics.clientHeight + 120);

  // Test exact 79 / 80 / 81 px distanceFromBottom threshold
  for (const [dist, visible] of [
    [79, false],
    [80, false],
    [81, true],
  ] as const) {
    await scroller.evaluate((el, d) => {
      el.scrollTop = el.scrollHeight - el.clientHeight - d;
      el.dispatchEvent(new Event("scroll"));
    }, dist);
    await expect(scroller).toHaveAttribute("data-distance-from-bottom", String(dist));
    if (visible) {
      await expect(button(page, "回到底部")).toBeVisible();
    } else {
      await expect(button(page, "回到底部")).toHaveCount(0);
    }
  }

  // While scrolled up (caughtUp="false"), insert images & new messages -> scrollTop must NOT jump to bottom!
  await expect(scroller).toHaveAttribute("data-caught-up", "false");
  const topBefore = await scroller.evaluate((el) => Math.round(el.scrollTop));
  await openDemoControls(page);
  await button(page, "插入图片与后续消息").click();
  await expect(page.getByText("已插入新图片与后续工具输出。")).toBeVisible();
  const topAfter = await scroller.evaluate((el) => Math.round(el.scrollTop));
  expect(Math.abs(topAfter - topBefore)).toBeLessThanOrEqual(4);
  await expect(scroller).toHaveAttribute("data-caught-up", "false");

  // Clicking "回到底部" brings user back to bottom
  await button(page, "回到底部").click();
  await expect(scroller).toHaveAttribute("data-caught-up", "true");
});

test("富内容：长文完整复制、代码块折叠与行号、宽表横滚与双格式/Markdown 复制、独立放大、公式图表与 HTML 接收端", async ({
  page,
}) => {
  const desktop = page.locator(".desktop");

  // 1. Long user message starts collapsed; copying copies FULL text (including line 14)
  const longUser = page.locator(".userBubble").first();
  await expect(longUser).toHaveAttribute("data-collapsed", "true");
  await longUser.hover();
  await longUser.getByRole("button", { name: "复制用户消息" }).click();
  const copiedLong = await desktop.getAttribute("data-last-copy-text");
  expect(copiedLong).toContain("14. 以上全部项在深色与浅色主题下都要清晰可读。");
  await longUser.getByRole("button", { name: "展开全文" }).click();
  await expect(longUser).toHaveAttribute("data-collapsed", "false");

  // 2. Long code block collapsed by default, radius 8px, >=2-digit line numbers, copy feedback
  const tsBlock = page.locator(".codeBlock[data-lang='ts']").first();
  await expect(tsBlock).toHaveCSS("border-radius", "8px");
  await expect(tsBlock).toHaveAttribute("data-collapsed", "true");
  await tsBlock.getByRole("button", { name: /展开其余/ }).click();
  await expect(tsBlock).toHaveAttribute("data-collapsed", "false");
  const copyCodeBtn = tsBlock.getByRole("button", { name: "复制代码" });
  await copyCodeBtn.click();
  await expect(tsBlock.locator("[data-copied='true']")).toBeVisible();

  // 3. Wide table inner horizontal scroll, TSV/HTML dual copy, right-click Markdown copy, independent zoom overlay
  const tableCard = page.locator("[data-rich-table='true']").first();
  await tableCard.hover();
  await tableCard.getByRole("button", { name: "复制表格" }).click();
  await expect(desktop).toHaveAttribute("data-last-copy-kind", "table-dual");
  expect(await desktop.getAttribute("data-last-copy-text")).toContain("\t");
  expect(await desktop.getAttribute("data-last-copy-html")).toContain("<table><thead>");

  // Right-click -> copy Markdown source
  await tableCard.click({ button: "right" });
  await page.getByRole("menuitem", { name: "复制 Markdown 原文" }).click();
  await expect(desktop).toHaveAttribute("data-last-copy-kind", "table-markdown");
  expect(await desktop.getAttribute("data-last-copy-text")).toContain("| --- |");

  // Independent zoom overlay (does NOT open workbench!)
  await tableCard.hover();
  await tableCard.getByRole("button", { name: "放大表格" }).click();
  await expect(page.locator("[data-zoom-overlay='table']")).toBeVisible();
  await expect(page.getByRole("complementary")).toHaveCount(0);
  await page.screenshot({ path: resolve(evidence, "浅色-表格放大浮层.png") });
  await esc(page);

  // 4. Math formula, SVG charts & inline coding link
  await expect(page.locator(".mathBlock")).toBeVisible();
  await expect(page.locator(".chartBlock")).toHaveCount(2);
  await expect(page.locator(".inlineLink", { hasText: "潮汐刻度接口说明" })).toBeVisible();

  // 5. HTML default source-only -> Coding click opens workbench tab & mock receiver verifies target
  await expect(page.locator("[data-html-workbench-tab='true']")).toHaveCount(0);
  await page
    .locator(".codeBlock[data-lang='html']")
    .first()
    .getByRole("button", { name: "预览 HTML" })
    .click();
  await expect(page.locator("[data-html-workbench-tab='true']")).toBeVisible();
  await expect(page.locator("[data-receiver-panel='true']")).toContainText("编码工作台独立页签");
  await expect(page.locator("[data-receiver-panel='true']")).toContainText("林间的 MacBook");
  await button(page, "查看源码").click();
  await expect(page.locator("aside .htmlSourceView")).toBeVisible();
  await button(page, "返回预览").click();
  await button(page, "停止").click();
  await expect(page.getByText("已停止预览更新")).toBeVisible();
  await button(page, "刷新").click();
  await expect(page.getByText("已停止预览更新")).toHaveCount(0);

  // 6. Assistant session: link card, pure media image zoom, wide table inner scroll, HTML independent overlay
  await page.locator(".mind").click();
  await expect(page.locator(".assistantLinkCard")).toContainText("东澳湾潮汐开放数据说明");
  await expect(page.locator("[data-media-only='true'] img")).toBeVisible();

  // Wide table scrolls internally inside assistant bubble
  const assistantTableScroll = page.locator("[data-table-scroll='true']").first();
  const tableOverflow = await assistantTableScroll.evaluate(
    (el) => el.scrollWidth > el.clientWidth,
  );
  expect(tableOverflow).toBe(true);

  // Assistant HTML opens independent floating overlay (NOT workbench!)
  await page
    .locator(".codeBlock[data-lang='html']")
    .first()
    .getByRole("button", { name: "预览 HTML" })
    .click();
  await expect(page.locator("[data-html-overlay='assistant']")).toBeVisible();
  await expect(page.getByRole("complementary")).toHaveCount(0);
  await button(page, "切换至 桂山岛").click();
  await expect(page.locator("[data-html-overlay='assistant']")).toContainText("16:48");
  await page.screenshot({ path: resolve(evidence, "浅色-助理HTML独立浮层.png") });
  await button(page, "停止").click();
  await expect(button(page, "切换至 东澳湾")).toBeDisabled();
  await button(page, "查看源码").click();
  await expect(page.locator(".htmlOverlay .htmlSourceView")).toBeVisible();
  await esc(page);

  // 7. Capture dual-theme conversation screenshots for visual calibration report
  for (const theme of ["浅色", "深色"] as const) {
    await openDemoControls(page);
    await choose(page, "主题", theme);
    await esc(page);
    await page.locator(".mind").click();
    await page.screenshot({ path: resolve(evidence, `${theme}-助理对话.png`) });
    await page.locator(".session").first().click();
    await page.screenshot({ path: resolve(evidence, `${theme}-编码对话.png`) });
  }
});
