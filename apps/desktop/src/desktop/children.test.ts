// @vitest-environment jsdom
import { DesignProvider } from "@koto/design";
import type { SubagentDetail, SubagentSummary } from "@koto/protocol";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DesktopBridge, View } from "../access.ts";
import { ChildProvider, ChildTree } from "./children.tsx";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  if (!globalThis.ResizeObserver) {
    globalThis.ResizeObserver = class {
      observe() {}
      unobserve() {}
      disconnect() {}
    };
  }
});

describe("ChildProvider & ChildDialog", () => {
  let host: HTMLDivElement | null = null;
  let root: ReturnType<typeof createRoot> | null = null;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    host?.remove();
    host = null;
    root = null;
  });

  it("opens ChildDialog cleanly even when ChildProvider mounts above DesignProvider", async () => {
    const parentSummary: SubagentSummary = {
      sessionId: "s1",
      threadId: "th-parent",
      turnId: "t1",
      afterSeq: 1,
      firstChunk: 0,
      title: "Frontend Flow Researcher",
      status: "completed",
      startedAt: "2026-12-31T03:00:00.000Z",
      endedAt: "2026-12-31T03:01:00.000Z",
      preview: "已完成前端展示流程调研",
      stepCount: 3,
      childCount: 1,
    };
    const nestedSummary: SubagentSummary = {
      sessionId: "s1",
      threadId: "th-nested",
      parentThreadId: "th-parent",
      turnId: "t1",
      afterSeq: 1,
      firstChunk: 0,
      title: "CSS Auditor",
      status: "completed",
      startedAt: "2026-12-31T03:00:10.000Z",
      endedAt: "2026-12-31T03:00:40.000Z",
    };
    const detail: SubagentDetail = {
      summary: parentSummary,
      description: "调研前端流程",
      partial: false,
      items: [
        { id: "m1", kind: "text", text: "[项目](https://example.org) [文件](src/a.ts#L2-L4)" },
      ],
    };

    const subagents = vi.fn(async (params: { threadId?: string }) =>
      params.threadId ? detail : [parentSummary, nestedSummary],
    );
    const bridge = { subagents } as unknown as DesktopBridge;
    const view = {
      sessionId: "s1",
      targetKey: "local",
      connected: true,
      detail: "ready",
      turnActive: false,
      rows: [],
    } as unknown as View;

    const onOpenLink = vi.fn();
    const onOpenFile = vi.fn();
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);

    await act(async () => {
      // Mirrors apps/desktop/src/desktop/desktop.tsx where ChildProvider wraps DesignDesktop/DesignProvider.
      root?.render(
        createElement(
          ChildProvider,
          {
            view,
            bridge,
            visible: true,
            callbacks: { sessionKind: "coding", onOpenFile, onOpenLink },
          },
          createElement(DesignProvider, null, createElement(ChildTree)),
        ),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const row = host.querySelector<HTMLButtonElement>(".childRow");
    expect(row).not.toBeNull();

    await act(async () => {
      row?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    const dialog = document.body.querySelector<HTMLElement>(".childDialog");
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector(".childHeaderTitle")?.textContent).toBe(
      "Frontend Flow Researcher",
    );
    expect(dialog?.querySelector(".childDialogIconBtn")).not.toBeNull();
    expect(dialog?.querySelector(".childCard")).not.toBeNull();
    const buttons = [...dialog!.querySelectorAll("button")];
    await act(async () => buttons.find((b) => b.textContent === "项目")?.click());
    expect(onOpenLink).toHaveBeenCalledWith("https://example.org", "https://example.org");
    await act(async () => buttons.find((b) => b.textContent?.includes("文件"))?.click());
    expect(onOpenFile).toHaveBeenCalledWith(
      expect.objectContaining({ href: "src/a.ts#L2-L4", line: 2 }),
    );
  });
});
