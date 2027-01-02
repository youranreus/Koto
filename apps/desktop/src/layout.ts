import type { GitFileScope } from "@koto/protocol";
import { type FileLocation, sessionFilePath, workspacePath } from "./file-access.ts";

type Marker = { path: string; scope: GitFileScope; version: string };
export type DiffLayoutMode = "auto" | "unified" | "split";
export interface ReviewState {
  changeTree?: { pane: StoredPane; folded: string[] };
  scope: GitFileScope;
  split: boolean;
  layoutMode?: DiffLayoutMode;
  pendingOnly: boolean;
  path?: string;
  y?: number;
  version?: string;
  reviewed: Marker[];
}

export interface FileTab {
  id: string;
  history: readonly FileLocation[];
  index: number;
}
function validFileTabs(state: WorkspaceLayout) {
  const files = state.files;
  if (!files) return !("files" in state);
  return (
    Array.isArray(files) &&
    files.length <= state.pinned.length &&
    new Set(files.map((f) => f.id)).size === files.length &&
    files.every(
      (tab) =>
        Object.keys(tab).length === 3 &&
        state.pinned.includes(tab.id) &&
        tab.id.startsWith("file:") &&
        Array.isArray(tab.history) &&
        tab.history.length <= 100 &&
        Number.isInteger(tab.index) &&
        tab.index >= 0 &&
        tab.index < tab.history.length &&
        tab.history.every(
          (location: FileLocation) =>
            sessionFilePath(location.path) &&
            Number.isSafeInteger(location.line) &&
            location.line > 0 &&
            Object.keys(location).every((key) =>
              [
                "path",
                "line",
                "lineByteOffset",
                "revision",
                "visit",
                "previewTop",
                "previewOffset",
                "mode",
              ].includes(key),
            ) &&
            (!("mode" in location) || location.mode === "preview" || location.mode === "source") &&
            (!("visit" in location) ||
              (Number.isSafeInteger(location.visit) && location.visit >= 0)) &&
            (!("previewOffset" in location) ||
              ("previewTop" in location &&
                Number.isSafeInteger(location.previewOffset) &&
                location.previewOffset >= 0)) &&
            (!("previewTop" in location) ||
              (Number.isSafeInteger(location.previewTop) && location.previewTop >= 0)) &&
            (!("lineByteOffset" in location) ||
              (Number.isSafeInteger(location.lineByteOffset) && location.lineByteOffset >= 0)) &&
            (!("revision" in location) ||
              (typeof location.revision === "string" &&
                location.revision.length > 0 &&
                location.revision.length <= 512)),
        ),
    )
  );
}
interface StoredPane {
  size: number;
  mode: "split" | "collapsed" | "maximized";
}

export interface WorkspaceLayout {
  fileTree?: { pane: StoredPane; expanded: string[] };
  sidebar: StoredPane;
  right: StoredPane;
  sessionInfoOpen?: boolean;
  pinned: readonly string[];
  childTitles?: Record<string, string>;
  selected: string | null;
  previousReviews?: NonNullable<WorkspaceLayout["review"]>[];
  review?: { baseRef: string; branch: string; state: ReviewState };
  files?: readonly FileTab[];
}

const childTitleLimit = 256;
export function childTabTitle(title: string) {
  return title.slice(0, childTitleLimit);
}

export function defaultLayout(): WorkspaceLayout {
  return {
    sidebar: { size: 268, mode: "split" },
    right: { size: 480, mode: "collapsed" },
    pinned: [],
    selected: null,
  };
}

function pane(value: StoredPane) {
  return (
    value &&
    Object.keys(value).length === 2 &&
    ["split", "collapsed", "maximized"].includes(value.mode) &&
    Number.isInteger(value.size) &&
    value.size >= 0 &&
    value.size <= 65536
  );
}

export const treePaneSizes = { initial: 160, minSize: 128, minMain: 300 } as const;
const treePathLimit = 4096;

function rememberPaths(paths: Iterable<string>, additions: string[]) {
  const recent = new Set(paths);
  // Refresh ancestors as well, so eviction cannot hide the requested directory.
  for (const path of additions) {
    recent.delete(path);
    recent.add(path);
  }
  return [...recent].slice(-treePathLimit);
}

