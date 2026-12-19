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

  // 2. Width boundary 501 / 500 / 499px with non-empty single-line text ("短句"):
  // 501 & 500 stay compact (proving bare content height <= 24px), 499 expands,
  // and widening back to 500 while non-empty keeps expanded until cleared (Appendix A)!
  await input.fill("短句");
  const scrollGutter = await page
    .locator(".scroll")
    .evaluate((el: HTMLElement) => Math.max(0, el.offsetWidth - el.clientWidth));
  for (const [boxW, expectedCompact] of [
    [501, "true"],
    [500, "true"],
    [499, "false"],
    [500, "false"],
  ] as const) {
    // Nav is 268px when >= 628, composerDock has 24px horizontal padding + scrollGutter right offset
    await page.setViewportSize({ width: 268 + 24 + scrollGutter + boxW, height: 800 });
    await expect(composer).toHaveAttribute("data-width-px", String(boxW));
    await expect(composer).toHaveAttribute("data-compact", expectedCompact);
  }
  await input.fill("");
  await expect(composer).toHaveAttribute("data-compact", "true");
  await page.setViewportSize({ width: 1280, height: 800 });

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
  // 1. Combined cascading model & effort picker + ring-only reliable usage on session 1
  const modelTrigger = page.locator("[data-model-picker-trigger='true']");
  await expect(page.locator(".composerToolBadge img")).toHaveAttribute("alt", "Codex");
  await modelTrigger.click();
  const rootMenu = page.locator("[data-cascade-model-picker='true']");
  await expect(rootMenu).toBeVisible();
  // Wait for 150ms scale-in animation to settle before measuring anchor position
  await page.waitForTimeout(180);
  const rootBefore = await rootMenu.boundingBox();
  await page.getByRole("menuitem", { name: /^模型/ }).click();
  await page.waitForTimeout(180);
  const rootAfter = await rootMenu.boundingBox();
  // Root panel must stay anchored above trigger and NEVER shift when submenu opens
  expect(Math.abs((rootAfter?.x ?? 0) - (rootBefore?.x ?? 0))).toBeLessThanOrEqual(1);
  // No Auto, no quota usage, no context size (200K/256K), grouped by Harness names (Codex & Claude Code)
  await expect(modelTrigger).not.toContainText(/200K|256K/);
  await expect(rootMenu).not.toContainText("Auto");
  await expect(rootMenu).not.toContainText("已使用");
  await expect(rootMenu).not.toContainText(/200K|256K/);
  await expect(rootMenu).toContainText("Codex");
  await expect(rootMenu).toContainText("Claude Code");
  await page.getByLabel("搜索模型").fill("Opus");
  await page.getByRole("menuitemradio", { name: /Claude Opus 4\.6/ }).click();
  await expect(modelTrigger).toContainText("Claude Opus 4.6");

  await modelTrigger.click();
  const effortTrigger = page.getByRole("menuitem", { name: /^思考深度/ });
  await effortTrigger.click();
  await page.waitForTimeout(180);
  const effortTriggerBox = await effortTrigger.boundingBox();
  const effortSubBox = await page.locator("[data-cascade-submenu='effort']").boundingBox();
  // Submenu bottom aligns with its triggering row bottom (within panel padding tolerance)
  expect(
    Math.abs(
      (effortSubBox?.y ?? 0) +
        (effortSubBox?.height ?? 0) -
        ((effortTriggerBox?.y ?? 0) + (effortTriggerBox?.height ?? 0) + 5),
    ),
  ).toBeLessThanOrEqual(2);
  await page.screenshot({ path: resolve(evidence, "浅色-思考深度次级菜单对齐.png") });
  await page.getByRole("menuitemradio", { name: "High", exact: true }).click();
  await expect(modelTrigger).toContainText("High");

  // Clean ring-only indicator (no inline percentage clutter), full breakdown on click
  await expect(page.locator("[data-usage-ring='true']")).toHaveAttribute(
    "aria-label",
    "上下文用量 23%",
  );
  await page.locator("[data-usage-ring='true']").click();
  await expect(page.getByText("上下文占用（只读）")).toBeVisible();
  await expect(page.getByText("142,800")).toBeVisible();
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

  // Wait for streaming unclosed code tail during playback, then stop with draft
  await expect(page.locator("[data-streaming-tail='true']")).toBeVisible({ timeout: 5000 });

  // Type a new draft and STOP generation while draft is non-empty!
  await input.fill("保留的草稿内容");
  await button(page, "停止生成").click();
  await expect(page.getByText("已主动停止生成，保留已输出内容")).toBeVisible();
  await expect(input).toHaveValue("保留的草稿内容");

  // Failed session preserves workGroup & step detail automatically (and across reload)
  await page.locator(".session").nth(2).click();
  await expect(page.locator("[data-work-group='true'][data-has-error='true']")).toContainText(
    "已工作",
  );
  await expect(page.locator("[data-step-detail='true']")).toContainText("Expected 3600 to be 1800");
  await page.reload();
  await page.locator(".session").nth(2).click();
  await expect(page.locator("[data-step-detail='true']")).toContainText("Expected 3600 to be 1800");

  // 3. Business failure & technical failure + retry
  await openDemoControls(page);
  await button(page, "模拟业务失败").click();
  await expect(page.getByText(/断言失败：满潮刻度偏差超过 5 分钟/)).toBeVisible();
  await openDemoControls(page);
  await button(page, "模拟技术异常").click();
  await expect(page.getByText(/技术异常中断/)).toBeVisible();
});

