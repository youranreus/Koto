import {
  Button,
  ContextMenu,
  Dialog,
  DropdownMenu,
  FileIcon,
  Icon,
  Switch,
  TextArea,
} from "@koto/design";
import {
  type DiffWebLineSelection,
  extractLineSelectionFromFileDiff,
  parseReviewPatch,
} from "@koto/diff-web/patch";
import {
  type GitDiffFileSummary,
  type GitFileScope,
  isGitReviewVersion,
  type SessionDiffPatchResult,
  type SessionDiffSummaryResult,
} from "@koto/protocol";
import { type FileDiffMetadata, parsePatchFiles, VirtualizedFileDiff } from "@pierre/diffs";
import { FileDiff, Virtualizer } from "@pierre/diffs/react";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { copyText } from "../clipboard.ts";
import { ResizeSash } from "../design/resize-sash.tsx";
import {
  basename,
  computeDiffLayout,
  dirname,
  FILE_BODY_MIN_WIDTH,
  FILE_TREE_MIN_WIDTH,
} from "../design/workbench-state.ts";
import { type DiffBridge, type DiffResult, gitGesture, type WriteChange } from "../diff-access.ts";
import type { FileTarget } from "../file-access.ts";
import {
  type DiffLayoutMode,
  type ReviewState,
  treePaneSizes,
  type WorkspaceLayout,
} from "../layout.ts";
import { useCopyFeedback } from "../use-copy-feedback.ts";

type SavedReview = NonNullable<WorkspaceLayout["review"]>;
type SummarySnapshot = Extract<DiffResult, { kind: "summary" }>;

const EMPTY_REVIEW: ReviewState = {
  scope: "all",
  split: false,
  layoutMode: "auto",
  pendingOnly: false,
  reviewed: [],
};

const SCOPE_LABELS: Record<GitFileScope, string> = {
  all: "未提交",
  staged: "已暂存",
  unstaged: "未暂存",
};

const LAYOUT_LABELS: Record<DiffLayoutMode, string> = {
  auto: "自动",
  split: "双栏",
  unified: "单栏",
};

