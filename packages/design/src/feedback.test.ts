// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  CascadeMenu,
  ContextMenu,
  CopyButton,
  DesignProvider,
  DropdownMenu,
  HoverTip,
  StatusBanner,
  ToastStack,
  TooltipGroup,
} from "./index.tsx";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

function mount(node: React.ReactElement) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(createElement(DesignProvider, { theme: "light" }, node));
  });
  return {
    host,
    unmount() {
      act(() => root.unmount());
      host.remove();
    },
  };
}

function ToastHarness({ onUndo }: { onUndo: () => void }) {
  const [items, setItems] = useState([
    {
      id: "t1",
      message: "已标记会话为已完成",
      undoLabel: "撤销",
      onUndo: () => {
        onUndo();
        setItems([]);
      },
    },
  ]);
  return createElement(ToastStack, {
    items,
    onDismiss: (id: string) => setItems((prev) => prev.filter((item) => item.id !== id)),
  });
}

describe("Overlays, TooltipGroup/HoverTip, and Feedback primitives", () => {
  const cleanups: Array<() => void> = [];
  afterEach(() => {
    vi.useRealTimers();
    while (cleanups.length > 0) cleanups.pop()?.();
  });

  it("exports Sub/SubTrigger/SubContent on DropdownMenu and ContextMenu", () => {
    expect(DropdownMenu.Sub).toBeDefined();
    expect(DropdownMenu.SubTrigger).toBeDefined();
    expect(DropdownMenu.SubContent).toBeDefined();
    expect(ContextMenu.Sub).toBeDefined();
    expect(ContextMenu.SubTrigger).toBeDefined();
    expect(ContextMenu.SubContent).toBeDefined();
  });

  it("CascadeMenu does not auto-open submenu on trigger click and closes layer-by-layer on Escape", () => {
    const onOpenChange = vi.fn();
    const view = mount(
      createElement(CascadeMenu, {
        label: "更多操作",
        trigger: "操作",
        onOpenChange,
        items: [
          {
            id: "export",
            label: "导出",
            children: [{ id: "md", label: "导出 Markdown" }],
          },
        ],
      }),
    );
    cleanups.push(view.unmount);

    const trigger = view.host.querySelector<HTMLButtonElement>("button");
    expect(trigger?.getAttribute("data-menu-open")).toBeNull();

    // Initial click opens ONLY root menu (submenu must not auto-open)
    act(() => {
      trigger?.click();
    });
    expect(onOpenChange).toHaveBeenCalledWith(true);
    expect(trigger?.getAttribute("data-menu-open")).toBe("true");
    expect(document.body.querySelectorAll('[role="menu"]').length).toBe(1);
    const panel = document.body.querySelector('[role="menu"]');
    expect(panel?.getAttribute("data-koto-layer")).toBeTruthy();

    // ArrowRight opens submenu
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    });
    expect(document.body.querySelectorAll('[role="menu"]').length).toBe(2);

    // First Escape closes only the submenu and keeps root menu open with parent row focused
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.body.querySelectorAll('[role="menu"]').length).toBe(1);
    expect(document.activeElement?.textContent).toContain("导出");

    // Second Escape closes root menu and returns focus to trigger
    act(() => {
      document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    });
    expect(document.body.querySelectorAll('[role="menu"]').length).toBe(0);
    expect(document.activeElement).toBe(trigger);
  });

  it("TooltipGroup enforces 400ms open, 0ms sibling transfer, 100ms close delay + 100ms fade-out, grouped close event, and 250ms preview", () => {
    vi.useFakeTimers();
    const events: Array<{ kind: string; waitDelayMs: number; fadeDurationMs: number }> = [];
    const view = mount(
      createElement(
        "div",
        null,
        createElement(
          TooltipGroup,
          null,
          createElement(
            HoverTip,
            { content: "新建会话", label: "新建", onTimingEvent: (e) => events.push(e) },
            createElement("button", { type: "button" }, "新建"),
          ),
          createElement(
            HoverTip,
            { content: "搜索会话", label: "搜索", onTimingEvent: (e) => events.push(e) },
            createElement("button", { type: "button" }, "搜索"),
          ),
        ),
        createElement(
          HoverTip,
          {
            kind: "preview",
            content: "会话详情预览",
            label: "预览",
            onTimingEvent: (e) => events.push(e),
          },
          createElement("button", { type: "button" }, "预览"),
        ),
      ),
    );
    cleanups.push(view.unmount);

    const [btnNew, btnSearch, btnPreview] = [...view.host.querySelectorAll("button")];

    // 1. Standard icon tooltip waits 400ms
    act(() => {
      btnNew?.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    });
    act(() => {
      vi.advanceTimersByTime(399);
    });
    expect(document.body.querySelector('[role="tooltip"]')).toBeNull();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    const firstTip = document.body.querySelector('[role="tooltip"]');
    expect(firstTip?.textContent).toBe("新建会话");
    expect(firstTip?.getAttribute("data-wait-delay-ms")).toBe("400");
    expect(firstTip?.getAttribute("data-fade-duration-ms")).toBe("100");
    expect(firstTip?.getAttribute("data-state")).toBe("open");

    // 2. Continuous move to sibling in same group opens with 0ms delay
    act(() => {
      btnNew?.dispatchEvent(
        new MouseEvent("pointerout", { bubbles: true, relatedTarget: btnSearch ?? null }),
      );
      btnSearch?.dispatchEvent(
        new MouseEvent("pointerover", { bubbles: true, relatedTarget: btnNew ?? null }),
      );
    });
    const siblingTip = document.body.querySelector('[role="tooltip"]');
    expect(siblingTip?.textContent).toBe("搜索会话");
    expect(siblingTip?.getAttribute("data-wait-delay-ms")).toBe("0");

    // 3. Pointer leave waits 100ms close delay, then enters 100ms closing fade-out before unmounting
    act(() => {
      btnSearch?.dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
    });
    act(() => {
      vi.advanceTimersByTime(99);
    });
    expect(document.body.querySelector('[role="tooltip"]')?.getAttribute("data-state")).toBe(
      "open",
    );
    act(() => {
      vi.advanceTimersByTime(1);
    });
    // Close delay elapsed -> closing phase active (100ms fade-out) & grouped close timing event recorded
    expect(document.body.querySelector('[role="tooltip"]')?.getAttribute("data-state")).toBe(
      "closed",
    );
    expect(events[events.length - 1]).toMatchObject({
      kind: "close",
      waitDelayMs: 100,
      fadeDurationMs: 100,
      source: "pointer",
    });

    act(() => {
      vi.advanceTimersByTime(99);
    });
    expect(document.body.querySelector('[role="tooltip"]')).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(document.body.querySelector('[role="tooltip"]')).toBeNull();

    // 4. Info preview waits 250ms
    act(() => {
      btnPreview?.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
    });
    act(() => {
      vi.advanceTimersByTime(249);
    });
    expect(document.body.querySelector('[role="tooltip"]')).toBeNull();
    act(() => {
      vi.advanceTimersByTime(1);
    });
    const previewTip = document.body.querySelector('[role="tooltip"]');
    expect(previewTip?.textContent).toBe("会话详情预览");
    expect(previewTip?.getAttribute("data-wait-delay-ms")).toBe("250");
  });

  it("HoverTip reports 0.01ms fade duration under reduced motion", () => {
    vi.useFakeTimers();
    const events: Array<{ kind: string; waitDelayMs: number; fadeDurationMs: number }> = [];
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);
    act(() => {
      root.render(
        createElement(
          DesignProvider,
          { theme: "light", reducedMotion: "always" },
          createElement(
            HoverTip,
            { content: "减少动效提示", label: "动效", onTimingEvent: (e) => events.push(e) },
            createElement("button", { type: "button" }, "触发"),
          ),
        ),
      );
    });
    cleanups.push(() => {
      act(() => root.unmount());
      host.remove();
    });

    const btn = host.querySelector("button");
    act(() => {
      btn?.dispatchEvent(new MouseEvent("pointerover", { bubbles: true }));
      vi.advanceTimersByTime(400);
    });
    const tip = document.body.querySelector('[role="tooltip"]');
    expect(tip?.getAttribute("data-fade-duration-ms")).toBe("0.01");
    expect(events[0]).toMatchObject({ kind: "open", waitDelayMs: 400, fadeDurationMs: 0.01 });

    act(() => {
      btn?.dispatchEvent(new MouseEvent("pointerout", { bubbles: true }));
      vi.advanceTimersByTime(100);
    });
    expect(document.body.querySelector('[role="tooltip"]')).toBeNull();
    expect(events[1]).toMatchObject({ kind: "close", waitDelayMs: 100, fadeDurationMs: 0.01 });
  });

  it("CopyButton swaps in-place to checkmark for 2000ms then reverts", () => {
    vi.useFakeTimers();
    const onCopy = vi.fn();
    const view = mount(
      createElement(CopyButton, {
        text: "pnpm preview:design-system",
        label: "复制命令",
        onCopy,
      }),
    );
    cleanups.push(view.unmount);

    const btn = view.host.querySelector<HTMLButtonElement>("button");
    expect(btn?.dataset.copied).toBe("false");

    act(() => {
      btn?.click();
    });
    expect(onCopy).toHaveBeenCalledWith("pnpm preview:design-system");
    expect(btn?.dataset.copied).toBe("true");

    act(() => {
      vi.advanceTimersByTime(1999);
    });
    expect(btn?.dataset.copied).toBe("true");

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(btn?.dataset.copied).toBe("false");
  });

  it("ToastStack displays transient notification and supports Undo and dismiss", () => {
    const onUndo = vi.fn();
    const view = mount(createElement(ToastHarness, { onUndo }));
    cleanups.push(view.unmount);

    expect(view.host.querySelector('[role="status"]')?.textContent).toContain("已标记会话为已完成");
    const undoBtn = [...view.host.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "撤销",
    );
    act(() => {
      undoBtn?.click();
    });
    expect(onUndo).toHaveBeenCalledTimes(1);
    expect(view.host.querySelector('[role="status"]')).not.toBeNull();
  });

  it("ToastStack collapses multiple toasts with downward back layers and expands on hover", () => {
    vi.useFakeTimers();
    const onDismiss = vi.fn();
    const onPause = vi.fn();
    const onResume = vi.fn();
    const view = mount(
      createElement(ToastStack, {
        items: [
          { id: "t1", message: "第一条通知" },
          { id: "t2", message: "第二条通知" },
          { id: "t3", message: "第三条通知" },
        ],
        onDismiss,
        onPause,
        onResume,
      }),
    );
    cleanups.push(view.unmount);

    const stack = view.host.querySelector<HTMLElement>('[aria-label="通知提示"]');
    expect(stack?.dataset.toastCount).toBe("3");
    expect(stack?.dataset.expanded).toBe("false");
    expect(view.host.querySelectorAll('[role="status"]').length).toBe(1);
    expect(view.host.querySelector('[role="status"]')?.textContent).toContain("第三条通知");

    act(() => {
      stack?.dispatchEvent(
        new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }),
      );
    });
    expect(stack?.dataset.expanded).toBe("true");
    expect(onPause).toHaveBeenCalledTimes(1);
    expect(view.host.querySelectorAll('[role="status"]').length).toBe(3);

    act(() => {
      stack?.dispatchEvent(new PointerEvent("pointerout", { bubbles: true, pointerType: "mouse" }));
      vi.advanceTimersByTime(200);
    });
    expect(stack?.dataset.expanded).toBe("false");
    expect(onResume).toHaveBeenCalled();
  });

  it("StatusBanner renders persistent offline status with action button", () => {
    const onAction = vi.fn();
    const view = mount(
      createElement(StatusBanner, {
        tone: "offline",
        title: "连接已断开",
        description: "当前处于离线状态，更改将在恢复连接后同步。",
        actionLabel: "重新连接",
        onAction,
      }),
    );
    cleanups.push(view.unmount);

    const banner = view.host.querySelector('[role="status"]');
    expect(banner?.textContent).toContain("连接已断开");
    const actionBtn = [...view.host.querySelectorAll("button")].find(
      (b) => b.textContent?.trim() === "重新连接",
    );
    act(() => {
      actionBtn?.click();
    });
    expect(onAction).toHaveBeenCalledTimes(1);
  });
});