test("助理连续气泡、跨日分隔、三点等待态转换与编码 WorkGroup 刷新后保留展开选择", async ({
  page,
}) => {
  // 1. Coding WorkGroup collapsed by default -> verify 15px font & 14px timestamp -> expand -> inline diff!
  const workGroup = page.locator("[data-work-group='true']").first();
  await expect(workGroup).toHaveAttribute("data-open", "false");
  await expect(workGroup.locator(".workGroupHeader")).toHaveCSS("font-size", "15px");
  await expect(page.locator(".userTimestamp").first()).toHaveCSS("font-size", "14px");
  await workGroup.locator(".workGroupHeader").click();
  await expect(workGroup).toHaveAttribute("data-open", "true");
  await expect(workGroup).toContainText("思考了");
  await expect(workGroup).toContainText("已探索");
  await expect(workGroup).toContainText("2 个文件");
  await expect(workGroup).toContainText("已确认原刻度步长为 6 小时");

  // Expand an edit step inside the already-opened WorkGroup to verify inline diff card!
  await workGroup.getByRole("button", { name: /已编辑.*chart\.ts/ }).click();
  await expect(workGroup.locator("[data-inline-diff='true']")).toBeVisible();
  await workGroup.screenshot({ path: resolve(evidence, "浅色-WorkGroup展开与Diff.png") });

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

  const dockHeight = () =>
    page.locator("[data-composer-dock]").evaluate((el) => el.getBoundingClientRect().height);
  // The approval tray opens over two animation frames before the dock is stable.
  const tray = page
    .locator(".dockTraySlot")
    .filter({ has: page.locator("[data-pending-approval='current']") });
  await expect(tray).toHaveAttribute("data-tray-phase", "open");
  await expect(tray).toHaveCSS("opacity", "1");
  await tray.evaluate(async (el) => {
    await Promise.all(el.getAnimations().map((animation) => animation.finished));
  });
  const initialHeight = await dockHeight();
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

  expect(await dockHeight()).toBe(initialHeight);

  // Verify vertical order & horizontal 0px alignment with transcript content (scrollbar-compensated)
  const approvalBox = await page.locator("[data-pending-approval='current']").boundingBox();
  const scrollBtnBox = await button(page, "回到底部").boundingBox();
  const composerBox = await page.locator("[data-composer-box]").boundingBox();
  const changeCardBox = await page.locator(".changeSummaryCard").first().boundingBox();
  expect(approvalBox && scrollBtnBox && composerBox && changeCardBox).toBeTruthy();
  expect((approvalBox?.y ?? 0) < (scrollBtnBox?.y ?? 0)).toBe(true);
  expect((scrollBtnBox?.y ?? 0) < (composerBox?.y ?? 0)).toBe(true);
  expect(Math.abs((changeCardBox?.x ?? 0) - (composerBox?.x ?? 0))).toBeLessThanOrEqual(1);
  expect(
    Math.abs(
      (changeCardBox?.x ?? 0) +
        (changeCardBox?.width ?? 0) -
        ((composerBox?.x ?? 0) + (composerBox?.width ?? 0)),
    ),
  ).toBeLessThanOrEqual(1);
  // Wait for 150ms tray enter animation to finish before capturing steady-state screenshot
  await page.waitForTimeout(200);
  await page.screenshot({ path: resolve(evidence, "浅色-浮动底部区与渐变.png") });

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

  // 1. Long user message starts collapsed; inline file mention rendered cleanly inside body; copying copies FULL text
  const longUser = page.locator(".userBubble").first();
  await expect(longUser).toHaveAttribute("data-collapsed", "true");
  await expect(longUser.locator(".inlineMentionTag[data-mention-kind='file']")).toBeVisible();
  await longUser.screenshot({ path: resolve(evidence, "浅色-长消息折叠与行内引用.png") });
  await longUser.hover();
  await longUser.getByRole("button", { name: "复制用户消息" }).click();
  const copiedLong = await desktop.getAttribute("data-last-copy-text");
  expect(copiedLong).toContain("14. 以上全部项在深色与浅色主题下都要清晰可读。");
  await longUser.getByRole("button", { name: "展开" }).click();
  await expect(longUser).toHaveAttribute("data-collapsed", "false");

  // Verify inline skill mention on turn 2 user message
  await expect(
    page.locator(".userBubble .inlineMentionTag[data-mention-kind='skill']"),
  ).toContainText("潮汐核对");

  // 2. Long code block collapsed by default, radius 12px, floating pill + settings popover (wrap & line numbers), copy & cross-chunk copy
  const tsBlock = page.locator(".codeBlock[data-lang='ts']").first();
  await expect(tsBlock).toHaveCSS("border-radius", "12px");
  await expect(tsBlock).toHaveAttribute("data-collapsed", "true");
  await tsBlock.getByRole("button", { name: /展开其余/ }).click();
  await expect(tsBlock).toHaveAttribute("data-collapsed", "false");
  await tsBlock.hover();
  await tsBlock.locator("[data-code-settings-trigger='true']").click();
  await expect(page.locator("[data-code-settings-popover='true']")).toBeVisible();
  await tsBlock.screenshot({ path: resolve(evidence, "浅色-代码块设置浮层.png") });
  await page.getByRole("switch", { name: "自动换行" }).click();
  await expect(tsBlock).toHaveAttribute("data-wrap", "true");
  await page.getByRole("switch", { name: "显示行号" }).click();
  await expect(tsBlock).toHaveAttribute("data-line-numbers", "false");
  await page.getByRole("switch", { name: "显示行号" }).click();
  await expect(tsBlock).toHaveAttribute("data-line-numbers", "true");
  await esc(page);

  const copyCodeBtn = tsBlock.getByRole("button", { name: "复制代码" });
  await copyCodeBtn.click();
  await expect(tsBlock.locator("[data-copied='true']")).toBeVisible();

  // Changed-files card & turn footer hover tooltip (date + work duration)
  await page
    .locator(".changeSummaryCard")
    .first()
    .screenshot({
      path: resolve(evidence, "浅色-变更文件卡片.png"),
    });
  const turnTime = page.locator(".turnFooterTime").first();
  await turnTime.evaluate((el) => el.scrollIntoView({ block: "center" }));
  await turnTime.hover();
  await expect(page.locator(".turnFooter [data-timestamp-tooltip='true']").first()).toContainText(
    "已工作",
  );
  await page.screenshot({ path: resolve(evidence, "浅色-时间戳悬浮提示.png") });

  // HTML code block floating pill (neutral preview button at rest)
  const htmlBlock = page.locator(".codeBlock[data-lang='html']").first();
  await expect(htmlBlock.getByRole("button", { name: "预览 HTML" })).toHaveCSS(
    "background-color",
    "rgba(0, 0, 0, 0)",
  );
  await htmlBlock.screenshot({ path: resolve(evidence, "浅色-HTML代码块悬浮胶囊.png") });

  // Wide table right-edge scroll check: table element spans full scrollWidth (no text spilling outside header/border)
  const codingTableScroll = page.locator("[data-table-scroll='true']").first();
  const tableWidthMatch = await codingTableScroll.evaluate((el) => {
    const tbl = el.querySelector("table");
    if (!tbl) return false;
    el.scrollLeft = el.scrollWidth;
    return Math.abs(tbl.scrollWidth - el.scrollWidth) <= 2;
  });
  expect(tableWidthMatch).toBe(true);
  await page
    .locator("[data-rich-table='true']")
    .first()
    .screenshot({
      path: resolve(evidence, "浅色-宽表右滑对齐.png"),
    });

  // Composer single-line, cascading model picker, and multi-line expanded screenshots
  const composerRegion = page.locator(".composerRegion");
  await composerRegion.screenshot({ path: resolve(evidence, "浅色-底部单行输入框.png") });
  await page.locator("[data-model-picker-trigger='true']").click();
  await page.getByRole("menuitem", { name: /^模型/ }).click();
  await page.waitForTimeout(200);
  await page.screenshot({ path: resolve(evidence, "浅色-级联模型选择器.png") });
  await esc(page);
  await page.getByLabel("消息", { exact: true }).fill("第一行内容\n第二行多行展开样式");
  await composerRegion.screenshot({ path: resolve(evidence, "浅色-底部多行输入框.png") });
  await page.getByLabel("消息", { exact: true }).fill("");

  // Cross-chunk code copy: first chunk copies full code, end chunk hides copy button
  const firstChunk = page.locator(".codeBlock[data-chunk-position='first']").first();
  const endChunk = page.locator(".codeBlock[data-chunk-position='end']").first();
  await expect(endChunk.getByRole("button", { name: "复制代码" })).toHaveCount(0);
  await firstChunk.hover();
  await firstChunk.getByRole("button", { name: "复制代码" }).click();
  const fullChunkCopied = await desktop.getAttribute("data-last-copy-text");
  expect(fullChunkCopied).toContain("MAJOR_STEP_HOURS");
  expect(fullChunkCopied).toContain("isMajorHour");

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

  // 4. Math formula (clean Unicode, no raw \cos or _1), SVG charts, inline link & file link receiver
  await expect(page.locator(".mathBlock")).toBeVisible();
  await expect(page.locator(".mathBlock")).not.toContainText("\\cos");
  await expect(page.locator(".mathBlock")).toContainText("ω₁");
  await expect(page.locator(".chartBlock")).toHaveCount(2);
  await expect(page.locator(".inlineLink", { hasText: "潮汐刻度接口说明" })).toBeVisible();

  // Click coding file link -> verify workbench opens src/chart.ts at line 18 for 林间的 MacBook
  await button(page, "src/chart.ts:18").click();
  await expect(page.locator("[data-workbench-file-path='src/chart.ts']")).toBeVisible();
  await expect(page.locator("[data-workbench-file-path='src/chart.ts']")).toHaveAttribute(
    "data-workbench-device",
    "林间的 MacBook",
  );
  await expect(page.locator("[data-source-line='18']")).toHaveClass(/isLocated/);
  await button(page, "收起工作台").click();

  // 5. HTML default source-only -> Coding click opens isolated workbench tab
  await expect(page.locator("[data-html-workbench-tab='true']")).toHaveCount(0);
  await page
    .locator(".codeBlock[data-lang='html']")
    .first()
    .getByRole("button", { name: "预览 HTML" })
    .click();
  await expect(page.locator("[data-html-workbench-tab='true']")).toBeVisible();
  await expect(page.locator(".wbHtmlStatusPill")).toContainText("林间的 MacBook");
  await button(page, "查看源码").click();
  await expect(page.locator("aside .htmlSourceView")).toBeVisible();
  await button(page, "返回预览").click();
  await button(page, "停止").click();
  await expect(page.getByText("已停止预览更新")).toBeVisible();
  await button(page, "刷新").click();
  await expect(page.getByText("已停止预览更新")).toHaveCount(0);

  // 6. Assistant session: link card, pure media image zoom, wide table 6-width DOM check, HTML overlay
  await page.locator(".mind").click();
  await expect(page.locator(".assistantLinkCard")).toContainText("东澳湾潮汐开放数据说明");
  await expect(page.locator("[data-media-only='true'] .tideIllustrationSvg")).toBeVisible();

  // Measure assistant wide-table bubble & inner visible widths across 360/500/699/700/764/1184 containers
  const lane = page.locator(".lane");
  const tableBubble = page.locator(
    "[data-assistant-bubble='true']:has([data-rich-table='true']) .assistantBubble",
  );
  const assistantTableScroll = page.locator("[data-table-scroll='true']").first();
  for (const [containerW, expectedBubble, expectedVisible] of [
    [360, 278, 254],
    [500, 400, 376],
    [699, 559, 535],
    [700, 560, 536],
    [764, 560, 536],
    [1184, 560, 536],
  ] as const) {
    await page.setViewportSize({ width: Math.max(containerW + 320, 1280), height: 800 });
    await lane.evaluate((el, w) => {
      el.style.maxWidth = `${w + 16}px`;
      el.style.width = `${w + 16}px`;
    }, containerW);
    const bW = Math.round((await tableBubble.boundingBox())?.width ?? 0);
    const vW = Math.round((await assistantTableScroll.boundingBox())?.width ?? 0);
    expect(Math.abs(bW - expectedBubble)).toBeLessThanOrEqual(1);
    expect(Math.abs(vW - expectedVisible)).toBeLessThanOrEqual(2);
    expect(await assistantTableScroll.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  }
  await lane.evaluate((el) => {
    el.style.width = "";
    el.style.maxWidth = "";
  });
  await page.setViewportSize({ width: 1280, height: 800 });

  // Assistant HTML opens independent floating overlay (NOT workbench!) with real sandboxed iframe
  await page
    .locator(".codeBlock[data-lang='html']")
    .first()
    .getByRole("button", { name: "预览 HTML" })
    .click();
  await expect(page.locator("[data-html-overlay='assistant']")).toBeVisible();
  await expect(page.getByRole("complementary")).toHaveCount(0);
  const asstFrame = page.frameLocator(
    "[data-html-overlay='assistant'] iframe[data-sandbox-iframe='true']",
  );
  await asstFrame.locator("#switch-port").click();
  await expect(asstFrame.locator("#peak")).toContainText("16:48");
  await page.screenshot({ path: resolve(evidence, "浅色-助理HTML独立浮层.png") });
  await button(page, "停止").click();
  await expect(page.locator("[data-html-overlay='assistant'] iframe")).toHaveCount(0);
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
