import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { parseIntent, type View } from "./access.ts";
import { defaultLayout, expandDirectory, toggleFoldedDirectory } from "./layout.ts";
import { LayoutStore } from "./layout-store.ts";

const target: View = {
  revision: 1,
  connected: true,
  projects: [{ id: "p", name: "项目", path: "/repo" }],
  projectId: "p",
  machineId: "one",
  sessionId: "s",
  session: { title: "工作", cwd: "/branch" },
  detail: "ready",
  harnesses: [],
  rows: [],
  pending: false,
};
test("defaultLayout matches #87 sidebar (268pt) and workbench (480pt) widths", () => {
  expect(defaultLayout()).toEqual({
    sidebar: { size: 268, mode: "split" },
    right: { size: 480, mode: "collapsed" },
    pinned: [],
    selected: null,
  });
});

test("restores pinned tabs and split sizes only for the verified session, machine, root and pairing", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "layouts-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const store = new LayoutStore(root);
  const initial = store.open(target, "hub");
  if (!initial) throw Error("missing layout");
  const layout = {
    ...defaultLayout(),
    right: { size: 511, mode: "maximized" as const },
    fileTree: { pane: { mode: "split" as const, size: 170 }, expanded: ["src"] },
    pinned: ["session", "project"],
    selected: "project",
  };
  const request = { kind: "layout", targetKey: "device", scope: initial.scope, layout };
  expect(parseIntent(request)).toEqual(request);
  store.save(target, "hub", initial.scope, layout);
  // Follow-up prompts resubscribe to the same session before the next ready snapshot.
  const loading = { ...target, detail: "loading" as const };
  expect(store.open(loading, "hub")).toEqual({ scope: initial.scope, layout });
  expect(store.open({ ...loading, sessionId: "other" }, "hub")).toBeUndefined();
  expect(
    store.open({ ...loading, session: { title: "工作", cwd: "/other" } }, "hub"),
  ).toBeUndefined();
  const cold = new LayoutStore(root);
  expect(cold.preview(loading, "hub")).toEqual({
    scope: initial.scope,
    right: layout.right,
    sessionInfoOpen: false,
  });
  expect(cold.open(loading, "hub")).toBeUndefined();
  expect(cold.preview({ ...loading, remote: true })).toBeUndefined();
  expect(cold.preview(loading, "other")?.right.mode).toBe("collapsed");
  expect(cold.open(target, "hub")?.layout).toEqual(layout);
  cold.save(target, "hub", initial.scope, {
    ...layout,
    pinned: ["terminal:one"],
    selected: "terminal:one",
  });
  const preview = new LayoutStore(root);
  expect(preview.preview(loading, "hub")?.terminalId).toBe("one");
  expect(preview.open(loading, "hub")).toBeUndefined();
  cold.save(target, "hub", initial.scope, layout);
  expect(() => store.save(loading, "hub", initial.scope, layout)).toThrow();
  const offline = { ...target, connected: false };
  expect(store.open(offline, "hub")).toEqual({ scope: initial.scope, layout });
  expect(store.open({ ...offline, machineId: "other" }, "hub")).toBeUndefined();
  expect(store.open(offline, "elsewhere")).toBeUndefined();
  expect(() => store.save(offline, "hub", initial.scope, layout)).toThrow();
  const restored = new LayoutStore(root);
  expect(restored.open(offline, "hub")).toBeUndefined();
  expect(restored.open(target, "hub")?.layout).toEqual(layout);
  for (const view of [
    { ...target, machineId: "two" },
    { ...target, sessionId: "other" },
    { ...target, session: { title: "工作", cwd: "/repo" } },
    { ...target, projects: [{ id: "p", name: "项目", path: "/changed" }] },
  ]) {
    expect(restored.open(view, "hub")?.layout).toEqual(defaultLayout());
    expect(() => restored.save(view, "hub", initial.scope, layout)).toThrow();
  }
  expect(restored.open(target, "elsewhere")?.layout.pinned).toEqual([]);
  expect(restored.open({ ...target, connected: false }, "hub")).toBeUndefined();
  expect(restored.open({ ...target, detail: "loading" }, "hub")).toBeUndefined();
  for (const change of [
    { pinned: ["project", "project"] },
    { selected: "preview" },
    { preview: "secret" },
    { fileTree: { ...layout.fileTree, expanded: ["../src"] } },
    { sidebar: { size: 300, mode: "maximized" } },
    { right: { size: Infinity, mode: "split" } },
  ]) {
    expect(() => parseIntent({ ...request, layout: { ...layout, ...change } })).toThrow();
  }
});

