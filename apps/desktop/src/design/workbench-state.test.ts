import { describe, expect, it } from "vitest";
import {
  applyDiffAction,
  buildSandboxedHtmlDocument,
  closeBatchTabs,
  closeTab,
  computeDiffLayout,
  computeFileTreeLayout,
  createEmptyWorkbenchState,
  disambiguateTabLabels,
  formatDiffQuote,
  formatSourceQuote,
  navigateFileHistory,
  openDiffTab,
  openFileTab,
  openHtmlTab,
  openTerminalTab,
  pinTab,
  reorderTabs,
  runMockTerminalCommand,
} from "./workbench-state.ts";

describe("workbench-state · tabs, preview, pinning, reorder & batch close", () => {
  it("single click opens preview (italic) tab and reuses it; double click or drag pins it", () => {
    let state = createEmptyWorkbenchState("session-1", "/Users/lin/tide");
    state = openFileTab(state, "src/chart.ts", { preview: true });
    expect(state.tabs).toHaveLength(1);
    expect(state.tabs[0]?.kind).toBe("file");
    expect(state.tabs[0]?.preview).toBe(true);
    expect(state.tabs[0]?.pinned).toBe(false);

    // Clicking another file in preview mode reuses the preview tab and pushes history
    state = openFileTab(state, "src/scale.ts", { preview: true });
    expect(state.tabs).toHaveLength(1);
    const tab = state.tabs[0];
    expect(tab?.kind === "file" && tab.path).toBe("src/scale.ts");
    expect(tab?.kind === "file" && tab.history).toHaveLength(2);

    // Pinning via double-click removes preview flag
    state = pinTab(state, tab!.id);
    expect(state.tabs[0]?.preview).toBe(false);
    expect(state.tabs[0]?.pinned).toBe(true);

    // Now single clicking another file opens a NEW preview tab instead of overwriting pinned tab
    state = openFileTab(state, "docs/tide-chart.md", { preview: true });
    expect(state.tabs).toHaveLength(2);
    expect(state.tabs[1]?.preview).toBe(true);

    // Dragging a preview tab reorders AND pins it
    state = reorderTabs(state, state.tabs[1]!.id, state.tabs[0]!.id);
    expect(state.tabs[0]?.kind === "file" && state.tabs[0].path).toBe("docs/tide-chart.md");
    expect(state.tabs[0]?.preview).toBe(false);
    expect(state.tabs[0]?.pinned).toBe(true);
  });

  it("closing active tab prefers right neighbor, else left neighbor, else empty", () => {
    let state = createEmptyWorkbenchState("s1", "/Users/lin/tide");
    state = openFileTab(state, "src/chart.ts", { preview: false });
    state = openFileTab(state, "src/scale.ts", { preview: false });
    state = openFileTab(state, "docs/tide-chart.md", { preview: false });

    const [t0, t1, t2] = state.tabs;
    state = { ...state, activeTabId: t1!.id };
    state = closeTab(state, t1!.id);
    expect(state.activeTabId).toBe(t2!.id);

    state = closeTab(state, t2!.id);
    expect(state.activeTabId).toBe(t0!.id);

    state = closeTab(state, t0!.id);
    expect(state.tabs).toHaveLength(0);
    expect(state.activeTabId).toBeNull();
  });

  it("batch close (others / right / all) ALWAYS preserves terminal tabs", () => {
    let state = createEmptyWorkbenchState("s1", "/Users/lin/tide");
    state = openFileTab(state, "src/chart.ts", { preview: false });
    state = openTerminalTab(state);
    state = openDiffTab(state);
    state = openFileTab(state, "src/scale.ts", { preview: false });
    state = openTerminalTab(state);

    const anchor = state.tabs[0]!;
    const afterOthers = closeBatchTabs(state, anchor.id, "others");
    expect(afterOthers.tabs.map((t) => t.kind)).toEqual(["file", "terminal", "terminal"]);

    const afterRight = closeBatchTabs(state, anchor.id, "right");
    expect(afterRight.tabs.map((t) => t.kind)).toEqual(["file", "terminal", "terminal"]);

    const afterAll = closeBatchTabs(state, anchor.id, "all");
    expect(afterAll.tabs.map((t) => t.kind)).toEqual(["terminal", "terminal"]);
  });

  it("caps file tab navigation history at 100 entries and navigates back/forward", () => {
    let state = createEmptyWorkbenchState("s1", "/Users/lin/tide");
    for (let i = 1; i <= 105; i++) {
      state = openFileTab(state, `src/file-${i}.ts`, { preview: true });
    }
    const tab = state.tabs[0]!;
    expect(tab.kind === "file" && tab.history.length).toBe(100);
    expect(tab.kind === "file" && tab.historyIndex).toBe(99);

    state = navigateFileHistory(state, tab.id, "back");
    const backTab = state.tabs[0]!;
    expect(backTab.kind === "file" && backTab.path).toBe("src/file-104.ts");
    expect(backTab.kind === "file" && backTab.historyIndex).toBe(98);

    state = navigateFileHistory(state, tab.id, "forward");
    const fwdTab = state.tabs[0]!;
    expect(fwdTab.kind === "file" && fwdTab.path).toBe("src/file-105.ts");
  });

  it("disambiguates duplicate filenames with parent directory secondary labels", () => {
    let state = createEmptyWorkbenchState("s1", "/Users/lin/tide");
    state = openFileTab(state, "src/chart/index.ts", { preview: false });
    state = openFileTab(state, "src/cache/index.ts", { preview: false });
    state = openFileTab(state, "src/scale.ts", { preview: false });

    const labels = disambiguateTabLabels(state.tabs);
    expect(labels[state.tabs[0]!.id]).toEqual({ primary: "index.ts", secondary: "src/chart" });
    expect(labels[state.tabs[1]!.id]).toEqual({ primary: "index.ts", secondary: "src/cache" });
    expect(labels[state.tabs[2]!.id]).toEqual({ primary: "scale.ts", secondary: undefined });
  });
});

