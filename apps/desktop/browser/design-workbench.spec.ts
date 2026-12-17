import { resolve } from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { type DevServerHandle, startDevServer } from "../dev/vite-server.ts";

const evidence = resolve(import.meta.dirname, "../dist/preview/evidence-134");
let server: DevServerHandle;

test.beforeAll(async () => {
  server = await startDevServer({ port: 0, strictPort: false });
});

test.afterAll(async () => {
  await server.close();
});

test.beforeEach(async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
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

async function setWorkbenchWidth(page: Page, targetPx: number) {
  const slider = page.getByLabel("工作台宽度", { exact: true });
  await slider.evaluate((el: HTMLInputElement, val: number) => {
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    nativeSetter?.call(el, String(val));
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }, targetPx);
  await expect(page.locator("[data-workbench-shell='true']")).toHaveAttribute(
    "data-workbench-width",
    String(targetPx),
  );
}

test("空工作台、+菜单、快捷键、临时预览/固定/拖动/批量关闭、最大化与跨会话独立恢复", async ({
  page,
}) => {
  // 1. Open empty workbench & verify Grok Build centered card grid + left `+` button + unbroken divider
  await button(page, "工作台").click();
  await expect(page.locator("[data-workbench-empty='true']")).toBeVisible();
  await expect(page.locator("[data-workbench-empty='true']")).toContainText("文件");
  await expect(page.locator("[data-workbench-empty='true']")).toContainText("更改");
  await expect(page.locator("[data-workbench-empty='true']")).toContainText("终端");
  await expect(page.locator("aside")).toHaveCSS("border-left-width", "1px");
  const tabBarBox = await page.locator("[data-workbench-tabbar='true']").boundingBox();
  const addBtnBox = await page.locator("[data-wb-add-trigger='true']").boundingBox();
  expect((addBtnBox?.x ?? 9999) - (tabBarBox?.x ?? 0)).toBeLessThan(60);
  await page.screenshot({ path: resolve(evidence, "浅色-空工作台.png") });

  // Verify Grok Build blue accent sash highlight on hover
  const wbSash = page.locator("aside > .wbSashWrap");
  await wbSash.hover();
  await expect(wbSash.locator(".wbSashLine")).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
  await page.screenshot({ path: resolve(evidence, "浅色-分割线悬浮高亮.png") });

  // 2. Exact tab bar geometry (40px height)
  await expect(page.locator("[data-workbench-tabbar='true']")).toHaveCSS("height", "40px");

  // 3. Open file tool via empty state -> verify Grok Build File Initial State & Initial Search State!
  await page.locator("[data-workbench-empty='true']").getByRole("button", { name: /文件/ }).click();
  await expect(page.locator("[data-workbench-files-empty='true']")).toBeVisible();
  await expect(page.locator("[data-file-launcher='true']")).toBeVisible();
  await expect(page.getByLabel("搜索文件或文件夹")).toBeVisible();
  await expect(page.getByRole("button", { name: "新建文件" })).toBeVisible();
  await expect(page.locator(".wbLauncherSectionTitle", { hasText: "最近" })).toBeVisible();
  await page.screenshot({ path: resolve(evidence, "浅色-文件初始态.png") });

  // Type in launcher search -> shows "结果" with highlighted match & parent dir
  await page.getByLabel("搜索文件或文件夹").fill("html");
  await expect(page.locator("[data-file-launcher-results='true']")).toBeVisible();
  await expect(page.locator("[data-launcher-result='preview/tide-card.html']")).toBeVisible();
  await expect(page.locator(".wbLauncherMatchMark").first()).toHaveText("html");
  await page.screenshot({ path: resolve(evidence, "浅色-文件初始搜索态.png") });
  await page.getByLabel("清空文件搜索").click();

  // Verify left nav rail has a single 1px border (zero double border)
  await expect(page.locator(".rail")).toHaveCSS("border-right-width", "0px");
  await expect(page.locator(".rail nav")).toHaveCSS("border-right-width", "1px");

  // Verify model picker submenu while workbench is open NEVER pushes/scrolls center chat content!
  await page.locator("[data-model-picker-trigger='true']").click();
  await page.getByRole("menuitem", { name: /模型/ }).click();
  await expect(page.getByLabel("搜索模型")).toBeVisible();
  await page.waitForTimeout(200);
  const chatScrollLeft = await page.locator(".chat").evaluate((el) => el.scrollLeft);
  expect(chatScrollLeft).toBe(0);
  const subBox = await page.locator("[data-cascade-submenu='model']").boundingBox();
  expect(subBox?.width ?? 0).toBeGreaterThan(200);
  await page.screenshot({ path: resolve(evidence, "浅色-模型浮窗不推开正文.png") });
  await esc(page);
  await esc(page);

  // Single click chart.ts -> preview tab (italic, 26px height, font-weight 400)
  await page.locator("[data-tree-path='src/chart.ts']").click();
  const firstTab = page.locator("[role='tab']").first();
  await expect(firstTab).toHaveAttribute("data-wb-tab-preview", "true");
  await expect(firstTab).toHaveCSS("height", "26px");
  await expect(firstTab).toHaveCSS("font-weight", "400");
  await expect(firstTab.locator(".wbTabLabelPrimary")).toHaveCSS("font-style", "italic");

  // Single click scale.ts -> reuses temporary preview tab!
  await page.locator("[data-tree-path='src/scale.ts']").click();
  await expect(page.locator("[role='tab']")).toHaveCount(1);
  await expect(firstTab).toContainText("scale.ts");

  // Double-click tab -> pins it (normal font style)
  await firstTab.dblclick();
  await expect(firstTab).toHaveAttribute("data-wb-tab-preview", "false");
  await expect(firstTab.locator(".wbTabLabelPrimary")).toHaveCSS("font-style", "normal");

  // Single-click chart.ts now opens a SECOND preview tab
  await page.locator("[data-tree-path='src/chart.ts']").click();
  await expect(page.locator("[role='tab']")).toHaveCount(2);
  await expect(page.locator("[role='tab']").nth(1)).toHaveAttribute("data-wb-tab-preview", "true");

  // Drag second (preview) tab onto first tab -> reorders AND pins it!
  const tab0 = page.locator("[role='tab']").nth(0);
  const tab1 = page.locator("[role='tab']").nth(1);
  await tab1.dragTo(tab0);
  await expect(page.locator("[role='tab']").nth(0)).toContainText("chart.ts");
  await expect(page.locator("[role='tab']").nth(0)).toHaveAttribute("data-wb-tab-preview", "false");

  // Add a terminal via + menu and a diff via shortcut (Ctrl+Shift+G)
  await page.locator("[data-wb-add-trigger='true']").click();
  await page.getByRole("menuitem", { name: /终端/ }).click();
  await page.keyboard.press("Control+Shift+g");
  await expect(page.locator("[role='tab']")).toHaveCount(4);

  // Right-click chart.ts -> 关闭全部 -> MUST preserve terminal tab!
  await page.locator("[role='tab']").first().click({ button: "right" });
  await page.getByRole("menuitem", { name: "关闭全部" }).click();
  await expect(page.locator("[role='tab']")).toHaveCount(1);
  await expect(page.locator("[role='tab']").first()).toHaveAttribute(
    "data-wb-tab-kind",
    "terminal",
  );

  // Open chart.ts again and test middle-click close
  await page.keyboard.press("Control+Shift+e");
  await page.locator("[data-tree-path='src/chart.ts']").dblclick();
  const chartTab = page.locator("[role='tab']", { hasText: "chart.ts" });
  await expect(chartTab).toBeVisible();
  await chartTab.click({ button: "middle" });
  await expect(page.locator("[role='tab']", { hasText: "chart.ts" })).toHaveCount(0);

  // Maximize & restore: left nav remains visible when maximized
  await button(page, "最大化工作台").click();
  await expect(page.locator("[data-workbench-shell='true']")).toHaveAttribute(
    "data-workbench-maximized",
    "true",
  );
  await expect(page.locator(".rail")).toBeVisible();
  await button(page, "还原工作台").click();
  await expect(page.locator("[data-workbench-shell='true']")).toHaveAttribute(
    "data-workbench-maximized",
    "false",
  );

  // Per-session isolation across same-name project ("潮汐" on MacBook vs Mac mini)
  await setWorkbenchWidth(page, 540);
  await page.locator(".session").nth(1).click();
  await expect(page.locator("aside")).toHaveAttribute("aria-hidden", "true");
  await button(page, "工作台").click();
  await expect(page.locator("[data-workbench-shell='true']")).toHaveAttribute(
    "data-session-directory",
    "/Users/studio/tide",
  );
  await expect(page.locator("[data-workbench-shell='true']")).toHaveAttribute(
    "data-workbench-width",
    "480",
  );

  // Switch to Assistant -> workbench hidden; switch back to session 1 -> restores 540px & terminal tab!
  await page.locator(".mind").click();
  await expect(page.getByRole("complementary")).toHaveCount(0);
  await page.locator(".session").first().click();
  await expect(page.locator("[data-workbench-shell='true']")).toHaveAttribute(
    "data-workbench-width",
    "540",
  );
  await expect(page.locator("[role='tab'][data-wb-tab-kind='terminal']")).toHaveCount(1);

  // Reload browser -> persisted workbench state restores!
  await page.reload();
  await expect(page.locator("[data-workbench-shell='true']")).toHaveAttribute(
    "data-workbench-width",
    "540",
  );
  await expect(page.locator("[role='tab'][data-wb-tab-kind='terminal']")).toHaveCount(1);
});

test("文件浏览与阅读：479/480px 目录边界、同名文件消歧、预览/源码、历史、查找与保留草稿引用", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const input = page.getByLabel("消息", { exact: true });
  await input.fill("原有草稿不能丢失");

  // Locate from chat file link -> opens src/chart.ts:18 in source mode
  await button(page, "src/chart.ts:18").click();
  await expect(page.locator("[data-workbench-file-path='src/chart.ts']")).toBeVisible();
  await expect(page.locator("[data-source-line='18']")).toHaveClass(/isLocated/);
  await expect(page.locator(".wbFileToolbar")).toHaveCSS("height", "44px");

  // Verify 479px -> overlay tree (no sash, max <= 80%) vs 480px -> docked tree
  await setWorkbenchWidth(page, 479);
  await expect(page.locator("[data-file-tree-panel='true']")).toHaveAttribute(
    "data-tree-mode",
    "overlay",
  );
  await expect(page.getByLabel("文件目录宽度")).toHaveCount(0);
  const overlayBox = await page.locator("[data-file-tree-panel='true']").boundingBox();
  expect((overlayBox?.width ?? 0) <= Math.floor(479 * 0.8)).toBe(true);

  await setWorkbenchWidth(page, 480);
  await expect(page.locator("[data-file-tree-panel='true']")).toHaveAttribute(
    "data-tree-mode",
    "docked",
  );
  await expect(page.getByLabel("文件目录宽度")).toHaveCount(1);

  // Open duplicate filenames src/chart/index.ts & src/cache/index.ts -> disambiguated tabs + horizontal breadcrumb!
  await page.locator("[data-tree-path='src/chart/index.ts']").dblclick();
  await page.locator("[data-tree-path='src/cache/index.ts']").dblclick();
  await expect(page.locator("[role='tab']", { hasText: "index.ts" })).toHaveCount(2);
  await expect(page.locator(".wbTabLabelSecondary", { hasText: "src/chart" })).toBeVisible();
  await expect(page.locator(".wbTabLabelSecondary", { hasText: "src/cache" })).toBeVisible();
  const breadcrumbBox = await page.locator(".wbBreadcrumb").boundingBox();
  expect((breadcrumbBox?.height ?? 999) < 30).toBe(true);
  await expect(page.locator(".wbBreadcrumb")).toContainText("src");
  await expect(page.locator(".wbBreadcrumb")).toContainText("cache");
  await expect(page.locator(".wbBreadcrumb")).toContainText("index.ts");

  // Open Markdown doc -> starts in preview -> switch to source -> find -> history back/forward
  await page.locator("[data-tree-path='docs/tide-chart.md']").click();
  await expect(page.locator("[data-file-preview='markdown']")).toBeVisible();
  await button(page, "源码").click();
  await expect(page.locator("[data-file-source='true']")).toBeVisible();
  await button(page, "预览").click();
  await expect(page.locator("[data-file-preview='markdown']")).toBeVisible();

  // Clicking Find forces source mode and highlights match
  await button(page, "查找").click();
  await page.getByLabel("在文件中查找").fill("src/chart.ts");
  await expect(page.locator("[data-file-source='true']")).toBeVisible();
  await expect(page.locator(".wbFindCount")).toContainText("1 / 1");
  await button(page, "关闭查找").click();

  // Navigate to src/chart.ts in the same preview tab -> test back & forward history!
  await page.locator("[data-tree-path='src/chart.ts']").click();
  await expect(page.locator("[data-workbench-file-path='src/chart.ts']")).toBeVisible();
  await button(page, "后退").click();
  await expect(page.locator("[data-workbench-file-path='docs/tide-chart.md']")).toBeVisible();
  await button(page, "前进").click();
  await expect(page.locator("[data-workbench-file-path='src/chart.ts']")).toBeVisible();

  // Grok Build File Options menu: exact items, Line Numbers & Word Wrap switches, Go to Line
  await expect(page.locator(".wbSourceMetaStrip")).toHaveCount(0);
  await expect(page.locator(".wbBreadcrumb")).toContainText("src");
  await expect(page.locator(".wbBreadcrumb")).toContainText("chart.ts");

  await button(page, "文件操作").click();
  await expect(page.getByRole("menuitem", { name: "添加到对话" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "复制路径" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "复制相对路径" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: "在 Finder 中显示" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /行号/ })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /自动换行/ })).toBeVisible();
  await expect(page.locator(".wbMenuSwitch").first()).toHaveCSS("width", "28px");
  await expect(page.locator(".wbMenuSwitch").first()).toHaveCSS("height", "16px");
  await page.screenshot({ path: resolve(evidence, "浅色-文件操作菜单.png") });

  // Toggle Line Numbers off then back on, toggle Word Wrap on
  await page.getByRole("menuitem", { name: /行号/ }).click();
  await expect(page.locator("[data-workbench-file-path='src/chart.ts']")).toHaveAttribute(
    "data-line-numbers",
    "false",
  );
  await page.getByRole("menuitem", { name: /行号/ }).click();
  await expect(page.locator("[data-workbench-file-path='src/chart.ts']")).toHaveAttribute(
    "data-line-numbers",
    "true",
  );
  await page.getByRole("menuitem", { name: /自动换行/ }).click();
  await expect(page.locator("[data-workbench-file-path='src/chart.ts']")).toHaveAttribute(
    "data-word-wrap",
    "true",
  );
  await page.getByRole("menuitem", { name: "转到行…" }).click();
  await page.getByLabel("指定行号").fill("25");
  await button(page, "定位").click();
  await expect(page.locator("[data-source-line='25']")).toHaveClass(/isLocated/);

  // Clicking an .html file in the file tree opens SOURCE only (never auto-executes!)
  await page.locator("[data-tree-path='preview/tide-card.html']").click();
  await expect(page.locator("[data-file-source='true']")).toBeVisible();
  await expect(page.locator("[data-sandbox-iframe='true']")).toHaveCount(0);
  await button(page, "后退").click();
  await expect(page.locator("[data-workbench-file-path='src/chart.ts']")).toBeVisible();

  // Select lines 15-17 and quote -> appends path + line range + code while preserving existing draft!
  await page.getByRole("button", { name: "选择第 15 行" }).click();
  await page.getByRole("button", { name: "选择第 17 行" }).click({ modifiers: ["Shift"] });
  await button(page, "引用追问").click();
  await expect(input).toBeFocused();
  const draftVal = await input.inputValue();
  expect(draftVal).toContain("原有草稿不能丢失");
  expect(draftVal).toContain("src/chart.ts:15-17");
  expect(draftVal).toContain("padStart");
  await expect(page.locator(".composerRegion")).toContainText("src/chart.ts:15-17");

  await page.screenshot({ path: resolve(evidence, "浅色-文件阅读与目录.png") });
});

