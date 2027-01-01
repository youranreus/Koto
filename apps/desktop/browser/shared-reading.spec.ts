import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "@playwright/test";
import { build } from "esbuild";
import fixture from "../src/design/reading-fixture.json" with { type: "json" };

for (const mobile of [false, true]) {
  const reading = test.extend({ hasTouch: mobile });
  reading(mobile ? "离线 iOS 阅读页" : "桌面阅读页", async ({ page }, info) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    await page.context().setOffline(true);
    await page.addInitScript(() => {
      Object.assign(window, {
        events: [],
        webkit: {
          messageHandlers: {
            reader: { postMessage: (event: unknown) => Reflect.get(window, "events").push(event) },
          },
        },
      });
    });
    if (mobile)
      await page.goto(
        pathToFileURL(resolve("../../apple/Packages/KotoDiffWeb/Reader/reader.html")).href,
      );
    else {
      const path = info.outputPath("mac.html");
      await writeFile(
        path,
        '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="mac.css"><main style="padding:16px"></main><script src="mac.js"></script>',
      );
      await build({
        stdin: {
          resolveDir: resolve("src/design"),
          loader: "tsx",
          contents: `
 import {createRoot} from "react-dom/client";
 import {useState} from "react";
 import {RichMarkdown} from "./rich-content.tsx";
 import {CodingTurnView} from "./message-views.tsx";
 import "./style.css";
 const root=createRoot(document.querySelector("main"));
 const emit=(action,value)=>window.events.push({action,value});
 function Mac({user,intro,text,running}){
 const [folds,set]=useState({});
 return <CodingTurnView turn={{id:"turn",userText:user,userTimestampMs:Date.now(),isGenerating:running,items:[
 {id:"intro",kind:"markdown",text:intro,startMs:1},
 {id:"read",kind:"read",label:"src/app.ts",path:"src/app.ts",startMs:2,status:"done"},
 {id:"cmd",kind:"command",label:"pnpm test",command:"pnpm test",startMs:3,status:"done"},
 {id:"text",kind:"markdown",text,startMs:4,streaming:running}]}}
 sessionId="sample" agentFontSize={15} foldOverrides={folds} onToggleFold={(key,next)=>set({...folds,[key]:next})}
 callbacks={{sessionKind:"coding",onCopyRecord:r=>emit("copy",r.text),onOpenFile:f=>emit("file",f.href)}}/>;
 }
 window.preview=text=>root.render(<RichMarkdown preview text={text} callbacks={{onCopyRecord:r=>emit("copy",r.text)}}/>);
 window.update=props=>root.render(<Mac {...props}/>);
 `,
        },
        jsx: "automatic",
        loader: { ".png": "dataurl" },
        bundle: true,
        minify: true,
        outfile: info.outputPath("mac.js"),
      });
      await page.goto(pathToFileURL(path).href);
    }
    async function display(text: string, running = true, user = fixture.user) {
      await page.evaluate(
        ({ user, intro, text, running }) => {
          const update = Reflect.get(window, "update");
          if (update) return update({ user, intro, text, running });
          Reflect.get(window, "renderRows")(
            [
              {
                top: 16,
                row: { id: "user", mode: "coding", user: true, text: user, timestamp: Date.now() },
              },
              {
                top: user.includes("\n") ? 220 : 90,
                row: {
                  id: "turn",
                  mode: "coding",
                  running,
                  timestamp: Date.now(),
                  items: [
                    { id: "intro", kind: "markdown", text: intro },
                    {
                      id: "read",
                      kind: "tool",
                      tool: { title: "src/app.ts", kind: "read", status: "completed" },
                    },
                    {
                      id: "cmd",
                      kind: "tool",
                      tool: { title: "pnpm test", kind: "execute", status: "completed" },
                    },
                    { id: "text", kind: "markdown", text },
                  ],
                },
              },
            ],
            "light",
            1,
          );
        },
        { ...fixture, user, text, running },
      );
      await expect(page.getByText(fixture.intro)).toBeVisible();
    }
    await display(
      [
        "[说明](README:8) README:8-12 `README:8`",
        "[危险](javascript:8) [数据](data:8) [外部](tel:8) [上级目录文件](../README:8) [远程](file://host/path)",
        "~~~text",
        "README:8",
        "~~~",
      ].join("\n"),
      false,
    );
    await expect(page.getByRole("button", { name: "README:8", exact: true })).toHaveCount(0);
    await expect(page.locator("p code").filter({ hasText: "README:8" })).toHaveCSS(
      "border-radius",
      "4px",
    );
    for (const name of ["说明", "README:8-12", "上级目录文件"]) {
      const button = page.getByRole("button", { name, exact: true });
      await expect(button).toBeVisible();
      await button.click();
    }
    expect(
      await page.evaluate(() =>
        Reflect.get(window, "events").filter(
          (event: { action: string }) => event.action === "file",
        ),
      ),
    ).toEqual(
      ["README:8", "README:8-12", "../README:8"].map((value) => ({ action: "file", value })),
    );
    await expect(page.getByRole("button", { name: /危险|数据|外部|远程/ })).toHaveCount(0);
    await expect(page.locator("pre")).toHaveText("README:8");
    await expect(page.locator("pre button")).toHaveCount(0);
    const longLine = `const text = '${"0123456789".repeat(16)}END';`;
    await page.evaluate((text) => {
      const preview = Reflect.get(window, "preview");
      if (preview) return preview(text);
      Reflect.get(window, "renderRows")(
        [{ top: 0, row: { id: "preview", mode: "preview", text } }],
        "light",
        1,
      );
    }, `~~~javascript\n${longLine}\n~~~`);
    const pre = page.locator("pre");
    await expect(pre).toHaveText(longLine);
    if (!mobile) await pre.hover();
    const copy = page.getByRole("button", { name: "复制代码" });
    await expect(copy).toHaveCSS("opacity", "1");
    const bounds = await pre.evaluate((el) => {
      el.scrollLeft = el.scrollWidth;
      const range = document.createRange();
      range.selectNodeContents(el);
      return { right: range.getBoundingClientRect().right, scroll: el.scrollLeft };
    });
    expect(bounds.scroll).toBeGreaterThan(0);
    await page.screenshot({ path: info.outputPath("preview-end.png") });
    for (const control of [page.getByText("javascript", { exact: true }), copy]) {
      const left = await control.evaluate((el) => el.getBoundingClientRect().left);
      expect(bounds.right).toBeLessThanOrEqual(left);
    }
    await copy.click();
    expect(await page.evaluate(() => Reflect.get(window, "events"))).toContainEqual({
      action: "copy",
      value: longLine,
    });
    const code = "@src/app.ts [skill:test] $test";
    await display(
      "正文",
      false,
      ["- @src/app.ts", "- [skill:test]", "", "~~~ts", code, "~~~"].join("\n"),
    );
    await expect(page.locator("li")).toHaveCount(2);
    await expect(page.locator("pre")).toHaveText(code);
    await expect(page.locator(".codeBlockHeader")).toHaveCount(0);
    await page.getByRole("button", { name: "复制代码" }).click();
    expect(await page.evaluate(() => Reflect.get(window, "events"))).toContainEqual({
      action: "copy",
      value: code,
    });
    await display("~~~ts src/app.ts:12\nconst x = 1;\n~~~", false);
    await expect(page.locator(".codeBlockHeader")).toContainText("src/app.ts");
    await display("选中正文");
    await page.getByText("选中正文").evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      window.getSelection()?.removeAllRanges();
      window.getSelection()?.addRange(range);
    });
    await display("选中正文，继续生成");
    await expect(page.locator("main")).toContainText("选中正文，继续生成");
    expect(await page.evaluate(() => window.getSelection()?.toString())).toBe("选中正文");
    await page.evaluate(() => window.getSelection()?.removeAllRanges());
    await display("[文件](https://example.com");
    await expect(page.getByRole("button", { name: "example.com", exact: false })).toHaveCount(0);
    await display(fixture.text.slice(0, 45));
    await expect(page.getByRole("heading")).toHaveText("适配器验证");
    await page.screenshot({ path: info.outputPath("stream.png") });
    await display(fixture.text, false);
    await expect(page.locator("hr")).toHaveCount(1);
    await expect(page.locator("table")).toHaveCount(1);
    await expect(page.locator("pre code span").first()).toBeAttached();
    await expect(page.locator("math")).toHaveCount(1);
    await page.screenshot({ path: info.outputPath("settled.png") });
    await page.getByRole("button", { name: "复制代码" }).click();
    const fileLink = page.getByRole("button", { name: "文件", exact: true });
    await expect(fileLink).toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await expect(fileLink).toHaveCSS(
      "color",
      await fileLink.evaluate((el) => {
        const probe = document.createElement("span");
        probe.style.color = "var(--koto-accent-text)";
        el.append(probe);
        const color = getComputedStyle(probe).color;
        probe.remove();
        return color;
      }),
    );
    await fileLink.hover();
    await expect(fileLink).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)");
    await fileLink.click();
    expect(await page.evaluate(() => Reflect.get(window, "events"))).toEqual(
      expect.arrayContaining([
        { action: "copy", value: "const order = [1, 2, 3];" },
        { action: "file", value: "src/app.ts#L12" },
      ]),
    );
    await page.locator("[data-activity-group] > button").click();
    await expect(page.locator("[data-step-kind]")).toHaveCount(2);
    await page.screenshot({ path: info.outputPath("expanded.png") });
    await display("~~~mermaid\ngraph TD\n A-->B");
    await expect(page.locator("pre")).toContainText("A-->B");
    await display("~~~mermaid\ngraph TD\n A-->B\n~~~", false);
    await expect(page.locator('img[alt*="graph"]')).toBeVisible();
    expect(errors).toEqual([]);
  });
}

