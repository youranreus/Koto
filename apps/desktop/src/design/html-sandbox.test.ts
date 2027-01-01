// @vitest-environment jsdom

import { DesignProvider } from "@koto/design";
import { act } from "react";
import { jsx } from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { SandboxedHtmlPreview } from "./html-sandbox.tsx";
import { RichMarkdown } from "./rich-content.tsx";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
it("renders completed HTML code only on request", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const open = vi.fn();
  const render = (streaming: boolean) =>
    act(() =>
      root.render(
        jsx(DesignProvider, {
          children: jsx(RichMarkdown, {
            text: "```html\n<button>Hi</button>\n```",
            callbacks: { sessionKind: "coding", onOpenHtml: open },
            streaming,
          }),
        }),
      ),
    );
  render(true);
  expect(container.querySelector(".codePillPreviewBtn")).toBeNull();
  render(false);
  expect(open).not.toHaveBeenCalled();
  container.querySelector<HTMLButtonElement>(".codePillPreviewBtn")?.click();
  expect(open).toHaveBeenCalledOnce();
  act(() => root.unmount());
});
it("ignores unrelated frames and stale IDs, keeps the document when theme changes, revokes on stop", async () => {
  const url = "koto-html://test/index.html";
  const html = vi.fn().mockResolvedValue(url);
  vi.stubGlobal("koto", { html });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const onEscape = vi.fn();
  const render = async (theme: "light" | "dark", stopped = false) =>
    act(async () =>
      root.render(
        jsx(DesignProvider, {
          children: jsx(SandboxedHtmlPreview, {
            title: "Demo",
            html: "<p>A</p>",
            surface: "inline",
            theme,
            stopped,
            showSource: false,
            runId: 1,
            onEscapeFromFrame: onEscape,
            onToggleSource: vi.fn(),
            onStop: vi.fn(),
            onRefresh: vi.fn(),
          }),
        }),
      ),
    );
  await render("light");
  const frame = document.querySelector("iframe");
  expect(frame?.src).toBe(url);
  expect(frame?.sandbox?.toString() ?? frame?.getAttribute("sandbox")).toBe("allow-scripts");
  function message(id: string, source: Window | null) {
    window.dispatchEvent(
      new MessageEvent("message", {
        source,
        origin: "null",
        data: { id, type: "koto-html-escape" },
      }),
    );
  }
  message("test", window);
  message("stale", frame?.contentWindow ?? null);
  expect(onEscape).not.toHaveBeenCalled();
  message("test", frame?.contentWindow ?? null);
  expect(onEscape).toHaveBeenCalledOnce();
  await render("dark");
  expect(html).toHaveBeenCalledOnce();
  await render("dark", true);
  expect(html).toHaveBeenCalledWith({ kind: "close", url });
  expect(document.querySelector("iframe")).toBeNull();
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

import { ProjectHtml } from "../desktop/project-html.tsx";

it("keeps the active project document on unrelated changes until a new version loads", async () => {
  const html = vi
    .fn()
    .mockResolvedValueOnce("koto-html://one/index.html")
    .mockResolvedValue("koto-html://two/index.html");
  vi.stubGlobal("koto", { html });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  const render = async (tick: number, source: string) =>
    act(async () =>
      root.render(
        jsx(DesignProvider, {
          children: jsx(ProjectHtml, {
            path: "index.html",
            theme: "light",
            tick,
            read: async () => ({
              kind: "html",
              payload: { title: "Doc", html: source, resources: [] },
            }),
            onSource: vi.fn(),
          }),
        }),
      ),
    );
  await render(1, "first");
  await render(2, "first");
  expect(html).toHaveBeenCalledOnce();
  await render(3, "second");
  expect(document.querySelectorAll("iframe")).toHaveLength(2);
  act(() => document.querySelectorAll("iframe")[1]?.dispatchEvent(new Event("load")));
  expect(document.querySelector("iframe")?.src).toBe("koto-html://two/index.html");
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

import { AssistantHtmlPanel } from "./rich-content.tsx";

it("expands a PA page with the original assets in the workbench", async () => {
  const html = vi.fn().mockResolvedValue("koto-html://one/index.html");
  vi.stubGlobal("koto", { html });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const payload = {
    title: "Demo",
    html: "<img src='a.png'>",
    entry: "work/a.html",
    resources: [{ path: "work/a.png", mimeType: "image/png", base64: "QQ==" }],
  };
  await act(async () =>
    root.render(
      jsx(DesignProvider, {
        children: jsx(AssistantHtmlPanel, { payload, theme: "light", close: vi.fn() }),
      }),
    ),
  );
  expect(container.querySelector("[data-html-workbench-tab]")).toBeTruthy();
  expect(html).toHaveBeenCalledWith({ kind: "open", payload, theme: "light" });
  act(() => root.unmount());
  vi.unstubAllGlobals();
});

import { snapshotRenderer } from "./inline-snapshot.tsx";
import { renderGroupedRow } from "./message-views.tsx";

it("renders a published page despite collapsed tools, retries after reconnect, keeps the frame and expands the same resources", async () => {
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  const html = vi.fn().mockResolvedValue("koto-html://demo/index.html");
  vi.stubGlobal("koto", { html });
  const payload = {
    title: "图",
    html: "<p>图</p>",
    resources: [{ path: "a.css", mimeType: "text/css", base64: "" }],
  };
  const snapshot = { snapshotId: "c".repeat(64), title: payload.title, height: 451 };
  const files = vi.fn().mockRejectedValueOnce(Error()).mockResolvedValue({ kind: "html", payload });
  const open = vi.fn();
  const target = { targetKey: "key", scope: "side", sessionId: "side1" };
  const render = (online: boolean, theme: "light" | "dark" = "light") =>
    act(async () => {
      const callbacks = {
        sessionKind: "coding" as const,
        collapseToolCalls: true,
        onOpenHtml: open,
        renderHTML: snapshotRenderer(files, target, theme, online),
      };
      const row = renderGroupedRow(
        {
          type: "markdown",
          id: "md:p",
          count: 1,
          item: { id: "p", kind: "markdown", text: "图", startMs: 1, htmlSnapshot: snapshot },
        },
        "s",
        "t",
        {},
        vi.fn(),
        15,
        callbacks,
      );
      root.render(jsx(DesignProvider, { children: row }));
    });
  await render(false);
  expect(container.textContent).toContain("重试");
  await render(true);
  expect(files).toHaveBeenCalledWith({
    ...target,
    kind: "snapshot",
    snapshotId: snapshot.snapshotId,
  });
  const frame = container.querySelector("iframe");
  expect(frame?.parentElement?.style.height).toBe("451px");
  await render(true, "dark");
  expect(container.querySelector("iframe")).toBe(frame);
  expect(html).toHaveBeenCalledOnce();
  const click = (text: string) =>
    act(async () => {
      Array.from(container.querySelectorAll("button"))
        .find((b) => b.textContent?.includes(text))
        ?.click();
    });
  await click("展开");
  expect(open).toHaveBeenCalledWith(payload);
  await click("停止");
  expect(container.querySelector("iframe")).toBeNull();
  await click("刷新");
  expect(container.querySelector("iframe")).toBeTruthy();
  await click("查看源码");
  expect(container.querySelector("code")?.textContent).toBe(payload.html);
  expect(files).toHaveBeenCalledTimes(2);
  act(() => root.unmount());
  vi.unstubAllGlobals();
});