describe("workbench-state · exact responsive breakpoints (479/480, 619/620, 719/720, 560)", () => {
  it("file tree switches to overlay at 479px (max 80%) and docked at 480px (min 128, body >= 300)", () => {
    const narrow = computeFileTreeLayout(479, 160, true);
    expect(narrow.mode).toBe("overlay");
    expect(narrow.width).toBe(Math.min(160, Math.floor(479 * 0.8)));
    expect(narrow.maxOverlayWidth).toBe(Math.floor(479 * 0.8));
    expect(narrow.draggable).toBe(false);

    const exact = computeFileTreeLayout(480, 160, true);
    expect(exact.mode).toBe("docked");
    expect(exact.width).toBe(160);
    expect(exact.bodyWidth).toBe(320);
    expect(exact.draggable).toBe(true);

    // Clamp tree so body always preserves >= 300px
    const clamped = computeFileTreeLayout(480, 240, true);
    expect(clamped.width).toBe(180);
    expect(clamped.bodyWidth).toBe(300);

    // Tree never shrinks below 128px
    const minClamped = computeFileTreeLayout(480, 80, true);
    expect(minClamped.width).toBe(128);
  });

  it("diff toolbar & auto-split obey 480 / 620 / 720 and body >= 560 rules", () => {
    const w479 = computeDiffLayout(479, 160, true, "auto");
    expect(w479.showBaselineAndJump).toBe(false);
    expect(w479.showFilterAndRefresh).toBe(false);
    expect(w479.treeMode).toBe("overlay");
    expect(w479.effectiveSplit).toBe(false);

    const w480 = computeDiffLayout(480, 160, true, "auto");
    expect(w480.showBaselineAndJump).toBe(true);
    expect(w480.showFilterAndRefresh).toBe(false);
    expect(w480.treeMode).toBe("docked");

    const w619 = computeDiffLayout(619, 160, true, "auto");
    expect(w619.showFilterAndRefresh).toBe(false);

    const w620 = computeDiffLayout(620, 160, true, "auto");
    expect(w620.showFilterAndRefresh).toBe(true);

    // Panel 719 -> NEVER auto split even if tree is hidden (body 719 >= 560)
    const w719NoTree = computeDiffLayout(719, 160, false, "auto");
    expect(w719NoTree.effectiveSplit).toBe(false);

    // Panel 720 with 160px tree -> body = 560 >= 560 -> auto split TRUE!
    const w720Tree160 = computeDiffLayout(720, 160, true, "auto");
    expect(w720Tree160.bodyWidth).toBe(560);
    expect(w720Tree160.effectiveSplit).toBe(true);

    // Panel 720 with 161px tree -> body = 559 < 560 -> auto split FALSE!
    const w720Tree161 = computeDiffLayout(720, 161, true, "auto");
    expect(w720Tree161.bodyWidth).toBe(559);
    expect(w720Tree161.effectiveSplit).toBe(false);

    // Manual split/unified overrides auto
    expect(computeDiffLayout(500, 160, false, "split").effectiveSplit).toBe(true);
    expect(computeDiffLayout(960, 160, false, "unified").effectiveSplit).toBe(false);
  });
});

