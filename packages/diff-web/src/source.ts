import { FileRenderer } from "@pierre/diffs";

// Pierre numbers a standalone snippet from one. Adjust only its row metadata,
// before Pierre escapes and serializes the source, never the source text itself.
export async function renderSource(path: string, content: string, startLine: number) {
  const renderer = new FileRenderer();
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
  theme: "dark" | "light";
  target?: number[];
  selected?: number[];
}

export async function showSource(page: SourcePage) {
  const root = document.getElementById("koto-diff-root");
  if (!root) return;
  const html = await renderSource(page.path, page.content, page.startLine);
  root.className = "koto-source";
  root.innerHTML = html;
  document.documentElement.dataset.theme = page.theme;
  for (const row of root.querySelectorAll<HTMLElement>("[data-line], [data-column-number]")) {
    const number = Number(row.dataset.line ?? row.dataset.columnNumber);
    const contains = (range?: number[]) =>
      range && number >= Number(range[0]) && number <= Number(range[1]);
    row.classList.toggle("target", !!contains(page.target));
    row.classList.toggle("selected", !!contains(page.selected));
    row.onclick = (event) =>
      window.webkit?.messageHandlers?.kotoSource?.postMessage({
        number,
        extending: event.shiftKey,
      });
  }
  const first = root.querySelector<HTMLElement>("[data-line]");
  if (first) {
    const height = first.getBoundingClientRect().height;
    window.scrollTo(0, Math.max(0, page.scrollLine - page.startLine) * height);
    let timer: number;
    window.onscroll = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        window.webkit?.messageHandlers?.kotoSource?.postMessage({
          scrollLine: page.startLine + Math.floor(window.scrollY / height),
        });
      }, 100);
    };
  }
}

export function updateSource(theme: string, selected?: number[]) {
  document.documentElement.dataset.theme = theme;
  for (const row of document.querySelectorAll<HTMLElement>(
    ".koto-source [data-line], .koto-source [data-column-number]",
  )) {
    const number = Number(row.dataset.line ?? row.dataset.columnNumber);
    row.classList.toggle(
      "selected",
      !!selected && number >= Number(selected[0]) && number <= Number(selected[1]),
    );
  }
}