function shortRef(ref: string): string {
  return ref.replace(/^refs\/(heads|remotes)\//, "");
}

function fileHash(file: GitDiffFileSummary, scope: GitFileScope): string | undefined {
  return scope === "all" ? file.diffHash : scope === "staged" ? file.stagedHash : file.unstagedHash;
}

function reviewVersion(
  file: GitDiffFileSummary | undefined,
  scope: GitFileScope,
): string | undefined {
  const hash = file && fileHash(file, scope);
  return hash && hash !== "unavailable" ? hash : undefined;
}

function parseDiffPatch(patch: string): FileDiffMetadata[] {
  return patch.length > 256 * 1024
    ? parsePatchFiles(patch, { disableLineMatching: true, throwOnError: true }).flatMap(
        (entry) => entry.files,
      )
    : parseReviewPatch({ patch });
}

function groupByFolder(files: readonly GitDiffFileSummary[]): Array<{
  folder: string;
  items: GitDiffFileSummary[];
}> {
  const map = new Map<string, GitDiffFileSummary[]>();
  for (const file of files) {
    const dir = dirname(file.path) || ".";
    const list = map.get(dir) ?? [];
    list.push(file);
    map.set(dir, list);
  }
  return Array.from(map.entries()).map(([folder, items]) => ({ folder, items }));
}

function badgeForStatus(status: GitDiffFileSummary["status"]): {
  glyph: string;
  cls: string;
  title: string;
} {
  if (status === "added") {
    return { glyph: "+", cls: "is-added", title: "新增" };
  }
  if (status === "deleted") {
    return { glyph: "-", cls: "is-deleted", title: "删除" };
  }
  return { glyph: "M", cls: "is-modified", title: "修改" };
}

function StageCheckButton({
  checked,
  label,
  gesture,
  onToggle,
}: {
  checked: boolean | "indeterminate";
  label: string;
  gesture?: string | undefined;
  onToggle: () => void;
}) {
  const state = checked === "indeterminate" ? "indeterminate" : checked ? "checked" : "unchecked";
  return (
    <button
      type="button"
      aria-pressed={checked === "indeterminate" ? "mixed" : checked}
      aria-label={label}
      title={label}
      data-state={state}
      data-git-action={gesture}
      className="wbLiveStageCheck"
      onClick={onToggle}
    >
      {checked === true && <Icon name="check" size="xs" />}
      {checked === "indeterminate" && <span className="wbLiveStageDash" aria-hidden="true" />}
    </button>
  );
}

function LiveDiffFileBody({
  file,
  scope,
  sessionId,
  split,
  theme,
  context,
  load,
  onQuote,
}: {
  file: GitDiffFileSummary;
  scope: GitFileScope;
  sessionId: string;
  split: boolean;
  theme: "light" | "dark";
  context: boolean;
  load: (
    path: string,
    scope: GitFileScope,
    includeContext: boolean,
  ) => Promise<SessionDiffPatchResult>;
  onQuote: (reference: string, snippet?: string) => void;
}) {
  const [loaded, setLoaded] = useState<{ binary: boolean; files: FileDiffMetadata[] } | "error">();
  const [selection, setSelection] = useState<DiffWebLineSelection | null>(null);
  const [retryCount, setRetryCount] = useState(0);
  const hostRef = useRef<HTMLDivElement>(null);
  const instancesRef = useRef<Set<VirtualizedFileDiff>>(new Set());
  const hash = fileHash(file, scope);

  const loadPatch = useEffectEvent(async () => {
    const result = await load(file.path, scope, context);
    if (
      result.truncated ||
      result.path !== file.path ||
      result.diffHash !== hash ||
      result.scope !== scope ||
      result.sessionId !== sessionId
    ) {
      throw Error("mismatch");
    }
    if (context && !result.isBinary && result.contextPatch === undefined) throw Error("no_context");
    const patch = context ? (result.contextPatch ?? "") : result.patch;
    const files = result.isBinary ? [] : parseDiffPatch(patch);
    if (!result.isBinary && patch.includes("\n@@ ") && !files.some((f) => f.hunks.length)) {
      throw Error("parse_empty");
    }
    return { binary: result.isBinary, files };
  });

  const requestKey = `${file.path}:${scope}:${hash ?? ""}:${context ? 1 : 0}:${retryCount}`;
  useEffect(() => {
    void requestKey;
    setLoaded(undefined);
    setSelection(null);
    const el = hostRef.current;
    if (!el) return;
    let active = true;
    let started = false;
    const startLoad = () => {
      if (started) return;
      started = true;
      void loadPatch().then(
        (data) => {
          if (active) setLoaded(data);
        },
        () => {
          if (active) setLoaded("error");
        },
      );
    };
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          observer.disconnect();
          startLoad();
        }
      },
      { rootMargin: "320px 0px" },
    );
    observer.observe(el);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [requestKey]);

  const handleSelectEnd = useEffectEvent(
    (
      meta: FileDiffMetadata,
      range: Parameters<typeof extractLineSelectionFromFileDiff>[1] | null,
    ) => {
      const next = range ? extractLineSelectionFromFileDiff(meta, range) : null;
      setSelection(next);
    },
  );

  const diffOptions = useMemo(
    () => (meta: FileDiffMetadata) => ({
      diffStyle: split ? ("split" as const) : ("unified" as const),
      themeType: theme,
      disableFileHeader: true,
      enableLineSelection: true,
      diffIndicators: "bars" as const,
      lineDiffType: "char" as const,
      tokenizeMaxLineLength: 4096,
      maxLineDiffLength: 4096,
      preferredHighlighter: "shiki-js" as const,
      hunkSeparators: "simple" as const,
      onLineSelectionEnd: (range: Parameters<typeof extractLineSelectionFromFileDiff>[1] | null) =>
        handleSelectEnd(meta, range),
      onPostRender: (host: HTMLElement, instance: unknown) => {
        if (instance instanceof VirtualizedFileDiff) {
          instancesRef.current.add(instance);
        }
        const shadow = host.shadowRoot;
        if (shadow) {
          for (const node of shadow.querySelectorAll<HTMLElement>(
            "[data-gutter][style], [data-content][style], [data-gutter-buffer][style], [data-buffer][style]",
          )) {
            const raw = node.getAttribute("style");
            if (!raw) continue;
            const gridRow = /grid-row\s*:\s*([^;]+)/i.exec(raw)?.[1]?.trim();
            if (gridRow && !node.style.gridRow) node.style.gridRow = gridRow;
            const minHeight = /min-height\s*:\s*([^;]+)/i.exec(raw)?.[1]?.trim();
            if (minHeight && !node.style.minHeight) node.style.minHeight = minHeight;
          }
        }
      },
    }),
    [split, theme],
  );

  const quotePath =
    selection && ((selection.side === "deletions" ? file.previousPath : undefined) ?? file.path);
  const quoteLabel =
    selection && quotePath
      ? `${quotePath}:${selection.startLine}${
          selection.endLine !== selection.startLine ? `-${selection.endLine}` : ""
        }${selection.side === "deletions" ? " (old)" : ""}`
      : "";

  return (
    <div ref={hostRef} className="wbDiffFileBody wbLivePierreBody">
      {selection && quotePath && (
        <div className="wbQuoteBar wbDiffQuoteBar" data-diff-quote-bar="true">
          <span className="wbQuoteBarMeta">已选 {quoteLabel}</span>
          <div className="wbQuoteBarActions">
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                onQuote(quoteLabel, selection.snippet);
                for (const inst of instancesRef.current) inst.setSelectedLines(null);
                setSelection(null);
              }}
            >
              <Icon name="text-quote" size="xs" />
              引用追问
            </Button>
            <Button
              size="sm"
              variant="ghost"
              aria-label="清除差异选区"
              onClick={() => {
                for (const inst of instancesRef.current) inst.setSelectedLines(null);
                setSelection(null);
              }}
            >
              <Icon name="x" size="xs" />
            </Button>
          </div>
        </div>
      )}
      {!loaded ? (
        <div className="wbDiffLoadingRow">正在加载变更…</div>
      ) : loaded === "error" ? (
        <div className="wbDiffLoadingRow" role="alert">
          <span>此文件的变更未能加载。</span>
          <Button size="sm" variant="ghost" onClick={() => setRetryCount((c) => c + 1)}>
            重试
          </Button>
        </div>
      ) : loaded.binary ? (
        <div className="wbDiffLoadingRow">二进制文件，暂不支持行内差异预览</div>
      ) : loaded.files.length === 0 ? (
        <div className="wbDiffLoadingRow">文件内容无文本差异</div>
      ) : (
        loaded.files.map((meta) => (
          <FileDiff
            key={`${meta.name ?? file.path}:${meta.prevName ?? ""}:${meta.type}`}
            fileDiff={meta}
            options={diffOptions(meta)}
          />
        ))
      )}
    </div>
  );
}