test("离线阅读保留工具展开状态，窄屏大字时表格与代码独立滚动", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.context().setOffline(true);
  await page.goto(
    pathToFileURL(resolve("../../apple/Packages/KotoDiffWeb/Reader/reader.html")).href,
  );
  const row = {
    id: "a",
    mode: "coding",
    items: [
      {
        id: "read",
        kind: "tool",
        tool: { kind: "read", title: "src/app.ts", status: "completed" },
      },
      {
        id: "cmd",
        kind: "tool",
        tool: { kind: "execute", title: "pnpm test", status: "completed" },
      },
      {
        id: "text",
        kind: "markdown",
        text: "|第一列很长很长|第二列很长很长|第三列很长很长|\n|---|---|---|\n|一|二|三|\n\n~~~ts\nconst value = 'abcdefghijklmnopqrstuvwxyz';\n~~~",
      },
    ],
  };
  async function display(visible: boolean) {
    await page.evaluate(
      ({ row, visible }) =>
        Reflect.get(window, "renderRows")(visible ? [{ row, top: 0 }] : [], "dark", 1.4),
      { row, visible },
    );
  }
  await display(true);
  await page.locator("[data-activity-group] > button").click();
  await expect(page.locator("[data-step-kind]")).toHaveCount(2);
  await display(false);
  await expect(page.locator("table")).toHaveCount(0);
  await display(true);
  await expect(page.locator("[data-step-kind]")).toHaveCount(2);
  for (const selector of ["[data-table-scroll]", "[data-code-scroll]"])
    expect(await page.locator(selector).evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(
      true,
    );
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test("离线重开后助理双方、思考与文件预览遵守同一排版和操作边界", async ({ page }) => {
  await page.context().setOffline(true);
  const url = pathToFileURL(resolve("../../apple/Packages/KotoDiffWeb/Reader/reader.html")).href;
  await page.goto(url);
  for (const mode of ["user", "assistant", "thinking", "preview"]) {
    const text = fixture.text + "\n\n<script>window.untrusted=1</script>";
    await page.evaluate(
      ({ text, mode }) => {
        const row =
          mode === "thinking"
            ? { id: mode, mode: "coding", items: [{ id: "t", kind: "thinking", text }] }
            : {
                id: mode,
                mode: mode === "preview" ? mode : "assistant",
                user: mode === "user",
                text,
              };
        Reflect.get(window, "renderRows")([{ row, top: 0 }], "dark", 1);
      },
      { text, mode },
    );
    if (mode === "thinking") await page.locator("[data-thinking-step] button").first().click();
    await expect(page.locator("h2")).toHaveText("适配器验证");
    await expect(page.locator("hr")).toHaveCount(1);
    await expect(page.locator("table")).toHaveCount(1);
    await expect(page.locator("math")).toHaveCount(1);
    expect(await page.evaluate(() => Reflect.get(window, "untrusted"))).toBeUndefined();
    if (mode === "preview") {
      await expect(
        page.locator("[data-coding-turn], [data-transcript-kind], [data-thinking-step]"),
      ).toHaveCount(0);
      await expect(page.getByRole("button", { name: "代码块设置" })).toHaveCount(0);
    }
  }
});

test.describe("iOS 用户消息时间", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("长按查看时间和引导标记，轻触与滑动不触发", async ({ page }) => {
    await page.goto(
      pathToFileURL(resolve("../../apple/Packages/KotoDiffWeb/Reader/reader.html")).href,
    );
    await page.evaluate(() => {
      const timestamp = new Date(2026, 11, 25, 9, 7).getTime();
      Reflect.get(window, "renderRows")(
        [
          { top: 80, row: { id: "a", user: true, mode: "assistant", text: "助理消息", timestamp } },
          {
            top: 190,
            row: {
              id: "c",
              user: true,
              mode: "coding",
              text: "引导消息",
              steered: true,
              timestamp,
            },
          },
        ],
        "light",
        1,
      );
    });
    const bubbles = page.locator(".userBubble");
    await expect(bubbles).toHaveCount(2);
    await expect(page.locator(".userMeta")).toHaveCount(0);
    const hint = page.locator(".readerTimestamp");
    const session = await page.context().newCDPSession(page);
    const end = () =>
      session.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    for (const [index, label] of [
      "2026年12月25日 09:07",
      "引导 · 2026年12月25日 09:07",
    ].entries()) {
      const bubble = bubbles.nth(index);
      const box = await bubble.boundingBox();
      if (!box) throw Error("消息未显示");
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      const start = () =>
        session.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
      await bubble.tap();
      await page.waitForTimeout(450);
      await expect(hint).toHaveCount(0);
      await start();
      await session.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        touchPoints: [{ x, y: y + 30 }],
      });
      await page.waitForTimeout(450);
      await expect(hint).toHaveCount(0);
      await end();
      await start();
      await expect(hint).toHaveText(label);
      await expect(hint).toBeVisible();
      await end();
      expect(await bubble.boundingBox()).toEqual(box);
    }
    await expect(hint).toHaveCount(0);
  });
});

