// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { MobileRow } from "./mobile-reading.tsx";

test("离线编程会话保留适配器说明和工具之间的 GFM", () => {
  const element = document.createElement("div");
  element.innerHTML = renderToStaticMarkup(
    createElement(MobileRow, {
      row: {
        id: "turn",
        mode: "coding",
        items: [
          { id: "a", kind: "markdown", text: "适配器\n\n---" },
          { id: "b", kind: "tool", tool: { title: "读取文件", kind: "read", status: "completed" } },
          { id: "c", kind: "markdown", text: "已经完成" },
        ],
      },
    }),
  );
  expect(element.querySelector("hr")).toBeTruthy();
  expect(element.textContent).toMatch(/适配器.*读取.*已经完成/s);
  expect(element.querySelector("[data-user-message]")).toBeNull();
});

test("恢复历史时拒绝和取消的权限请求不能显示为已允许", () => {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(
    createElement(MobileRow, {
      row: {
        id: "history",
        mode: "coding",
        items: [
          { id: "a", kind: "approval", text: "修改文件", status: "skipped" },
          { id: "b", kind: "approval", text: "执行命令", status: "aborted" },
        ],
      },
    }),
  );
  expect(root.textContent).not.toContain("已允许");
  expect(root.textContent).toContain("已取消");
});

test("用户引用不打断表格、列表和代码原文", () => {
  const root = document.createElement("div");
  const code = "@src/app.ts [skill:test] $test";
  root.innerHTML = renderToStaticMarkup(
    createElement(MobileRow, {
      row: {
        id: "u",
        mode: "coding",
        user: true,
        skills: ["test"],
        text: [
          "- @src/app.ts",
          "- [skill:test]",
          "",
          "|引用|",
          "|---|",
          "|@src/app.ts|",
          "",
          "```ts",
          code,
          "```",
        ].join("\n"),
      },
    }),
  );
  expect(root.querySelector("pre")?.textContent).toBe(code);
  expect(root.querySelectorAll("li")).toHaveLength(2);
  expect(root.querySelector("td button")?.textContent).toContain("src/app.ts");
});

test("文件操作交由原生解析完整行范围，损坏的编码不能跳转", async () => {
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const el = document.createElement("div");
  const root = createRoot(el);
  const events: unknown[] = [];
  Object.assign(window, {
    webkit: { messageHandlers: { reader: { postMessage: (e: unknown) => events.push(e) } } },
  });
  const links = ["koto-session-file:/src/App.swift#L12-L15", "src/a%20b.ts#L2-L4", "README.md:2-3"];
  flushSync(() =>
    root.render(
      createElement(MobileRow, {
        row: {
          id: "p",
          mode: "preview",
          text: [...links, "src/%FF"].map((h) => "[文件](" + h + ")").join(" "),
        },
      }),
    ),
  );
  for (const button of el.querySelectorAll("button")) button.click();
  root.unmount();
  Reflect.deleteProperty(window, "webkit");
  expect(events).toEqual(links.map((value) => ({ action: "file", value })));
});

test("图片仅加载嵌入的位图，其他来源保留说明且不发请求", () => {
  const el = document.createElement("div");
  const src =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aBTkAAAAASUVORK5CYII=";
  el.innerHTML = renderToStaticMarkup(
    createElement(MobileRow, {
      row: {
        id: "p",
        mode: "preview",
        text: `![内嵌](${src}) ![外部](https://example.com/img.png) ![本地](file:///tmp/test.png) ![矢量](data:image/svg+xml;base64,AAAA)`,
      },
    }),
  );
  expect([...el.querySelectorAll("img")].map((img) => img.src)).toEqual([src]);
  expect(el.textContent).toMatch(/外部.*本地.*矢量/s);
});

test("桌面文件预览只在点击后将 HTTPS 自动链接交给打开回调", async () => {
  const { MarkdownWindow } = await import("../markdown-window.tsx");
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const el = document.createElement("div");
  const root = createRoot(el);
  const opened: string[] = [];
  const url = "https://example.com/docs";
  flushSync(() =>
    root.render(
      createElement(MarkdownWindow, {
        top: 0,
        text: `${url} [不安全](javascript:alert(1))`,
        callbacks: { sessionKind: "coding", onOpenLink: (href) => opened.push(href) },
      }),
    ),
  );
  expect(opened).toEqual([]);
  for (const button of el.querySelectorAll("button")) button.click();
  root.unmount();
  expect(opened).toEqual([url]);
});

