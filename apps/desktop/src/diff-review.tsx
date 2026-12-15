import { Button, ChoiceGroup, FileIcon, Icon, Input, SplitPane } from "@koto/design";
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
import { type ReviewState, toggleFoldedDirectory, treePaneSizes } from "./layout.ts";

type Quote = (path: string, first: number, last: number, text: string) => void;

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
}
const scopes = { all: "全部", staged: "已暂存", unstaged: "未暂存" };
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
  const line = event
    .composedPath()
    .find(
      (node): node is HTMLElement => node instanceof HTMLElement && node.hasAttribute("data-line"),
    );
  if (!line) return;
  const side: Line["side"] =
    line.dataset.lineType === "change-deletion" || line.closest("code[data-deletions]")
      ? "deletions"
      : "additions";
  return { line: Number(line.dataset.line), side, x: event.clientX };
}

type Match = { file: FileDiffMetadata; query: string; result: Line };
type Search = (file: FileDiffMetadata, query: string) => void;
function PatchBody({
  match,
  search,
  file,
  split,
  onQuote,
  path,
  previousPath,
}: {
  match?: Match | undefined;
  search?: Search;
  file: FileDiffMetadata;
  split: boolean;
  onQuote?: Quote | undefined;
  path?: string | undefined;
  previousPath?: string | undefined;
}) {
  const [selection, select] = useState<DiffWebLineSelection | null>(null);
  const anchor = useRef<ReturnType<typeof point>>(undefined);
  const view = useVirtualizer();
  const rendered = useRef<{ host: HTMLElement; instance: VirtualizedFileDiff } | null>(null);
  const last = useRef<{ query: string; result: Line } | null>(null);
  const [missing, report] = useState(false);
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
    select(extractLineSelectionFromFileDiff(file, range));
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
  const options = useMemo(
    () => ({
      diffStyle: split ? ("split" as const) : ("unified" as const),
      disableFileHeader: true,
      enableLineSelection: true,
      diffIndicators: "bars" as const,
      lineDiffType: "char" as const,
      tokenizeMaxLineLength: 4096,
      maxLineDiffLength: 4096,
      preferredHighlighter: "shiki-js" as const,
      onPostRender: (host: HTMLElement, instance: unknown) => {
        if (instance instanceof VirtualizedFileDiff) rendered.current = { host, instance };
      },
      hunkSeparators: "simple" as const,
      onLineSelectionEnd: (
        range: Parameters<typeof extractLineSelectionFromFileDiff>[1] | null,
      ) => {
        select(range && extractLineSelectionFromFileDiff(file, range));
      },
    }),
    [file, split],
  );
  return (
    <>
      <div className={styles.quote}>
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
        {missing && <span role="status">未找到</span>}
        {selection && onQuote && (
          <Button
            size="sm"
            onClick={() => {
              onQuote(
                (selection.side === "deletions" ? previousPath : undefined) ??
                  path ??
                  selection.path,
                selection.startLine,
                selection.endLine,
                selection.snippet,
              );
              select(null);
            }}
          >
            引用追问
          </Button>
        )}
      </div>
      <div
        onPointerDownCapture={(e) => {
          anchor.current = point(e.nativeEvent);
        }}
        onPointerUpCapture={(e) => {
          const start = anchor.current;
          anchor.current = undefined;
          const end = point(e.nativeEvent);
          if (!start || !end || start.side !== end.side) return;
          if (
            start.line === end.line &&
            Math.abs(start.x - end.x) < 3 &&
            !window.getSelection()?.toString()
          )
            return;
          select(
            extractLineSelectionFromFileDiff(file, {
              start: start.line,
              end: end.line,
              side: start.side,
            }),
          );
        }}
      >
        <FileDiff fileDiff={file} options={options} />
      </div>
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
                  <PatchBody file={file} split={false} onQuote={onQuote} />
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
  toggle,
  readyForScroll,
}: {
  entries: Entries;
  search: Search;
  file: GitDiffFileSummary;
  review: DiffReviewProps;
  scope: GitFileScope;
  split: boolean;
  reviewed: boolean;
  toggle: () => void;
  readyForScroll: (path: string) => void;
}) {
  const [folded, fold] = useState(false);
  const [context, expand] = useState(false);
  const [match, focus] = useState<Match>();
  const cache = useRef(new Map<boolean, Loaded>());
  const [loaded, show] = useState<Loaded | "error">();
  const section = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const element = section.current;
    const header = element?.querySelector("header");
    if (!element || !header) return;
    const observer = new ResizeObserver(() =>
      element.style.setProperty("--file-header-height", `${header.offsetHeight}px`),
    );
    observer.observe(header);
    return () => observer.disconnect();
  }, []);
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
        fold(false);
        focus(hit);
        element.scrollIntoView({ block: "start" });
      },
    };
    entries.set(path, entry);
    return () => {
      entries.delete(path);
    };
  }, [entries, review.validate, review.load, context, loaded, path, hash, scope, session]);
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
            fold(!folded);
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
        {ready && !loaded.binary && (
          <Button
            size="sm"
            variant="quiet"
            aria-pressed={context}
            onClick={() => {
              focus(undefined);
              show(undefined);
              expand(!context);
            }}
          >
            {context ? "收起上下文" : "展开上下文"}
          </Button>
        )}
        {ready && valid && !review.summary.baseRef && file.actionVersion && review.actions?.(file)}
        {review.onOpen && (
          <Button
            size="sm"
            variant="quiet"
            aria-label="打开文件"
            onClick={() => review.onOpen?.(path)}
          >
            <Icon name="arrow-up-right" size="sm" />
          </Button>
        )}
        <Button
          size="sm"
          variant="quiet"
          disabled={!valid || !ready}
          aria-label={reviewed ? "取消已审阅" : "标记已审阅"}
          aria-pressed={reviewed}
          onClick={toggle}
        >
          <Icon name={reviewed ? "circle-check" : "circle"} size="sm" />
        </Button>
      </header>
      {!folded &&
        (loaded === "error" ? (
          <div role="alert">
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
          "二进制文件"
        ) : !loaded.files.some((f) => f.hunks.length) ? (
          "无文本差异"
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
          {relative}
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
            <span>{name}</span>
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
  const changeTree = state.changeTree ?? {
    pane: { mode: "split", size: treePaneSizes.initial },
    folded: [],
  };
  const folded = new Set(changeTree.folded);
  const scope = summary.baseRef ? "all" : state.scope;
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
  useLayoutEffect(() => {
    activeScope.current = searchScope;
    cursor.current = undefined;
    notify("");
    return () => {
      searchToken.current++;
      clearTimeout(pendingScroll.current);
      pendingScroll.current = undefined;
    };
  }, [searchScope]);
  const markers = state.reviewed.filter((m) => {
    const f = versions.get(m.path);
    return reviewVersion(f, m.scope) === m.version;
  });
  const reviewed = new Set(markers.filter((m) => m.scope === scope).map((m) => m.path));
  const visible = files.filter((file) => !state.pendingOnly || !reviewed.has(file.path));
  const root = useRef<HTMLDivElement>(null);
  const restore = useRef(props.state);
  function section(path: string) {
    return entries.get(path)?.element;
  }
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
    section(path)?.scrollIntoView({ block: "start" });
    const file = versions.get(path);
    const version = reviewVersion(file, scope);
    change({ path, ...(version ? { version, y: 0 } : {}) });
  }
  function next() {
    const pending = files.filter((f) => !reviewed.has(f.path));
    const index = Math.max(
      0,
      files.findIndex((f) => f.path === state.path),
    );
    const file = files.slice(index + 1).find((f) => !reviewed.has(f.path)) ?? pending[0];
    if (file) jump(file.path);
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
  if (!summary.isGitRepository) return <p>此目录不是 Git 仓库。</p>;
  return (
    <div ref={root} className={styles.review}>
      <div className={styles.tools}>
        {!summary.baseRef && (
          <ChoiceGroup.Root
            aria-label="变更范围"
            value={scope}
            onValueChange={(v) => change({ scope: v as GitFileScope, y: 0 })}
          >
            {Object.entries(scopes).map(([value, label]) => (
              <ChoiceGroup.Item value={value} key={value}>
                {label}
              </ChoiceGroup.Item>
            ))}
          </ChoiceGroup.Root>
        )}
        <Button
          size="sm"
          onClick={() =>
            change({
              changeTree: {
                ...changeTree,
                pane: {
                  ...changeTree.pane,
                  mode: changeTree.pane.mode === "split" ? "collapsed" : "split",
                },
              },
            })
          }
        >
          {changeTree.pane.mode === "split" ? "收起变更树" : "展开变更树"}
        </Button>
        {notice && <span role="status">{notice}</span>}
        <Button size="sm" onClick={() => change({ split: !state.split })}>
          {state.split ? "单栏" : "双栏"}
        </Button>
        <span>
          已审阅 {files.filter((f) => reviewed.has(f.path)).length}/{files.length}
        </span>
        <Button
          size="sm"
          aria-pressed={state.pendingOnly}
          onClick={() => change({ pendingOnly: !state.pendingOnly })}
        >
          只看未审阅
        </Button>
        <Button size="sm" disabled={!files.some((f) => !reviewed.has(f.path))} onClick={next}>
          下一未审阅
        </Button>
      </div>
      <div className={styles.body}>
        <SplitPane
          label="变更树"
          side="right"
          value={changeTree.pane}
          onChange={(pane) => change({ changeTree: { ...changeTree, pane } }, true)}
          minSize={treePaneSizes.minSize}
          minMain={treePaneSizes.minMain}
          panel={
            <nav aria-label="变更树" className={styles.tree}>
              {tree(visible, state.path, reviewed, jump, folded, (path) => {
                change({
                  changeTree: { ...changeTree, folded: toggleFoldedDirectory(folded, path) },
                });
              })}
            </nav>
          }
        >
          <Virtualizer className={styles.scroller ?? ""}>
            {!visible.length && (
              <p>{state.pendingOnly ? "没有待审阅的变更。" : "当前没有变更。"}</p>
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
                split={state.split}
                reviewed={reviewed.has(file.path)}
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
        </SplitPane>
      </div>
    </div>
  );
}
