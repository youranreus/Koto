// @vitest-environment jsdom
import { DesignProvider } from "@koto/design";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { RichMarkdown } from "./rich-content.tsx";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

describe("RichMarkdown file context menu", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });

  it("opens custom ContextMenu on right-click and invokes onRevealFile for Finder", () => {
    const container = document.createElement("div");
    document.body.appendChild(container);
    const root = createRoot(container);
    const onOpenFile = vi.fn();
    const onRevealFile = vi.fn();

    act(() => {
      root.render(
        createElement(
          DesignProvider,
          null,
          createElement(RichMarkdown, {
            text: "产物：[KotoMac.app](apps/desktop/dist/KotoMac.app)",
            callbacks: {
              sessionKind: "coding",
              onOpenFile,
              onRevealFile,
            },
          }),
        ),
      );
    });

    const pill = container.querySelector<HTMLButtonElement>(
      "button[title='apps/desktop/dist/KotoMac.app']",
    );
    expect(pill).toBeTruthy();

    act(() => {
      pill?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 40,
          clientY: 50,
        }),
      );
    });

    const items = [...document.body.querySelectorAll<HTMLElement>('[role="menuitem"]')];
    const finderItem = items.find((el) => el.textContent?.includes("用 Finder 打开"));
    expect(finderItem).toBeTruthy();
    expect(items.some((el) => el.textContent?.includes("打开文件"))).toBe(true);
    expect(items.some((el) => el.textContent?.includes("复制路径"))).toBe(true);

    act(() => {
      finderItem?.click();
    });

    expect(onRevealFile).toHaveBeenCalledWith({
      href: "apps/desktop/dist/KotoMac.app",
      path: "apps/desktop/dist/KotoMac.app",
      line: undefined,
      label: "apps/desktop/dist/KotoMac.app",
    });
    expect(onOpenFile).not.toHaveBeenCalled();

    act(() => root.unmount());
  });
});

it("routes explicit image sources through an authorized reader without direct network requests", () => {
  const container = document.createElement("div");
  const root = createRoot(container);
  const renderMedia = vi.fn((src: string) => src);
  act(() =>
    root.render(
      createElement(RichMarkdown, {
        text: "![a](../pic.png) ![b](file:///tmp/b.jpg) ![c](https://example.org/c.png) ![d](~/d.jpg) ![e](javascript:alert) ![f](//example.org/f.png)",
        callbacks: { sessionKind: "coding", renderMedia },
      }),
    ),
  );
  expect(renderMedia.mock.calls.map(([src]) => src)).toEqual([
    "../pic.png",
    "file:///tmp/b.jpg",
    "https://example.org/c.png",
    "~/d.jpg",
  ]);
  expect(container.querySelector("img")).toBeNull();
  act(() => root.unmount());
});

it("keeps visible code expanded through completion and preserves earlier paragraphs", () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const text = "段落\n\n```ts\n" + "const a = 1;\n".repeat(18);
  const render = (source: string, streaming: boolean) =>
    act(() =>
      root.render(
        createElement(RichMarkdown, {
          text: source,
          streaming,
          callbacks: { sessionKind: "coding" },
        }),
      ),
    );
  render(text, true);
  const p = host.querySelector("p");
  const pre = host.querySelector("pre");
  render(text + "```\n\n后续", true);
  render(text + "```\n\n后续文字", false);
  expect(host.querySelector("p")).toBe(p);
  expect(host.querySelector("pre")).toBe(pre);
  expect(host.querySelector(".codeBlock")?.getAttribute("data-collapsed")).toBe("false");
  act(() => root.unmount());
});

it("keeps earlier syntax colors and nodes while another code line streams in", async () => {
  const host = document.createElement("div");
  const root = createRoot(host);
  const render = (code: string) =>
    act(() =>
      root.render(
        createElement(RichMarkdown, {
          text: "```ts\n" + code,
          streaming: true,
          callbacks: { sessionKind: "coding" },
        }),
      ),
    );
  const code = "const x = 1;";
  render(code);
  await vi.waitFor(
    async () => {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });
      expect(host.querySelector("pre code span")).toBeTruthy();
    },
    { timeout: 4000 },
  );
  const colored = host.querySelector("pre code span");
  render(code + "\nconst y = 2;");
  expect(host.querySelector("pre code span")).toBe(colored);
  expect(host.querySelector("pre code")?.textContent).toBe(code + "\nconst y = 2;");
  act(() => root.unmount());
});

import { BrowserActions } from "./rich-content.tsx";

it("offers installed browsers on ordinary web links, keeping loopback services out", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const open = vi.fn();
  const list = vi.fn(async () => ["com.apple.Safari"]);
  await act(async () =>
    root.render(
      createElement(
        DesignProvider,
        null,
        createElement(
          BrowserActions.Provider,
          { value: { open, list } },
          createElement(RichMarkdown, {
            text: "[官网](https://example.org) [服务](http://127.0.0.1:8080)",
            callbacks: { sessionKind: "coding" },
          }),
        ),
      ),
    ),
  );
  const buttons = host.querySelectorAll("button");
  const menu = async (i: number) =>
    act(async () => {
      buttons[i]?.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true }));
    });
  await menu(1);
  expect(list).not.toHaveBeenCalled();
  await menu(0);
  const safari = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((item) =>
    item.textContent?.includes("Safari"),
  );
  expect(safari).toBeTruthy();
  act(() => safari?.click());
  expect(open).toHaveBeenCalledWith("https://example.org", "com.apple.Safari");
  act(() => root.unmount());
  host.remove();
});