test("变更审阅：479/480/619/620/719/720 与 560 正文边界、范围切换、同侧旧行引用、暂存/丢弃确认与进度恢复", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1600, height: 900 });
  const input = page.getByLabel("消息", { exact: true });
  await input.fill("审阅草稿保留");

  // Open diff review from Grok Build empty card ("更改")
  await button(page, "工作台").click();
  await page.locator("[data-workbench-empty='true']").getByRole("button", { name: /更改/ }).click();
  await expect(page.locator("[data-workbench-diff='true']")).toBeVisible();
  await expect(page.locator("[data-diff-file-header='true']").first()).toHaveCSS("height", "36px");

  // 479 vs 480 baseline disclosure
  await setWorkbenchWidth(page, 479);
  await expect(page.locator("[data-diff-baseline='true']")).toHaveCount(0);
  await setWorkbenchWidth(page, 480);
  await expect(page.locator("[data-diff-baseline='true']")).toBeVisible();

  // 619 vs 620 filter/refresh breakpoint attribute & right sidebar search/filter/tree
  await setWorkbenchWidth(page, 619);
  await expect(page.locator("[data-workbench-diff='true']")).toHaveAttribute(
    "data-diff-show-filter",
    "false",
  );
  await setWorkbenchWidth(page, 620);
  await expect(page.locator("[data-workbench-diff='true']")).toHaveAttribute(
    "data-diff-show-filter",
    "true",
  );
  await expect(page.locator("[data-diff-filter-btn='true']")).toBeVisible();
  await expect(page.locator(".wbGitBadge")).toHaveCount(4);

  // 719 vs 720 & body >= 560 auto-split rules!
  await setWorkbenchWidth(page, 719);
  await expect(page.locator("[data-workbench-diff='true']")).toHaveAttribute(
    "data-diff-split",
    "false",
  );
  await setWorkbenchWidth(page, 720);
  // With default 160px diff tree: 720 - 160 = 560px -> auto split TRUE!
  await expect(page.locator("[data-workbench-diff='true']")).toHaveAttribute(
    "data-diff-body-width",
    "560",
  );
  await expect(page.locator("[data-workbench-diff='true']")).toHaveAttribute(
    "data-diff-split",
    "true",
  );

  // Widening diff tree by 1px to 161px makes body 559px -> auto split FALSE!
  const diffTreeSash = page.getByLabel("变更列表宽度", { exact: true });
  await diffTreeSash.evaluate((el: HTMLInputElement) => {
    const nativeSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
    nativeSetter?.call(el, "161");
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await expect(page.locator("[data-workbench-diff='true']")).toHaveAttribute(
    "data-diff-body-width",
    "559",
  );
  await expect(page.locator("[data-workbench-diff='true']")).toHaveAttribute(
    "data-diff-split",
    "false",
  );

  // Reset to 760px for crisp dual-column screenshot & verify NO raw @@ hunk headers
  await setWorkbenchWidth(page, 760);
  await expect(page.locator("[data-workbench-diff='true']")).toHaveAttribute(
    "data-diff-split",
    "true",
  );
  await expect(page.locator(".wbDiffHunkHeader")).toHaveCount(0);
  await expect(page.locator("[data-diff-stream='true']")).not.toContainText("@@ -14,9");
  await page.screenshot({ path: resolve(evidence, "浅色-变更审阅双栏.png") });

  // Verify selectable base branch dropdown (main -> develop -> main)
  await page.locator("[data-diff-baseline='true']").click();
  await page.getByRole("menuitem", { name: "develop" }).click();
  await expect(page.locator("[data-diff-baseline='true']")).toContainText("develop");
  await page.locator("[data-diff-baseline='true']").click();
  await page.getByRole("menuitem", { name: /main/ }).first().click();
  await expect(page.locator("[data-diff-baseline='true']")).toContainText("main");

  // Verify Grok Build diff scope dropdown (智能体的上一轮 / 未提交 / 已暂存 / 未暂存 / 所有更改 / 提交 >)
  await page.locator("[data-diff-scope-trigger='true']").click();
  await expect(page.getByRole("menuitem", { name: "智能体的上一轮" })).toBeVisible();
  await expect(page.getByRole("menuitem", { name: /所有更改/ })).toBeVisible();
  await page.locator("[data-diff-commits-trigger='true']").click();
  await expect(page.getByRole("menuitem", { name: /所有提交/ })).toBeVisible();
  await page.waitForTimeout(180);
  await page.screenshot({ path: resolve(evidence, "浅色-更改对比来源菜单.png") });
  await esc(page);
  await esc(page);

  // Clicking file path in diff header jumps directly to open that file in file viewer!
  await page.locator("[data-diff-open-file='src/chart.ts']").click();
  await expect(page.locator("[data-workbench-file-path='src/chart.ts']")).toBeVisible();
  // Return to diff tab for remaining diff assertions
  await page.locator("[role='tab'][data-wb-tab-kind='diff']").click();
  await expect(page.locator("[data-workbench-diff='true']")).toBeVisible();

  // Select old-side line 15 in src/chart.ts -> quote includes (old) & preserves draft
  await page
    .locator("[data-diff-file='src/chart.ts']")
    .getByRole("button", { name: "选择旧侧第 15 行" })
    .click();
  await page
    .locator("[data-diff-quote-bar='true']")
    .getByRole("button", { name: "引用追问" })
    .click();
  const afterQuote = await input.inputValue();
  expect(afterQuote).toContain("审阅草稿保留");
  expect(afterQuote).toContain("src/chart.ts:15 (old)");

  // Stage & unstage src/chart.ts via Grok Build 16x16 staging checkbox
  await page.getByRole("checkbox", { name: "暂存 src/chart.ts", exact: true }).click();
  await expect(page.locator("[data-diff-file='src/chart.ts']")).toHaveAttribute(
    "data-staged",
    "true",
  );
  await page.getByRole("checkbox", { name: "取消暂存 src/chart.ts", exact: true }).click();
  await expect(page.locator("[data-diff-file='src/chart.ts']")).toHaveAttribute(
    "data-staged",
    "false",
  );

  // Discard confirmation: cancel keeps file, confirm removes file
  await page.getByRole("button", { name: "丢弃更改 src/stations.ts" }).click();
  await expect(page.getByRole("alertdialog")).toBeVisible();
  await button(page, "取消").click();
  await expect(page.locator("[data-diff-file='src/stations.ts']")).toBeVisible();

  await page.getByRole("button", { name: "丢弃更改 src/stations.ts" }).click();
  await button(page, "确认丢弃").click();
  await expect(page.locator("[data-diff-file='src/stations.ts']")).toHaveCount(0);

  // Mark src/chart.ts reviewed via file header context menu & verify progress persists across session switch
  await page
    .locator("[data-diff-file='src/chart.ts'] [data-diff-file-header='true']")
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "标记为已审阅" }).click();
  await expect(page.locator("[data-diff-file='src/chart.ts']")).toHaveAttribute(
    "data-reviewed",
    "true",
  );
  await page.locator(".session").nth(1).click();
  await page.locator(".session").first().click();
  await expect(page.locator("[data-diff-file='src/chart.ts']")).toHaveAttribute(
    "data-reviewed",
    "true",
  );

  // Commits scope ("提交 -> 所有提交") is strictly read-only
  await page.locator("[data-diff-scope-trigger='true']").click();
  await page.locator("[data-diff-commits-trigger='true']").click();
  await page.getByRole("menuitem", { name: /所有提交/ }).click();
  await expect(page.getByText(/只读提交比较/)).toBeVisible();
  await expect(page.locator("[data-diff-file='src/theme.css']")).toBeVisible();
  await expect(page.getByRole("checkbox", { name: /^暂存 / })).toHaveCount(0);
});