test("retains reading positions and revisions for pinned files but not previews, content or foreign paths", () => {
  const item = {
    path: "src/index.ts",
    revision: "version-a",
    line: 428,
    previewTop: 1200,
    lineByteOffset: 84005,
    visit: 65,
    mode: "preview" as const,
  };
  const tab = { id: "file:one", history: Array.from({ length: 100 }, () => item), index: 99 };
  const layout = {
    ...defaultLayout(),
    pinned: [tab.id, "terminal:1"],
    selected: tab.id,
    files: [tab],
  };
  const save = (candidate: unknown) =>
    parseIntent({ kind: "layout", targetKey: "m", scope: "a".repeat(64), layout: candidate });
  expect(save(layout)).toMatchObject({ layout });
  for (const change of [
    { id: "preview" },
    { index: 100 },
    { history: Array.from({ length: 101 }, () => item), index: 100 },
    { history: [{ ...item, mode: "invalid" }] },
    { history: [{ ...item, previewTop: -1 }] },
    { history: [{ ...item, lineByteOffset: 0.5 }] },
    { history: [{ ...item, path: "../outside" }] },
    { history: [{ ...item, text: "secret" }] },
  ])
    expect(() => save({ ...layout, files: [{ ...tab, ...change }] })).toThrow();
});
test("only persists scoped versioned review markers, never arbitrary patch content", () => {
  const layout = {
    ...defaultLayout(),
    review: {
      baseRef: "",
      branch: "feature",
      state: {
        scope: "all",
        split: false,
        layoutMode: "auto",
        pendingOnly: true,
        changeTree: { pane: { mode: "collapsed", size: 150 }, folded: ["src"] },
        reviewed: [{ path: "main.ts", version: "hash", scope: "all" }],
      },
    },
  };
  const request = { kind: "layout", targetKey: "desktop", scope: "a".repeat(64), layout };
  expect(parseIntent(request)).toEqual(request);
  for (const mode of ["auto", "unified", "split"] as const) {
    expect(
      parseIntent({
        ...request,
        layout: {
          ...layout,
          review: { ...layout.review, state: { ...layout.review.state, layoutMode: mode } },
        },
      }),
    ).toBeDefined();
  }
  for (const invalid of [
    { patch: "secret" },
    { layoutMode: "wide" },
    { changeTree: { pane: { mode: "collapsed", size: 150 }, folded: ["/src"] } },
    { reviewed: [{ path: "../main", version: "hash", scope: "all" }] },
    { reviewed: [{ path: "main.ts", version: "hash", scope: "all", patch: "secret" }] },
  ]) {
    expect(() =>
      parseIntent({
        ...request,
        layout: {
          ...layout,
          review: { ...layout.review, state: { ...layout.review.state, ...invalid } },
        },
      }),
    ).toThrow();
  }
});

test("opening a nested directory at capacity preserves its ancestors and the pinned reading position", ({
  onTestFinished,
}) => {
  const root = mkdtempSync(join(tmpdir(), "tree-layout-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const store = new LayoutStore(root);
  const initial = store.open(target, "hub");
  if (!initial) throw Error("missing layout");
  const full = ["src", ...Array.from({ length: 4095 }, (_, i) => `dir${i}`)];
  const tab = { id: "file:one", history: [{ path: "src/main.ts", line: 428 }], index: 0 };
  const layout = {
    ...defaultLayout(),
    pinned: [tab.id, "terminal:1"],
    selected: tab.id,
    files: [tab],
    review: {
      baseRef: "",
      branch: "main",
      state: {
        scope: "all" as const,
        pendingOnly: false,
        split: true,
        reviewed: [],
        changeTree: {
          pane: { mode: "collapsed" as const, size: 144 },
          folded: toggleFoldedDirectory(new Set(full), "changes"),
        },
      },
    },
    fileTree: {
      pane: { mode: "split" as const, size: 182 },
      expanded: expandDirectory(full, "src/new"),
    },
  };
  const request = { kind: "layout", targetKey: "device", scope: initial.scope, layout };
  expect(parseIntent(request)).toEqual(request);
  store.save(target, "hub", initial.scope, layout);
  const restored = new LayoutStore(root).open(target, "hub")?.layout;
  expect(restored).toEqual(layout);
  expect(restored?.review?.state.changeTree?.folded).toEqual([...full.slice(1), "changes"]);
  expect(restored?.fileTree?.expanded).toEqual([...full.slice(2), "src", "src/new"]);
  expect(() =>
    parseIntent({
      ...request,
      layout: {
        ...layout,
        fileTree: { ...layout.fileTree, expanded: [...full, "extra"] },
      },
    }),
  ).toThrow();
});
