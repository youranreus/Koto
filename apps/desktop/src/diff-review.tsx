import { Button, DropdownMenu, FileIcon, Icon, Input, Select, SplitPane } from "@koto/design";
import {
  type DiffWebLineSelection,
  extractLineSelectionFromFileDiff,
  parseReviewPatch,
} from "@koto/diff-web/patch";
import type {
  GitDiffFileSummary,
  GitFileScope,
  SessionDiffPatchResult,
  SessionDiffSummaryResult,
} from "@koto/protocol";
import { type FileDiffMetadata, parsePatchFiles, VirtualizedFileDiff } from "@pierre/diffs";
import { FileDiff, useVirtualizer, Virtualizer } from "@pierre/diffs/react";
import {
  type ReactNode,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import styles from "./diff-review.module.css";
import {
  type DiffLayoutMode,
  type ReviewState,
  toggleFoldedDirectory,
  treePaneSizes,
} from "./layout.ts";

export type Quote = (
  path: string,
  first: number,
  last: number,
  text: string,
  side?: "additions" | "deletions",
) => void;

export type { ReviewState } from "./layout.ts";
export interface DiffReviewProps {
  summary: SessionDiffSummaryResult;
  validate: (path: string, scope: GitFileScope) => Promise<void>;
  load: (
    path: string,
    scope: GitFileScope,
    includeContext: boolean,
  ) => Promise<SessionDiffPatchResult>;
  state?: ReviewState | undefined;
  onState: (state: ReviewState, scrolling?: boolean) => void;
  onQuote: Quote;
  onOpen?: (path: string) => void;
  actions?: (file: GitDiffFileSummary) => ReactNode;
  onSelectBaseRef?: (ref: string) => void;
  onRefresh?: () => void;
  commitAllowed?: boolean;
  onCommit?: () => void;
  notice?: string;
}

const scopeLabels: Record<GitFileScope, string> = {
  all: "全部未提交",
  unstaged: "未暂存",
  staged: "已暂存",
};
const scopeOrder: readonly GitFileScope[] = ["all", "unstaged", "staged"];

function shortRef(ref: string) {
  return ref.replace(/^refs\/(heads|remotes)\//, "");
}

function fileHash(file: GitDiffFileSummary, scope: GitFileScope) {
  return scope === "all" ? file.diffHash : scope === "staged" ? file.stagedHash : file.unstagedHash;
}

function reviewVersion(file: GitDiffFileSummary | undefined, scope: GitFileScope) {
  const hash = file && fileHash(file, scope);
  return hash && hash !== "unavailable" ? hash : undefined;
}

function Stats({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className={styles.stats}>
      <span>+{additions}</span> <span>−{deletions}</span>
    </span>
  );
}

function parse(patch: string) {
  // Large changes can contain a single deletion block followed by tens of
  // thousands of insertions. Do not attempt quadratic similarity alignment.
  return patch.length > 256 * 1024
    ? parsePatchFiles(patch, { disableLineMatching: true, throwOnError: true }).flatMap(
        (entry) => entry.files,
      )
    : parseReviewPatch({ patch });
}

function counts(files: FileDiffMetadata[]) {
  let additions = 0,
    deletions = 0;
  for (const file of files)
    for (const hunk of file.hunks) {
      additions += hunk.additionLines;
      deletions += hunk.deletionLines;
    }
  return { additions, deletions };
}

type Line = { line: number; side: "additions" | "deletions" };
function findLine(file: FileDiffMetadata, query: string, number: boolean, after?: Line) {
  let advance = !after;
  for (const side of ["additions", "deletions"] as const) {
    const old = side === "deletions";
    const lines = old ? file.deletionLines : file.additionLines;
    for (const h of file.hunks) {
      const start = old ? h.deletionStart : h.additionStart;
      const index = old ? h.deletionLineIndex : h.additionLineIndex;
      const count = old ? h.deletionCount : h.additionCount;
      for (let n = 0; n < count; n++) {
        const line = start + n;
        if (number ? line !== Number(query) : !lines[index + n]?.includes(query)) continue;
        if (advance) return { line, side };

        if (after?.side === side && after.line === line) advance = true;
      }
    }
  }
  return undefined;
}

function point(event: PointerEvent) {
  const path = event.composedPath();
  const line = path.find(
    (node): node is HTMLElement =>
      node instanceof HTMLElement &&
      (node.hasAttribute("data-line") || node.hasAttribute("data-column-number")),
  );
  if (!line) return;
  const side: Line["side"] =
    line.dataset.lineType === "change-deletion" || line.closest("code[data-deletions]")
      ? "deletions"
      : "additions";
  const gutter = line.hasAttribute("data-column-number");
  const num = Number(gutter ? line.dataset.columnNumber : line.dataset.line);
  if (!Number.isFinite(num)) return;
  const section = path.find(
    (node): node is HTMLElement =>
      node instanceof HTMLElement && node.tagName === "SECTION" && node.hasAttribute("data-path"),
  );
  return {
    line: num,
    side,
    x: event.clientX,
    gutter,
    path: section?.dataset.path,
  };
}

type Match = { file: FileDiffMetadata; query: string; result: Line };
type Search = (file: FileDiffMetadata, query: string) => void;

function readDocumentTheme(): "light" | "dark" | "system" {
  const attr = document.documentElement.dataset.theme;
  return attr === "dark" || attr === "light" ? attr : "system";
}

function useDocumentTheme() {
  const [themeType, setThemeType] = useState<"light" | "dark" | "system">(readDocumentTheme);
  useEffect(() => {
    const sync = () => setThemeType(readDocumentTheme());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    return () => observer.disconnect();
  }, []);
  return themeType;
}

function PatchBody({
  match,
  search,
  file,
  split,
  onQuote,
  path,
  previousPath,
  context,
  onToggleContext,
  selection,
  onSelect,
  isDragBlocked,
  registerInstance,
}: {
  match?: Match | undefined;
  search?: Search;
  file: FileDiffMetadata;
  split: boolean;
  onQuote?: Quote | undefined;
  path?: string | undefined;
  previousPath?: string | undefined;
  context?: boolean | undefined;
  onToggleContext?: (() => void) | undefined;
  selection: DiffWebLineSelection | null;
  onSelect: (selection: DiffWebLineSelection | null) => void;
  isDragBlocked?: (() => boolean) | undefined;
  registerInstance?: ((instance: VirtualizedFileDiff | null) => void) | undefined;
}) {
  const anchor = useRef<ReturnType<typeof point>>(undefined);
  const view = useVirtualizer();
  const rendered = useRef<{ host: HTMLElement; instance: VirtualizedFileDiff } | null>(null);
  const last = useRef<{ query: string; result: Line } | null>(null);
  const [missing, report] = useState(false);

  useEffect(() => {
    return () => registerInstance?.(null);
  }, [registerInstance]);

  function jump(query: string, number: boolean) {
    const after = !number && last.current?.query === query ? last.current.result : undefined;
    if (search && query && !number) {
      report(false);
      search(file, query);
      return;
    }
    reveal(
      query,
      query ? (findLine(file, query, number, after) ?? findLine(file, query, number)) : undefined,
    );
  }

  function reveal(query: string, result?: Line) {
    const target = rendered.current;
    const viewport = view?.getRoot();
    if (!target || !view || !(viewport instanceof HTMLElement)) return;
    const pos = result && target.instance.getLinePosition(result.line, result.side);
    report(!pos);
    if (!result || !pos) return;
    last.current = { query, result };
    const range = { start: result.line, end: result.line, side: result.side };
    target.instance.setSelectedLines(range);
    onSelect(extractLineSelectionFromFileDiff(file, range));
    view.scrollTo({
      top: view.getOffsetInScrollContainer(target.host) + pos.top - viewport.clientHeight / 2,
    });
  }

  const focusMatch = useEffectEvent((hit: Match) => reveal(hit.query, hit.result));
  useEffect(() => {
    if (!match || match.file !== file) return;
    const frame = requestAnimationFrame(() => focusMatch(match));
    return () => cancelAnimationFrame(frame);
  }, [match, file]);

  const handleLineSelectionEnd = useEffectEvent(
    (range: Parameters<typeof extractLineSelectionFromFileDiff>[1] | null) => {
      if (isDragBlocked?.()) {
        rendered.current?.instance.setSelectedLines(null);
        onSelect(null);
        return;
      }
      const next = range ? extractLineSelectionFromFileDiff(file, range) : null;
      if (!next && range) rendered.current?.instance.setSelectedLines(null);
      onSelect(next);
    },
  );

  const themeType = useDocumentTheme();

  const options = useMemo(
    () => ({
      diffStyle: split ? ("split" as const) : ("unified" as const),
      themeType,
      disableFileHeader: true,
      enableLineSelection: true,
      diffIndicators: "bars" as const,
      lineDiffType: "char" as const,
      tokenizeMaxLineLength: 4096,
      maxLineDiffLength: 4096,
      preferredHighlighter: "shiki-js" as const,
      onPostRender: (host: HTMLElement, instance: unknown) => {
        if (instance instanceof VirtualizedFileDiff) {
          rendered.current = { host, instance };
          registerInstance?.(instance);
        }
        // Under strict CSP (style-src 'self' without unsafe-inline), Chromium ignores
        // inline `style="..."` attributes parsed from innerHTML. Sync structural grid-row
        // and min-height declarations via CSSOM so multi-line subgrid rows never collapse.
        const shadow = host.shadowRoot;
        if (shadow) {
          for (const el of shadow.querySelectorAll<HTMLElement>(
            "[data-gutter][style], [data-content][style], [data-gutter-buffer][style], [data-buffer][style]",
          )) {
            const raw = el.getAttribute("style");
            if (!raw) continue;
            const gridRow = /grid-row\s*:\s*([^;]+)/i.exec(raw)?.[1]?.trim();
            if (gridRow && !el.style.gridRow) el.style.gridRow = gridRow;
            const minHeight = /min-height\s*:\s*([^;]+)/i.exec(raw)?.[1]?.trim();
            if (minHeight && !el.style.minHeight) el.style.minHeight = minHeight;
          }
        }
      },
      hunkSeparators: "simple" as const,
      onLineSelectionEnd: (
        range: Parameters<typeof extractLineSelectionFromFileDiff>[1] | null,
      ) => {
        handleLineSelectionEnd(range);
      },
    }),
    [split, registerInstance, themeType],
  );

  const quotePath =
    selection &&
    ((selection.side === "deletions" ? previousPath : undefined) ?? path ?? selection.path);
  const quoteLabel =
    selection && quotePath
      ? `${quotePath}:L${selection.startLine}${
          selection.endLine !== selection.startLine ? `-L${selection.endLine}` : ""
        }${selection.side === "deletions" ? " (old)" : ""}`
      : "";

  return (
    <>
      <div className={styles.subbar}>
        {["查找变更", "跳转到行"].map((label, i) => (
          <Input
            key={label}
            placeholder={label}
            aria-label={label}
            inputMode={i ? "numeric" : "text"}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                jump(e.currentTarget.value, i === 1);
              }
            }}
          />
        ))}
        {onToggleContext && (
          <Button size="sm" variant="quiet" aria-pressed={context} onClick={onToggleContext}>
            {context ? "收起上下文" : "展开上下文"}
          </Button>
        )}
        {missing && <span role="status">未找到</span>}
      </div>
      <div
        onPointerDownCapture={(e) => {
          anchor.current = point(e.nativeEvent);
        }}
        onPointerUpCapture={(e) => {
          const start = anchor.current;
          anchor.current = undefined;
          const end = point(e.nativeEvent);
          if (!start) return;
          if (
            !end ||
            start.side !== end.side ||
            (start.path && end.path && start.path !== end.path)
          ) {
            rendered.current?.instance.setSelectedLines(null);
            onSelect(null);
            return;
          }
          if (
            !start.gutter &&
            start.line === end.line &&
            Math.abs(start.x - end.x) < 3 &&
            !window.getSelection()?.toString()
          )
            return;
          const extracted = extractLineSelectionFromFileDiff(file, {
            start: start.line,
            end: end.line,
            side: start.side,
          });
          if (!extracted) {
            rendered.current?.instance.setSelectedLines(null);
            onSelect(null);
            return;
          }
          onSelect(extracted);
        }}
      >
        <FileDiff fileDiff={file} options={options} />
      </div>
      {selection && onQuote && quotePath && (
        <div className={styles.quoteBar} data-diff-quote>
          <span className={styles.quoteLabel} title={quoteLabel}>
            {quoteLabel}
          </span>
          <Button
            size="sm"
            onClick={() => {
              onQuote(
                quotePath,
                selection.startLine,
                selection.endLine,
                selection.snippet,
                selection.side,
              );
              rendered.current?.instance.setSelectedLines(null);
              onSelect(null);
            }}
          >
            引用追问
          </Button>
          <Button
            size="sm"
            variant="quiet"
            onClick={() => {
              rendered.current?.instance.setSelectedLines(null);
              onSelect(null);
            }}
          >
            清除
          </Button>
        </div>
      )}
    </>
  );
}