test("右侧双终端独立输入输出、重命名、断开重连、报错定位、无底部抽屉与恢复", async ({ page }) => {
  await button(page, "工作台").click();
  await page.locator("[data-workbench-empty='true']").getByRole("button", { name: /终端/ }).click();

  // Verify NO bottom terminal drawer or move-to-bottom menu anywhere
  await expect(page.getByText("移到底部")).toHaveCount(0);
  await expect(page.getByText("底部终端")).toHaveCount(0);

  // Terminal 1: run pnpm test & rename to "构建日志"
  const term1Input = page.getByLabel("终端输入 · 终端 1");
  await term1Input.fill("pnpm test");
  await term1Input.press("Enter");
  await expect(page.locator("[data-terminal-output='true']")).toContainText("src/chart.ts:18");

  await button(page, "重命名终端").click();
  const renameBox = page.getByLabel("终端名称");
  await renameBox.fill("构建日志");
  await renameBox.press("Enter");
  await expect(page.locator("[role='tab']", { hasText: "构建日志" })).toBeVisible();

  // Create Terminal 2 via + menu
  await page.locator("[data-wb-add-trigger='true']").click();
  await page.getByRole("menuitem", { name: /终端/ }).click();
  const term2Input = page.getByLabel("终端输入 · 终端 2");
  await term2Input.fill("pwd");
  await term2Input.press("Enter");
  await expect(page.locator("[data-terminal-output='true']")).toContainText("/Users/lin/tide");
  await expect(page.locator("[data-terminal-output='true']")).not.toContainText("pnpm test");

  // Disconnect Terminal 2 and reconnect -> output preserved!
  await button(page, "模拟断开").click();
  await expect(page.locator("[data-terminal-status='disconnected']")).toBeVisible();
  await expect(page.getByRole("alert")).toContainText("终端连接已断开");
  await page.getByRole("alert").getByRole("button", { name: "重新连接" }).click();
  await expect(page.locator("[data-terminal-status='connected']")).toBeVisible();
  await expect(page.locator("[data-terminal-output='true']")).toContainText("原有输出缓冲已保留");

  await page.screenshot({ path: resolve(evidence, "浅色-右侧多终端.png") });

  // Switch back to Terminal 1 ("构建日志") -> independent output intact -> click error file link!
  await page.locator("[role='tab']", { hasText: "构建日志" }).click();
  await expect(page.locator("[data-terminal-output='true']")).toContainText("pnpm test");
  await page.getByRole("button", { name: /定位 src\/chart\.ts:18/ }).click();
  await expect(page.locator("[data-workbench-file-path='src/chart.ts']")).toBeVisible();
});