describe("workbench-state · quoting, diff actions, terminal & HTML sandbox", () => {
  it("formats source and diff quotes with exact paths, line ranges, and (old) annotation", () => {
    const srcQuote = formatSourceQuote("src/chart.ts", 18, 19, [
      '  const mm = String(date.getMinutes()).padStart(2, "0");',
      "  return `${hh}:${mm}`;",
    ]);
    expect(srcQuote.reference).toBe("src/chart.ts:18-19");
    expect(srcQuote.snippet).toContain("src/chart.ts:18-19");
    expect(srcQuote.snippet).toContain("padStart");

    const oldQuote = formatDiffQuote("src/chart.ts", "old", 17, 17, [
      "  const hh = String(date.getHours() % 12);",
    ]);
    expect(oldQuote.reference).toBe("src/chart.ts:17 (old)");
    expect(oldQuote.snippet).toContain("(old)");

    const newQuote = formatDiffQuote("src/chart.ts", "new", 17, 17, [
      '  const hh = String(date.getHours()).padStart(2, "0");',
    ]);
    expect(newQuote.reference).toBe("src/chart.ts:17");
    expect(newQuote.snippet).not.toContain("(old)");
  });

  it("handles stage, unstage, discard, and reviewed mutations cleanly", () => {
    const base = [
      {
        path: "src/chart.ts",
        status: "modified" as const,
        added: 4,
        removed: 2,
        staged: false,
        unstaged: true,
        reviewed: false,
        discarded: false,
        hunks: [],
      },
    ];
    const staged = applyDiffAction(base, "src/chart.ts", "stage");
    expect(staged[0]?.staged).toBe(true);
    expect(staged[0]?.unstaged).toBe(false);

    const unstaged = applyDiffAction(staged, "src/chart.ts", "unstage");
    expect(unstaged[0]?.staged).toBe(false);
    expect(unstaged[0]?.unstaged).toBe(true);

    const reviewed = applyDiffAction(unstaged, "src/chart.ts", "toggleReviewed");
    expect(reviewed[0]?.reviewed).toBe(true);

    const discarded = applyDiffAction(reviewed, "src/chart.ts", "discard");
    expect(discarded[0]?.discarded).toBe(true);
  });

  it("runs mock terminal commands and keeps two terminals independent", () => {
    let state = createEmptyWorkbenchState("s1", "/Users/lin/tide");
    state = openTerminalTab(state);
    state = openTerminalTab(state);
    expect(state.tabs).toHaveLength(2);
    const t1 = state.tabs[0]!;
    const t2 = state.tabs[1]!;
    expect(t1.title).toBe("终端 1");
    expect(t2.title).toBe("终端 2");

    if (t1.kind === "terminal") {
      const updated = runMockTerminalCommand(t1, "pnpm test", "/Users/lin/tide");
      expect(updated.lines.some((l) => l.text.includes("src/chart.ts:18"))).toBe(true);
    }
    if (t2.kind === "terminal") {
      const disconnected = runMockTerminalCommand(t2, "disconnect", "/Users/lin/tide");
      expect(disconnected.status).toBe("disconnected");
    }
  });

  it("builds strict Grok Bot CSP sandboxed HTML document blocking network/host/storage", () => {
    const doc = buildSandboxedHtmlDocument("<h1>潮位</h1><script>1+1</script>", "light");
    expect(doc).toContain("Content-Security-Policy");
    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain("connect-src 'none'");
    expect(doc).toContain("frame-src 'none'");
    expect(doc).toContain("object-src 'none'");
    expect(doc).toContain("script-src 'unsafe-inline'");
    expect(doc).toContain("<h1>潮位</h1>");
  });

  it("opens HTML preview tab cleanly without clobbering existing tabs", () => {
    let state = createEmptyWorkbenchState("s1", "/Users/lin/tide");
    state = openFileTab(state, "src/chart.ts", { preview: false });
    state = openHtmlTab(state, "潮汐预报", "<h1>Hi</h1>");
    expect(state.tabs).toHaveLength(2);
    expect(state.tabs[1]?.kind).toBe("html");
    expect(state.activeTabId).toBe(state.tabs[1]?.id);
  });
});
