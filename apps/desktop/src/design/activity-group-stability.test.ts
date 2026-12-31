// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  type ActivityTurnItem,
  TAIL_STATUS_ENTER_DELAY_MS,
  TAIL_STATUS_MIN_DWELL_MS,
  type TurnItem,
} from "./conversation-engine.ts";
import { type CodingTurn, CodingTurnView } from "./message-views.tsx";

function search(id: string, status: "done" | "running", subLabel = `rg ${id}`): ActivityTurnItem {
  return {
    id,
    kind: "search",
    label: subLabel,
    subLabel,
    status,
    startMs: 1000,
    ...(status === "done" ? { completedAtMs: 1017 } : {}),
  };
}

function cmd(id: string, label: string, status: "done" | "running" = "done"): ActivityTurnItem {
  return {
    id,
    kind: "command",
    label,
    status,
    startMs: 1000,
    ...(status === "done" ? { completedAtMs: 1050 } : {}),
  };
}

function mountTurn() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const toggleCalls: Array<{ key: string; next: boolean }> = [];

  const render = (opts: {
    items: TurnItem[];
    isGenerating?: boolean;
    collapseToolCalls?: boolean;
    foldOverrides?: Record<string, boolean>;
  }) => {
    const turn: CodingTurn = {
      id: "turn-1",
      userTimestampMs: 1000,
      userText: "排查闪烁",
      items: opts.items,
      isGenerating: opts.isGenerating ?? true,
    };
    act(() => {
      root.render(
        createElement(CodingTurnView, {
          sessionId: "sess-1",
          turn,
          foldOverrides: opts.foldOverrides ?? {},
          onToggleFold: (key, next) => toggleCalls.push({ key, next }),
          agentFontSize: 15,
          callbacks: {
            sessionKind: "coding",
            ...(opts.collapseToolCalls ? { collapseToolCalls: true } : {}),
          },
        }),
      );
    });
  };

  const unmount = () => {
    act(() => {
      root.unmount();
    });
    container.remove();
  };

  return { container, render, unmount, toggleCalls };
}

