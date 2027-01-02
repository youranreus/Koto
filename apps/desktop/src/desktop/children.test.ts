// @vitest-environment jsdom
import { DesignProvider } from "@koto/design";
import type { SubagentDetail, SubagentSummary } from "@koto/protocol";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { DesktopBridge, View } from "../access.ts";
import { ChildPane, ChildProvider, ChildTree } from "./children.tsx";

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

describe("ChildProvider & ChildPane", () => {
  let host: HTMLDivElement | null = null;
  let root: ReturnType<typeof createRoot> | null = null;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    vi.useRealTimers();
    host?.remove();
    host = null;
    root = null;
  });

  it("opens the requested workbench child and routes file and web links", async () => {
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
      machineId: "m",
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

    const onOpen = vi.fn();
    const target = { machineId: "m", sessionId: "s1", threadId: "th-parent" };
    const render = (open: boolean) =>
      act(async () => {
        root?.render(
          createElement(
            ChildProvider,
            {
              view,
              bridge,
              visible: true,
              onOpen,
              callbacks: { sessionKind: "coding", onOpenFile, onOpenLink },
            },
            createElement(
              DesignProvider,
              null,
              createElement(ChildTree),
              open && createElement(ChildPane, { view, bridge, target }),
            ),
          ),
        );
      });
    await render(false);

    const row = host.querySelector<HTMLButtonElement>(".childRow");
    expect(row).not.toBeNull();

    await act(async () => {
      row?.click();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(onOpen).toHaveBeenCalledWith(target, parentSummary.title);
    expect(subagents).toHaveBeenCalledTimes(1);
    await render(true);
    const dialog = host.querySelector<HTMLElement>(".childPane");
    expect(dialog).not.toBeNull();
    expect(dialog?.querySelector(".childHeaderTitle")?.textContent).toBe(
      "Frontend Flow Researcher",
    );
    expect(host.querySelector('[role="dialog"]')).toBeNull();
    expect(dialog?.querySelector(".childCard")).not.toBeNull();
    const buttons = [...dialog!.querySelectorAll("button")];
    await act(async () => buttons.find((b) => b.textContent === "项目")?.click());
    expect(onOpenLink).toHaveBeenCalledWith("https://example.org", "https://example.org", "s1");
    await act(async () => buttons.find((b) => b.textContent?.includes("文件"))?.click());
    expect(onOpenFile).toHaveBeenCalledWith(
      expect.objectContaining({ href: "src/a.ts#L2-L4", line: 2 }),
    );
  });

  it("keeps reading late output after completion only while visible", async () => {
    vi.useFakeTimers();
    const target = { machineId: "m", sessionId: "late", threadId: "A" };
    const detail: SubagentDetail = {
      summary: {
        ...target,
        turnId: "t",
        afterSeq: 1,
        firstChunk: 0,
        title: "调研",
        status: "completed",
        startedAt: new Date().toISOString(),
      },
      partial: true,
      items: [],
    };
    const read = vi
      .fn()
      .mockResolvedValueOnce(detail)
      .mockResolvedValue({
        ...detail,
        partial: false,
        items: [{ id: "final", kind: "text", text: "最终结果" }],
      });
    const bridge = { subagents: read } as unknown as DesktopBridge;
    const view = {
      ...target,
      targetKey: "local",
      connected: true,
      detail: "ready",
    } as unknown as View;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(
        createElement(DesignProvider, null, createElement(ChildPane, { target, view, bridge })),
      );
    });
    const initial = host.textContent;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    expect(host.textContent).toContain("最终结果");
    expect(initial).toContain("执行记录不完整");
    expect(initial).not.toContain("暂无执行记录");
    await act(async () => root?.render(null));
    read.mockClear();
    await vi.advanceTimersByTimeAsync(4000);
    expect(read).not.toHaveBeenCalled();
  });

  it("drops late reads and retries a mismatched response without losing offline content", async () => {
    const target = { machineId: "m", sessionId: "owner", threadId: "A" };
    const detail = (text: string, threadId = "A"): SubagentDetail => ({
      summary: {
        ...target,
        threadId,
        turnId: "t",
        afterSeq: 1,
        firstChunk: 0,
        title: "调研",
        status: "running",
        startedAt: new Date().toISOString(),
      },
      partial: false,
      items: [{ id: "same", kind: "text", text }],
    });
    const stale = Promise.withResolvers<SubagentDetail>();
    const read = vi
      .fn()
      .mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce(detail("可读缓存"))
      .mockResolvedValueOnce(detail("另一任务", "B"))
      .mockResolvedValueOnce(detail("新结果"));
    const bridge = { subagents: read } as unknown as DesktopBridge;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    const render = (connected: boolean) =>
      act(async () => {
        const view = {
          ...target,
          targetKey: "local",
          connected,
          detail: "ready",
        } as unknown as View;
        root?.render(
          createElement(DesignProvider, null, createElement(ChildPane, { target, view, bridge })),
        );
      });
    await render(true);
    await render(false);
    await render(true);
    await act(async () => stale.resolve(detail("旧数据")));
    await render(false);
    expect(host.textContent).toContain("可读缓存");
    expect(host.textContent).not.toContain("旧数据");
    await render(true);
    expect(host.textContent).not.toContain("另一任务");
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent === "重试");
    expect(retry).toBeDefined();
    await act(async () => retry?.click());
    expect(host.textContent).toContain("新结果");
    expect(host.textContent).not.toContain("可读缓存");
  });
});
