import type { TerminalLayout } from "@koto/client-core";
import { describe, expect, it } from "vitest";
import { defaultLayout, parseLayout } from "../layout.ts";
import {
  closeLiveBatchTabs,
  closeLiveTab,
  createEmptyTransient,
  openBlankFiles,
  openChildTab,
  openDiffReview,
  openFileLocation,
  openHtmlPreviewTab,
  openServiceTab,
  openSideChat,
  pinLiveTab,
  pruneDeletedTabs,
  reorderLiveTabs,
  resolveLiveWorkbenchTabs,
  saveReviewState,
  selectLiveTab,
  setWorkbenchMaximized,
  setWorkbenchOpen,
  setWorkbenchWidth,
  syncTerminalsIntoLayout,
  updateFileTabLocation,
} from "./workbench-controller.ts";

function makeTerminals(
  ids: string[],
  activeId?: string,
  dock: "bottom" | "right" = "right",
): TerminalLayout {
  const active = activeId ?? ids[0];
  return {
    dock,
    collapsed: false,
    ...(active ? { activeId: active } : {}),
    items: ids.map((id) => ({ id, cols: 80, rows: 24, status: "live" })),
  };
}

describe("workbench-controller (Seam 1)", () => {
  it("restores child tabs by machine, owner and thread and focuses duplicates in place", () => {
    const transient = createEmptyTransient();
    const child = { machineId: "m", sessionId: "a:b", threadId: "c" };
    const side = { machineId: "m", sessionId: "a", threadId: "b:c" };
    const other = { ...child, machineId: "n" };
    const first = openChildTab(defaultLayout(), transient, child);
    const files = openBlankFiles(first.layout, transient);
    const second = openChildTab(files.layout, transient, side, "检查版本");
    const third = openChildTab(second.layout, transient, other);
    const again = openChildTab(setWorkbenchOpen(third.layout, false), transient, child);
    const saved = parseLayout(structuredClone(again.layout));
    expect(saved.right.mode).toBe("split");
    const resolved = resolveLiveWorkbenchTabs(saved, undefined, transient);
    expect(resolved.tabs.map((t) => t.child ?? t.kind)).toEqual([child, "files", side, other]);
    expect(resolved.activeTabId).toBe(first.layout.selected);
    expect(resolved.tabs[2]?.title).toBe("检查版本");
    expect(closeLiveTab(saved, transient, resolved.activeTabId!).layout.selected).toBe("files");
  });

  it("only prunes confirmed deleted side chats and their child tabs on the same machine", () => {
    const transient = createEmptyTransient();
    const child = { machineId: "m", sessionId: "side", threadId: "c" };
    const side = openSideChat(defaultLayout(), transient, "draft");
    const draft = openSideChat(side.layout, transient, "unsent");
    const other = openChildTab(draft.layout, transient, { ...child, machineId: "other" });
    const saved = openChildTab(other.layout, transient, child, "检查").layout;
    expect(pruneDeletedTabs(saved, "m", "main", [])).toBe(saved);
    const cleaned = pruneDeletedTabs(saved, "m", "main", [
      { sessionId: "side", parentSessionId: "main", draftId: "draft" },
    ]);
    expect(cleaned.pinned).toEqual(["side-chat:unsent", other.layout.selected]);
    expect(cleaned.selected).toBe(other.layout.selected);
    expect(cleaned.childTitles).toBeUndefined();
  });

  it("keeps side chats separate across restore, title changes and repeated history selection", () => {
    const transient = createEmptyTransient();
    const picker = openSideChat(defaultLayout(), transient);
    const a = openSideChat(picker.layout, transient, "a");
    const files = openBlankFiles(a.layout, transient);
    const b = openSideChat(openSideChat(files.layout, transient).layout, transient, "b");
    const again = openSideChat(openSideChat(b.layout, transient).layout, transient, "a");
    const saved = parseLayout(structuredClone(again.layout));
    expect(saved.pinned).toEqual(["side-chat:a", "files", "side-chat:b"]);
    expect(saved.selected).toBe("side-chat:a");
    const resolved = resolveLiveWorkbenchTabs(saved, undefined, transient, [
      { draftId: "a", title: "方案一" },
    ]);
    expect(resolved.tabs.map((t) => t.title)).toEqual(["方案一", "文件", "新侧聊"]);
    const renamed = resolveLiveWorkbenchTabs(saved, undefined, transient, [
      { draftId: "a", title: "已更新" },
      { draftId: "b", title: "方案二" },
    ]);
    expect(renamed.tabs.map((t) => t.title)).toEqual(["已更新", "文件", "方案二"]);
    expect(closeLiveTab(saved, transient, "side-chat:a").layout.pinned).toEqual([
      "files",
      "side-chat:b",
    ]);
  });

  it("opens the side chat picker over a temporary file preview", () => {
    const preview = openFileLocation(defaultLayout(), createEmptyTransient(), {
      path: "src/a.ts",
      line: 1,
    });
    const side = openSideChat(preview.layout, preview.transient);
    const reopened = openSideChat(side.layout, side.transient);
    const saved = parseLayout(structuredClone(reopened.layout));
    expect(saved.pinned).toEqual(["side-chat"]);
    expect(resolveLiveWorkbenchTabs(saved, undefined, reopened.transient).activeTabId).toBe(
      "side-chat",
    );
    expect(resolveLiveWorkbenchTabs(saved, undefined, createEmptyTransient()).activeTabId).toBe(
      "side-chat",
    );
  });

  it("reuses ephemeral italic preview on single click and discards it on layout-only restart", () => {
    const base = defaultLayout();
    const t0 = createEmptyTransient();

    const step1 = openFileLocation(base, t0, { path: "src/a.ts", line: 10 }, { pin: false });
    expect(step1.layout.right.mode).toBe("split");
    expect(step1.layout.pinned).toEqual([]);
    expect(step1.transient.ephemeralFile?.history[0]).toMatchObject({ path: "src/a.ts", line: 10 });

    const tabs1 = resolveLiveWorkbenchTabs(step1.layout, undefined, step1.transient);
    expect(tabs1.tabs).toHaveLength(1);
    expect(tabs1.tabs[0]).toMatchObject({
      kind: "file",
      preview: true,
      pinned: false,
      path: "src/a.ts",
    });
    expect(tabs1.activeTabId).toBe(tabs1.tabs[0]?.id);

    // Second single click reuses the same ephemeral preview tab with navigation history
    const step2 = openFileLocation(
      step1.layout,
      step1.transient,
      { path: "src/b.ts", line: 22 },
      { pin: false },
    );
    expect(step2.layout.pinned).toEqual([]);
    expect(step2.transient.ephemeralFile?.id).toBe(step1.transient.ephemeralFile?.id);
    expect(step2.transient.ephemeralFile?.history.map((h) => h.path)).toEqual([
      "src/a.ts",
      "src/b.ts",
    ]);

    // Persisted layout passes strict parseLayout and drops ephemeral preview upon restart
    const persisted = parseLayout(structuredClone(step2.layout));
    const afterRestart = resolveLiveWorkbenchTabs(persisted, undefined, createEmptyTransient());
    expect(afterRestart.tabs).toEqual([]);
    expect(afterRestart.activeTabId).toBeNull();
  });

  it("pins ephemeral preview via double-click or drag reorder and restores pinned tabs & reading positions", () => {
    const base = defaultLayout();
    const t0 = createEmptyTransient();

    const a = openFileLocation(base, t0, { path: "src/chart/index.ts", line: 5 }, { pin: true });
    const b = openFileLocation(
      a.layout,
      a.transient,
      { path: "src/cache/index.ts", line: 18 },
      { pin: false },
    );

    const ephemeralId = b.transient.ephemeralFile!.id;
    const pinnedAId = a.layout.pinned[0]!;

    // Dragging ephemeral preview before pinned tab A pins it and puts it first
    const dragged = reorderLiveTabs(b.layout, b.transient, ephemeralId, pinnedAId);
    expect(dragged.transient.ephemeralFile).toBeNull();
    expect(dragged.layout.pinned).toEqual([ephemeralId, pinnedAId]);

    // Update reading position on pinned file tab
    const targetTab = dragged.layout.files!.find((f) => f.id === ephemeralId)!;
    const updated = updateFileTabLocation(dragged.layout, dragged.transient, {
      ...targetTab,
      history: [{ ...targetTab.history[0]!, line: 42, revision: "rev-1", mode: "source" }],
    });

    // Strict schema check + simulated restart recovery
    const restoredLayout = parseLayout(structuredClone(updated.layout));
    const restored = resolveLiveWorkbenchTabs(restoredLayout, undefined, createEmptyTransient());
    expect(restored.tabs.map((t) => t.id)).toEqual([ephemeralId, pinnedAId]);
    expect(restored.tabs.map((t) => t.pinned)).toEqual([true, true]);
    expect(restored.labels[ephemeralId]).toEqual({ primary: "index.ts", secondary: "cache" });
    expect(restored.labels[pinnedAId]).toEqual({ primary: "index.ts", secondary: "chart" });
    expect(restoredLayout.files?.find((f) => f.id === ephemeralId)?.history[0]?.line).toBe(42);
  });

  it("pins explicitly via pinLiveTab and opens diff / blank files / html preview cleanly", () => {
    const base = defaultLayout();
    const t0 = createEmptyTransient();

    const s1 = openBlankFiles(base, t0);
    expect(s1.layout.pinned).toEqual(["files"]);
    expect(s1.layout.selected).toBe("files");

    const s2 = openDiffReview(s1.layout, s1.transient);
    expect(s2.layout.pinned).toEqual(["files", "diff"]);
    expect(s2.layout.selected).toBe("diff");

    const s3 = openFileLocation(s2.layout, s2.transient, { path: "README.md", line: 1 });
    const pinned = pinLiveTab(s3.layout, s3.transient, s3.transient.ephemeralFile!.id);
    expect(pinned.transient.ephemeralFile).toBeNull();
    expect(pinned.layout.pinned).toHaveLength(3);

    const s4 = openHtmlPreviewTab(pinned.layout, pinned.transient, {
      title: "图表预览",
      html: "<h1>Hello</h1>",
    });
    const resolved = resolveLiveWorkbenchTabs(s4.layout, undefined, s4.transient);
    expect(resolved.tabs.at(-1)?.kind).toBe("html");
    expect(resolved.activeTabId).toBe(resolved.tabs.at(-1)?.id);
    // HTML preview is ephemeral and must not violate WorkspaceLayout schema
    expect(() => parseLayout(structuredClone(s4.layout))).not.toThrow();
  });

  it("batch closes files/diff/html while always preserving live terminals, and signals terminal close separately", () => {
    const base = defaultLayout();
    const t0 = createEmptyTransient();
    const terminals = makeTerminals(["pty-1", "pty-2"], "pty-1");

    let cur = openFileLocation(base, t0, { path: "src/a.ts", line: 1 }, { pin: true });
    cur = openDiffReview(cur.layout, cur.transient);
    cur = openFileLocation(
      cur.layout,
      cur.transient,
      { path: "src/b.ts", line: 1 },
      { pin: false },
    );
    cur = openHtmlPreviewTab(cur.layout, cur.transient, { title: "Demo", html: "<p>x</p>" });

    const syncedLayout = syncTerminalsIntoLayout(cur.layout, terminals);
    const before = resolveLiveWorkbenchTabs(syncedLayout, terminals, cur.transient);
    expect(before.tabs.map((t) => t.kind)).toEqual([
      "file",
      "diff",
      "terminal",
      "terminal",
      "file",
      "html",
    ]);

    // Close all batch keeps both terminals intact
    const afterAll = closeLiveBatchTabs(syncedLayout, cur.transient, "all");
    const resolvedAll = resolveLiveWorkbenchTabs(afterAll.layout, terminals, afterAll.transient);
    expect(resolvedAll.tabs.map((t) => t.id)).toEqual(["terminal:pty-1", "terminal:pty-2"]);
    expect(afterAll.transient.ephemeralFile).toBeNull();
    expect(afterAll.transient.htmlTabs).toEqual([]);

    // Closing a terminal tab directly returns closeTerminalId for bridge.terminal({ kind: "close" })
    const closedTerm = closeLiveTab(afterAll.layout, afterAll.transient, "terminal:pty-2");
    expect(closedTerm.closeTerminalId).toBe("pty-2");
  });

  it("persists review state and window width/open/maximized with strict parseLayout validity", () => {
    let layout = defaultLayout();
    layout = setWorkbenchOpen(layout, true);
    layout = setWorkbenchWidth(layout, 620);
    expect(layout.right).toEqual({ mode: "split", size: 620 });

    layout = setWorkbenchMaximized(layout, true);
    expect(layout.right).toEqual({ mode: "maximized", size: 620 });

    layout = saveReviewState(layout, {
      branch: "main",
      baseRef: "",
      state: {
        scope: "unstaged",
        split: true,
        layoutMode: "auto",
        pendingOnly: false,
        path: "src/a.ts",
        y: 120,
        version: "git-review-v2:abc",
        reviewed: [{ path: "src/a.ts", scope: "unstaged", version: "hash-1" }],
      },
    });
    // Switching to branch comparison archives previous workspace review into previousReviews
    layout = saveReviewState(layout, {
      branch: "main",
      baseRef: "refs/heads/origin-main",
      state: {
        scope: "all",
        split: false,
        layoutMode: "unified",
        pendingOnly: true,
        reviewed: [],
      },
    });
    expect(layout.review?.baseRef).toBe("refs/heads/origin-main");
    expect(layout.previousReviews).toHaveLength(1);
    expect(layout.previousReviews?.[0]?.baseRef).toBe("");
    expect(() => parseLayout(structuredClone(layout))).not.toThrow();

    // Selecting a persisted tab clears ephemeral selection
    const selected = selectLiveTab(layout, createEmptyTransient(), "diff");
    expect(selected.layout.selected).toBeNull(); // diff not in pinned yet
  });

  it("toggles pin state, handles closeOthers/closeRight keeping terminals, and prunes exited terminals", () => {
    const base = defaultLayout();
    const t0 = createEmptyTransient();
    const terminals = makeTerminals(["pty-1", "pty-2"], "pty-1");

    let cur = openFileLocation(base, t0, { path: "src/one.ts", line: 1 }, { pin: true });
    const idOne = cur.layout.pinned[0]!;
    cur = openFileLocation(
      cur.layout,
      cur.transient,
      { path: "src/two.ts", line: 1 },
      { pin: true },
    );
    const idTwo = cur.layout.pinned[1]!;
    const synced = syncTerminalsIntoLayout(cur.layout, terminals);

    // Close right of idOne closes idTwo, preserves pty-1 and pty-2
    const afterRight = closeLiveBatchTabs(synced, cur.transient, "right", idOne);
    expect(afterRight.layout.pinned).toEqual([idOne, "terminal:pty-1", "terminal:pty-2"]);

    // Close others keeping idOne preserves pty-1 and pty-2
    const afterOthers = closeLiveBatchTabs(
      afterRight.layout,
      afterRight.transient,
      "others",
      idOne,
    );
    expect(afterOthers.layout.pinned).toEqual([idOne, "terminal:pty-1", "terminal:pty-2"]);

    // Exited pty-1 is pruned on next terminal sync without dropping idOne
    const pruned = syncTerminalsIntoLayout(afterOthers.layout, makeTerminals(["pty-2"], "pty-2"));
    expect(pruned.pinned).toEqual([idOne, "terminal:pty-2"]);
    expect(() => parseLayout(structuredClone(pruned))).not.toThrow();
  });

  it("promotes ephemeral preview without creating duplicate tabs when double-clicking same file", () => {
    const base = defaultLayout();
    const t0 = createEmptyTransient();
    // Simulate click (preview) followed immediately by dblclick (pin) on same path
    const clicked = openFileLocation(base, t0, { path: "docs/guide.md", line: 1 }, { pin: false });
    const dblClicked = openFileLocation(
      clicked.layout,
      clicked.transient,
      { path: "docs/guide.md", line: 1 },
      { pin: true },
    );
    expect(dblClicked.transient.ephemeralFile).toBeNull();
    expect(dblClicked.layout.pinned).toHaveLength(1);
    const resolved = resolveLiveWorkbenchTabs(dblClicked.layout, undefined, dblClicked.transient);
    expect(resolved.tabs).toHaveLength(1);
    expect(resolved.tabs[0]).toMatchObject({ path: "docs/guide.md", pinned: true, preview: false });
  });
});

