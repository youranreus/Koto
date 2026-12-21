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
