import { describe, expect, it } from "vitest";
import {
  closeAllTabs,
  closeOtherTabs,
  closeRightTabs,
  closeTab,
  isTerminalTab,
  navigate,
  reorderTabs,
} from "./file-tabs.ts";
import { defaultLayout, type FileTab, type WorkspaceLayout } from "./layout.ts";

function fileTab(id: string, path: string): FileTab {
  return { id, history: [{ path, line: 1 }], index: 0 };
}

describe("file-tabs helpers", () => {
  it("keeps up to 100 history entries per tab and preserves mode and scroll position", () => {
    let tab: FileTab | undefined;
    for (let i = 1; i <= 105; i++) {
      tab = navigate(tab, {
        path: `src/file-${i}.md`,
        line: i,
        mode: i % 2 === 0 ? "source" : "preview",
        previewTop: i * 10,
      });
    }
    expect(tab?.history).toHaveLength(100);
    expect(tab?.index).toBe(99);
    expect(tab?.history[0]?.path).toBe("src/file-6.md");
    expect(tab?.history[99]).toMatchObject({
      path: "src/file-105.md",
      line: 105,
      mode: "preview",
      previewTop: 1050,
    });
  });

  it("identifies terminal tabs", () => {
    expect(isTerminalTab("terminal:1")).toBe(true);
    expect(isTerminalTab("file:1")).toBe(false);
    expect(isTerminalTab("diff")).toBe(false);
  });

  it("closes active tab selecting right neighbor first, then left neighbor, and keeps workbench open when empty", () => {
    const a = fileTab("file:a", "a.ts");
    const b = fileTab("file:b", "b.ts");
    const c = fileTab("file:c", "c.ts");
    const layout: WorkspaceLayout = {
      ...defaultLayout(),
      right: { size: 480, mode: "split" },
      pinned: ["file:a", "file:b", "file:c"],
      selected: "file:b",
      files: [a, b, c],
    };

    // Closing middle tab selects right neighbor (file:c)
    const afterMiddle = closeTab(layout, "file:b");
    expect(afterMiddle.pinned).toEqual(["file:a", "file:c"]);
    expect(afterMiddle.selected).toBe("file:c");
    expect(afterMiddle.right.mode).toBe("split");

    // Closing rightmost tab selects left neighbor (file:a)
    const afterRight = closeTab(afterMiddle, "file:c");
    expect(afterRight.pinned).toEqual(["file:a"]);
    expect(afterRight.selected).toBe("file:a");

    // Closing last tab leaves empty state without collapsing right pane
    const afterLast = closeTab(afterRight, "file:a");
    expect(afterLast.pinned).toEqual([]);
    expect(afterLast.selected).toBeNull();
    expect(afterLast.files).toEqual([]);
    expect(afterLast.right.mode).toBe("split");
  });

  it("batch close operations (others, right, all) always preserve User Terminal tabs", () => {
    const a = fileTab("file:a", "a.ts");
    const b = fileTab("file:b", "b.ts");
    const c = fileTab("file:c", "c.ts");
    const layout: WorkspaceLayout = {
      ...defaultLayout(),
      right: { size: 480, mode: "split" },
      pinned: ["file:a", "terminal:1", "file:b", "file:c", "terminal:2"],
      selected: "file:b",
      files: [a, b, c],
    };

    const others = closeOtherTabs(layout, "file:b");
    expect(others.pinned).toEqual(["terminal:1", "file:b", "terminal:2"]);
    expect(others.selected).toBe("file:b");
    expect(others.files?.map((f) => f.id)).toEqual(["file:b"]);

    const right = closeRightTabs(layout, "file:b");
    expect(right.pinned).toEqual(["file:a", "terminal:1", "file:b", "terminal:2"]);
    expect(right.selected).toBe("file:b");
    expect(right.files?.map((f) => f.id)).toEqual(["file:a", "file:b"]);

    const all = closeAllTabs(layout);
    expect(all.pinned).toEqual(["terminal:1", "terminal:2"]);
    expect(all.selected).toBe("terminal:1");
    expect(all.files).toEqual([]);
    expect(all.right.mode).toBe("split");
  });

  it("closeAllTabs with no terminals leaves empty workbench open for Open Tool empty state", () => {
    const a = fileTab("file:a", "a.ts");
    const layout: WorkspaceLayout = {
      ...defaultLayout(),
      right: { size: 480, mode: "split" },
      pinned: ["file:a", "diff"],
      selected: "diff",
      files: [a],
    };
    const all = closeAllTabs(layout);
    expect(all.pinned).toEqual([]);
    expect(all.selected).toBeNull();
    expect(all.files).toEqual([]);
    expect(all.right.mode).toBe("split");
  });

  it("reorders pinned tabs and auto-pins an ephemeral tab when dragged into order", () => {
    const a = fileTab("file:a", "a.ts");
    const b = fileTab("file:b", "b.ts");
    const temp = fileTab("file:temp", "temp.ts");
    const layout: WorkspaceLayout = {
      ...defaultLayout(),
      right: { size: 480, mode: "split" },
      pinned: ["file:a", "file:b"],
      selected: "file:a",
      files: [a, b],
    };

    // Reorder existing pinned tabs
    const moved = reorderTabs(layout, "file:b", "file:a");
    expect(moved.pinned).toEqual(["file:b", "file:a"]);

    // Dragging ephemeral tab before file:b auto-pins it and saves its FileTab metadata
    const pinnedTemp = reorderTabs(layout, "file:temp", "file:b", temp);
    expect(pinnedTemp.pinned).toEqual(["file:a", "file:temp", "file:b"]);
    expect(pinnedTemp.selected).toBe("file:temp");
    expect(pinnedTemp.files?.map((f) => f.id)).toContain("file:temp");
  });
});