export function InlineDiff({
  defaultOpen = false,
  patch,
  path,
  onQuote,
}: {
  patch: string;
  defaultOpen?: boolean;
  path?: string | undefined;
  onQuote?: Quote | undefined;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [selection, setSelection] = useState<{ part: number; data: DiffWebLineSelection } | null>(
    null,
  );
  const files = useMemo(() => {
    try {
      return parse(patch);
    } catch {
      return [];
    }
  }, [patch]);
  return (
    <details open={open} className={styles.inline} onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>
        {path && <FileIcon path={path} />}
        {path ?? "变更审阅"} <Stats {...counts(files)} />
      </summary>
      {open && (
        <Virtualizer className={styles.scroller ?? ""}>
          {files.length
            ? files.map((file, part) => (
                <div key={JSON.stringify([file.name, part])}>
                  {!path && (
                    <div className={styles.path}>
                      <FileIcon path={file.name} />
                      {file.name}
                    </div>
                  )}
                  <PatchBody
                    file={file}
                    split={false}
                    onQuote={onQuote}
                    selection={selection?.part === part ? selection.data : null}
                    onSelect={(data) => setSelection(data ? { part, data } : null)}
                  />
                </div>
              ))
            : "无文本差异"}
        </Virtualizer>
      )}
    </details>
  );
}

interface Loaded {
  binary: boolean;
  files: FileDiffMetadata[];
}
interface ReviewEntry {
  element: HTMLElement;
  context: boolean;
  read: () => Promise<Loaded>;
  reveal: (match: Match, data: Loaded) => void;
  clearVisualSelection: () => void;
}
type Entries = Map<string, ReviewEntry>;

function Change({
  entries,
  search,
  file,
  review,
  scope,
  split,
  reviewed,
  folded,
  onSetFolded,
  toggle,
  readyForScroll,
  activeSelection,
  onSelect,
  isDragBlocked,
}: {
  entries: Entries;
  search: Search;
  file: GitDiffFileSummary;
  review: DiffReviewProps;
  scope: GitFileScope;
  split: boolean;
  reviewed: boolean;
  folded: boolean;
  onSetFolded: (next: boolean) => void;
  toggle: () => void;
  readyForScroll: (path: string) => void;
  activeSelection: { path: string; part: number; data: DiffWebLineSelection } | null;
  onSelect: (part: number, data: DiffWebLineSelection | null) => void;
  isDragBlocked: () => boolean;
}) {
  const [context, expand] = useState(false);
  const [match, focus] = useState<Match>();
  const cache = useRef(new Map<boolean, Loaded>());
  const [loaded, show] = useState<Loaded | "error">();
  const section = useRef<HTMLElement>(null);
  const instances = useRef(new Set<VirtualizedFileDiff>());
  const prevFolded = useRef(folded);

  useEffect(() => {
    if (prevFolded.current !== folded) {
      prevFolded.current = folded;
      show(undefined);
      focus(undefined);
    }
  }, [folded]);

  const hash = fileHash(file, scope);
  const session = review.summary.sessionId;
  const path = file.path;

  useLayoutEffect(() => {
    const element = section.current;
    if (!element) return;
    async function readPatch(): Promise<Loaded> {
      const result = await review.load(path, scope, context);
      if (
        result.truncated ||
        result.path !== path ||
        result.diffHash !== hash ||
        result.scope !== scope ||
        result.sessionId !== session
      )
        throw Error();
      if (context && !result.isBinary && result.contextPatch === undefined) throw Error();
      const patch = context ? (result.contextPatch ?? "") : result.patch;
      const files = result.isBinary ? [] : parse(patch);
      if (!result.isBinary && patch.includes("\n@@ ") && !files.some((f) => f.hunks.length))
        throw Error();
      return { binary: result.isBinary, files };
    }
    const entry: ReviewEntry = {
      element,
      context,
      async read() {
        if (loaded === "error") throw Error();
        if (loaded) return loaded;
        const cached = cache.current.get(context);
        if (!cached) return readPatch();
        await review.validate(path, scope);
        return cached;
      },
      reveal(hit, data) {
        cache.current.set(context, data);
        show(data);
        onSetFolded(false);
        focus(hit);
        element.scrollIntoView({ block: "start" });
      },
      clearVisualSelection() {
        for (const instance of instances.current) instance.setSelectedLines(null);
      },
    };
    entries.set(path, entry);
    return () => {
      entries.delete(path);
    };
  }, [
    entries,
    review.validate,
    review.load,
    context,
    loaded,
    path,
    hash,
    scope,
    session,
    onSetFolded,
  ]);

  useEffect(() => {
    if (!section.current || folded || loaded) return;
    let active = true;
    const observer = new IntersectionObserver(
      (events) => {
        if (!events.some((e) => e.isIntersecting)) return;
        observer.disconnect();
        void entries
          .get(path)
          ?.read()
          .then(
            (data) => {
              if (active) {
                cache.current.set(context, data);
                show(data);
              }
            },
            () => {
              if (active) show("error");
            },
          );
      },
      { rootMargin: "320px 0px" },
    );
    observer.observe(section.current);
    return () => {
      active = false;
      observer.disconnect();
    };
  }, [folded, loaded, path, entries, context]);

  const ready = !!loaded && loaded !== "error";
  const restorePosition = useEffectEvent(readyForScroll);
  useLayoutEffect(() => {
    if (!ready) return;
    // Wait for the virtualizer to size the patch before applying the saved offset.
    const frame = requestAnimationFrame(() => restorePosition(path));
    return () => cancelAnimationFrame(frame);
  }, [ready, path]);

  const valid = reviewVersion(file, scope);
  const registerInstance = useMemo(
    () => (instance: VirtualizedFileDiff | null) => {
      if (instance) instances.current.add(instance);
    },
    [],
  );

  return (
    <section ref={section} data-path={path}>
      <header className={styles.header}>
        <Button
          variant="quiet"
          className={styles.path}
          title={path}
          aria-expanded={!folded}
          onClick={() => {
            show(undefined);
            focus(undefined);
            onSetFolded(!folded);
          }}
        >
          <Icon name={folded ? "chevron-right" : "chevron-down"} size="sm" />
          <FileIcon path={path} />
          <span>{path}</span>
        </Button>
        {ready && !loaded.binary ? (
          <Stats {...counts(loaded.files)} />
        ) : scope === "all" ? (
          <Stats {...file} />
        ) : null}
        <div className={styles.headerActions}>
          {ready &&
            valid &&
            !review.summary.baseRef &&
            file.actionVersion &&
            review.actions?.(file)}
          {review.onOpen && (
            <Button
              size="sm"
              variant="quiet"
              className={styles.headerAction}
              aria-label="打开文件"
              title="打开文件"
              onClick={() => review.onOpen?.(path)}
            >
              <Icon name="arrow-up-right" size="sm" />
            </Button>
          )}
          <Button
            size="sm"
            variant="quiet"
            className={styles.headerAction}
            disabled={!valid || !ready}
            aria-label={reviewed ? "取消已审阅" : "标记已审阅"}
            title={reviewed ? "取消已审阅" : "标记已审阅"}
            aria-pressed={reviewed}
            onClick={toggle}
          >
            <Icon name={reviewed ? "circle-check" : "circle"} size="sm" />
          </Button>
        </div>
      </header>
      {!folded &&
        (loaded === "error" ? (
          <div role="alert" className={styles.empty}>
            <span>此文件的变更未能加载。</span>
            <Button
              size="sm"
              onClick={() => {
                show(undefined);
              }}
            >
              重试
            </Button>
          </div>
        ) : !loaded ? (
          <div className={styles.wait}>正在读取变更…</div>
        ) : loaded.binary ? (
          <div className={styles.empty}>二进制文件</div>
        ) : !loaded.files.some((f) => f.hunks.length) ? (
          <div className={styles.empty}>无文本差异</div>
        ) : (
          loaded.files.map((part, index) => (
            <PatchBody
              key={JSON.stringify([context, part.name, index])}
              match={match}
              search={search}
              path={path}
              previousPath={scope === "unstaged" && file.staged ? path : file.previousPath}
              file={part}
              split={split}
              onQuote={review.onQuote}
              context={context}
              onToggleContext={() => {
                focus(undefined);
                show(undefined);
                expand(!context);
              }}
              selection={
                activeSelection && activeSelection.path === path && activeSelection.part === index
                  ? activeSelection.data
                  : null
              }
              onSelect={(data) => onSelect(index, data)}
              isDragBlocked={isDragBlocked}
              registerInstance={registerInstance}
            />
          ))
        ))}
    </section>
  );
}

function tree(
  files: GitDiffFileSummary[],
  current: string | undefined,
  reviewed: Set<string>,
  jump: (path: string) => void,
  folded: Set<string>,
  toggle: (path: string) => void,
  prefix = "",
): ReactNode {
  const folders = new Map<string, GitDiffFileSummary[]>();
  const leaves = [];
  for (const file of files) {
    const relative = file.path.slice(prefix.length);
    const index = relative.indexOf("/");
    if (index < 0) {
      leaves.push(
        <Button
          key={file.path}
          title={file.path}
          aria-current={current === file.path}
          variant="quiet"
          onClick={() => jump(file.path)}
        >
          <FileIcon path={file.path} />
          <span className={styles.treeRowLabel}>{relative}</span>
          {reviewed.has(file.path) && <Icon name="circle-check" size="sm" />}
        </Button>,
      );
    } else {
      const directory = relative.slice(0, index);
      const entries = folders.get(directory) ?? [];
      entries.push(file);
      folders.set(directory, entries);
    }
  }
  return (
    <>
      {[...folders].map(([name, entries]) => (
        <details
          key={name}
          open={!folded.has(prefix + name)}
          onToggle={(event) => {
            if (event.currentTarget.open === folded.has(prefix + name)) toggle(prefix + name);
          }}
        >
          <summary>
            <Icon name="folder" size="sm" />
            <span className={styles.treeRowLabel}>{name}</span>
          </summary>
          <div>{tree(entries, current, reviewed, jump, folded, toggle, `${prefix}${name}/`)}</div>
        </details>
      ))}
      {leaves}
    </>
  );
}

const initial: ReviewState = { scope: "all", split: false, pendingOnly: false, reviewed: [] };

export function DiffReview(props: DiffReviewProps) {
  const { summary } = props;
  const [state, setState] = useState(props.state ?? initial);
  const [foldedFiles, setFoldedFiles] = useState<Set<string>>(() => new Set());
  const [overlayOpen, setOverlayOpen] = useState(false);
  const [panelWidth, setPanelWidth] = useState(0);
  const [bodyWidth, setBodyWidth] = useState(0);
  const [activeSelection, setActiveSelection] = useState<{
    path: string;
    part: number;
    data: DiffWebLineSelection;
  } | null>(null);
  const dragAnchor = useRef<ReturnType<typeof point>>(undefined);
  const blockedDragUntil = useRef(0);

  const changeTree = state.changeTree ?? {
    pane: { mode: "split", size: treePaneSizes.initial },
    folded: [],
  };
  const foldedDirs = new Set(changeTree.folded);
  const readOnly = !!summary.baseRef;
  const scope: GitFileScope = readOnly ? "all" : state.scope;
  const files = useMemo(
    () => summary.files.filter((f) => scope === "all" || f[scope]),
    [summary.files, scope],
  );
  const versions = useMemo(() => new Map(summary.files.map((f) => [f.path, f])), [summary.files]);
  const entries = useMemo<Entries>(() => new Map(), []);
  const searchToken = useRef(0);
  const cursor = useRef<(Match & { path: string; context: boolean }) | undefined>(undefined);
  const [notice, notify] = useState("");
  const searchScope = JSON.stringify([
    summary.sessionId,
    summary.cwd,
    scope,
    summary.diffHash,
    summary.branch,
    summary.baseRef,
    state.pendingOnly,
  ]);
  const pendingScroll = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const activeScope = useRef(searchScope);

  const root = useRef<HTMLDivElement>(null);
  const [diffBodyNode, setDiffBodyNode] = useState<HTMLDivElement | null>(null);
  const restore = useRef(props.state);

  useLayoutEffect(() => {
    const node = root.current;
    if (!node) return;
    const measure = () => {
      const next = Math.round(node.getBoundingClientRect().width);
      setPanelWidth(next);
      if (next >= 480) setOverlayOpen(false);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useLayoutEffect(() => {
    if (!diffBodyNode) return;
    const measure = () => {
      setBodyWidth(Math.round(diffBodyNode.getBoundingClientRect().width));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(diffBodyNode);
    return () => observer.disconnect();
  }, [diffBodyNode]);

  useLayoutEffect(() => {
    activeScope.current = searchScope;
    cursor.current = undefined;
    notify("");
    setActiveSelection(null);
    return () => {
      searchToken.current++;
      clearTimeout(pendingScroll.current);
      pendingScroll.current = undefined;
    };
  }, [searchScope]);

  const narrow = panelWidth > 0 && panelWidth < 480;
  const compact = panelWidth > 0 && panelWidth < 620;
  const layoutMode: DiffLayoutMode = state.layoutMode ?? (state.split ? "split" : "auto");
  const effectiveSplit =
    layoutMode === "split"
      ? true
      : layoutMode === "unified"
        ? false
        : panelWidth >= 720 && bodyWidth >= 560;

  const markers = state.reviewed.filter((m) => {
    const f = versions.get(m.path);
    return reviewVersion(f, m.scope) === m.version;
  });
  const reviewed = new Set(markers.filter((m) => m.scope === scope).map((m) => m.path));
  const reviewedCount = files.filter((f) => reviewed.has(f.path)).length;
  const visible = files.filter((file) => !state.pendingOnly || !reviewed.has(file.path));
  const hasUnreviewed = files.some((f) => !reviewed.has(f.path));

  function section(path: string) {
    return entries.get(path)?.element;
  }

  const clearAllSelections = useEffectEvent(() => {
    setActiveSelection(null);
    for (const entry of entries.values()) entry.clearVisualSelection();
  });

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      const composed = event.composedPath();
      if (
        composed.some((node) => node instanceof HTMLElement && node.hasAttribute("data-diff-quote"))
      )
        return;
      const p = point(event);
      if (p?.path) {
        dragAnchor.current = p;
      } else if (root.current && composed.includes(root.current)) {
        clearAllSelections();
      }
    };
    const onPointerUp = (event: PointerEvent) => {
      const start = dragAnchor.current;
      dragAnchor.current = undefined;
      if (!start?.path) return;
      const end = point(event);
      if (!end?.path || end.path !== start.path || end.side !== start.side) {
        blockedDragUntil.current = performance.now() + 80;
        clearAllSelections();
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        if (overlayOpen) setOverlayOpen(false);
        else clearAllSelections();
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("pointerup", onPointerUp, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [overlayOpen]);

  async function search(path: string, source: FileDiffMetadata, query: string) {
    const last = cursor.current;
    let after: Line | undefined;
    if (last?.query === query && entries.get(last.path)?.context === last.context) {
      path = last.path;
      source = last.file;
      after = last.result;
    }
    const token = ++searchToken.current;
    notify("正在查找…");
    const start = visible.findIndex((file) => file.path === path);
    let incomplete = false;
    for (let n = 0; n <= visible.length; n++) {
      const current = visible[(start + n) % visible.length];
      const entry = current && entries.get(current.path);
      if (!entry) {
        notify("");
        return;
      }
      const data = await entry.read().catch(() => undefined);
      if (token !== searchToken.current || activeScope.current !== searchScope) return;
      if (entries.get(current.path)?.context !== entry.context) {
        notify("");
        return;
      }
      if (!data) {
        incomplete = true;
        continue;
      }
      const index = Math.max(0, data.files.indexOf(source));
      const parts =
        n === 0
          ? data.files.slice(index)
          : n === visible.length
            ? data.files.slice(0, index + 1)
            : data.files;
      for (const part of parts) {
        const result = findLine(part, query, false, n === 0 && part === source ? after : undefined);
        if (result) {
          notify("");
          const hit = { file: part, query, result };
          cursor.current = { ...hit, path: current.path, context: entry.context };
          entry.reveal(hit, data);
          return;
        }
      }
    }
    notify(incomplete ? "部分文件未能加载，其余文件中未找到。" : "未找到");
  }

  function validPosition(saved: ReviewState) {
    return (
      !!saved.path &&
      !!saved.version &&
      saved.version === reviewVersion(versions.get(saved.path), saved.scope)
    );
  }

  function readyForScroll(path: string) {
    const saved = restore.current;
    if (!saved || path !== saved.path) return;
    restore.current = undefined;
    const element = section(path);
    if (!element || saved.scope !== scope || !validPosition(saved)) return;
    element.scrollIntoView({ block: "start" });
    root.current
      ?.querySelector(`.${styles.scroller}`)
      ?.scrollBy(0, Math.min(saved.y ?? 0, element.clientHeight));
  }

  const locateSavedFile = useEffectEvent(() => {
    const saved = restore.current;
    if (saved?.path && saved.scope === scope && validPosition(saved))
      section(saved.path)?.scrollIntoView({ block: "start" });
  });
  useLayoutEffect(() => {
    locateSavedFile();
  }, []);

  function change(patch: Partial<ReviewState>, scrolling = false) {
    const next = { ...state, scope, reviewed: markers, ...patch };
    if (!validPosition(next)) {
      delete next.version;
      delete next.y;
    }
    setState(next);
    props.onState(next, scrolling);
  }

  const clearStale = useEffectEvent(() => {
    change({ reviewed: markers });
  });
  const stalePosition =
    (state.version !== undefined || state.y !== undefined) && !validPosition(state);
  useEffect(() => {
    if (stalePosition || markers.length !== state.reviewed.length) clearStale();
  }, [markers.length, state.reviewed.length, stalePosition]);

  function jump(path: string) {
    restore.current = undefined;
    if (narrow) setOverlayOpen(false);
    section(path)?.scrollIntoView({ block: "start" });
    const file = versions.get(path);
    const version = reviewVersion(file, scope);
    change({ path, ...(version ? { version, y: 0 } : {}) });
  }

  function stepUnreviewed(direction: 1 | -1) {
    const pending = files.filter((f) => !reviewed.has(f.path));
    if (!pending.length) return;
    const currentIndex = files.findIndex((f) => f.path === state.path);
    if (direction === 1) {
      const start = Math.max(0, currentIndex);
      const target = files.slice(start + 1).find((f) => !reviewed.has(f.path)) ?? pending[0];
      if (target) jump(target.path);
    } else {
      const before =
        currentIndex > 0
          ? files
              .slice(0, currentIndex)
              .reverse()
              .find((f) => !reviewed.has(f.path))
          : undefined;
      const target = before ?? pending.at(-1);
      if (target) jump(target.path);
    }
  }

  function setLayoutMode(nextMode: DiffLayoutMode) {
    change({
      layoutMode: nextMode,
      split: nextMode === "split",
    });
  }

  function sampleScroll(throttle: boolean) {
    if (!pendingScroll.current) return;
    clearTimeout(pendingScroll.current);
    pendingScroll.current = undefined;
    const viewport = root.current?.querySelector(`.${styles.scroller}`);
    if (!viewport) return;
    const top = viewport.getBoundingClientRect().top;
    let low = 0,
      high = visible.length;
    while (low < high) {
      const mid = (low + high) >>> 1;
      const file = visible[mid];
      const element = file && section(file.path);
      if (!element) return;
      if (element.getBoundingClientRect().bottom <= top) low = mid + 1;
      else high = mid;
    }
    const file = visible[low];
    const rect = file && section(file.path)?.getBoundingClientRect();
    const version = reviewVersion(file, scope);
    if (!file || !rect || !version) return;
    const y = Math.max(0, Math.round(top - rect.top));
    if (state.path !== file.path || state.version !== version || state.y !== y)
      change({ path: file.path, version, y }, throttle);
  }

  // Flush before navigation changes the active tab, or the shell saves on pagehide.
  const saveScroll = useEffectEvent(sampleScroll);
  useLayoutEffect(() => {
    const node = root.current;
    const schedule = (event: Event) => {
      const viewport = event.target;
      if (!(viewport instanceof HTMLElement) || !viewport.classList.contains(styles.scroller ?? ""))
        return;
      if (!pendingScroll.current) pendingScroll.current = setTimeout(() => saveScroll(true), 120);
    };
    const settle = () => saveScroll(true);
    const finish = () => saveScroll(false);
    node?.addEventListener("scroll", schedule, true);
    node?.addEventListener("scrollend", settle, true);
    window.addEventListener("pointerdown", finish, true);
    window.addEventListener("keydown", finish, true);
    window.addEventListener("pagehide", finish, true);
    return () => {
      node?.removeEventListener("scroll", schedule, true);
      node?.removeEventListener("scrollend", settle, true);
      window.removeEventListener("pointerdown", finish, true);
      window.removeEventListener("keydown", finish, true);
      window.removeEventListener("pagehide", finish, true);
    };
  }, []);

  if (!summary.isGitRepository) return <p className={styles.empty}>此目录不是 Git 仓库。</p>;

  const branchRefs = (summary.branchRefs ?? []).filter(
    (r) => r === summary.baseRef || (r !== summary.branch && r !== `refs/heads/${summary.branch}`),
  );
  const canCommit = !readOnly && !!props.commitAllowed && !!props.onCommit;
  const treeOpen = narrow ? overlayOpen : changeTree.pane.mode === "split";
  const scopeCount = (targetScope: GitFileScope) =>
    summary.files.filter((f) => targetScope === "all" || f[targetScope]).length;
  const activeScopeLabel = readOnly ? "分支比较" : scopeLabels[scope];

  const changeListNav = (
    <nav aria-label="变更树" className={styles.tree}>
      {tree(visible, state.path, reviewed, jump, foldedDirs, (path) => {
        change({
          changeTree: { ...changeTree, folded: toggleFoldedDirectory(foldedDirs, path) },
        });
      })}
    </nav>
  );

  const patchContent = (
    <div
      ref={setDiffBodyNode}
      className={styles.diffBody}
      data-diff-layout={effectiveSplit ? "split" : "unified"}
    >
      <Virtualizer className={styles.scroller ?? ""}>
        {!visible.length && (
          <p className={styles.empty}>
            {state.pendingOnly ? "没有待审阅的变更。" : "当前没有变更。"}
          </p>
        )}
        {visible.map((file) => (
          <Change
            key={JSON.stringify([
              summary.sessionId,
              summary.cwd,
              summary.branch,
              summary.baseRef,
              scope,
              file.path,
              fileHash(file, scope),
            ])}
            file={file}
            entries={entries}
            search={(source, query) => void search(file.path, source, query)}
            review={props}
            readyForScroll={readyForScroll}
            scope={scope}
            split={effectiveSplit}
            reviewed={reviewed.has(file.path)}
            folded={foldedFiles.has(file.path)}
            onSetFolded={(nextFolded) =>
              setFoldedFiles((prev) => {
                const copy = new Set(prev);
                if (nextFolded) copy.add(file.path);
                else copy.delete(file.path);
                return copy;
              })
            }
            activeSelection={activeSelection}
            onSelect={(part, data) => {
              if (!data) {
                setActiveSelection((prev) => (prev?.path === file.path ? null : prev));
              } else {
                for (const [otherPath, entry] of entries) {
                  if (otherPath !== file.path) entry.clearVisualSelection();
                }
                setActiveSelection({ path: file.path, part, data });
              }
            }}
            isDragBlocked={() => performance.now() < blockedDragUntil.current}
            toggle={() => {
              const version = reviewVersion(file, scope);
              if (!version) return;
              change({
                reviewed: reviewed.has(file.path)
                  ? markers.filter((m) => m.path !== file.path || m.scope !== scope)
                  : [...markers, { path: file.path, scope, version }],
              });
            }}
          />
        ))}
      </Virtualizer>
    </div>
  );

  return (
    <div ref={root} className={styles.review}>
      <div className={styles.toolbar} data-review-toolbar>
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <Button
              size="sm"
              variant="quiet"
              className={styles.scopeTrigger}
              aria-label="选择审阅范围"
            >
              <Icon name="diff" size="sm" />
              <span className={styles.scopeLabel}>{activeScopeLabel}</span>
              {!narrow && !readOnly && scope === "all" && (
                <Stats additions={summary.totalAdditions} deletions={summary.totalDeletions} />
              )}
              {narrow && readOnly && summary.baseRef && (
                <span className={styles.compactBase}>{shortRef(summary.baseRef)}</span>
              )}
              <Icon name="chevron-down" size="xs" />
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="start">
            {scopeOrder.map((item) => (
              <DropdownMenu.Item
                key={item}
                className={styles.menuItem}
                onSelect={() => {
                  if (readOnly) props.onSelectBaseRef?.("");
                  change({ scope: item, y: 0 });
                }}
              >
                <span className={styles.menuItemMain}>
                  <Icon name={!readOnly && scope === item ? "check" : "diff"} size="sm" />
                  <span>{scopeLabels[item]}</span>
                </span>
                <span className={styles.menuMeta}>{scopeCount(item)}</span>
              </DropdownMenu.Item>
            ))}
            {props.onSelectBaseRef && branchRefs.length > 0 && (
              <>
                <DropdownMenu.Separator />
                {branchRefs.map((ref) => (
                  <DropdownMenu.Item
                    key={ref}
                    className={styles.menuItem}
                    onSelect={() => props.onSelectBaseRef?.(ref)}
                  >
                    <span className={styles.menuItemMain}>
                      <Icon name={summary.baseRef === ref ? "check" : "git-branch"} size="sm" />
                      <span>与 {shortRef(ref)} 比较</span>
                    </span>
                    <span className={styles.menuMeta}>只读</span>
                  </DropdownMenu.Item>
                ))}
              </>
            )}
          </DropdownMenu.Content>
        </DropdownMenu.Root>

        {!narrow && props.onSelectBaseRef && (
          <Select.Root
            value={summary.baseRef ? `ref:${summary.baseRef}` : "workspace"}
            onValueChange={(value) =>
              props.onSelectBaseRef?.(value === "workspace" ? "" : value.slice(4))
            }
          >
            <Select.Trigger aria-label="比较分支" className={styles.baseSelect}>
              <Icon name="git-branch" size="sm" />
              <Select.Value />
              <Select.Icon />
            </Select.Trigger>
            <Select.Content>
              <Select.Item value="workspace">{summary.branch || "工作区"}</Select.Item>
              {branchRefs.map((ref) => (
                <Select.Item key={ref} value={`ref:${ref}`}>
                  与 {shortRef(ref)} 比较（只读）
                </Select.Item>
              ))}
            </Select.Content>
          </Select.Root>
        )}

        <span className={styles.spacer} />

        <span className={styles.counter} title="已审阅文件">
          已审阅 {reviewedCount}/{files.length}
        </span>

        {!narrow && (
          <>
            <Button
              size="sm"
              variant="quiet"
              className={styles.toolButton}
              aria-label="上一未审阅"
              title="上一未审阅"
              disabled={!hasUnreviewed}
              onClick={() => stepUnreviewed(-1)}
            >
              <Icon name="chevron-up" size="sm" />
            </Button>
            <Button
              size="sm"
              variant="quiet"
              className={styles.toolButton}
              aria-label="下一未审阅"
              title="下一未审阅"
              disabled={!hasUnreviewed}
              onClick={() => stepUnreviewed(1)}
            >
              <Icon name="chevron-down" size="sm" />
            </Button>
          </>
        )}

        {!compact && (
          <>
            <Button
              size="sm"
              variant="quiet"
              className={styles.toolButton}
              aria-label="仅看未审阅"
              title={state.pendingOnly ? "显示全部" : "仅看未审阅"}
              aria-pressed={state.pendingOnly}
              onClick={() => change({ pendingOnly: !state.pendingOnly })}
            >
              <Icon name="list-checks" size="sm" />
            </Button>
            {props.onRefresh && (
              <Button
                size="sm"
                variant="quiet"
                className={styles.toolButton}
                aria-label="刷新变更"
                title="刷新变更"
                onClick={props.onRefresh}
              >
                <Icon name="rotate-cw" size="sm" />
              </Button>
            )}
            {canCommit && (
              <Button size="sm" className={styles.commitButton} onClick={props.onCommit}>
                提交…
              </Button>
            )}
          </>
        )}

        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <Button
              size="sm"
              variant="quiet"
              className={styles.toolButton}
              aria-label="更多审阅操作"
              title="更多审阅操作"
            >
              <Icon name="more-horizontal" size="sm" />
            </Button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Content align="end">
            {(
              [
                ["auto", "自动布局"],
                ["unified", "单栏"],
                ["split", "双栏"],
              ] as const
            ).map(([mode, label]) => (
              <DropdownMenu.Item
                key={mode}
                className={styles.menuItem}
                onSelect={() => setLayoutMode(mode)}
              >
                <span className={styles.menuItemMain}>
                  <Icon
                    name={layoutMode === mode ? "check" : mode === "split" ? "columns-2" : "rows"}
                    size="sm"
                  />
                  <span>{label}</span>
                </span>
              </DropdownMenu.Item>
            ))}
            <DropdownMenu.Separator />
            <DropdownMenu.Item
              className={styles.menuItem}
              onSelect={() => setFoldedFiles(new Set(visible.map((f) => f.path)))}
            >
              <span className={styles.menuItemMain}>
                <Icon name="chevron-right" size="sm" />
                <span>全部折叠</span>
              </span>
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={styles.menuItem}
              onSelect={() => setFoldedFiles(new Set())}
            >
              <span className={styles.menuItemMain}>
                <Icon name="chevron-down" size="sm" />
                <span>全部展开</span>
              </span>
            </DropdownMenu.Item>
            <DropdownMenu.Separator />
            <DropdownMenu.Item
              className={styles.menuItem}
              onSelect={() => change({ pendingOnly: !state.pendingOnly })}
            >
              <span className={styles.menuItemMain}>
                <Icon name={state.pendingOnly ? "check" : "list-checks"} size="sm" />
                <span>{state.pendingOnly ? "显示全部" : "仅看未审阅"}</span>
              </span>
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={styles.menuItem}
              disabled={!hasUnreviewed}
              onSelect={() => stepUnreviewed(-1)}
            >
              <span className={styles.menuItemMain}>
                <Icon name="chevron-up" size="sm" />
                <span>上一未审阅</span>
              </span>
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className={styles.menuItem}
              disabled={!hasUnreviewed}
              onSelect={() => stepUnreviewed(1)}
            >
              <span className={styles.menuItemMain}>
                <Icon name="chevron-down" size="sm" />
                <span>下一未审阅</span>
              </span>
            </DropdownMenu.Item>
            {props.onRefresh && (
              <DropdownMenu.Item className={styles.menuItem} onSelect={props.onRefresh}>
                <span className={styles.menuItemMain}>
                  <Icon name="rotate-cw" size="sm" />
                  <span>刷新变更</span>
                </span>
              </DropdownMenu.Item>
            )}
            {canCommit && (
              <>
                <DropdownMenu.Separator />
                <DropdownMenu.Item className={styles.menuItem} onSelect={props.onCommit}>
                  <span className={styles.menuItemMain}>
                    <Icon name="check" size="sm" />
                    <span>提交…</span>
                  </span>
                </DropdownMenu.Item>
              </>
            )}
          </DropdownMenu.Content>
        </DropdownMenu.Root>

        <Button
          size="sm"
          variant="quiet"
          className={styles.toolButton}
          aria-label={treeOpen ? "收起变更树" : "展开变更树"}
          title={treeOpen ? "收起变更树" : "展开变更树"}
          aria-pressed={treeOpen}
          onClick={() => {
            if (narrow) {
              setOverlayOpen((open) => !open);
            } else {
              change({
                changeTree: {
                  ...changeTree,
                  pane: {
                    ...changeTree.pane,
                    mode: changeTree.pane.mode === "split" ? "collapsed" : "split",
                  },
                },
              });
            }
          }}
        >
          <Icon name="panel-right" size="sm" />
        </Button>
      </div>

      {(notice || props.notice) && (
        <div role="status" className={styles.statusBar}>
          {notice || props.notice}
        </div>
      )}

      <div className={styles.body}>
        <SplitPane
          label="变更树"
          side="right"
          value={narrow ? { ...changeTree.pane, mode: "collapsed" } : changeTree.pane}
          onChange={(pane) => change({ changeTree: { ...changeTree, pane } }, true)}
          minSize={treePaneSizes.minSize}
          minMain={treePaneSizes.minMain}
          panel={!narrow && changeTree.pane.mode === "split" ? changeListNav : null}
        >
          {patchContent}
        </SplitPane>
        {narrow && overlayOpen && (
          <>
            <div
              className={styles.overlayBackdrop}
              aria-hidden="true"
              onClick={() => setOverlayOpen(false)}
            />
            <aside
              className={styles.overlayDrawer}
              data-change-tree-overlay
              aria-label="变更树浮层"
            >
              {changeListNav}
            </aside>
          </>
        )}
      </div>
    </div>
  );
}
