// @vitest-environment jsdom
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { type CodingTurn, CodingTurnView } from "./message-views.tsx";

function read(items: CodingTurn["items"], userText = "开始") {
  const root = document.createElement("div");
  root.innerHTML = renderToStaticMarkup(
    createElement(CodingTurnView, {
      sessionId: "session",
      turn: { id: "turn", userTimestampMs: 1, userText, items, isGenerating: false },
      callbacks: { sessionKind: "coding" },
      agentFontSize: 14,
      foldOverrides: {},
      onToggleFold: () => {},
      isLatestTurn: true,
    }),
  );
  return root;
}
test("用户与回复按 GFM 区分分隔线、下划标题和围栏", () => {
  const text = "适配器\n\n---\n\n标题\n---\n\n~~~ts\n---\n~~~\n\n<script>alert(1)</script>";
  const root = read([{ kind: "markdown", id: "reply", startMs: 1, text }], text);
  expect(root.querySelectorAll("hr")).toHaveLength(2);
  expect(root.querySelectorAll("h2")).toHaveLength(2);
  expect(root.querySelectorAll("pre code")).toHaveLength(2);
  expect(root.querySelector("script")).toBeNull();
});
test("结束和重新打开时正文隔开探索、文件、浏览器和不同服务", () => {
  const tool = (
    kind: "read" | "command" | "edit" | "browser" | "mcp",
    id: string,
    mcpServer?: string,
  ) => ({ kind, id, mcpServer, startMs: 1, label: id, status: "done" as const });
  const root = read([
    tool("read", "A"),
    tool("command", "B"),
    { kind: "markdown", id: "m", text: "中间说明", startMs: 1 },
    tool("read", "C"),
    tool("edit", "D"),
    tool("browser", "E"),
    tool("mcp", "F", "one"),
    tool("mcp", "G", "two"),
    { kind: "markdown", id: "n", text: "完成", startMs: 1 },
  ]);
  expect(root.textContent).toContain("中间说明");
  expect(root.textContent).toContain("完成");
  expect(root.querySelectorAll("p")).toHaveLength(3);
});
test("公式闭合后才显示数学排版，代码保留语言和原文", () => {
  const reply = (text: string) => read([{ id: "1", kind: "markdown", text, startMs: 1 }]);
  expect(reply("$$\nx^2").textContent).toContain("$$");
  expect(reply("$$\nx^2\n$$").querySelector("math")).toBeTruthy();
  expect(reply("$x^2$").querySelector("math")).toBeTruthy();
  expect(reply("~~~ts\nconst x").textContent).toContain("ts");
  expect(reply("~~~mermaid\ngraph TD").querySelector("pre")?.textContent).toBe("graph TD");
});
test("用户、正文和文件预览的公式和列表不受链接切分影响", () => {
  const text = "- [x] [输入](src/app.ts#L4) $x^2$\n- 输出\n\n> **完成**";
  const root = read([{ kind: "markdown", id: "reply", startMs: 1, text }], text);
  expect(root.querySelectorAll("math")).toHaveLength(2);
  expect(root.querySelectorAll("li")).toHaveLength(4);
  expect(root.querySelectorAll("blockquote strong")).toHaveLength(2);
});