describe("CodingTurnView: activity group ledger stability & tail status hysteresis (ADR 0027)", () => {
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-31T08:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false;
  });

  test("collapsed group keeps static ledger header and suppresses 17ms search flash in tail status", () => {
    const base: TurnItem[] = [
      search("s1", "done"),
      search("s2", "done"),
      cmd("c1", "git status"),
      cmd("c2", "git diff"),
      cmd("c3", "pnpm test"),
    ];
    const mounted = mountTurn();
    try {
      mounted.render({ items: base, collapseToolCalls: true });

      const header = () => mounted.container.querySelector(".activityGroupHeader .stepLabelInline");
      const tailBtn = () =>
        mounted.container.querySelector<HTMLButtonElement>("button.tailStatusRow");
      const tailText = () => mounted.container.querySelector(".tailStatusRow .tailStatusText");

      expect(header()?.textContent).toBe("已探索2 次搜索, 已运行 3 条命令");
      expect(header()?.classList.contains("shimmerText")).toBe(false);
      expect(tailBtn()?.disabled).toBe(true);
      expect(tailText()?.textContent).toBe("正在规划下一步");

      const initialTailBtn = tailBtn();
      const initialTailText = tailText();

      // 3rd search starts and runs for only 17ms
      mounted.render({
        items: [
          ...base,
          search("s3", "running", "rg -n 'fake|supportsFastMode|Codex' apps/machine/src/harness/"),
        ],
        collapseToolCalls: true,
      });

      // Header stays static at 2 settled searches (no jump to shimmering "正在探索")
      expect(header()?.textContent).toBe("已探索2 次搜索, 已运行 3 条命令");
      expect(header()?.classList.contains("shimmerText")).toBe(false);
      // Tail stays on "正在规划下一步" with the exact same DOM node
      expect(tailText()?.textContent).toBe("正在规划下一步");
      expect(tailBtn()).toBe(initialTailBtn);
      expect(tailText()).toBe(initialTailText);

      // 17ms later the search finishes: ledger calmly increments 2 -> 3 with zero flash
      act(() => {
        vi.advanceTimersByTime(17);
      });
      mounted.render({
        items: [...base, search("s3", "done")],
        collapseToolCalls: true,
      });

      expect(header()?.textContent).toBe("已探索3 次搜索, 已运行 3 条命令");
      expect(header()?.classList.contains("shimmerText")).toBe(false);
      expect(tailText()?.textContent).toBe("正在规划下一步");
      expect(tailBtn()).toBe(initialTailBtn);
    } finally {
      mounted.unmount();
    }
  });

  test("long tool crosses 120ms enter delay, keeps the same tail DOM node, holds 250ms dwell, and clicks to expand", () => {
    const base: TurnItem[] = [search("s1", "done"), cmd("c1", "git status")];
    const mounted = mountTurn();
    try {
      mounted.render({ items: base, collapseToolCalls: true });

      const tailBtnBefore =
        mounted.container.querySelector<HTMLButtonElement>("button.tailStatusRow");
      const tailSpanBefore = mounted.container.querySelector(".tailStatusRow .tailStatusText");
      expect(tailSpanBefore?.textContent).toBe("正在规划下一步");

      // Long search starts
      mounted.render({
        items: [...base, search("s2", "running", "rg -n long-running-query apps/desktop")],
        collapseToolCalls: true,
      });

      // Before 120ms: still planning
      act(() => {
        vi.advanceTimersByTime(TAIL_STATUS_ENTER_DELAY_MS - 20);
      });
      expect(mounted.container.querySelector(".tailStatusRow .tailStatusText")?.textContent).toBe(
        "正在规划下一步",
      );

      // At 120ms: promotes to running tool on the EXACT same DOM nodes
      act(() => {
        vi.advanceTimersByTime(20);
      });
      const tailBtnActive =
        mounted.container.querySelector<HTMLButtonElement>("button.tailStatusRow");
      const tailSpanActive = mounted.container.querySelector(".tailStatusRow .tailStatusText");
      expect(tailBtnActive).toBe(tailBtnBefore);
      expect(tailSpanActive).toBe(tailSpanBefore);
      expect(tailBtnActive?.disabled).toBe(false);
      expect(tailSpanActive?.textContent).toBe("正在搜索 rg -n long-running-query apps/desktop");

      // Clicking the active tail row expands its collapsed group
      act(() => {
        tailBtnActive?.click();
      });
      expect(mounted.toggleCalls).toEqual([{ key: "sess-1::turn-1::ag:s1", next: true }]);

      // Tool completes 10ms after promotion -> stays visible for remaining 240ms dwell
      act(() => {
        vi.advanceTimersByTime(10);
      });
      mounted.render({
        items: [...base, search("s2", "done")],
        collapseToolCalls: true,
      });
      expect(mounted.container.querySelector(".tailStatusRow .tailStatusText")?.textContent).toBe(
        "正在搜索 rg -n long-running-query apps/desktop",
      );

      // After 250ms total dwell -> cleanly falls back to planning without remounting DOM
      act(() => {
        vi.advanceTimersByTime(TAIL_STATUS_MIN_DWELL_MS - 10);
      });
      expect(mounted.container.querySelector("button.tailStatusRow")).toBe(tailBtnBefore);
      expect(mounted.container.querySelector(".tailStatusRow .tailStatusText")?.textContent).toBe(
        "正在规划下一步",
      );
      expect(
        mounted.container.querySelector<HTMLButtonElement>("button.tailStatusRow")?.disabled,
      ).toBe(true);
    } finally {
      mounted.unmount();
    }
  });

  test("streaming prose or manual expand immediately interrupts tail dwell without waiting 250ms", () => {
    const base: TurnItem[] = [search("s1", "done"), cmd("c1", "git status")];
    const mounted = mountTurn();
    try {
      mounted.render({ items: base, collapseToolCalls: true });
      mounted.render({
        items: [...base, search("s2", "running", "rg slow")],
        collapseToolCalls: true,
      });
      act(() => {
        vi.advanceTimersByTime(TAIL_STATUS_ENTER_DELAY_MS);
      });
      expect(mounted.container.querySelector(".tailStatusRow .tailStatusText")?.textContent).toBe(
        "正在搜索 rg slow",
      );

      // Tool completes -> now dwelling
      act(() => {
        vi.advanceTimersByTime(10);
      });
      mounted.render({
        items: [...base, search("s2", "done")],
        collapseToolCalls: true,
      });
      expect(mounted.container.querySelector(".tailStatusRow .tailStatusText")?.textContent).toBe(
        "正在搜索 rg slow",
      );

      // Prose starts streaming 20ms into dwell -> immediately suppresses tail status
      act(() => {
        vi.advanceTimersByTime(20);
      });
      mounted.render({
        items: [
          ...base,
          search("s2", "done"),
          { id: "md1", kind: "markdown", text: "找到根因了", streaming: true, startMs: 1200 },
        ],
        collapseToolCalls: true,
      });
      expect(mounted.container.querySelector(".tailStatusRow")).toBeNull();
    } finally {
      mounted.unmount();
    }
  });

  test("live preview (stepPeek) keeps static ledger header, deduplicates running tail, and keeps planning in-group", () => {
    const base: TurnItem[] = [search("s1", "done"), cmd("c1", "git status")];
    const mounted = mountTurn();
    try {
      // Inter-tool pause with stepPeek visible (collapseToolCalls: false)
      mounted.render({ items: base, collapseToolCalls: false });
      expect(
        mounted.container.querySelector(".activityGroupHeader .stepLabelInline")?.textContent,
      ).toBe("已探索1 次搜索, 已运行 1 条命令");
      expect(
        mounted.container.querySelector('[data-step-peek="true"] [data-tail-status="in-group"]')
          ?.textContent,
      ).toBe("正在规划下一步");
      expect(mounted.container.querySelector("button.tailStatusRow")).toBeNull();

      // New tool starts inside stepPeek: header stays static ledger, no duplicate tail row below
      mounted.render({
        items: [...base, search("s2", "running", "rg inside-peek")],
        collapseToolCalls: false,
      });
      const header = mounted.container.querySelector(".activityGroupHeader .stepLabelInline");
      expect(header?.textContent).toBe("已探索1 次搜索, 已运行 1 条命令");
      expect(header?.classList.contains("shimmerText")).toBe(false);
      expect(
        mounted.container.querySelector('[data-step-peek="true"] .shimmerText')?.textContent,
      ).toContain("rg inside-peek");
      expect(mounted.container.querySelector("button.tailStatusRow")).toBeNull();
    } finally {
      mounted.unmount();
    }
  });

  test("group with zero settled tools still renders shimmering loadingAction header", () => {
    const mounted = mountTurn();
    try {
      mounted.render({
        items: [search("s1", "running", "rg first"), search("s2", "running", "rg second")],
        collapseToolCalls: true,
      });
      const header = mounted.container.querySelector(".activityGroupHeader .stepLabelInline");
      expect(header?.textContent).toBe("正在探索");
      expect(header?.classList.contains("shimmerText")).toBe(true);
    } finally {
      mounted.unmount();
    }
  });
});
