import {
  FileDiff,
  type FileDiffMetadata,
  parsePatchFiles,
  processFile,
  type SelectedLineRange,
} from "@pierre/diffs";
import {
  type DiffWebLineSelection,
  type DiffWebTheme,
  type DiffWebViewMode,
  extractLineSelectionFromFileDiff,
} from "./bridge.ts";

interface WebKitMessageHandler {
  postMessage(message: unknown): void;
}

declare global {
  interface Window {
    webkit?: {
      messageHandlers?: {
        kotoDiff?: WebKitMessageHandler;
        kotoSource?: WebKitMessageHandler;
      };
    };
  }
}

declare const reviewIcons: Record<string, string>;
declare const reviewFileImages: Record<string, Record<DiffWebTheme, string>>;
interface Entry {
  icon?: string;
  path: string;
  version: string;
  additions?: number;
  deletions?: number;
  staged?: boolean;
  unstaged?: boolean;
  reviewed?: boolean;
  writable?: boolean;
  previousPath?: string;
}
interface Review {
  id: string;
  files: Entry[];
  viewMode: DiffWebViewMode;
  theme: DiffWebTheme;
  path?: string;
  y?: number;
}
interface ReviewTarget {
  id: string;
  path: string;
  version: string;
}
interface ReviewSuccess extends ReviewTarget {
  patch: string;
  contextPatch?: string;
  error?: never;
  binary?: boolean;
  truncated?: boolean;
}
type Response = ReviewSuccess | (ReviewTarget & { error: string; patch?: never });
interface Row {
  file: Entry;
  section: HTMLElement;
  body: HTMLElement;
  header: HTMLElement;
  instances: FileDiff[];
  state: "idle" | "loading" | "ready";
}

function icon(name: string) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.innerHTML = reviewIcons[name] ?? "";
  for (const path of svg.querySelectorAll("path"))
    path.style.strokeWidth = "var(--koto-icon-stroke)";
  return svg;
}
function button(title: string, action: () => void, name?: string) {
  const el = document.createElement("button");
  el.title = title;
  el.setAttribute("aria-label", title);
  el.append(name ? icon(name) : title);
  el.onclick = action;
  return el;
}

// Hydrate Git's original hunks without re-diffing or reading the live file.
export function parse(response: { patch: string; contextPatch?: string }) {
  const files = parsePatchFiles(response.patch).flatMap((p) => p.files);
  if (files.length === 1 && response.contextPatch) {
    const full = processFile(response.contextPatch);
    if (full) {
      const hydrated = processFile(response.patch, {
        oldFile: { name: full.prevName ?? full.name, contents: full.deletionLines.join("") },
        newFile: { name: full.name, contents: full.additionLines.join("") },
      });
      if (hydrated) return [hydrated];
    }
  }
  return files;
}

export class ContinuousReview {
  private rows = new Map<string, Row>();
  private visible = new Set<Row>();
  private loading = 0;
  private review?: Review;
  private active: FileDiff | undefined;
  private textSelected = false;
  private quote = document.createElement("div");
  private observer?: IntersectionObserver;
  private restore: { row: Row; y: number } | undefined;
  private scrollTimer = 0;
  private ordered: Row[] = [];

  constructor() {
    // Keep the browser selection alive until the quote button receives its click.
    this.quote.addEventListener("mousedown", (event) => event.preventDefault());
    window.addEventListener(
      "scroll",
      () => {
        if (this.review && !this.scrollTimer)
          this.scrollTimer = window.setTimeout(() => {
            this.scrollTimer = 0;
            this.follow();
          }, 40);
      },
      { passive: true },
    );
    window.addEventListener(
      "wheel",
      () => {
        this.restore = undefined;
      },
      { passive: true },
    );
    document.addEventListener("selectionchange", () => {
      if (this.textSelected && !window.getSelection()?.toString()) this.clear();
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") this.clear();
    });
    document.addEventListener("pointerdown", (e) => {
      if (!this.quote.contains(e.target as Node)) this.clear();
    });
  }

  private emit(type: string, row: Row, data: Record<string, unknown> = {}) {
    const message = {
      type,
      payload: { id: this.review?.id, path: row.file.path, version: row.file.version, ...data },
    };
    window.webkit?.messageHandlers?.kotoDiff?.postMessage(message);
    window.dispatchEvent(new CustomEvent("koto:diff:message", { detail: message }));
  }