export interface LiveWorkbenchDiffProps {
  workspaceTick?: number;
  online?: boolean;
  target: FileTarget;
  bridge: DiffBridge;
  workbenchWidth: number;
  theme: "light" | "dark";
  saved: SavedReview[];
  onSaveReview: (review: SavedReview, scrolling?: boolean) => void;
  onOpenFile: (path: string) => void;
  onRevealFile?: ((path: string) => void) | undefined;
  onQuoteToDraft: (reference: string, snippet?: string) => void;
  onNotify: (message: string) => void;
  onError: (message: string) => void;
}

export function LiveWorkbenchDiff({
  workspaceTick = 0,
  online = true,
  target,
  bridge,
  workbenchWidth,
  theme,
  saved,
  onSaveReview,
  onOpenFile,
  onRevealFile,
  onQuoteToDraft,
  onNotify,
  onError,
}: LiveWorkbenchDiffProps) {
  const [snapshot, setSnapshot] = useState<SummarySnapshot>();
  const [error, setError] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [collapsedFiles, setCollapsedFiles] = useState<Record<string, boolean>>({});
  const [expandedContext, setExpandedContext] = useState<Record<string, boolean>>({});
  const [collapsedFolders, setCollapsedFolders] = useState<Record<string, boolean>>({});
  const [activeFilePath, setActiveFilePath] = useState<string | null>(null);
  const [copiedPath, confirmCopy] = useCopyFeedback();
  const [confirmation, setConfirmation] = useState<GitDiffFileSummary | "commit" | null>(null);
  const [commitMessage, setCommitMessage] = useState("");
  const [commitStageAll, setCommitStageAll] = useState(false);
  const [commitPush, setCommitPush] = useState(false);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const generationRef = useRef(0);
  const handleRef = useRef("");

  const rememberBranch = useEffectEvent((summary: SessionDiffSummaryResult) => {
    const branch = summary.branch ?? "";
    const baseRef = summary.baseRef ?? "";
    if (saved[0]?.branch !== branch || saved[0]?.baseRef !== baseRef) {
      onSaveReview(
        saved.find((item) => item.branch === branch && item.baseRef === baseRef) ?? {
          branch,
          baseRef,
          state: EMPTY_REVIEW,
        },
      );
    }
  });

  async function refresh(ref = "", write?: WriteChange) {
    const token = ++generationRef.current;
    setConfirmation(null);
    setError("");
    if (write) {
      const result = await bridge({ ...target, ...write }).catch(() => undefined);
      if (token !== generationRef.current) return;
      if (result?.kind === "closed") {
        onNotify(
          write.kind === "file" ? "文件变更已更新" : write.push ? "已提交并推送" : "已提交更改",
        );
        if (write.kind === "commit") setCommitMessage("");
      } else {
        onError(result?.kind === "error" ? result.message : "操作未确认，请核对分支和变更。");
      }
    }
    const result = await bridge({
      ...target,
      kind: "summary",
      ...(ref ? { baseRef: ref } : {}),
    }).catch(() => undefined);
    if (token !== generationRef.current) {
      if (result?.kind === "summary") {
        void bridge({ ...target, kind: "close", reviewId: result.reviewId }).catch(() => {});
      }
      return;
    }
    if (result?.kind !== "summary") {
      setError("无法读取变更，请核对分支和工作目录。");
      return;
    }
    handleRef.current = result.reviewId;
    rememberBranch(result.summary);
    setSnapshot(result);
  }

  const checkChanges = useEffectEvent(async () => {
    if (!online || !snapshot || confirmation || !handleRef.current) return;
    const token = generationRef.current;
    const result = await bridge({ ...target, kind: "check", reviewId: snapshot.reviewId }).catch(
      () => undefined,
    );
    if (result?.kind !== "summary") return;
    if (token !== generationRef.current) {
      void bridge({ ...target, kind: "close", reviewId: result.reviewId }).catch(() => {});
      return;
    }
    setConfirmation(null);
    handleRef.current = result.reviewId;
    rememberBranch(result.summary);
    setSnapshot(result);
  });
  useEffect(() => {
    if (workspaceTick) void checkChanges();
  }, [workspaceTick]);

  const startInitial = useEffectEvent(() => {
    void refresh(saved[0]?.baseRef ?? "");
  });

  useEffect(() => {
    if (!online) {
      setConfirmation(null);
      return;
    }
    startInitial();
    return () => {
      generationRef.current++;
      if (handleRef.current) {
        void bridge({
          sessionId: target.sessionId,
          targetKey: target.targetKey,
          scope: target.scope,
          kind: "close",
          reviewId: handleRef.current,
        }).catch(() => {});
      }
    };
  }, [bridge, target.sessionId, target.targetKey, target.scope, online]);

  if (!snapshot) {
    return (
      <div className="wbLiveStatus" role="status" data-wb-diff-root="true">
        {error ? (
          <>
            <span>{error}</span>
            <Button size="sm" variant="secondary" onClick={() => void refresh()}>
              重试
            </Button>
          </>
        ) : (
          "正在读取变更…"
        )}
      </div>
    );
  }

  const { summary, reviewId } = snapshot;
  const branch = summary.branch ?? "";
  const baseRef = summary.baseRef ?? "";
  const isReadOnly = Boolean(baseRef);
  const writable =
    online &&
    summary.isGitRepository &&
    !isReadOnly &&
    isGitReviewVersion(summary.workspaceVersion);
  const commitAllowed =
    writable &&
    Boolean(branch) &&
    summary.files.length > 0 &&
    summary.files.every((f) => f.actionVersion && f.actionVersion !== "unavailable");

  const currentReview =
    saved.find((item) => item.baseRef === baseRef && item.branch === branch)?.state ?? EMPTY_REVIEW;
  const activeScope: GitFileScope = isReadOnly ? "all" : currentReview.scope;
  const layoutMode: DiffLayoutMode =
    currentReview.layoutMode ?? (currentReview.split ? "split" : "auto");
  const changeTree = currentReview.changeTree ?? {
    pane: { mode: "split" as const, size: treePaneSizes.initial },
    folded: [],
  };
  const treeOpen = changeTree.pane.mode !== "collapsed";
  const layout = computeDiffLayout(workbenchWidth, changeTree.pane.size, treeOpen, layoutMode);

  function updateReview(patch: Partial<ReviewState>, scrolling = false) {
    onSaveReview(
      {
        branch,
        baseRef,
        state: { ...currentReview, ...patch },
      },
      scrolling,
    );
  }

  function isFileReviewed(file: GitDiffFileSummary): boolean {
    const ver = reviewVersion(file, activeScope);
    if (!ver) return false;
    return currentReview.reviewed.some(
      (m) => m.path === file.path && m.scope === activeScope && m.version === ver,
    );
  }

  function toggleReviewed(file: GitDiffFileSummary) {
    const ver = reviewVersion(file, activeScope);
    if (!ver) return;
    const exists = currentReview.reviewed.some(
      (m) => m.path === file.path && m.scope === activeScope && m.version === ver,
    );
    const next = exists
      ? currentReview.reviewed.filter(
          (m) => !(m.path === file.path && m.scope === activeScope && m.version === ver),
        )
      : [
          ...currentReview.reviewed.filter(
            (m) => !(m.path === file.path && m.scope === activeScope),
          ),
          { path: file.path, scope: activeScope, version: ver },
        ];
    updateReview({ reviewed: next });
  }

  if (!summary.isGitRepository) {
    return (
      <div className="wbDiffEmpty" data-wb-diff-root="true">
        <Icon name="diff" size="xl" />
        <strong>此目录没有 Git 仓库</strong>
        <p>初始化或切换到 Git 项目后，可在此审阅变更并执行暂存与提交。</p>
      </div>
    );
  }

  const scopedFiles = summary.files.filter((f) => {
    if (activeScope === "staged") return f.staged;
    if (activeScope === "unstaged") return f.unstaged;
    return true;
  });

  const visibleFiles = scopedFiles.filter((file) => {
    if (currentReview.pendingOnly && isFileReviewed(file)) return false;
    const q = searchQuery.trim().toLowerCase();
    if (q && !file.path.toLowerCase().includes(q)) return false;
    return true;
  });

  const groupedTree = groupByFolder(visibleFiles);
  const totalAdded = scopedFiles.reduce((sum, f) => sum + f.additions, 0);
  const totalRemoved = scopedFiles.reduce((sum, f) => sum + f.deletions, 0);
  const availableBranches = summary.branchRefs ?? [];

  function scrollToFile(filePath: string) {
    setActiveFilePath(filePath);
    if (collapsedFiles[filePath]) {
      setCollapsedFiles((prev) => ({ ...prev, [filePath]: false }));
    }
    requestAnimationFrame(() => {
      const node = scrollerRef.current?.querySelector<HTMLElement>(
        `[data-diff-file="${CSS.escape(filePath)}"]`,
      );
      node?.scrollIntoView({ behavior: "smooth", block: "start" });
    });
    if (layout.treeMode === "overlay") {
      updateReview({
        changeTree: { ...changeTree, pane: { ...changeTree.pane, mode: "collapsed" } },
      });
    }
  }

  function copyPath(filePath: string) {
    void confirmCopy(filePath, () => copyText(filePath)).then((ok) => {
      if (ok) onNotify(`已复制路径：${filePath}`);
    });
  }

  const branchItems = (
    <>
      <DropdownMenu.Item
        className="wbScopeMenuItem"
        onSelect={() => {
          if (baseRef) void refresh("");
        }}
      >
        <span>{branch ? `${branch}（工作区）` : "当前工作区"}</span>
        {!baseRef && (
          <span className="wbScopeMenuCheck">
            <Icon name="check" size="xs" />
          </span>
        )}
      </DropdownMenu.Item>
      <DropdownMenu.Separator />
      {availableBranches.map((candidate) => (
        <DropdownMenu.Item
          key={candidate}
          className="wbScopeMenuItem"
          onSelect={() => void refresh(candidate)}
        >
          <span>{shortRef(candidate)}</span>
          {baseRef === candidate && (
            <span className="wbScopeMenuCheck">
              <Icon name="check" size="xs" />
            </span>
          )}
        </DropdownMenu.Item>
      ))}
    </>
  );

  return (
    <div
      className="wbDiffRoot"
      data-wb-diff-root="true"
      data-workbench-diff="true"
      data-diff-scope={isReadOnly ? "branch" : activeScope}
      data-diff-split={layout.effectiveSplit ? "true" : "false"}
      data-diff-tree-mode={layout.treeMode}
    >
      {/* 44px Grok Build Clean Diff Toolbar: [± 未提交 +N -M ⌄] [branch ⌄]  ...  [...] [sidebar] */}
      <div className="wbToolbar wbDiffToolbar" role="toolbar" aria-label="变更审阅工具栏">
        <div className="wbToolbarGroup">
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button
                size="sm"
                variant="ghost"
                className="wbDiffScopeBtn"
                aria-label="对比来源"
                data-diff-scope-trigger="true"
              >
                <Icon name={isReadOnly ? "git-branch" : "diff"} size="sm" />
                <span className="wbDiffScopeLabel">
                  {isReadOnly ? `对比 ${shortRef(baseRef)}` : SCOPE_LABELS[activeScope]}
                </span>
                <span className="wbDiffToolbarStats">
                  <span className="isAdd">+{totalAdded}</span>
                  {totalRemoved > 0 && <span className="isDel">-{totalRemoved}</span>}
                </span>
                <Icon name="chevron-down" size="xs" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="start" className="wbDiffScopeMenu">
              {(["all", "staged", "unstaged"] as const).map((scopeOption) => (
                <DropdownMenu.Item
                  key={scopeOption}
                  className="wbScopeMenuItem"
                  onSelect={() => {
                    if (isReadOnly) {
                      void refresh("");
                    }
                    updateReview({ scope: scopeOption });
                  }}
                >
                  <Icon
                    name={
                      scopeOption === "staged"
                        ? "circle-plus"
                        : scopeOption === "unstaged"
                          ? "circle-minus"
                          : "diff"
                    }
                    size="sm"
                  />
                  <span>{SCOPE_LABELS[scopeOption]}</span>
                  {!isReadOnly && activeScope === scopeOption && (
                    <span className="wbScopeMenuCheck">
                      <Icon name="check" size="xs" />
                    </span>
                  )}
                </DropdownMenu.Item>
              ))}
              {!layout.showBaselineAndJump && availableBranches.length > 0 && (
                <>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Sub>
                    <DropdownMenu.SubTrigger>比较分支</DropdownMenu.SubTrigger>
                    <DropdownMenu.SubContent className="wbDiffBranchMenu">
                      {branchItems}
                    </DropdownMenu.SubContent>
                  </DropdownMenu.Sub>
                </>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Root>

          {layout.showBaselineAndJump && availableBranches.length > 0 && (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <Button
                  size="sm"
                  variant="ghost"
                  className="wbDiffBranchBtn"
                  aria-label="比较分支"
                  data-diff-baseline="true"
                >
                  <span>{baseRef ? shortRef(baseRef) : branch || "当前工作区"}</span>
                  <Icon name="chevron-down" size="xs" />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="start" className="wbDiffBranchMenu">
                {branchItems}
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          )}
        </div>

        <div className="wbToolbarSpacer" />

        <div className="wbToolbarGroup">
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button
                size="sm"
                variant="ghost"
                shape="square"
                aria-label="更多审阅操作"
                data-diff-options-trigger="true"
              >
                <Icon name="more-horizontal" size="base" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content align="end">
              {(["auto", "split", "unified"] as const).map((mode) => (
                <DropdownMenu.Item
                  key={mode}
                  onSelect={() =>
                    updateReview({
                      layoutMode: mode,
                      split:
                        mode === "split"
                          ? true
                          : mode === "unified"
                            ? false
                            : layout.effectiveSplit,
                    })
                  }
                >
                  <Icon
                    name={layoutMode === mode ? "check" : mode === "split" ? "columns-2" : "rows"}
                    size="sm"
                  />
                  <span>
                    {mode === "auto"
                      ? `自动布局（当前${layout.effectiveSplit ? "双栏" : "单栏"}）`
                      : `${LAYOUT_LABELS[mode]}视图`}
                  </span>
                </DropdownMenu.Item>
              ))}
              <DropdownMenu.Separator />
              <DropdownMenu.Item
                onSelect={() => updateReview({ pendingOnly: !currentReview.pendingOnly })}
              >
                <Icon name={currentReview.pendingOnly ? "check" : "circle"} size="sm" />
                <span>仅看未审阅</span>
              </DropdownMenu.Item>
              {commitAllowed && (
                <DropdownMenu.Item
                  onSelect={() => {
                    setCommitStageAll(!summary.stagedCount);
                    setCommitPush(false);
                    setConfirmation("commit");
                  }}
                >
                  <Icon name="check" size="sm" />
                  <span>提交更改…</span>
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Separator />
              <DropdownMenu.Item onSelect={() => void refresh(baseRef)}>
                <Icon name="rotate-cw" size="sm" />
                <span>刷新变更</span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>

          <Button
            size="sm"
            variant="ghost"
            shape="square"
            className="wbSidebarToggleBtn"
            aria-label="切换变更列表"
            title="显示或隐藏变更文件列表"
            aria-pressed={treeOpen}
            onClick={() =>
              updateReview({
                changeTree: {
                  ...changeTree,
                  pane: { ...changeTree.pane, mode: treeOpen ? "collapsed" : "split" },
                },
              })
            }
          >
            <Icon name="sidebar" size="base" />
          </Button>
        </div>
      </div>

      {/* Continuous Diff Stream (Left) + Grok Build Changed Files Tree (Right) */}
      <div className="wbSplitContainer">
        <Virtualizer className="wbDiffStream koto-scroll-area">
          <div ref={scrollerRef} className="wbDiffStreamInner" data-diff-stream="true">
            {isReadOnly && (
              <div className="wbDiffReadOnlyBanner">
                <Icon name="git-branch" size="xs" />
                <span>
                  只读分支比较（{shortRef(baseRef)} → {branch || "HEAD"}）：仅支持阅读与引用追问
                </span>
              </div>
            )}

            {!writable && !isReadOnly && (
              <div className="wbDiffReadOnlyBanner">
                <Icon name="info" size="xs" />
                <span>无法确认工作区版本，仅可查看变更。</span>
              </div>
            )}

            {visibleFiles.length === 0 ? (
              <div className="wbDiffEmpty">
                <Icon name="circle-check" size="xl" />
                <strong>当前范围没有更改</strong>
                <p>可切换比较范围或清空搜索筛选。</p>
              </div>
            ) : (
              visibleFiles.map((file) => {
                const collapsed = Boolean(collapsedFiles[file.path]);
                const reviewed = isFileReviewed(file);
                const canWriteFile = writable && file.actionVersion !== "unavailable";
                const isFullyStaged = file.staged && !file.unstaged;
                const toggleAction: "stage" | "unstage" = isFullyStaged ? "unstage" : "stage";
                const stageWrite: WriteChange = {
                  kind: "file",
                  reviewId,
                  path: file.path,
                  action: toggleAction,
                };
                const stageGesture = canWriteFile
                  ? gitGesture({ ...target, ...stageWrite })
                  : undefined;

                return (
                  <section
                    key={file.path}
                    className="wbDiffFileCard"
                    data-diff-file={file.path}
                    data-reviewed={reviewed ? "true" : "false"}
                    data-staged={file.staged ? "true" : "false"}
                  >
                    {/* 36px Grok Build Clean Sticky File Header */}
                    <ContextMenu.Root>
                      <ContextMenu.Trigger asChild>
                        <header className="wbDiffFileHeader" data-diff-file-header="true">
                          <button
                            type="button"
                            className="wbDiffCollapseBtn"
                            aria-label={`${collapsed ? "展开" : "折叠"} ${file.path}`}
                            aria-expanded={!collapsed}
                            onClick={() =>
                              setCollapsedFiles((prev) => ({ ...prev, [file.path]: !collapsed }))
                            }
                          >
                            <span className="wbDiffFileIconSlot">
                              <span className="wbDiffFileIcon">
                                <FileIcon path={file.path} />
                              </span>
                              <span className="wbDiffChevronIcon">
                                <Icon
                                  name={collapsed ? "chevron-right" : "chevron-down"}
                                  size="xs"
                                />
                              </span>
                            </span>
                          </button>

                          <button
                            type="button"
                            className="wbDiffFilePathBtn"
                            title={`打开文件 ${file.path}`}
                            data-diff-open-file={file.path}
                            onClick={() => onOpenFile(file.path)}
                          >
                            <span className="wbDiffFilePath">{file.path}</span>
                          </button>

                          <span className="wbDiffFileStats">
                            {file.additions > 0 && <span className="isAdd">+{file.additions}</span>}
                            {file.deletions > 0 && <span className="isDel">-{file.deletions}</span>}
                          </span>

                          <button
                            type="button"
                            className="wbDiffCopyPathBtn"
                            aria-label={`复制路径 ${file.path}`}
                            title="复制路径"
                            onClick={() => void confirmCopy(file.path, () => copyText(file.path))}
                          >
                            <Icon name={copiedPath === file.path ? "check" : "copy"} size="xs" />
                          </button>

                          <div className="wbDiffHeaderSpacer" />

                          <div className="wbDiffFileActions">
                            {file.status === "added" && (
                              <span className="wbDiffCreatedTag">已创建</span>
                            )}
                            {canWriteFile && (
                              <>
                                {(file.unstaged || file.staged) && !file.submodule && (
                                  <Button
                                    size="sm"
                                    variant="ghost"
                                    shape="square"
                                    aria-label="丢弃更改…"
                                    title="放弃更改"
                                    onClick={() => setConfirmation(file)}
                                  >
                                    <Icon name="undo-2" size="sm" />
                                  </Button>
                                )}
                                <StageCheckButton
                                  label={isFullyStaged ? "取消暂存" : "暂存"}
                                  checked={
                                    isFullyStaged ? true : file.staged ? "indeterminate" : false
                                  }
                                  gesture={stageGesture}
                                  onToggle={() => void refresh("", stageWrite)}
                                />
                              </>
                            )}
                          </div>
                        </header>
                      </ContextMenu.Trigger>
                      <ContextMenu.Content>
                        {onRevealFile && (
                          <ContextMenu.Item onSelect={() => onRevealFile(file.path)}>
                            用 Finder 打开
                          </ContextMenu.Item>
                        )}
                        <ContextMenu.Item onSelect={() => onOpenFile(file.path)}>
                          打开文件
                        </ContextMenu.Item>
                        <ContextMenu.Item onSelect={() => copyPath(file.path)}>
                          复制路径
                        </ContextMenu.Item>
                        <ContextMenu.Item
                          onSelect={() =>
                            setExpandedContext((prev) => ({
                              ...prev,
                              [file.path]: !prev[file.path],
                            }))
                          }
                        >
                          {expandedContext[file.path] ? "收起完整上下文" : "展开完整上下文"}
                        </ContextMenu.Item>
                        <ContextMenu.Item onSelect={() => toggleReviewed(file)}>
                          {reviewed ? "标记为未审阅" : "标记为已审阅"}
                        </ContextMenu.Item>
                      </ContextMenu.Content>
                    </ContextMenu.Root>

                    {!collapsed && (
                      <LiveDiffFileBody
                        file={file}
                        scope={activeScope}
                        sessionId={summary.sessionId}
                        split={layout.effectiveSplit}
                        theme={theme}
                        context={Boolean(expandedContext[file.path])}
                        load={async (path, range, includeContext) => {
                          const res = await bridge({
                            ...target,
                            kind: "patch",
                            reviewId,
                            path,
                            range,
                            context: includeContext,
                          });
                          if (res.kind !== "patch") throw Error("patch_failed");
                          return res.patch;
                        }}
                        onQuote={onQuoteToDraft}
                      />
                    )}
                  </section>
                );
              })
            )}
          </div>
        </Virtualizer>

        {/* Right Changed Files Tree (Grok Build / #134 exact layout) */}
        {treeOpen && layout.treeMode === "overlay" && (
          <button
            type="button"
            className="wbOverlayScrim"
            aria-label="关闭变更列表浮层"
            onClick={() =>
              updateReview({
                changeTree: { ...changeTree, pane: { ...changeTree.pane, mode: "collapsed" } },
              })
            }
          />
        )}

        {treeOpen && (
          <div
            className={`wbRightTree wbDiffFileList ${layout.treeMode === "overlay" ? "isOverlay" : "isDocked"}`}
            data-diff-tree-panel="true"
            data-tree-mode={layout.treeMode}
            style={{
              width: layout.treeWidth,
              maxWidth: layout.treeMode === "overlay" ? `${layout.maxOverlayWidth}px` : undefined,
            }}
          >
            {layout.treeMode === "docked" && (
              <ResizeSash
                label="变更列表宽度"
                side="left"
                reverse
                min={FILE_TREE_MIN_WIDTH}
                max={Math.max(FILE_TREE_MIN_WIDTH, workbenchWidth - FILE_BODY_MIN_WIDTH)}
                value={layout.treeWidth}
                onResize={(size) =>
                  updateReview(
                    { changeTree: { ...changeTree, pane: { ...changeTree.pane, size } } },
                    true,
                  )
                }
              />
            )}

            <div className="wbDiffTreeSearchRow">
              <div className="wbDiffSearchBox">
                <Icon name="search" size="xs" />
                <input
                  className="wbDiffSearchInput"
                  aria-label="搜索文件"
                  placeholder="搜索文件"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                />
                {searchQuery && (
                  <button
                    type="button"
                    className="wbDiffSearchClear"
                    aria-label="清空搜索"
                    onClick={() => setSearchQuery("")}
                  >
                    <Icon name="x" size="xs" />
                  </button>
                )}
              </div>
            </div>

            <section className="wbTreeScroll koto-scroll-area" aria-label="变更文件列表">
              <div className="wbDiffTreeSummary">
                <span>{visibleFiles.length} 个文件已更改</span>
              </div>

              <ul className="wbResetList wbDiffFolderTree">
                {groupedTree.map(({ folder, items }) => {
                  const isCollapsed = Boolean(collapsedFolders[folder]);
                  return (
                    <li key={folder} className="wbDiffFolderGroup">
                      <button
                        type="button"
                        className="wbDiffFolderRow"
                        aria-expanded={!isCollapsed}
                        onClick={() =>
                          setCollapsedFolders((prev) => ({ ...prev, [folder]: !prev[folder] }))
                        }
                      >
                        <Icon name={isCollapsed ? "chevron-right" : "chevron-down"} size="xs" />
                        <span>{folder}</span>
                      </button>

                      {!isCollapsed && (
                        <ul className="wbResetList">
                          {items.map((file) => {
                            const badge = badgeForStatus(file.status);
                            const canWriteFile = writable && file.actionVersion !== "unavailable";
                            const isFullyStaged = file.staged && !file.unstaged;
                            const rowWrite: WriteChange = {
                              kind: "file",
                              reviewId,
                              path: file.path,
                              action: isFullyStaged ? "unstage" : "stage",
                            };
                            return (
                              <li key={file.path} className="wbDiffTreeFileItem">
                                {canWriteFile && (
                                  <StageCheckButton
                                    label={`列表中${isFullyStaged ? "取消暂存" : "暂存"} ${file.path}`}
                                    checked={
                                      isFullyStaged ? true : file.staged ? "indeterminate" : false
                                    }
                                    gesture={gitGesture({ ...target, ...rowWrite })}
                                    onToggle={() => void refresh("", rowWrite)}
                                  />
                                )}
                                <button
                                  type="button"
                                  className={`wbTreeRow wbDiffTreeRow ${activeFilePath === file.path ? "isActive" : ""}`}
                                  data-diff-tree-item={file.path}
                                  onClick={() => scrollToFile(file.path)}
                                >
                                  <span className="wbTreeIcon">
                                    <FileIcon path={file.path} />
                                  </span>
                                  <span className="wbTreeLabel">{basename(file.path)}</span>
                                  <span className="wbDiffTreeMeta">
                                    {file.additions > 0 && (
                                      <span className="isAdd">+{file.additions}</span>
                                    )}
                                    <span className={`wbGitBadge ${badge.cls}`} title={badge.title}>
                                      {badge.glyph}
                                    </span>
                                  </span>
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          </div>
        )}
      </div>

      {/* Discard Confirmation & Commit/Push Dialog (with data-git-action trusted gesture!) */}
      {confirmation && (
        <Dialog.Root
          open
          onOpenChange={(open) => {
            if (!open) setConfirmation(null);
          }}
        >
          <Dialog.Content className="sheet wbDiscardDialog" dismissOnOutside={false}>
            <Dialog.Title>
              {confirmation === "commit" ? "确认提交" : "丢弃此文件的全部更改？"}
            </Dialog.Title>
            <Dialog.Description>
              {branch || "未选择分支"} · {summary.cwd}
            </Dialog.Description>
            {confirmation === "commit" ? (
              <div className="wbCommitForm">
                <TextArea
                  aria-label="提交说明"
                  placeholder="填写提交说明"
                  maxLength={16384}
                  value={commitMessage}
                  onChange={(e) => setCommitMessage(e.target.value)}
                />
                <label className="wbCommitSwitchRow" htmlFor="wb-git-stage-all">
                  <span>暂存全部变更（含未跟踪的文件）</span>
                  <Switch
                    id="wb-git-stage-all"
                    aria-label="暂存全部变更"
                    checked={commitStageAll}
                    onCheckedChange={setCommitStageAll}
                  />
                </label>
                <label className="wbCommitSwitchRow" htmlFor="wb-git-push">
                  <span>提交后推送到远程仓库</span>
                  <Switch
                    id="wb-git-push"
                    aria-label="提交后推送"
                    checked={commitPush}
                    onCheckedChange={setCommitPush}
                  />
                </label>
                <div className="wbCommitCountHint">
                  {commitStageAll ? summary.files.length : summary.stagedCount} 个文件将提交到{" "}
                  {branch}
                </div>
              </div>
            ) : (
              <p className="wbDiscardBody">
                将丢弃「<bdi>{confirmation.path}</bdi>」已暂存和未暂存的全部更改。
                {confirmation.status === "added"
                  ? "文件将被永久删除。"
                  : "文件将恢复到上次提交的版本。"}
                此操作无法撤销。
              </p>
            )}
            <div className="wbDiscardActions">
              <Dialog.Close asChild>
                <Button variant="secondary">取消</Button>
              </Dialog.Close>
              {confirmation === "commit" ? (
                <Button
                  variant="primary"
                  disabled={!commitMessage.trim() || (!commitStageAll && !summary.stagedCount)}
                  data-git-action={gitGesture({
                    ...target,
                    kind: "commit",
                    message: commitMessage,
                    stageAll: commitStageAll,
                    push: commitPush,
                    reviewId,
                    confirmed: true,
                  })}
                  onClick={() =>
                    void refresh("", {
                      kind: "commit",
                      message: commitMessage,
                      stageAll: commitStageAll,
                      push: commitPush,
                      reviewId,
                      confirmed: true,
                    })
                  }
                >
                  {commitPush ? "确认提交并推送" : "确认提交"}
                </Button>
              ) : (
                <Button
                  variant="danger"
                  data-git-action={gitGesture({
                    ...target,
                    kind: "file",
                    path: confirmation.path,
                    reviewId,
                    action: "discard",
                    confirmed: true,
                  })}
                  onClick={() =>
                    void refresh("", {
                      kind: "file",
                      path: confirmation.path,
                      reviewId,
                      action: "discard",
                      confirmed: true,
                    })
                  }
                >
                  确认丢弃
                </Button>
              )}
            </div>
          </Dialog.Content>
        </Dialog.Root>
      )}
    </div>
  );
}
