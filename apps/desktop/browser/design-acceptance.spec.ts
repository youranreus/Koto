import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import { buildAppPreview, buildDesignSystemPreview } from "../dev/build-preview.ts";
import { type DevServerHandle, startDevServer } from "../dev/vite-server.ts";

const EVIDENCE_DIR = resolve(import.meta.dirname, "../dist/preview/evidence-135");

const VIEWPORT_MATRIX = [
  { name: "1920x1080", width: 1920, height: 1080 },
  { name: "1440x900", width: 1440, height: 900 },
  { name: "1280x800", width: 1280, height: 800 },
  { name: "1024x768", width: 1024, height: 768 },
  { name: "800x600", width: 800, height: 600 },
  { name: "440x400", width: 440, height: 400 },
] as const;

let server: DevServerHandle;
let standaloneDesignPath = "";
let standaloneSystemPath = "";

test.beforeAll(async () => {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
  server = await startDevServer({ port: 0, strictPort: false });
  const appBuild = await buildAppPreview();
  const sysBuild = await buildDesignSystemPreview();
  standaloneDesignPath = appBuild.outFile;
  standaloneSystemPath = sysBuild.outFile;
});

test.afterAll(async () => {
  await server.close();
});

test.describe("Koto Design #135 全场景跨模块验收与双预览联通", () => {
  test.use({ reducedMotion: "no-preference", viewport: { width: 1440, height: 900 } });

  test("双预览联通（HTTP 与 file:// 离线包）、零待校准残留与 Build 3.35.4 滚动条校准", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await page.goto(`${server.url}/design-system`);
    await expect(page).toHaveTitle("Koto Design System");

    // All pending calibrations resolved via Grok Build 3.35.4 & Grok Bot 1.12.1 REA
    await expect(page.getByText("待校准")).toHaveCount(0);

    // Verify Build 3.35.4 calibrated overlay scrollbar size token (8px)
    await expect
      .poll(() =>
        page.evaluate(() =>
          getComputedStyle(document.documentElement)
            .getPropertyValue("--koto-scrollbar-size-overlay")
            .trim(),
        ),
      )
      .toBe("8px");

    // Switch theme & typography in Design System, then jump to Koto Design preserving params
    await page
      .getByRole("radiogroup", { name: "外观主题" })
      .getByRole("radio", { name: "深色" })
      .click();
    await page.getByRole("combobox", { name: "界面字号" }).click();
    await page.getByRole("option", { name: "16 px" }).click();
    await page.getByRole("combobox", { name: "消息字号" }).click();
    await page.getByRole("option", { name: "18 px" }).click();
    await page.getByRole("combobox", { name: "代码字号" }).click();
    await page.getByRole("option", { name: "14 px" }).click();
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(page.getByTestId("measured-code-type")).toHaveText("14px / 23px");

    await page.screenshot({ path: resolve(EVIDENCE_DIR, "design-system-dark-16-18.png") });

    await page.getByTestId("open-app-preview-link").click();
    await expect(page).toHaveTitle("Koto Design");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect
      .poll(() =>
        page.evaluate(() => {
          const cs = getComputedStyle(document.documentElement);
          return {
            ui: cs.getPropertyValue("--koto-ui-font-size").trim(),
            msg: cs.getPropertyValue("--koto-msg-font-size").trim(),
            code: cs.getPropertyValue("--koto-code-font-size").trim(),
          };
        }),
      )
      .toEqual({ ui: "16px", msg: "18px", code: "14px" });

    // Jump back to Design System from Demo Controls (⌘⇧D)
    await page.keyboard.press("Control+Shift+D");
    await expect(page.getByRole("dialog", { name: "演示控制" })).toBeVisible();
    await page.getByTestId("demo-open-design-system").click();
    await expect(page).toHaveTitle("Koto Design System");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

    // Verify standalone file:// HTML bundles link cleanly to each other
    await page.goto(pathToFileURL(standaloneSystemPath).href);
    await expect(page).toHaveTitle("Koto Design System");
    const fileHref = await page.getByTestId("open-app-preview-link").getAttribute("href");
    expect(fileHref).toMatch(/^\.\/koto-design\.html\?/);
    await page.getByTestId("open-app-preview-link").click();
    await expect(page).toHaveTitle("Koto Design");

    await page.goto(pathToFileURL(standaloneDesignPath).href);
    await page.keyboard.press("Control+Shift+D");
    const backHref = await page.getByTestId("demo-open-design-system").getAttribute("href");
    expect(backHref).toMatch(/^\.\/koto-design-system\.html\?/);

    expect(errors).toEqual([]);
  });

  test("跨场景必过项 1：双机同名项目隔离、阅读位置/草稿/选区/页签/焦点恢复、助理隐藏工作台与新建会话目录", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await page.goto(`${server.url}/design`);

    // 1. Open src/chart.ts:18 from Coding Session A (林间的 MacBook /Users/lin/tide)
    await page.getByRole("button", { name: "src/chart.ts:18" }).first().click();
    const wb = page.locator('[data-workbench-shell="true"]');
    await expect(wb).toBeVisible();
    await expect(wb).toHaveAttribute("data-session-directory", "/Users/lin/tide");

    // 2. Scroll file viewer and quote lines into draft, then add extra draft + selection [2, 7]
    const fileScroller = page.locator(".wbFileBody").first();
    const targetFileTop = await fileScroller.evaluate((el) => {
      el.scrollTop = 140;
      el.dispatchEvent(new Event("scroll"));
      return Math.round(el.scrollTop);
    });
    expect(targetFileTop).toBeGreaterThan(0);
    await page.getByRole("button", { name: "选择第 15 行" }).click();
    await page.getByRole("button", { name: "选择第 17 行" }).click({ modifiers: ["Shift"] });
    await page.getByRole("button", { name: "引用追问" }).click();

    const composer = page.locator("textarea.composerInput");
    await expect(composer).toBeFocused();
    await composer.fill("跨会话核对草稿：保留光标与阅读位置");
    await composer.evaluate((el: HTMLTextAreaElement) => {
      el.focus();
      el.setSelectionRange(2, 7);
      el.dispatchEvent(new Event("select", { bubbles: true }));
    });
    await expect(page.locator("[data-composer-box]")).toContainText("src/chart.ts:15-17");

    // 3. Scroll conversation transcript up (> 80px from bottom)
    const chatScroll = page.locator(".scroll");
    const targetTop = await chatScroll.evaluate((el) => {
      const nextTop = Math.max(40, el.scrollHeight - el.clientHeight - 240);
      el.scrollTop = nextTop;
      el.dispatchEvent(new Event("scroll"));
      return Math.round(el.scrollTop);
    });
    await expect(page.getByRole("button", { name: "回到底部" })).toBeVisible();

    // 4. Switch to Session B (工作室 Mac mini · 同名项目「潮汐」 · /Users/studio/tide)
    await page.locator("nav .session", { hasText: "工作室 Mac mini" }).first().click();
    await expect(composer).toHaveValue("");
    await expect(page.locator("[data-composer-box]")).not.toContainText("src/chart.ts:15-17");
    await expect(page.locator("aside[aria-label='工作台']")).toHaveAttribute("aria-hidden", "true");

    // Open file in Session B and confirm its directory is /Users/studio/tide
    await page.getByRole("button", { name: "src/chart.ts:18" }).first().click();
    await expect(wb).toHaveAttribute("data-session-directory", "/Users/studio/tide");

    // 5. Switch to Assistant -> workbench MUST stay hidden
    await page.locator("nav .mind").click();
    await expect(page.locator("aside[aria-label='工作台']")).toHaveAttribute("aria-hidden", "true");
    await expect(page.getByRole("button", { name: "工作台" })).toHaveCount(0);

    // 6. Switch back to Session A -> verify path, draft, selection, tabs, reading pos & focus ALL restored
    await page.locator("nav .session", { hasText: "林间的 MacBook" }).first().click();
    await expect(wb).toBeVisible();
    await expect(wb).toHaveAttribute("data-session-directory", "/Users/lin/tide");
    await expect(
      page.locator('[data-wb-tab-kind="file"]').filter({ hasText: "chart.ts" }),
    ).toBeVisible();
    await expect(composer).toHaveValue("跨会话核对草稿：保留光标与阅读位置");
    await expect(page.locator("[data-composer-box]")).toContainText("src/chart.ts:15-17");
    await expect(composer).toBeFocused();
    const sel = await composer.evaluate((el: HTMLTextAreaElement) => [
      el.selectionStart,
      el.selectionEnd,
    ]);
    expect(sel).toEqual([2, 7]);

    await expect
      .poll(() =>
        chatScroll.evaluate(
          (el, expected) => Math.abs(Math.round(el.scrollTop) - expected),
          targetTop,
        ),
      )
      .toBeLessThanOrEqual(8);
    await expect(page.getByRole("button", { name: "回到底部" })).toBeVisible();
    await expect
      .poll(() =>
        fileScroller.evaluate(
          (el, expected) => Math.abs(Math.round(el.scrollTop) - expected),
          targetFileTop,
        ),
      )
      .toBeLessThanOrEqual(8);

    // 7. Regression check: newly created session on 工作室 Mac mini with Claude uses /Users/studio/tide & Claude model
    await page.getByRole("button", { name: "新建会话" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByLabel("选择机器").click();
    await page.getByRole("menuitem", { name: "工作室 Mac mini" }).click();
    await page.getByLabel("选择模型与思考深度").click();
    await page.getByRole("menuitem", { name: /^模型/ }).click();
    await page.getByRole("menuitemradio", { name: "Claude Sonnet 4.6" }).click();
    const firstMessage = page.getByLabel("消息", { exact: true });
    await firstMessage.fill("Mac mini 独立目录验证");
    await firstMessage.press("Enter");
    await expect(page.locator("[data-composer-box]")).toContainText("Claude Sonnet 4.6");
    await page.getByRole("button", { name: "工作台" }).click();
    await expect(wb).toHaveAttribute("data-session-directory", "/Users/studio/tide");

    expect(errors).toEqual([]);
  });

  test("跨场景必过项 2/3/4：流式中断重连失败重置无残留、右侧双终端隔离无底栏、双端 HTML 沙箱隔离与设置键盘导航", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    await page.goto(`${server.url}/design`);

    // Zero bottom drawer, zero left-nav collapse toggle
    await expect(
      page.locator('[data-bottom-terminal], .bottomDrawer, [aria-label="收起侧栏"]'),
    ).toHaveCount(0);

    // 1. Settings sidebar clamped Arrow/Home/End navigation (Appendix C settings-sidebar ue)
    await page.keyboard.press("Control+,");
    const settingsDialog = page.getByRole("dialog", { name: "设置" });
    await expect(settingsDialog).toBeVisible();
    await page.locator("#settings-常规").focus();
    await page.keyboard.press("ArrowUp");
    await expect(page.locator("#settings-常规")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.locator("#settings-外观")).toBeFocused();
    await page.keyboard.press("End");
    await expect(page.locator("#settings-关于")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.locator("#settings-关于")).toBeFocused();
    await page.keyboard.press("Home");
    await expect(page.locator("#settings-常规")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(settingsDialog).toHaveCount(0);

    // 2. Streaming -> queue -> stop with draft -> reconnect -> failure -> reset -> repeat play cleanly
    await page.keyboard.press("Control+Shift+D");
    const demo = page.getByRole("dialog", { name: "演示控制" });
    await demo.getByRole("combobox", { name: "回放速度" }).click();
    await page.getByRole("option", { name: "0.5×" }).click();
    await demo.getByRole("button", { name: "开始编码流式回放" }).click();

    const composer = page.locator("textarea.composerInput");
    await composer.fill("排队验证任务");
    await page.getByRole("button", { name: "加入队列" }).click();
    await expect(page.locator("[data-queue-item]")).toHaveCount(1);

    await composer.fill("带草稿停止保留内容");
    await page.getByRole("button", { name: "停止生成" }).click();
    await expect(composer).toHaveValue("带草稿停止保留内容");
    await expect(page.locator(".codingTranscript")).toContainText("已主动停止生成");

    // Streaming -> disconnect -> reconnect -> completes cleanly without duplicate items
    await page.keyboard.press("Control+Shift+D");
    const demoFast = page.getByRole("dialog", { name: "演示控制" });
    await demoFast.getByRole("combobox", { name: "回放速度" }).click();
    await page.getByRole("option", { name: "4×" }).click();
    await demoFast.getByRole("button", { name: "开始编码流式回放" }).click();
    await page.keyboard.press("Control+Shift+D");
    const demo2 = page.getByRole("dialog", { name: "演示控制" });
    await demo2.getByRole("combobox", { name: "异常" }).click();
    await page.getByRole("option", { name: "连接中断" }).click();
    await page.keyboard.press("Escape");
    const alertBanner = page.getByRole("alert");
    await expect(alertBanner).toContainText("连接中断");
    await alertBanner.getByRole("button", { name: "重新连接" }).click();
    await expect(alertBanner).toHaveCount(0);
    await expect(page.getByText("已收到，我会继续整理。").last()).toBeVisible();

    // Pending approval decision ("仅允许这次") resolves card without escalating Settings permissions
    await page.getByRole("button", { name: "仅允许这次" }).click();
    await expect(page.getByText("正在更新图表样式。")).toBeVisible();
    await page.keyboard.press("Control+,");
    await page.getByRole("button", { name: "执行权限" }).click();
    await expect(page.getByRole("dialog", { name: "设置" })).toContainText(
      "已保存 · 需审批 / 需审批 / 需审批",
    );
    await page.keyboard.press("Escape");

    // Business failure & technical failure both surface distinctly
    await page.keyboard.press("Control+Shift+D");
    await page
      .getByRole("dialog", { name: "演示控制" })
      .getByRole("button", { name: "模拟业务失败" })
      .click();
    await expect(page.getByText("断言失败：满潮刻度偏差超过 5 分钟")).toBeVisible();

    await page.keyboard.press("Control+Shift+D");
    await page
      .getByRole("dialog", { name: "演示控制" })
      .getByRole("button", { name: "模拟技术异常" })
      .click();
    await expect(page.getByText("模型流式通道中断（网络抖动）")).toBeVisible();

    // Reset clears everything cleanly and repeat playback succeeds without residual state
    await page.keyboard.press("Control+Shift+D");
    await page
      .getByRole("dialog", { name: "演示控制" })
      .getByRole("button", { name: "重置演示数据" })
      .click();
    await expect(composer).toHaveValue("");
    await expect(page.locator("[data-queue-item]")).toHaveCount(0);
    await expect(page.getByText("断言失败：满潮刻度偏差超过 5 分钟")).toHaveCount(0);

    await page.keyboard.press("Control+Shift+D");
    const demoReplay = page.getByRole("dialog", { name: "演示控制" });
    await demoReplay.getByRole("combobox", { name: "回放速度" }).click();
    await page.getByRole("option", { name: "4×" }).click();
    await demoReplay.getByRole("button", { name: "开始编码流式回放" }).click();
    await expect(page.getByText("已收到，我会继续整理。")).toBeVisible();

    // 3. Dual right-side terminals isolated across switch & reconnect
    await page.keyboard.press("Control+j");
    const termOutput = page.locator('[data-terminal-output="true"]');
    const termInput = page.locator(".wbTerminalInput");
    await termInput.fill("pwd");
    await termInput.press("Enter");
    await expect(termOutput).toContainText("/Users/lin/tide");

    await page.locator('[data-wb-add-trigger="true"]').click();
    await page.getByRole("menuitem", { name: /终端/ }).click();
    await termInput.fill("git status");
    await termInput.press("Enter");
    await expect(termOutput).toContainText("feat/tide-scale");
    await expect(termOutput).not.toContainText("❯ pwd");

    await page.getByRole("button", { name: "模拟断开" }).click();
    await expect(page.locator(".wbTerminalRoot")).toContainText("断开");
    await page
      .getByRole("toolbar", { name: "终端工具栏" })
      .getByRole("button", { name: "重新连接" })
      .click();
    await expect(termOutput).toContainText("feat/tide-scale");

    // 4. HTML default source-only -> coding workbench tab & assistant overlay isolation check
    await expect(page.locator('iframe[data-sandbox-iframe="true"]')).toHaveCount(0);
    await page.getByRole("button", { name: "预览 HTML" }).first().click();
    const codingFrame = page.frameLocator('iframe[data-sandbox-iframe="true"]').first();
    await codingFrame.locator("#run-probes").click();
    await expect(codingFrame.locator('[data-blocked="true"]')).toHaveCount(5);
    await page
      .locator('[data-html-surface="workbench-tab"]')
      .getByRole("button", { name: "停止" })
      .click();
    await expect(page.locator('iframe[data-sandbox-iframe="true"]')).toHaveCount(0);

    await page.locator("nav .mind").click();
    await expect(page.locator('iframe[data-sandbox-iframe="true"]')).toHaveCount(0);
    await page.getByRole("button", { name: "预览 HTML" }).first().click();
    const assistFrame = page.frameLocator('iframe[data-sandbox-iframe="true"]').first();
    await assistFrame.locator("#run-probes").click();
    await expect(assistFrame.locator('[data-blocked="true"]')).toHaveCount(5);
    await expect(page.locator("aside[aria-label='工作台']")).toHaveAttribute("aria-hidden", "true");

    expect(errors).toEqual([]);
  });

  test("六档窗口 × 双主题 × 默认/放大字号（24 组合）全矩阵布局、无横向溢出与 440×400 最小边界回归", async ({
    page,
  }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));

    const combos = [
      { theme: "light" as const, uiSize: 13, msgSize: 15, tag: "light-default" },
      { theme: "dark" as const, uiSize: 13, msgSize: 15, tag: "dark-default" },
      { theme: "light" as const, uiSize: 16, msgSize: 18, tag: "light-large" },
      { theme: "dark" as const, uiSize: 16, msgSize: 18, tag: "dark-large" },
    ];

    for (const combo of combos) {
      const url = `${server.url}/design?theme=${combo.theme}&uiSize=${combo.uiSize}&msgSize=${combo.msgSize}`;
      await page.goto(url);

      for (const vp of VIEWPORT_MATRIX) {
        await page.setViewportSize({ width: vp.width, height: vp.height });
        await expect
          .poll(async () => {
            const m = await page.evaluate(() => ({
              scrollWidth: document.documentElement.scrollWidth,
              innerWidth: window.innerWidth,
              composerWidth:
                document.querySelector("textarea.composerInput")?.getBoundingClientRect().width ??
                0,
              headerHeight: document.querySelector(".chatBar")?.getBoundingClientRect().height ?? 0,
            }));
            return (
              m.innerWidth === vp.width &&
              m.scrollWidth <= m.innerWidth + 1 &&
              m.composerWidth > 120 &&
              m.headerHeight > 28
            );
          })
          .toBe(true);

        // Capture representative screenshots across key matrix slots for visual review
        if (
          (combo.tag === "light-default" &&
            (vp.name === "1440x900" || vp.name === "800x600" || vp.name === "440x400")) ||
          (combo.tag === "dark-default" &&
            (vp.name === "1920x1080" || vp.name === "1280x800" || vp.name === "1024x768")) ||
          (combo.tag === "dark-large" && (vp.name === "1440x900" || vp.name === "440x400")) ||
          (combo.tag === "light-large" && vp.name === "440x400")
        ) {
          await page.screenshot({
            path: resolve(EVIDENCE_DIR, `app-${combo.tag}-${vp.name}.png`),
          });
        }

        // At 440x400 minimal boundary: open workbench -> return to chat -> open nav -> close via Esc -> type
        if (vp.name === "440x400") {
          await page.getByRole("button", { name: "工作台" }).click();
          await expect(page.locator('[data-workbench-shell="true"]')).toBeVisible();
          await page.getByRole("button", { name: "返回对话" }).click();
          await expect(page.locator("aside[aria-label='工作台']")).toHaveAttribute(
            "aria-hidden",
            "true",
          );

          await page.locator("button.identity").click();
          await expect(page.getByRole("dialog", { name: "会话导航" })).toBeVisible();
          await page.keyboard.press("Escape");
          await expect(page.getByRole("dialog", { name: "会话导航" })).toHaveCount(0);

          const composer = page.locator("textarea.composerInput");
          await composer.click();
          await composer.fill("最小窗口继续输入");
          await expect(composer).toHaveValue("最小窗口继续输入");
          await composer.fill("");
        }
      }
    }

    // Verify Koto Design System zero horizontal overflow on all 6 viewports in dark-large
    await page.goto(`${server.url}/design-system?theme=dark&uiSize=16&msgSize=18`);
    for (const vp of VIEWPORT_MATRIX) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(vp.width);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      );
      expect(overflow, `Koto Design System dark-large @ ${vp.name}`).toBeLessThanOrEqual(1);
    }

    expect(errors).toEqual([]);
  });
});