  show(review: Review) {
    const root = document.getElementById("koto-diff-root");
    if (!root) return;
    this.clear();
    this.observer?.disconnect();
    for (const row of this.rows.values()) for (const instance of row.instances) instance.cleanUp();
    this.rows.clear();
    this.ordered = [];
    this.visible.clear();
    this.loading = 0;
    this.restore = undefined;
    this.review = review;
    document.documentElement.dataset.theme = review.theme;
    document.documentElement.style.colorScheme = review.theme;
    root.className = "review";
    this.quote.className = "koto-selection-bar";
    root.replaceChildren(this.quote);
    this.observer = new IntersectionObserver(
      (entries) => {
        if (review !== this.review) return;
        for (const e of entries) {
          const row = this.rows.get((e.target as HTMLElement).dataset.path ?? "");
          if (!row) continue;
          if (e.isIntersecting) this.visible.add(row);
          else this.visible.delete(row);
        }
        this.pump();
      },
      { rootMargin: "320px 0px" },
    );
    for (const file of review.files) {
      const section = document.createElement("section");
      section.dataset.path = file.path;
      const header = document.createElement("header");
      const body = document.createElement("div");
      body.className = "waiting";
      body.textContent = "正在读取变更…";
      const row: Row = { section, header, body, file, instances: [], state: "idle" };
      this.rows.set(file.path, row);
      this.ordered.push(row);
      this.header(row);
      section.append(header, body);
      root.append(section);
      this.observer.observe(section);
    }
    const first = review.files[0];
    if (first)
      this.jump(review.path && this.rows.has(review.path) ? review.path : first.path, review.y);
  }

  private header(row: Row) {
    const { header, file, body } = row;
    const toggle = button(
      body.hidden ? "展开文件" : "折叠文件",
      () => {
        this.clear();
        this.preserve(() => {
          body.hidden = !body.hidden;
          this.header(row);
        });
        this.pump();
      },
      body.hidden ? "chevron-right" : "chevron-down",
    );
    const path = document.createElement("span");
    path.textContent = file.path;
    path.className = "path";
    path.title = file.path;
    path.onclick = () => toggle.click();
    const image = document.createElement("img");
    image.width = image.height = 16;
    image.alt = "";
    image.src = `data:image/png;base64,${reviewFileImages[file.icon ?? "default"]?.[this.review?.theme ?? "light"]}`;
    header.replaceChildren(toggle, image, path);
    for (const [sign, count] of [
      ["+", file.additions],
      ["−", file.deletions],
    ] as const) {
      if (count === undefined) continue;
      const stat = document.createElement("span");
      stat.className = sign === "+" ? "added" : "deleted";
      stat.textContent = sign + count;
      header.append(stat);
    }
    const action = (title: string, name: string, type: string) => {
      const control = button(title, () => this.emit(type, row), name);
      if (type !== "open") control.disabled = row.state !== "ready" || !file.version;
      header.append(control);
    };
    if (file.writable) {
      if (file.unstaged) action("暂存", "circle-plus", "stage");
      if (file.staged) action("取消暂存", "circle-minus", "unstage");
      action("丢弃更改", "undo-2", "discard");
    }
    action("打开文件", "arrow-up-right", "open");
    action(
      file.reviewed ? "取消已审阅" : "标为已审阅",
      file.reviewed ? "circle-check" : "circle",
      "review",
    );
  }

  mark(path: string, reviewed: boolean) {
    const row = this.rows.get(path);
    if (row) {
      row.file.reviewed = reviewed;
      this.header(row);
    }
  }

  private current() {
    const sections = this.ordered;
    let low = 0,
      high = sections.length;
    while (low + 1 < high) {
      const mid = (low + high) >> 1;
      if ((sections[mid]?.section.getBoundingClientRect().top ?? 0) <= 1) low = mid;
      else high = mid;
    }
    return sections[low];
  }
  private follow() {
    const row = this.current();
    if (row && !this.restore)
      this.emit("position", row, {
        y: Math.max(0, Math.round(-row.section.getBoundingClientRect().top)),
      });
  }

  private preserve(change: () => void) {
    const row = this.current();
    const y = row?.section.getBoundingClientRect().top ?? 0;
    change();
    if (row) {
      const offset = Math.min(-y, row.section.offsetHeight - 1);
      window.scrollBy(0, row.section.getBoundingClientRect().top + offset);
    }
  }

  jump(path: string, y = 0) {
    const row = this.rows.get(path);
    if (!row) return;
    this.clear();
    row.body.hidden = false;
    this.header(row);
    this.restore = row.state !== "ready" && y > 0 ? { row, y } : undefined;
    row.section.scrollIntoView({ block: "start" });
    if (!this.restore && y) window.scrollBy(0, Math.min(y, row.section.offsetHeight - 1));
    if (row.state === "idle") this.request(row);
    this.follow();
  }
  fold(hidden: boolean) {
    this.clear();
    this.restore = undefined;
    this.preserve(() => {
      for (const row of this.rows.values()) {
        row.body.hidden = hidden;
        this.header(row);
      }
    });
    this.pump();
    this.follow();
  }
  private request(row: Row) {
    row.state = "loading";
    this.loading++;
    this.emit("load", row);
  }
  private pump() {
    for (const row of this.visible) {
      if (this.loading >= 4) break;
      if (row.state === "idle" && !row.body.hidden) this.request(row);
    }
  }