it("does not substitute an older snapshot with identical source but different assets", () => {
  const page = {
    title: "Demo",
    html: "<script src='app.js'></script>",
    entry: "index.html",
    resources: [{ path: "app.js", mimeType: "text/javascript", base64: "MQ==" }],
  };
  const first = openHtmlPreviewTab(defaultLayout(), createEmptyTransient(), page);
  const updated = {
    ...page,
    resources: [{ path: "app.js", mimeType: "text/javascript", base64: "Mg==" }],
  };
  const second = openHtmlPreviewTab(first.layout, first.transient, updated);
  expect(second.transient.htmlTabs.at(-1)).toMatchObject(updated);
  expect(second.transient.htmlTabs).toHaveLength(2);
});

it("only an explicit service action opens a browser, never a forged HTML payload", () => {
  const page = { title: "localhost:3000", html: "", service: "http://localhost:3000/" };
  const preview = openHtmlPreviewTab(defaultLayout(), createEmptyTransient(), page);
  expect(preview.transient.htmlTabs[0]?.service).toBeUndefined();
  const opened = openServiceTab(preview.layout, preview.transient, page.service);
  expect(opened.transient.htmlTabs).toHaveLength(2);
  expect(opened.transient.htmlTabs[1]?.service).toBe(page.service);
});
