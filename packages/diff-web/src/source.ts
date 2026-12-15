import { FileRenderer } from "@pierre/diffs";

// Pierre numbers a standalone snippet from one. Adjust only its row metadata,
// before Pierre escapes and serializes the source, never the source text itself.
export async function renderSource(path: string, content: string, startLine: number) {
  // The Machine already bounds each page. Static HTML has no interactive
  // Pierre expansion controls, so it must contain every byte of that page.
  const renderer = new FileRenderer({ tokenizeMaxLineLength: 0 });
  try {
    // The offline bundle omits less common grammars (including .log).
    // Keep labels, escaping and line selection even without a grammar.
    const result = await renderer
      .asyncRender({ name: path, contents: content })
      .catch(() => renderer.asyncRender({ name: path, contents: content, lang: "text" }));
    for (const [offset, row] of result.column.entries()) {
      const number = startLine + offset;
      row.content.properties["data-line"] = number;
      row.gutter.properties["data-column-number"] = number;
      const label = row.gutter.children[0];
      if (label?.type === "element") label.children = [{ type: "text", value: String(number) }];
    }
    return renderer.renderFullHTML(result);
  } finally {
    renderer.cleanUp();
  }
}

interface SourcePage {
  path: string;
  content: string;
  startLine: number;
  scrollLine: number;
  endLine: number;
  totalLines: number;
  before: boolean;
  after: boolean;
  theme: "dark" | "light" | "";
  target?: number[];
  selected?: number[];
}

function contains(range: number[] | undefined, line: number): boolean {
  return !!range && line >= Number(range[0]) && line <= Number(range[1]);
}

// WebKit can lay out the full width of a 64 KiB line but report a zero-width
// range for its tail when the entire line is a single shaped text run.
function splitLongRuns(root: HTMLElement) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const runs: Text[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node instanceof Text && node.length > 2048) runs.push(node);
  }
  for (const run of runs) {
    const fragment = document.createDocumentFragment();
    for (const chunk of run.data.match(/.{1,2048}/gsu) ?? []) {
      const span = document.createElement("span");
      span.style.display = "inline-block";
      span.textContent = chunk;
      fragment.append(span);
    }
    run.replaceWith(fragment);
  }
}

let scrollTimer: number;
let firstLine = 0;
let selectedLines: number[] | undefined;

export async function showSource(page: SourcePage) {
  const root = document.getElementById("koto-diff-root");
  if (!root) return;
  const html = await renderSource(page.path, page.content, page.startLine);
  // Preserve the absolute line and subpixel offset at paint time, even if
  // the user kept scrolling while the Machine was reading the next chunk.
  const continuing = !page.theme && firstLine > 0;
  const x = continuing ? window.scrollX : 0;
  const y = continuing ? window.scrollY : 0;
  window.clearTimeout(scrollTimer);
  window.onscroll = null;
  root.className = "koto-source";
  root.innerHTML = html;
  splitLongRuns(root);
  root.style.setProperty("--line-digits", String(String(page.totalLines).length));
  updateSource(
    page.theme || document.documentElement.dataset.theme || "light",
    continuing ? selectedLines : page.selected,
  );
  for (const row of root.querySelectorAll<HTMLElement>("[data-line], [data-column-number]")) {
    const number = Number(row.dataset.line ?? row.dataset.columnNumber);
    row.classList.toggle("target", contains(page.target, number));
    row.onclick = (event) =>
      window.webkit?.messageHandlers?.kotoSource?.postMessage({
        number,
        extending: event.shiftKey,
      });
  }
  const first = root.querySelector<HTMLElement>("[data-line]");
  if (first) {
    const height = first.getBoundingClientRect().height;
    const top = continuing
      ? y + (firstLine - page.startLine) * height
      : (page.scrollLine - page.startLine) * height;
    firstLine = page.startLine;
    window.scrollTo(x, Math.max(0, top));
    let requested = false;
    const report = () => {
      const line = page.startLine + Math.max(0, Math.floor(window.scrollY / height));
      const bridge = window.webkit?.messageHandlers?.kotoSource;
      bridge?.postMessage({ scrollLine: line });
      if (requested) return;
      const above = line - page.startLine;
      const below = page.endLine - line - Math.ceil(window.innerHeight / height);
      const preload = page.totalLines <= 1200 && page.content.length < 192 * 1024;
      const before = page.before && (preload || above < 80) && (!page.after || above < below);
      if (before || (page.after && (preload || below < 80))) {
        requested = true;
        bridge?.postMessage({ before });
      }
    };
    const schedule = () => {
      if (!scrollTimer)
        scrollTimer = window.setTimeout(() => {
          scrollTimer = 0;
          report();
        }, 40);
    };
    scrollTimer = 0;
    window.onscroll = schedule;
    schedule();
  }
}

export function updateSource(theme: string, selected?: number[]) {
  selectedLines = selected;
  document.documentElement.dataset.theme = theme;
  document.documentElement.style.colorScheme = theme;
  for (const row of document.querySelectorAll<HTMLElement>(
    ".koto-source [data-line], .koto-source [data-column-number]",
  )) {
    const number = Number(row.dataset.line ?? row.dataset.columnNumber);
    row.classList.toggle("selected", contains(selected, number));
  }
}