test("HTML 隔离预览：默认源码、编码右侧页签与助理浮层交互/停止/源码与五项真实沙箱拦截验证", async ({
  page,
}) => {
  // 0. Default HTML code block shows source ONLY — zero sandbox iframes mounted!
  await expect(page.locator("[data-sandbox-iframe='true']")).toHaveCount(0);

  // 1. Coding session -> click "预览 HTML" -> opens workbench tab with real sandbox="allow-scripts"
  await page
    .locator(".codeBlock[data-lang='html']")
    .first()
    .getByRole("button", { name: "预览 HTML" })
    .click();
  const wbHtml = page.locator("[data-html-workbench-tab='true']");
  await expect(wbHtml).toBeVisible();
  const wbIframe = wbHtml.locator("iframe[data-sandbox-iframe='true']");
  await expect(wbIframe).toHaveAttribute("sandbox", "allow-scripts");

  // Verify interactive JS works AND heartbeat ticks inside sandboxed iframe
  const wbFrame = page.frameLocator(
    "[data-html-workbench-tab='true'] iframe[data-sandbox-iframe='true']",
  );
  await expect(wbFrame.locator("#peak")).toContainText("16:30");
  await wbFrame.locator("#switch-port").click();
  await expect(wbFrame.locator("#peak")).toContainText("16:48");
  await expect
    .poll(async () => Number((await wbFrame.locator("#tick").textContent()) ?? "0"), {
      timeout: 3000,
    })
    .toBeGreaterThan(0);

  // Run all 5 real isolation probes inside the sandboxed iframe -> ALL MUST BE BLOCKED!
  await wbFrame.locator("#run-probes").click();
  for (const probe of ["宿主 DOM", "本地存储", "宿主接口", "外部网络", "本地文件"]) {
    await expect(wbFrame.locator(`[data-probe="${probe}"]`)).toHaveAttribute(
      "data-blocked",
      "true",
    );
  }
  await expect(wbFrame.locator('[data-probe="外部网络"]')).toContainText("CSP connect-src");
  await page.screenshot({ path: resolve(evidence, "浅色-编码HTML隔离预览.png") });

  // Stop -> iframe completely unmounted so script/timers can NEVER update again!
  await wbHtml.getByRole("button", { name: "停止", exact: true }).click();
  await expect(wbHtml.locator("iframe[data-sandbox-iframe='true']")).toHaveCount(0);
  await expect(wbHtml.locator("[data-html-stopped-stage='true']")).toBeVisible();

  // Toggle source & refresh
  await wbHtml.getByRole("button", { name: "查看源码", exact: true }).click();
  await expect(wbHtml.locator(".wbHtmlSource")).toContainText("东澳湾潮位卡片");
  await wbHtml.getByRole("button", { name: "刷新", exact: true }).click();
  await expect(wbHtml.locator("iframe[data-sandbox-iframe='true']")).toHaveCount(1);

  // 2. Assistant session -> click "预览 HTML" -> independent floating overlay (NOT workbench!)
  await page.locator(".mind").click();
  await expect(page.getByRole("complementary")).toHaveCount(0);
  await page
    .locator(".codeBlock[data-lang='html']")
    .first()
    .getByRole("button", { name: "预览 HTML" })
    .click();
  const overlay = page.locator("[data-html-overlay='assistant']");
  await expect(overlay).toBeVisible();
  await expect(page.getByRole("complementary")).toHaveCount(0);

  const asstFrame = page.frameLocator(
    "[data-html-overlay='assistant'] iframe[data-sandbox-iframe='true']",
  );
  await asstFrame.locator("#switch-port").click();
  await expect(asstFrame.locator("#peak")).toContainText("16:48");
  await asstFrame.locator("#run-probes").click();
  for (const probe of ["宿主 DOM", "本地存储", "宿主接口", "外部网络", "本地文件"]) {
    await expect(asstFrame.locator(`[data-probe="${probe}"]`)).toHaveAttribute(
      "data-blocked",
      "true",
    );
  }
  await page.screenshot({ path: resolve(evidence, "浅色-助理HTML隔离浮层.png") });
  await overlay.getByRole("button", { name: "停止", exact: true }).click();
  await expect(overlay.locator("iframe[data-sandbox-iframe='true']")).toHaveCount(0);
  await esc(page);

  // 3. Dark theme visual calibration screenshots across diff & terminal
  await openDemoControls(page);
  await choose(page, "主题", "深色");
  await esc(page);
  await page.locator(".session").first().click();
  await setWorkbenchWidth(page, 760);
  await page.keyboard.press("Control+Shift+g");
  await page.screenshot({ path: resolve(evidence, "深色-变更审阅双栏.png") });
  await page.keyboard.press("Control+Shift+e");
  await page.locator("[data-tree-path='src/chart.ts']").click();
  await page.screenshot({ path: resolve(evidence, "深色-文件阅读与目录.png") });
});