for (const failures of [1, 3]) {
  const retry = failures === 1 ? "自动重试" : "自动重试耗尽后手动重试";
  test(`iOS 阅读页按正文位置加载归档图片，${retry}后可预览原图`, async ({ page }) => {
    await page.addInitScript((failures) => {
      let attempts = 0;
      Object.assign(window, {
        webkit: {
          messageHandlers: {
            reader: {
              postMessage: (event: { action: string; value: unknown }) => {
                if (event.action === "attachment") Reflect.set(window, "opened", event.value);
              },
            },
            replyImage: {
              postMessage: async ({ row, id }: { row: string; id: string }) => {
                if (row !== "turn" || id !== "tenant") return null;
                Reflect.set(window, "attempts", ++attempts);
                if (attempts <= failures) return null;
                return "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aP9sAAAAASUVORK5CYII=";
              },
            },
          },
        },
      });
    }, failures);
    await page.goto(
      pathToFileURL(resolve("../../apple/Packages/KotoDiffWeb/Reader/reader.html")).href,
    );
    await page.evaluate(() => {
      Reflect.get(window, "setImageWindow")(0, window.innerHeight);
      const prefix = "🔍 新版效果预览：\n\n";
      const row = {
        id: "turn",
        mode: "coding",
        items: [
          {
            id: "reply",
            kind: "markdown",
            text: prefix + "![租户功能新版](hosting-maps/tenant.png)",
            images: [{ id: "tenant", name: "tenant.png", offsets: [prefix.length] }],
          },
        ],
      };
      Reflect.get(window, "renderRows")([{ top: 0, row }], "light", 1);
    });
    if (failures === 3) {
      const retryButton = page.getByRole("button", { name: "重试加载图片" });
      await expect(retryButton).toBeVisible();
      expect(await page.evaluate(() => Reflect.get(window, "attempts"))).toBe(3);
      await retryButton.click();
    }
    const image = page.locator('img[alt="租户功能新版"]');
    await expect(image).toHaveJSProperty("naturalWidth", 1);
    expect(await page.evaluate(() => Reflect.get(window, "attempts"))).toBe(failures + 1);
    await image.click();
    expect(await page.evaluate(() => Reflect.get(window, "opened"))).toEqual({
      row: "turn",
      id: "tenant",
    });
  });
}