  receive(response: Response) {
    const row = this.rows.get(response.path);
    if (
      row?.state !== "loading" ||
      response.id !== this.review?.id ||
      response.version !== row.file.version
    )
      return;
    this.loading--;
    this.preserve(() => {
      row.body.className = "";
      row.body.replaceChildren();
      try {
        if (response.error !== undefined) throw Error();
        const files = parse(response);
        if (response.truncated) row.body.append("变更过长，仅显示已加载的行");
        if (response.binary) row.body.append("二进制文件");
        else if (!files.some((file) => file.hunks.length)) row.body.append("无文本差异");
        else for (const file of files) this.render(row, file);
        row.state = "ready";
        row.file.additions ??= files.reduce(
          (n, f) => n + f.hunks.reduce((a, h) => a + h.additionLines, 0),
          0,
        );
        row.file.deletions ??= files.reduce(
          (n, f) => n + f.hunks.reduce((a, h) => a + h.deletionLines, 0),
          0,
        );
        this.header(row);
      } catch {
        row.state = "ready";
        row.body.replaceChildren(
          response.error ?? "无法显示变更",
          button("重试", () => {
            row.body.textContent = "正在读取变更…";
            this.request(row);
          }),
        );
      }
    });
    if (this.restore?.row === row) this.jump(row.file.path, this.restore.y);
    this.pump();
  }

  private render(row: Row, file: FileDiffMetadata) {
    const review = this.review;
    if (!review) return;
    const instance = new FileDiff({
      diffStyle: review.viewMode,
      themeType: review.theme,
      disableFileHeader: true,
      enableLineSelection: true,
      diffIndicators: "bars",
      lineDiffType: "char",
      collapsedContextThreshold: 0,
      disableErrorHandling: true,
      hunkSeparators: (gap, diff) => {
        const bar = document.createElement("div");
        bar.className = "gap";
        const label = gap.lineCountKnown ? `${gap.lines} 行未修改` : "未修改的行";
        if (file.isPartial) bar.textContent = label;
        else {
          bar.append(
            button("向上展开", () => diff.expandHunk(gap.hunkIndex, "down", 4), "arrow-up"),
            button("向下展开", () => diff.expandHunk(gap.hunkIndex, "up", 4), "arrow-down"),
            button(label, () => diff.expandHunk(gap.hunkIndex, "both", gap.lines)),
          );
        }
        return bar;
      },
      onLineSelectionEnd: (range) => {
        if (this.review !== review) return;
        this.select(row, file, instance, range);
      },
    });
    const host = document.createElement("div");
    row.body.append(host);
    instance.render({ fileDiff: file, containerWrapper: host });
    // Text selection and Pierre gutter selection share the same versioned line snapshot.
    const point = (event: PointerEvent) => {
      const line = event
        .composedPath()
        .find(
          (node): node is HTMLElement =>
            node instanceof HTMLElement && node.hasAttribute("data-line"),
        );
      if (!line) return;
      const side =
        line.dataset.lineType === "change-deletion" || line.closest("code[data-deletions]")
          ? ("deletions" as const)
          : ("additions" as const);
      return { number: Number(line.dataset.line), side, x: event.clientX };
    };
    let anchor: ReturnType<typeof point>;
    host.addEventListener("pointerdown", (event) => {
      anchor = point(event);
    });
    host.addEventListener("pointerup", (event) => {
      const start = anchor;
      anchor = undefined;
      const end = point(event);
      if (!start || !end || start.side !== end.side || this.review !== review) return;
      const text = window.getSelection()?.toString();
      if (!text && start.number === end.number && Math.abs(start.x - end.x) < 3) return;
      this.select(row, file, instance, { start: start.number, end: end.number, side: start.side });
      this.textSelected = Boolean(text);
    });
    row.instances.push(instance);
  }

  private clear() {
    this.textSelected = false;
    this.quote.hidden = true;
    this.quote.replaceChildren();
    const old = this.active;
    this.active = undefined;
    old?.setSelectedLines(null);
  }

  private select(
    row: Row,
    file: FileDiffMetadata,
    instance: FileDiff,
    range: SelectedLineRange | null,
  ) {
    if (this.active !== instance) this.clear();
    if (!range || !row.file.version) {
      this.clear();
      return;
    }
    for (
      let line = Math.min(range.start, range.end);
      line <= Math.max(range.start, range.end);
      line++
    ) {
      if (instance.isLineInCollapsedContext(line, range.side)) {
        this.clear();
        instance.setSelectedLines(null);
        return;
      }
    }
    const selection = extractLineSelectionFromFileDiff(file, range, row.file.version);
    if (!selection) {
      this.clear();
      instance.setSelectedLines(null);
      return;
    }
    this.active = instance;
    const snapshot: DiffWebLineSelection = {
      ...selection,
      path:
        selection.side === "deletions" ? (row.file.previousPath ?? row.file.path) : row.file.path,
    };
    const label = document.createElement("span");
    label.className = "koto-selection-label";
    label.textContent = `${snapshot.path}:L${snapshot.startLine}–L${snapshot.endLine}`;
    this.quote.replaceChildren(
      label,
      button("引用追问", () => {
        this.emit("quote", row, { selection: snapshot });
        window.getSelection()?.removeAllRanges();
        this.clear();
      }),
      button("清除", () => {
        window.getSelection()?.removeAllRanges();
        this.clear();
      }),
    );
    this.quote.hidden = false;
  }
}