export function expandDirectory(paths: string[], path: string) {
  const parts = path.split("/");
  const ancestors = parts.map((_, index) => parts.slice(0, index + 1).join("/"));
  return rememberPaths(paths, ancestors);
}

export function toggleFoldedDirectory(folded: ReadonlySet<string>, path: string) {
  return folded.has(path)
    ? [...folded].filter((item) => item !== path)
    : rememberPaths(folded, [path]);
}

function treePane(value: StoredPane, paths: string[]) {
  return (
    pane(value) &&
    value.mode !== "maximized" &&
    Array.isArray(paths) &&
    paths.length <= treePathLimit &&
    paths.every(workspacePath)
  );
}

// Persist location metadata, never contents. Authorization and version validity
// cannot be inferred from a saved tab and are rechecked by the owning page.
export function parseLayout(value: unknown): WorkspaceLayout {
  const state = value as WorkspaceLayout;
  if (
    !state ||
    Object.keys(state).length !==
      4 +
        Number("fileTree" in state) +
        Number("files" in state) +
        Number("childTitles" in state) +
        Number("review" in state) +
        Number("previousReviews" in state) +
        Number("sessionInfoOpen" in state) ||
    ("fileTree" in state &&
      (!state.fileTree ||
        Object.keys(state.fileTree).length !== 2 ||
        !treePane(state.fileTree.pane, state.fileTree.expanded))) ||
    ("sessionInfoOpen" in state && typeof state.sessionInfoOpen !== "boolean") ||
    !pane(state.sidebar) ||
    state.sidebar.mode === "maximized" ||
    !pane(state.right) ||
    !Array.isArray(state.pinned) ||
    state.pinned.length > 512 ||
    ("childTitles" in state &&
      (!state.childTitles ||
        typeof state.childTitles !== "object" ||
        Array.isArray(state.childTitles) ||
        !Object.entries(state.childTitles).every(
          ([id, title]) =>
            id.startsWith("child:") &&
            state.pinned.includes(id) &&
            typeof title === "string" &&
            title.length <= childTitleLimit,
        ))) ||
    new Set(state.pinned).size !== state.pinned.length ||
    !Array.from(state.pinned).every(
      (id) => typeof id === "string" && !!id.trim() && id.length <= 4096 && !id.includes("\0"),
    ) ||
    ("previousReviews" in state &&
      (!Array.isArray(state.previousReviews) ||
        state.previousReviews.length > 12 ||
        !state.previousReviews.every(validReview))) ||
    ("review" in state && !validReview(state.review)) ||
    !validFileTabs(state) ||
    !(state.selected === null || state.pinned.includes(state.selected))
  )
    throw Error("invalid_layout");
  return state;
}
function validReview(review: WorkspaceLayout["review"]) {
  const text = (s: string) => typeof s === "string" && s.length <= 4096 && !s.includes("\0");
  const scope = (s: string) => ["all", "staged", "unstaged"].includes(s);
  const state = review?.state;
  return (
    !!review &&
    Object.keys(review).length === 3 &&
    text(review.baseRef) &&
    text(review.branch) &&
    !!state &&
    Object.keys(state).every((k) =>
      [
        "changeTree",
        "path",
        "y",
        "version",
        "scope",
        "split",
        "layoutMode",
        "pendingOnly",
        "reviewed",
      ].includes(k),
    ) &&
    (!("changeTree" in state) ||
      (!!state.changeTree &&
        Object.keys(state.changeTree).length === 2 &&
        treePane(state.changeTree.pane, state.changeTree.folded))) &&
    scope(state.scope) &&
    typeof state.split === "boolean" &&
    (!("layoutMode" in state) ||
      (typeof state.layoutMode === "string" &&
        ["auto", "unified", "split"].includes(state.layoutMode))) &&
    typeof state.pendingOnly === "boolean" &&
    (!("path" in state) || workspacePath(state.path)) &&
    (!("version" in state) || text(state.version)) &&
    (!("y" in state) || (Number.isSafeInteger(state.y) && state.y >= 0)) &&
    Array.isArray(state.reviewed) &&
    state.reviewed.length <= 100000 &&
    state.reviewed.every(
      (m) =>
        Object.keys(m).length === 3 &&
        scope(m.scope) &&
        workspacePath(m.path) &&
        text(m.version) &&
        m.version.length > 0,
    )
  );
}