test("离线助理回复与 HTML 不显示常驻操作和时间，也不预留位置", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(
    pathToFileURL(resolve("../../apple/Packages/KotoDiffWeb/Reader/reader.html")).href,
  );
  await page.evaluate(() => {
    const reply = { id: "reply", mode: "assistant", text: "回复内容".repeat(10), timestamp: 1 };
    Reflect.get(window, "renderRows")(
      [
        { top: 0, row: reply },
        { top: 240, row: { ...reply, id: "html", htmlSnapshot: { snapshotId: "preview" } } },
      ],
      "light",
      1,
    );
  });
  const replies = page.locator("[data-assistant-bubble]");
  await expect(replies).toHaveCount(2);
  await expect(replies.locator("time:visible, button:visible")).toHaveCount(0);
  for (const reply of await replies.all()) {
    expect(
      await reply.evaluate((el) => el.firstElementChild!.clientWidth / el.clientWidth),
    ).toBeGreaterThan(0.9);
  }
});

test("离线助理用户气泡蓝底白字，引用加粗且附件仍能打开", async ({ page }) => {
  await page.goto(
    pathToFileURL(resolve("../../apple/Packages/KotoDiffWeb/Reader/reader.html")).href,
  );
  for (const theme of ["light", "dark"]) {
    await page.evaluate((theme) => {
      const events: unknown[] = [];
      Object.assign(window, {
        events,
        webkit: {
          messageHandlers: { reader: { postMessage: (event: unknown) => events.push(event) } },
        },
      });
      const row = {
        id: "user",
        mode: "assistant",
        user: true,
        text: "请用 [skill:检查] 看看 [录音.mp3](koto-attachment://file/media) 和 [设备](koto://machine/device) [app.ts](src/app.ts)",
        attachments: [
          { id: "media", name: "录音.mp3", kind: "file" },
          { id: "second", name: "视频.mp4", kind: "file" },
        ],
      };
      Reflect.get(window, "renderRows")(
        [
          { top: 0, row },
          { top: 240, row: { ...row, id: "coding", mode: "coding" } },
        ],
        theme,
        1,
      );
    }, theme);
    const bubble = page.locator('[data-user-row="user"] .userBubble');
    await expect(bubble).toHaveCSS("background-color", "rgb(11, 100, 193)");
    await expect(page.locator('[data-user-row="coding"] .userBubble')).not.toHaveCSS(
      "background-color",
      "rgb(11, 100, 193)",
    );
    await expect(bubble).toHaveCSS("color", "rgb(255, 255, 255)");
    for (const name of ["检查", "录音.mp3", "设备", "app.ts", "视频.mp4"]) {
      const label = bubble.getByText(name, { exact: true });
      await expect(label).toHaveCSS("color", "rgb(255, 255, 255)");
      await expect(label).toHaveCSS("font-weight", "700");
    }
    for (const kind of ["skill", "machine"]) {
      const icon = bubble.locator(`[data-mention-kind="${kind}"] svg path`).first();
      await expect(icon).toHaveCSS("stroke", "rgb(255, 255, 255)");
      await expect(icon).toHaveCSS("stroke-width", "2px");
    }
    await bubble.getByText("录音.mp3").click();
    expect(await page.evaluate(() => Reflect.get(window, "events"))).toContainEqual({
      action: "attachment",
      value: { row: "user", id: "media" },
    });
  }
});
