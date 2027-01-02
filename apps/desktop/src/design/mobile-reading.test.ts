// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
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

test("内嵌位图直接显示，外部与本地图片等待原生加载，未经验证的矢量数据不执行", () => {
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
  expect(el.querySelector("button[aria-label='放大图片：外部']")?.textContent).toContain(
    "正在加载",
  );
  expect(el.querySelector("button[aria-label='放大图片：本地']")?.textContent).toContain(
    "正在加载",
  );
  expect(el.textContent).toContain("矢量图片加载失败");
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
  "用户气泡中的同名图片引用按身份打开 %s",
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
      const tags = Array.from(
        el.querySelectorAll<HTMLButtonElement>(".userBubbleBody button.inlineMentionTag"),
      ).filter((tag) => tag.textContent === "a.heic");
      expect(tags).toHaveLength(2);
      expect(el.querySelector(".userBubbleBody .imageTrigger")).toBeNull();
      for (const tag of tags) tag.click();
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
    expect(
      Array.from(el.querySelectorAll(".userBubbleBody button.inlineMentionTag")).filter(
        (tag) => tag.textContent === "b.png",
      ),
    ).toHaveLength(1);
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

test("移动端编程行透传启动态、停止中、重连中、思考中、折叠工具摘要、阻塞态与引导标记", () => {
  const render = (row: Parameters<typeof MobileRow>[0]["row"]) => {
    const el = document.createElement("div");
    el.innerHTML = renderToStaticMarkup(createElement(MobileRow, { row }));
    return el;
  };

  const starting = render({
    id: "starting",
    mode: "coding",
    running: true,
    startingLabel: "正在启动 Claude",
    items: [],
  });
  expect(starting.querySelector(".tailStatusRow .shimmerText")?.textContent).toBe(
    "正在启动 Claude",
  );

  const planning = render({
    id: "planning",
    mode: "coding",
    running: true,
    items: [],
  });
  expect(planning.querySelector(".tailStatusRow .shimmerText")?.textContent).toBe("正在规划下一步");

  const stopping = render({
    id: "stopping",
    mode: "coding",
    running: true,
    stopping: true,
    items: [],
  });
  expect(stopping.querySelector(".tailStatusRow .shimmerText")?.textContent).toBe("正在停止…");

  const reconnecting = render({
    id: "reconnecting",
    mode: "coding",
    running: true,
    reconnecting: true,
    items: [],
  });
  expect(reconnecting.querySelector(".tailStatusRow .shimmerText")?.textContent).toBe(
    "正在重新连接…",
  );

  const thinkingInGroup = render({
    id: "thinking",
    mode: "coding",
    running: true,
    items: [
      { id: "t1", kind: "tool", tool: { title: "读取文件", kind: "read", status: "completed" } },
      { id: "th1", kind: "thinking", text: "分析代码" },
    ],
  });
  expect(thinkingInGroup.querySelector('[data-step-peek="true"] .shimmerText')?.textContent).toBe(
    "思考中",
  );
  expect(thinkingInGroup.querySelector(".tailStatusRow")).toBeNull();

  const previewRunningTool = render({
    id: "tool-running",
    mode: "coding",
    running: true,
    items: [
      { id: "t1", kind: "tool", tool: { title: "读取文件", kind: "read", status: "completed" } },
      {
        id: "t2",
        kind: "tool",
        tool: {
          title: "执行命令",
          kind: "execute",
          status: "in_progress",
          rawInput: { command: "pnpm test" },
        },
      },
    ],
  });
  expect(
    previewRunningTool.querySelector('[data-step-peek="true"] .shimmerText')?.textContent,
  ).toContain("pnpm test");
  expect(previewRunningTool.querySelector(".tailStatusRow")).toBeNull();

  const blocked = render({
    id: "blocked",
    mode: "coding",
    running: true,
    pendingApprovalTitle: "允许执行命令",
    items: [],
  });
  expect(blocked.querySelector(".tailStatusRow")).toBeNull();

  const steeredUser = render({
    id: "u-steer",
    mode: "coding",
    user: true,
    steered: true,
    text: "顺便补上单测",
  });
  expect(steeredUser.querySelector(".userMeta")).toBeNull();
});

test("移动端助理行支持直接渲染共享三点加载气泡", () => {
  const el = document.createElement("div");
  el.innerHTML = renderToStaticMarkup(
    createElement(MobileRow, {
      row: {
        id: "mind-waiting",
        mode: "assistant",
        waiting: "working",
      },
    }),
  );
  expect(el.querySelector(".assistantWaitingBubble .threeDots.working")).toBeTruthy();
  expect(el.querySelectorAll(".assistantWaitingBubble .dot")).toHaveLength(3);
  expect(el.querySelector(".assistantBubble")).toBeNull();
});

test("移动端助理行透传连续气泡贴合圆角（含紧贴三点等待气泡前的助手气泡）", () => {
  const beforeWaiting = document.createElement("div");
  beforeWaiting.innerHTML = renderToStaticMarkup(
    createElement(MobileRow, {
      row: {
        id: "a1",
        mode: "assistant",
        text: "先查一下看板",
        contNext: true,
      },
    }),
  );
  const bubbleRow = beforeWaiting.querySelector("[data-assistant-bubble]");
  expect(bubbleRow?.getAttribute("data-cont-prev")).toBe("false");
  expect(bubbleRow?.getAttribute("data-cont-next")).toBe("true");
  expect(beforeWaiting.querySelector(".assistantBubble.contNext")).toBeTruthy();
  expect(beforeWaiting.querySelector(".assistantBubble.contPrev")).toBeNull();

  const middleBubble = document.createElement("div");
  middleBubble.innerHTML = renderToStaticMarkup(
    createElement(MobileRow, {
      row: {
        id: "a2",
        mode: "assistant",
        text: "继续整理中",
        contPrev: true,
        contNext: true,
      },
    }),
  );
  expect(middleBubble.querySelector(".assistantBubble.contPrev.contNext")).toBeTruthy();

  const userGrouped = document.createElement("div");
  userGrouped.innerHTML = renderToStaticMarkup(
    createElement(MobileRow, {
      row: {
        id: "u2",
        mode: "assistant",
        user: true,
        text: "再补一条",
        contPrev: true,
      },
    }),
  );
  expect(userGrouped.querySelector(".userMeta")).toBeNull();
  expect(userGrouped.querySelector(".userBubble.contPrev")).toBeTruthy();
  expect(userGrouped.querySelector(".userBubble.contNext")).toBeNull();
});

test("移动端会话计划默认折叠为单列步骤，连续更新收拢为最终状态且点击可展开", async () => {
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const el = document.createElement("div");
  const root = createRoot(el);
  try {
    flushSync(() =>
      root.render(
        createElement(MobileRow, {
          row: {
            id: "turn-plan",
            mode: "coding",
            running: true,
            items: [
              { id: "p1", kind: "plan", title: "更新任务进度 · 0/1", text: "进行中 · 构建真机包" },
              {
                id: "p2",
                kind: "plan",
                title: "更新任务进度 · 0/3",
                text: "进行中 · 构建真机包\n待处理 · 等待上线\n待处理 · 安装启动",
              },
              {
                id: "t1",
                kind: "tool",
                tool: { title: "读取文件", kind: "read", status: "completed" },
              },
              {
                id: "p3",
                kind: "plan",
                title: "计划",
                text: "先完成基础改造",
                prose: true,
              },
            ],
          },
        }),
      ),
    );
    const triggers = [...el.querySelectorAll<HTMLButtonElement>('[data-step-kind="plan"] button')];
    expect(triggers).toHaveLength(2);
    expect(triggers[0]?.textContent).toContain("更新任务进度 · 0/3");
    expect(triggers[0]?.getAttribute("aria-expanded")).toBe("false");
    expect(el.textContent).not.toContain("待处理 · 安装启动");
    expect(triggers[1]?.textContent).toContain("计划");
    expect(triggers[1]?.getAttribute("aria-expanded")).toBe("false");
    expect(el.textContent).not.toContain("先完成基础改造");

    flushSync(() => triggers[0]?.click());
    expect(triggers[0]?.getAttribute("aria-expanded")).toBe("true");
    expect(el.textContent).toContain("待处理 · 安装启动");
  } finally {
    root.unmount();
  }
});

test.each(["assistant", "preview", "coding"] as const)(
  "移动端 %s 音视频等待点按，保留可朗读名称",
  (mode) => {
    const text = "![试听](voice.mp3)\n\n![演示](https://example.org/clips/test.MP4?q=1)";
    const el = document.createElement("div");
    el.innerHTML = renderToStaticMarkup(
      createElement(MobileRow, {
        row: { id: "post", mode, text, items: [{ id: "content", kind: "markdown", text }] },
      }),
    );
    const audio = el.querySelector<HTMLButtonElement>("button[aria-label='播放音频，试听']");
    const video = el.querySelector<HTMLButtonElement>("button[aria-label='播放视频，演示']");
    expect(audio?.dataset.media).toBe("audio");
    expect(video?.dataset.media).toBe("video");
    for (const player of [audio, video]) {
      expect(player?.querySelector(".readerPlayerStart svg")).toBeTruthy();
      expect(player?.querySelector(".readerPlayerStart")?.textContent).toBe("");
      expect(player?.querySelector(".readerPlayerTimeline")?.textContent).toContain("0:00");
    }
    expect(el.querySelector("audio,video,img")).toBeNull();
  },
);

test("移动端播放器随排版移动，重复更新不重新播放，收起时停止", async () => {
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const { vi } = await import("vitest");
  const postMessage = vi.fn();
  vi.stubGlobal("webkit", { messageHandlers: { reader: { postMessage } } });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  const el = document.createElement("div");
  const root = createRoot(el);
  try {
    const render = (text: string) =>
      flushSync(() =>
        root.render(
          createElement(MobileRow, {
            row: { id: "turn", mode: "assistant", text },
          }),
        ),
      );
    render("![试听](voice.mp3)");
    const play = el.querySelector<HTMLButtonElement>("button[aria-label='播放音频，试听']");
    expect(play).toBeTruthy();
    let y = 30;
    if (!play) return;
    play.getBoundingClientRect = () => new DOMRect(0, y, 200, 100);
    expect(postMessage).not.toHaveBeenCalled();
    flushSync(() => play.click());
    const id = postMessage.mock.calls[0]?.[0].value.id;
    expect(postMessage).toHaveBeenCalledWith({
      action: "player",
      value: {
        id,
        row: "turn",
        src: "voice.mp3",
        alt: "试听",
        x: 0,
        y: 30,
        width: 200,
        height: 100,
      },
    });
    window.dispatchEvent(new Event("readerPlacement"));
    expect(postMessage).toHaveBeenCalledTimes(1);
    y = 120;
    window.dispatchEvent(new Event("readerPlacement"));
    expect(postMessage.mock.calls[1]?.[0].value).toMatchObject({ id, y });
    render("已收起");
    expect(postMessage).toHaveBeenLastCalledWith({ action: "releasePlayer", value: id });
  } finally {
    root.unmount();
    vi.unstubAllGlobals();
  }
});

test("开发服务上的媒体需要用户点击链接，不交给普通播放器自动请求", async () => {
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const { vi } = await import("vitest");
  const postMessage = vi.fn();
  vi.stubGlobal("webkit", { messageHandlers: { reader: { postMessage } } });
  const el = document.createElement("div");
  const root = createRoot(el);
  const url = "http://127.0.0.1:3000/demo.mp4";
  try {
    flushSync(() =>
      root.render(
        createElement(MobileRow, {
          row: { id: "local", mode: "preview", text: `![演示](${url})` },
        }),
      ),
    );
    expect(postMessage).not.toHaveBeenCalled();
    const open = el.querySelector<HTMLButtonElement>("button[aria-label='打开开发服务，演示']");
    expect(open).toBeTruthy();
    open?.click();
    expect(postMessage).toHaveBeenCalledWith({ action: "link", value: url });
  } finally {
    root.unmount();
    vi.unstubAllGlobals();
  }
});

test("只读详情的完整 HTML 围栏提供手动预览，未完成时不执行", () => {
  const row = {
    id: "child",
    mode: "preview" as const,
    text: "```html\n<script>danger()</script>\n```",
  };
  for (const running of [true, false]) {
    const root = document.createElement("div");
    root.innerHTML = renderToStaticMarkup(createElement(MobileRow, { row: { ...row, running } }));
    expect(root.querySelector("script")).toBeNull();
    expect(Boolean(root.querySelector(".codePillPreviewBtn"))).toBe(!running);
  }
});

test("已中断且缺少结束围栏的 HTML 仍然只读", () => {
  const row = {
    id: "partial",
    mode: "assistant" as const,
    stopped: true,
    text: "```html\n<button>未完成",
  };
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(createElement(MobileRow, { row }));
  expect(root.querySelector(".codePillPreviewBtn")).toBeNull();
});

test("助理将图片、音视频和表格移出气泡，普通文件留在正文中", () => {
  const el = document.createElement("div");
  const text =
    "看[网页](https://example.org)和[图册](flight.pdf)\n\n![试听](wind.wav)\n\n[报告](report.pdf)和[短片](clip.mp4)\n\n![图片](photo.png)\n\n|名称|\n|---|\n|航线|\n\n![演示](flight.MP4?t=1)";
  el.innerHTML = renderToStaticMarkup(
    createElement(MobileRow, { row: { id: "files", mode: "assistant", text } }),
  );
  const parts = el.querySelectorAll(".assistantBubble, .readerPlayer");
  expect(parts).toHaveLength(4);
  expect(parts[0]?.textContent).toBe("看网页和图册");
  expect(parts[1]?.getAttribute("data-media")).toBe("audio");
  expect(parts[2]?.textContent).toContain("报告和短片");
  expect(el.querySelector(".richFigure")).toBeTruthy();
  expect(el.querySelector("table")).toBeTruthy();
  expect(el.querySelector(".assistantBubble :is(.richFigure, table)")).toBeNull();
  expect(parts[3]?.getAttribute("data-media")).toBe("video");
  expect(el.querySelector(".assistantBubble .readerPlayer")).toBeNull();
});

test("普通文件引用和附件与助理正文共用气泡", () => {
  const el = document.createElement("div");
  el.innerHTML = renderToStaticMarkup(
    createElement(MobileRow, {
      row: {
        id: "files",
        mode: "assistant",
        text: "请看[图册](flight.pdf)和[源码](flight.js#L3)。",
        attachments: [{ id: "doc", name: "flight.pdf", kind: "file" }],
      },
    }),
  );
  expect(el.querySelectorAll(".assistantBubble")).toHaveLength(1);
  expect(el.querySelector(".assistantBubble [title='flight.pdf']")).toBeTruthy();
  expect(el.querySelector(".assistantBubble button[data-mention-kind=file]")?.textContent).toBe(
    "flight.pdf",
  );
});

test("新到的开发正文在可见时逐步显示，重新打开时直接显示完整已有内容", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const { act } = await import("react");
  const { createRoot } = await import("react-dom/client");
  const element = document.createElement("div");
  const root = createRoot(element);
  const text = "欢迎回来，我们已经整理好了周末行程。";
  const render = (firstReply: boolean, key: string) =>
    act(() =>
      root.render(
        createElement(MobileRow, {
          key,
          firstReply,
          row: {
            id: "reply",
            mode: "coding",
            running: true,
            items: [{ id: "text", kind: "markdown", text }],
          },
        }),
      ),
    );
  try {
    await render(false, "measure");
    expect(element.textContent).toContain(text);
    await render(true, "measure");
    expect(element.textContent).toContain("欢");
    expect(element.textContent).not.toContain(text);
    await render(false, "reopen");
    expect(element.textContent).toContain(text);
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

test("子会话前隐藏页脚，结束后复制整轮助手正文", async () => {
  const { createRoot } = await import("react-dom/client");
  const { flushSync } = await import("react-dom");
  const postMessage = vi.fn();
  vi.stubGlobal("webkit", { messageHandlers: { reader: { postMessage } } });
  const el = document.createElement("div");
  const root = createRoot(el);
  try {
    const render = (footerMarkdown: string, running = false) =>
      flushSync(() =>
        root.render(
          createElement(MobileRow, {
            row: {
              id: "turn",
              mode: "coding",
              items: [{ id: "m", kind: "markdown", text: "结论" }],
              running,
              footerMarkdown,
            },
          }),
        ),
      );
    render("");
    expect(el.querySelector(".turnFooter")).toBeNull();
    const text = "准备工作\n\n结论";
    render(text, true);
    expect(el.querySelector(".turnFooter")).toBeNull();
    render(text);
    expect(el.querySelectorAll(".turnFooter")).toHaveLength(1);
    el.querySelector<HTMLButtonElement>(".turnFooterCopy")?.click();
    expect(postMessage).toHaveBeenCalledWith({ action: "copy", value: text });
  } finally {
    root.unmount();
    vi.unstubAllGlobals();
  }
});