test.each(["coding", "assistant"] as const)(
  "气泡中的外部图片和同名历史附件按身份打开 %s",
  async (mode) => {
    const { createRoot } = await import("react-dom/client");
    const { flushSync } = await import("react-dom");
    const { vi } = await import("vitest");
    const postMessage = vi.fn();
    vi.stubGlobal("webkit", { messageHandlers: { reader: { postMessage } } });
    const el = document.createElement("div");
    const root = createRoot(el);
    try {
      flushSync(() =>
        root.render(
          createElement(MobileRow, {
            row: {
              mode,
              id: "u",
              user: true,
              text: "图 [a.heic](/tmp/a.heic) 后",
              attachments: [
                { id: "1", name: "a.heic", kind: "image" },
                { id: "2", name: "a.heic", kind: "image" },
              ],
            },
          }),
        ),
      );
      expect(el.querySelector(".userBubbleBody")?.textContent).toBe("图 a.heic 后 a.heic");
      for (const button of el.querySelectorAll<HTMLButtonElement>("button.inlineMentionTag"))
        button.click();
      expect(postMessage.mock.calls).toEqual(
        ["1", "2"].map((id) => [{ action: "attachment", value: { row: "u", id } }]),
      );
    } finally {
      root.unmount();
      vi.unstubAllGlobals();
    }
  },
);

test("显式同名链接保留文件跳转，重复引用同一附件只显示一次", async () => {
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const el = document.createElement("div");
  const root = createRoot(el);
  const events: unknown[] = [];
  Object.assign(window, {
    webkit: { messageHandlers: { reader: { postMessage: (e: unknown) => events.push(e) } } },
  });
  try {
    flushSync(() =>
      root.render(
        createElement(MobileRow, {
          row: {
            id: "p",
            user: true,
            mode: "coding",
            text: '[a.ts](src/a.ts) [a.ts](src/a.ts#L42) [b.png](koto-attachment://file/img "path:dir/b.png")\n\n[b.png](koto-attachment://file/img)',
            attachments: [
              { id: "old", name: "a.ts", kind: "file" },
              { id: "img", name: "b.png", kind: "image" },
            ],
          },
        }),
      ),
    );
    expect(el.querySelector(".userBubbleBody")?.textContent?.match(/b.png/g)).toHaveLength(1);
    for (const button of el.querySelectorAll<HTMLButtonElement>(".userBubbleBody button"))
      button.click();
    expect(events).toEqual([
      { action: "file", value: "src/a.ts" },
      { action: "file", value: "src/a.ts#L42" },
      { action: "attachment", value: { row: "p", id: "img" } },
      { action: "attachment", value: { row: "p", id: "old" } },
    ]);
  } finally {
    root.unmount();
    Reflect.deleteProperty(window, "webkit");
  }
});

test("同一段里的两个技能保留独立标签，代码和变量保持原文", () => {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(
    createElement(MobileRow, {
      row: {
        id: "skills",
        mode: "coding",
        user: true,
        skills: ["to-spec", "implement-spec"],
        text: "$to-spec 然后 $implement-spec\n\n`$to-spec` 和 $PATH",
      },
    }),
  );
  expect(
    [...root.querySelectorAll("[data-mention-kind=skill]")].map((el) => el.textContent),
  ).toEqual(["to-spec", "implement-spec"]);
  expect(root.textContent).toContain("$PATH");
  expect(root.querySelector("code")?.textContent).toBe("$to-spec");
});

test("个人助手离线阅读行支持展示无正文时的停止与失败状态", () => {
  const stoppedRoot = document.createElement("div");
  stoppedRoot.innerHTML = renderToStaticMarkup(
    createElement(MobileRow, {
      row: {
        id: "stopped",
        mode: "assistant",
        text: "",
        stopped: true,
      },
    }),
  );
  expect(stoppedRoot.textContent).toContain("已停止生成");

  const errorRoot = document.createElement("div");
  errorRoot.innerHTML = renderToStaticMarkup(
    createElement(MobileRow, {
      row: {
        id: "errored",
        mode: "assistant",
        text: "",
        errorMessage: "回复未完成，请稍后重试",
      },
    }),
  );
  expect(errorRoot.textContent).toContain("回复未完成，请稍后重试");
});
