import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import manifest from "../../../packages/design-tokens/icons-manifest.json" with { type: "json" };
import { buildDesignSystemPreview } from "../dev/build-preview.ts";
import { type DevServerHandle, startDevServer } from "../dev/vite-server.ts";

const iconCount = manifest.icons.length;
const EVIDENCE_DIR = resolve(import.meta.dirname, "../dist/preview/evidence-131");

let server: DevServerHandle;

test.beforeAll(async () => {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  server = await startDevServer({ port: 0, strictPort: false });
});

test.afterAll(async () => {
  await server.close();
});

test.describe("Koto Design System 独立展示页验收", () => {
  test.use({ reducedMotion: "no-preference", viewport: { width: 1280, height: 800 } });

  test("切换深浅主题、字号行高与代码字号联动，并渲染全部 Kubai Line 图标", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto(`${server.url}/design-system`);
    await expect(page).toHaveTitle("Koto Design System");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

    // Capture Light 1280x800 Foundations evidence screenshot
    await page.screenshot({ path: resolve(EVIDENCE_DIR, "light-1280x800-foundations.png") });

    // Verify Light theme computed colors (canvas #FCFCFC, monochrome high-contrast primary button #1C1C1C)
    const lightColors = await page.evaluate(() => {
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      const primary = document.querySelector('[data-testid="btn-primary"]');
      const primaryCs = primary ? getComputedStyle(primary) : null;
      return {
        bodyBg,
        primaryBg: primaryCs?.backgroundColor,
        primaryColor: primaryCs?.color,
        primaryHeight: primary ? primary.getBoundingClientRect().height : 0,
      };
    });
    expect(lightColors.bodyBg).toBe("rgb(252, 252, 252)");
    expect(lightColors.primaryBg).toBe("rgb(28, 28, 28)");

    // Switch to Dark theme via SegmentedControl
    const themeGroup = page.getByRole("radiogroup", { name: "外观主题" });
    await themeGroup.getByRole("radio", { name: "深色" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    await expect
      .poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor))
      .toBe("rgb(18, 18, 18)");
    await expect
      .poll(() =>
        page.getByTestId("btn-primary").evaluate((el) => getComputedStyle(el).backgroundColor),
      )
      .toBe("rgb(245, 245, 245)");

    // Scale UI font size 13px -> 16px and verify control height scales without clipping
    await page.getByRole("combobox", { name: "界面字号" }).click();
    await page.getByRole("option", { name: "16 px" }).click();
    await expect(page.getByTestId("measured-ui-type")).toHaveText("16px / 22px");
    const scaledHeight = await page
      .getByTestId("btn-primary")
      .evaluate((el) => el.getBoundingClientRect().height);
    expect(scaledHeight).toBeGreaterThan(lightColors.primaryHeight);

    // Scale message font size 15px -> 18px and verify H1–H3 & coupled line heights
    await expect(page.getByTestId("measured-assistant-type")).toHaveText("15px / 22px");
    await expect(page.getByTestId("measured-coding-type")).toHaveText("15px / 24px");
    await expect(page.getByTestId("measured-h1-type")).toHaveText("22px / 28px");
    await expect(page.getByTestId("measured-code-type")).toHaveText("12px / 20px");

    await page.getByRole("combobox", { name: "消息字号" }).click();
    await page.getByRole("option", { name: "18 px" }).click();
    await expect(page.getByTestId("measured-assistant-type")).toHaveText("18px / 26px");
    await expect(page.getByTestId("measured-coding-type")).toHaveText("18px / 29px");
    await expect(page.getByTestId("measured-h1-type")).toHaveText("26px / 34px");
    await expect(page.getByTestId("measured-h2-type")).toHaveText("23px / 31px");
    await expect(page.getByTestId("measured-h3-type")).toHaveText("20px / 29px");

    // Adjustable code font size (12px -> 16px)
    await page.getByRole("combobox", { name: "代码字号" }).click();
    await page.getByRole("option", { name: "16 px" }).click();
    await expect(page.getByTestId("measured-code-type")).toHaveText("16px / 27px");

    // Adjustable unified line height (default 28px -> 32px) overrides both assistant & coding
    await page.getByRole("switch", { name: "统一消息行高" }).click();
    await expect(page.getByTestId("measured-assistant-type")).toHaveText("18px / 28px");
    await expect(page.getByTestId("measured-coding-type")).toHaveText("18px / 28px");

    await page.getByRole("combobox", { name: "统一行高值" }).click();
    await page.getByRole("option", { name: "32 px" }).click();
    await expect(page.getByTestId("measured-assistant-type")).toHaveText("18px / 32px");
    await expect(page.getByTestId("measured-coding-type")).toHaveText("18px / 32px");

    // Verify all Kubai Line icons render with unique mask IDs & search filters cleanly
    await expect(page.getByTestId("icon-count-readout")).toHaveText(
      `显示 ${iconCount} / ${iconCount}`,
    );
    const maskIds = await page
      .locator("svg mask")
      .evaluateAll((nodes) => nodes.map((node) => node.id));
    expect(new Set(maskIds).size).toBe(maskIds.length);

    await page.getByRole("searchbox", { name: "筛选图标" }).fill("copy");
    await expect(page.getByTestId("icon-count-readout")).toHaveText(`显示 1 / ${iconCount}`);

    expect(errors).toEqual([]);
  });

  test("逐一操作全部基础控件与错误态，完成填写、选择、确认、取消与撤销闭环", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto(`${server.url}/design-system`);

    // Capture Dark 1280x800 Controls + error states evidence screenshot
    await page
      .getByRole("radiogroup", { name: "外观主题" })
      .getByRole("radio", { name: "深色" })
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.locator("#controls").scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(EVIDENCE_DIR, "dark-1280x800-controls.png") });

    // Switch back to Light for interactive checks
    await page
      .getByRole("radiogroup", { name: "外观主题" })
      .getByRole("radio", { name: "浅色" })
      .click();

    // Buttons & circular send/stop toggle (danger button uses approved copy "移除项目")
    await expect(page.getByTestId("btn-danger")).toHaveText("移除项目");
    await page.getByTestId("btn-primary").click();
    await expect(page.getByTestId("button-feedback")).toContainText("主要按钮");
    const sendStop = page.getByTestId("btn-send-stop");
    await expect(sendStop).toHaveAttribute("aria-label", "发送消息");
    await sendStop.click();
    await expect(sendStop).toHaveAttribute("aria-label", "停止生成");

    // SearchInput clear
    const demoSearch = page.getByRole("searchbox", { name: "示例搜索" });
    await expect(demoSearch).toHaveValue("设置");
    await demoSearch.press("Escape");
    await expect(demoSearch).toHaveValue("");

    // Error states with inline FieldError across Input, TextArea, Select, Checkbox, RadioGroup
    await expect(page.locator("#demo-input-error")).toHaveAttribute("aria-invalid", "true");
    await expect(page.locator("#demo-input-error-msg")).toBeVisible();
    await expect(page.locator("#demo-textarea")).toHaveAttribute("aria-invalid", "true");
    await expect(page.locator("#demo-textarea-error-msg")).toBeVisible();
    await expect(page.getByRole("combobox", { name: "错误态下拉选择" })).toHaveAttribute(
      "aria-invalid",
      "true",
    );
    await expect(page.locator("#demo-select-error-msg")).toBeVisible();

    // Error-state Checkbox is genuinely interactive and clears its inline error when checked
    const errorCheckbox = page.getByRole("checkbox", { name: "必选确认项（错误态）" });
    await expect(errorCheckbox).toHaveAttribute("aria-invalid", "true");
    await expect(page.locator("#demo-checkbox-error-msg")).toBeVisible();
    await errorCheckbox.click();
    await expect(errorCheckbox).toBeChecked();
    await expect(page.locator("#demo-checkbox-error-msg")).toBeHidden();

    // Error-state RadioGroup shows inline error and clears it once a choice is selected
    await expect(page.locator("#demo-radio-error-msg")).toBeVisible();
    await page
      .getByRole("radiogroup", { name: "必选权限级别" })
      .getByRole("radio", { name: "需审批" })
      .click();
    await expect(page.locator("#demo-radio-error-msg")).toBeHidden();

    // Global error toggle clears remaining forced invalid states
    await page.getByRole("switch", { name: "展示输入错误态" }).click();
    await expect(page.locator("#demo-input-error")).not.toHaveAttribute("aria-invalid", "true");
    await expect(page.locator("#demo-textarea-error-msg")).toBeHidden();
    await expect(page.locator("#demo-select-error-msg")).toBeHidden();

    // Indeterminate Checkbox -> checked
    const parentCheck = page.getByRole("checkbox", { name: "同步全部界面偏好（父级半选联动）" });
    await expect(parentCheck).toHaveAttribute("aria-checked", "mixed");
    await parentCheck.click();
    await expect(parentCheck).toBeChecked();

    // RadioGroup, Switch, Slider, SegmentedControl (with sliding indicator)
    const radioManual = page.getByRole("radio", { name: "仅手动连接" });
    await radioManual.click();
    await expect(radioManual).toBeChecked();

    const previewSwitch = page.getByRole("switch", { name: "开启实时预览" });
    await expect(previewSwitch).toBeChecked();
    await previewSwitch.click();
    await expect(previewSwitch).not.toBeChecked();

    const slider = page.getByRole("slider", { name: "阅读区最大宽度比例" });
    await slider.focus();
    await slider.press("ArrowRight");
    await expect(slider).toHaveValue("74");

    const segGroup = page.getByRole("radiogroup", { name: "文件视图切换" });
    // SegmentedControl must hug content width rather than stretching full width
    const segWidths = await segGroup.evaluate((el) => {
      const parentWidth = el.parentElement?.getBoundingClientRect().width ?? 0;
      return { selfWidth: el.getBoundingClientRect().width, parentWidth };
    });
    expect(segWidths.selfWidth).toBeGreaterThan(120);
    expect(segWidths.selfWidth).toBeLessThan(segWidths.parentWidth * 0.85);

    const indicator = segGroup.locator('[data-koto-segment-indicator="true"]');
    const beforeTransform = await indicator.evaluate((el) => getComputedStyle(el).transform);
    await segGroup.getByRole("radio", { name: "源码" }).click();
    await expect(segGroup.getByRole("radio", { name: "源码" })).toBeChecked();
    await expect
      .poll(() => indicator.evaluate((el) => getComputedStyle(el).transform))
      .not.toBe(beforeTransform);

    // Input & Select focus must only brighten neutral border (no blue ring or glow halo)
    const normalInput = page.locator("#demo-input-normal");
    const restingBorder = await normalInput.evaluate((el) => getComputedStyle(el).borderTopColor);
    await normalInput.focus();
    await expect
      .poll(() => normalInput.evaluate((el) => getComputedStyle(el).borderTopColor))
      .not.toBe(restingBorder);
    const focusedInputStyle = await normalInput.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { shadow: cs.boxShadow, outline: cs.outlineStyle };
    });
    expect(focusedInputStyle.shadow).toBe("none");
    expect(focusedInputStyle.outline).toBe("none");

    const modelSelect = page.getByRole("combobox", { name: "选择模型" });
    const restingSelectBorder = await modelSelect.evaluate(
      (el) => getComputedStyle(el).borderTopColor,
    );
    await modelSelect.focus();
    await expect
      .poll(() => modelSelect.evaluate((el) => getComputedStyle(el).borderTopColor))
      .not.toBe(restingSelectBorder);
    const focusedSelectStyle = await modelSelect.evaluate((el) => {
      const cs = getComputedStyle(el);
      return { shadow: cs.boxShadow, outline: cs.outlineStyle };
    });
    expect(focusedSelectStyle.shadow).toBe("none");
    expect(focusedSelectStyle.outline).toBe("none");

    // Complete Form Flow: validation error -> fill -> select -> confirm -> undo -> cancel
    const aliasInput = page.locator("#flow-alias");
    await aliasInput.fill("");
    await page.getByRole("button", { name: "保存配置" }).click();
    await expect(page.getByText("请填写会话名称后再保存")).toBeVisible();

    await aliasInput.fill("桌面验收配置");
    await page.getByRole("button", { name: "保存配置" }).click();
    await expect(page.getByTestId("saved-form-summary")).toHaveText("已保存：桌面验收配置");

    // Undo restores previous saved configuration
    await page.getByRole("button", { name: "撤销", exact: true }).click();
    await expect(page.getByTestId("saved-form-summary")).toHaveText("已保存：设计系统验收");
    await expect(aliasInput).toHaveValue("设计系统验收");

    // Cancel discards unsaved edits
    await aliasInput.fill("临时草稿");
    await page.getByRole("button", { name: "取消修改" }).click();
    await expect(aliasInput).toHaveValue("设计系统验收");

    expect(errors).toEqual([]);
  });

  test("键盘操作多级子菜单与逐层 Esc 栈，验证边缘避让、悬停跨菜单保留与模态阻断", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto(`${server.url}/design-system`);

    // 1. DropdownMenu multi-level submenu via keyboard + genuine 2-step Escape back to trigger
    const menuTrigger = page.getByTestId("submenu-dropdown-trigger");
    await menuTrigger.scrollIntoViewIfNeeded();
    await menuTrigger.focus();
    await page.keyboard.press("ArrowDown");
    await expect(page.getByRole("menuitem", { name: "重命名会话" })).toBeFocused();
    await page.keyboard.press("ArrowDown");
    const exportSubTrigger = page.getByRole("menuitem", { name: "导出内容" });
    await expect(exportSubTrigger).toBeFocused();
    await page.keyboard.press("ArrowRight");
    const exportMdItem = page.getByRole("menuitem", { name: "导出 Markdown" });
    await expect(exportMdItem).toBeFocused();
    await expect
      .poll(() =>
        page.evaluate(() =>
          [...document.querySelectorAll('[role="menu"]')].every(
            (el) => Number(getComputedStyle(el).opacity) >= 0.99,
          ),
        ),
      )
      .toBe(true);

    // Capture Light 1280x800 Overlays + open submenu evidence screenshot
    await page.screenshot({ path: resolve(EVIDENCE_DIR, "light-1280x800-overlays-submenu.png") });

    // Esc 1: closes ONLY the submenu; root menu stays open and focus returns to SubTrigger
    await page.keyboard.press("Escape");
    await expect(exportMdItem).toBeHidden();
    await expect(exportSubTrigger).toBeVisible();
    await expect(exportSubTrigger).toBeFocused();

    // Esc 2: closes the root menu and focus returns to root trigger
    await page.keyboard.press("Escape");
    await expect(exportSubTrigger).toBeHidden();
    await expect(menuTrigger).toBeFocused();

    // 2. CascadeMenu: does NOT auto-open submenu on trigger click; ArrowRight opens submenu; 2-step Esc
    const cascadeTrigger = page.getByRole("button", { name: "模型与思考深度级联菜单" });
    await cascadeTrigger.click();
    await expect(page.getByRole("menu", { name: "模型与思考深度级联菜单" })).toBeVisible();
    await expect(page.getByRole("menu", { name: "选择模型" })).toHaveCount(0);
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("menu", { name: "选择模型" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu", { name: "选择模型" })).toBeHidden();
    await expect(page.getByRole("menu", { name: "模型与思考深度级联菜单" })).toBeVisible();
    await expect(page.getByRole("menuitem", { name: /选择模型/ })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu", { name: "模型与思考深度级联菜单" })).toBeHidden();
    await expect(cascadeTrigger).toBeFocused();

    // 3. Hover-bridge trigger retention (data-menu-open) while moving mouse across gap into open menu
    const hoverCard = page.getByTestId("hover-bridge-card");
    const hoverStrip = page.getByTestId("hover-action-strip");
    await hoverCard.hover();
    await page.getByTestId("hover-bridge-trigger").click();
    const copyOriginItem = page.getByRole("menuitem", { name: "复制原文" });
    await expect(copyOriginItem).toBeVisible();
    await copyOriginItem.hover();
    await expect(hoverStrip).toHaveAttribute("data-menu-open", "true");
    await expect
      .poll(() => hoverStrip.evaluate((el) => Number(getComputedStyle(el).opacity)))
      .toBe(1);
    await page.keyboard.press("Escape");

    // 4. Right-click ContextMenu with nested submenu + 2-step Escape
    await page.getByTestId("context-menu-zone").click({ button: "right" });
    const copySubTrigger = page.getByRole("menuitem", { name: "复制到剪贴板" });
    await expect(copySubTrigger).toBeVisible();
    await copySubTrigger.hover();
    const copyRelItem = page.getByRole("menuitem", { name: "复制相对路径" });
    await expect(copyRelItem).toBeVisible();
    // Esc 1 closes ONLY context submenu, leaving parent menu open & SubTrigger focused
    await page.keyboard.press("Escape");
    await expect(copyRelItem).toBeHidden();
    await expect(copySubTrigger).toBeVisible();
    await expect(copySubTrigger).toBeFocused();
    // Esc 2 closes parent context menu
    await page.keyboard.press("Escape");
    await expect(copySubTrigger).toBeHidden();

    // 5. Edge collision avoidance: right-edge menu & submenu stay strictly inside viewport
    const edgeTrigger = page.getByTestId("edge-menu-trigger");
    await edgeTrigger.click();
    const edgeSub = page.getByRole("menuitem", { name: "向右展开自动折返" });
    await edgeSub.hover();
    const edgeSubItem = page.getByRole("menuitem", { name: "子菜单保持在视口内" });
    await expect(edgeSubItem).toBeVisible();
    const edgeBounds = await page.evaluate(() => {
      const menus = [...document.querySelectorAll('[role="menu"]')];
      return menus.map((m) => {
        const r = m.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      });
    });
    const viewport = page.viewportSize() ?? { width: 1280, height: 800 };
    for (const box of edgeBounds) {
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(viewport.width + 1);
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.bottom).toBeLessThanOrEqual(viewport.height + 1);
    }
    // 2-step Escape closes edge submenu then edge root menu
    await page.keyboard.press("Escape");
    await expect(edgeSubItem).toBeHidden();
    await page.keyboard.press("Escape");
    await expect(edgeSub).toBeHidden();

    // 6. Non-modal Popover outside-click close & pass-through to background button
    await page.getByTestId("popover-info-trigger").click();
    await expect(page.getByText("当前会话信息")).toBeVisible();
    await page.getByTestId("bg-target-btn").click();
    await expect(page.getByText("当前会话信息")).toBeHidden();
    await expect(page.getByTestId("bg-click-counter")).toHaveText("背景按钮点击次数：1");

    // 7. Modal AlertDialog blocks background click & outside dismissal
    await page.getByTestId("alert-dialog-trigger").click();
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await page.mouse.click(16, 16);
    await expect(page.getByRole("alertdialog")).toBeVisible();
    await expect(page.getByTestId("bg-click-counter")).toHaveText("背景按钮点击次数：1");
    await page.getByRole("button", { name: "取消" }).click();
    await expect(page.getByRole("alertdialog")).toBeHidden();
    await expect(page.getByTestId("alert-dialog-trigger")).toBeFocused();

    // 8. Multi-layer Esc stack: Dialog -> Popover -> DropdownMenu
    const stackTrigger = page.getByTestId("nested-stack-trigger");
    await stackTrigger.click();
    const stackPopoverTrigger = page.getByTestId("stack-popover-trigger");
    await expect(stackPopoverTrigger).toBeVisible();
    await stackPopoverTrigger.click();
    const stackMenuTrigger = page.getByTestId("stack-menu-trigger");
    await expect(stackMenuTrigger).toBeVisible();
    await stackMenuTrigger.click();
    await expect(page.getByRole("menuitem", { name: "应用默认模板" })).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(page.getByRole("menuitem", { name: "应用默认模板" })).toBeHidden();
    await expect(stackMenuTrigger).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(stackMenuTrigger).toBeHidden();
    await expect(stackPopoverTrigger).toBeFocused();

    await page.keyboard.press("Escape");
    await expect(stackPopoverTrigger).toBeHidden();
    await expect(stackTrigger).toBeFocused();

    expect(errors).toEqual([]);
  });

  test("复测同组连续提示延迟与动画分离、复制对勾与撤销、系统/常显滚动条与减少动态效果", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    await page.goto(`${server.url}/design-system`);

    // Confirm normal motion variables (no-preference)
    const normalMotion = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      return {
        fast: cs.getPropertyValue("--koto-motion-fast").trim(),
        normal: cs.getPropertyValue("--koto-motion-normal").trim(),
        pressScale: cs.getPropertyValue("--koto-press-scale").trim(),
        layerScale: cs.getPropertyValue("--koto-layer-scale").trim(),
      };
    });
    expect(normalMotion).toEqual({
      fast: "100ms",
      normal: "150ms",
      pressScale: "0.98",
      layerScale: "0.98",
    });

    // TooltipGroup: 400ms initial open -> 0ms sibling transfer -> 100ms close delay + 100ms fade-out
    const tip1 = page.getByTestId("tip-group-1");
    const tip2 = page.getByTestId("tip-group-2");
    await tip1.hover();
    await expect(page.getByRole("tooltip")).toHaveCount(0);
    const firstTip = page.getByRole("tooltip");
    await expect(firstTip).toBeVisible({ timeout: 1500 });
    await expect(firstTip).toHaveAttribute("data-wait-delay-ms", "400");
    await expect(firstTip).toHaveAttribute("data-fade-duration-ms", "100");

    // Continuous move to sibling in same group -> 0ms wait delay
    await tip2.hover();
    await expect(page.getByRole("tooltip")).toContainText("搜索会话");
    await expect(page.getByRole("tooltip")).toHaveAttribute("data-wait-delay-ms", "0");

    // Move away -> closes after 100ms close delay + 100ms fade-out and records grouped close event
    await page.mouse.move(10, 10);
    await expect(page.getByRole("tooltip")).toHaveCount(0, { timeout: 1000 });
    await expect(page.getByTestId("timing-log")).toContainText(
      "搜索会话 · 关闭（来源:pointer）｜等待延迟=100ms ｜动画过渡=100ms",
    );

    // Info preview -> 250ms wait delay
    await page.getByTestId("tip-preview-trigger").hover();
    await expect(page.getByRole("tooltip")).toBeVisible({ timeout: 1500 });
    await expect(page.getByRole("tooltip")).toHaveAttribute("data-wait-delay-ms", "250");
    await page.mouse.move(10, 10);
    await expect(page.getByRole("tooltip")).toHaveCount(0, { timeout: 1000 });

    // CopyButton in-place checkmark feedback (2000ms)
    const copyBtn = page.getByRole("button", { name: "复制预览命令" });
    await expect(copyBtn).toHaveAttribute("data-copied", "false");
    await copyBtn.click();
    const copiedBtn = page.getByRole("button", { name: "已复制（2s）" });
    await expect(copiedBtn).toBeVisible();
    await expect(copiedBtn).toHaveAttribute("data-copied", "true");
    await expect(page.getByRole("button", { name: "复制预览命令" })).toHaveAttribute(
      "data-copied",
      "false",
      { timeout: 3500 },
    );

    // Reversible action + Undo toast
    await page.getByTestId("btn-trigger-undo").click();
    await expect(page.getByTestId("archived-count")).toHaveText("已完成计数：1");
    await page.getByRole("button", { name: "撤销", exact: true }).first().click();
    await expect(page.getByTestId("archived-count")).toHaveText("已完成计数：0");

    // Persistent offline banner survives unrelated actions until reconnected
    await expect(page.getByText("连接已断开（持续状态提示）")).toBeVisible();
    await page.getByRole("button", { name: "模拟重连" }).click();
    await expect(page.getByText("连接已恢复正常")).toBeVisible();

    // Scrollbar mode: default "system" detection -> explicit "always" -> explicit "overlay"
    await expect(page.locator("html")).toHaveAttribute("data-scrollbar-preference", "system");
    await page.getByRole("combobox", { name: "滚动条模式" }).click();
    await page.getByRole("option", { name: "始终显示" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-scrollbar-preference", "always");
    await expect(page.locator("html")).toHaveAttribute("data-scrollbar", "always");
    const gutter = await page
      .getByTestId("global-scroll-box")
      .evaluate((el) => getComputedStyle(el).scrollbarGutter);
    expect(gutter).toContain("stable");

    // Capture Dark 1280x800 Motion & Feedback evidence screenshot
    await page
      .getByRole("radiogroup", { name: "外观主题" })
      .getByRole("radio", { name: "深色" })
      .click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await page.locator("#motion-feedback").scrollIntoViewIfNeeded();
    await page.screenshot({ path: resolve(EVIDENCE_DIR, "dark-1280x800-motion-feedback.png") });

    // Reduced motion via system media emulation AND via UI toggle, plus HoverTip 0.01ms fade check
    await page.emulateMedia({ reducedMotion: "reduce" });
    const mediaReduced = await page.evaluate(() => {
      const cs = getComputedStyle(document.documentElement);
      return {
        fast: cs.getPropertyValue("--koto-motion-fast").trim(),
        normal: cs.getPropertyValue("--koto-motion-normal").trim(),
        pressScale: cs.getPropertyValue("--koto-press-scale").trim(),
        layerScale: cs.getPropertyValue("--koto-layer-scale").trim(),
        layerOffset: cs.getPropertyValue("--koto-layer-offset").trim(),
      };
    });
    expect(mediaReduced).toEqual({
      fast: "0.01ms",
      normal: "0.01ms",
      pressScale: "1",
      layerScale: "1",
      layerOffset: "0px",
    });

    await tip1.hover();
    await expect(page.getByRole("tooltip")).toBeVisible({ timeout: 1500 });
    await expect(page.getByRole("tooltip")).toHaveAttribute("data-fade-duration-ms", "0.01");
    await page.mouse.move(10, 10);
    await expect(page.getByRole("tooltip")).toHaveCount(0, { timeout: 1000 });

    await page.emulateMedia({ reducedMotion: "no-preference" });
    await page.getByRole("switch", { name: "减少动态效果" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-reduced-motion", "reduce");
    const toggleReduced = await page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--koto-motion-normal").trim(),
    );
    expect(toggleReduced).toBe("0.01ms");

    expect(errors).toEqual([]);
  });

  test("六档窗口矩阵在默认与放大字号及浅深主题下无横向溢出，440×400 可关闭浮层并恢复焦点", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    const sizes = [
      { width: 1920, height: 1080 },
      { width: 1440, height: 900 },
      { width: 1280, height: 800 },
      { width: 1024, height: 768 },
      { width: 800, height: 600 },
      { width: 440, height: 400 },
    ] as const;

    const fontConfigs = [
      { label: "default-13-15", uiSize: 13, msgSize: 15 },
      { label: "enlarged-16-18", uiSize: 16, msgSize: 18 },
    ] as const;

    for (const fontCfg of fontConfigs) {
      for (const theme of ["light", "dark"] as const) {
        await page.goto(
          `${server.url}/design-system?theme=${theme}&uiSize=${fontCfg.uiSize}&msgSize=${fontCfg.msgSize}`,
        );
        await expect(page.locator("html")).toHaveAttribute("data-theme", theme);

        for (const size of sizes) {
          await page.setViewportSize(size);
          const overflow = await page.evaluate(
            () => document.documentElement.scrollWidth - window.innerWidth,
          );
          expect(
            overflow,
            `${theme} ${fontCfg.label} @ ${size.width}×${size.height} overflow`,
          ).toBeLessThanOrEqual(1);
        }

        if (fontCfg.label === "default-13-15" && theme === "light") {
          await page.screenshot({ path: resolve(EVIDENCE_DIR, "light-440x400-minimal.png") });
        }
      }
    }

    // Minimal boundary 440x400 (Dark, enlarged 16/18): open centered search modal, type, press Escape, return to trigger
    await page.setViewportSize({ width: 440, height: 400 });
    const searchBtn = page.getByTestId("search-dialog-trigger");
    await searchBtn.scrollIntoViewIfNeeded();
    await searchBtn.click();
    const modalSearch = page.getByRole("searchbox", { name: "弹窗搜索输入" });
    await expect(modalSearch).toBeVisible();
    await expect
      .poll(() =>
        page.getByRole("dialog").evaluate((el) => Number(getComputedStyle(el).opacity) >= 0.99),
      )
      .toBe(true);
    await page.screenshot({ path: resolve(EVIDENCE_DIR, "dark-440x400-search-modal.png") });

    await modalSearch.fill("Koto");
    await page.keyboard.press("Escape"); // clears non-empty search first
    await expect(modalSearch).toHaveValue("");
    await page.keyboard.press("Escape"); // closes centered dialog
    await expect(modalSearch).toBeHidden();
    await expect(searchBtn).toBeFocused();

    expect(errors).toEqual([]);
  });

  test("构建后的离线单文件 HTML 可直接通过 file:// 独立打开并交互", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));

    const outFile = resolve(import.meta.dirname, "../dist/preview/koto-design-system.html");
    await buildDesignSystemPreview({ outFile });

    await page.goto(pathToFileURL(outFile).href);
    await expect(page).toHaveTitle("Koto Design System");
    await expect(page.getByRole("heading", { name: "Koto Design System" })).toBeVisible();

    const themeGroup = page.getByRole("radiogroup", { name: "外观主题" });
    await themeGroup.getByRole("radio", { name: "深色" }).click();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    await expect(page.getByTestId("icon-count-readout")).toHaveText(
      `显示 ${iconCount} / ${iconCount}`,
    );
    expect(errors).toEqual([]);
  });
});
