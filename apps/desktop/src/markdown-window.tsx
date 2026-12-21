import { markdownLanguage } from "@codemirror/lang-markdown";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { type RichContentCallbacks, RichMarkdown } from "./design/rich-content.tsx";

const DEFAULT_MARKDOWN_CALLBACKS: RichContentCallbacks = {
  sessionKind: "coding",
  collapseLongCode: false,
};

const chunkLength = 16 * 1024;
// Break only between top-level GFM blocks, never inside a table or a fenced code block.
function sections(text: string) {
  const chunks: { offset: number; text: string }[] = [];
  const tree = markdownLanguage.parser.parse(text);
  let offset = 0;
  for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
    if (node.from - offset < chunkLength) continue;
    chunks.push({ offset, text: text.slice(offset, node.from) });
    offset = node.from;
  }
  chunks.push({ offset, text: text.slice(offset) });
  return chunks;
}

// Store a source offset and an intra-section displacement: virtual placeholder
// heights are estimates and cannot be used as absolute coordinates on reopen.
export function markdownPosition(host: HTMLElement) {
  const container = host.querySelector<HTMLElement>("[data-markdown-sections]") ?? host;
  const top = host.getBoundingClientRect().top;
  let low = 1,
    high = container.children.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    const box = container.children.item(middle);
    if (box && box.getBoundingClientRect().top <= top) low = middle + 1;
    else high = middle;
  }
  const section = container.children.item(low - 1);
  if (!section?.hasAttribute("data-section")) return { top: Math.round(host.scrollTop) };
  return {
    offset: Number(section.getAttribute("data-section")),
    top: Math.round(top - section.getBoundingClientRect().top),
  };
}
const Section = memo(function Section({
  text,
  offset,
  restore,
  callbacks,
}: {
  text: string;
  offset: number;
  restore: boolean;
  callbacks: RichContentCallbacks;
}) {
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | undefined>(
    restore ? undefined : Math.ceil(text.length / 80) * 20,
  );
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const scrollRoot = element.closest("[data-file-preview]") ?? element.parentElement;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setHeight(undefined);
        else if (element.childElementCount && !document.getSelection()?.containsNode(element, true))
          setHeight(Math.max(1, element.offsetHeight));
      },
      { root: scrollRoot, rootMargin: "700px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div data-section={offset} ref={box} style={{ height, display: "flow-root" }}>
      {height === undefined && <RichMarkdown preview text={text} callbacks={callbacks} />}
    </div>
  );
});

export function MarkdownWindow({
  text,
  top,
  offset,
  callbacks = DEFAULT_MARKDOWN_CALLBACKS,
}: {
  text: string;
  top: number;
  offset?: number | undefined;
  callbacks?: RichContentCallbacks | undefined;
}) {
  const initial = useRef({ top, offset });
  const origin = useRef<HTMLSpanElement>(null);
  const [chunks, setChunks] = useState<ReturnType<typeof sections>>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (text.length <= chunkLength) return;
    const id = setTimeout(() => {
      try {
        setChunks(sections(text));
      } catch {
        setFailed(true);
      }
    }, 0);
    return () => clearTimeout(id);
  }, [text]);
  useLayoutEffect(() => {
    if (text.length > chunkLength && !chunks) return;
    const host =
      origin.current?.closest<HTMLElement>("[data-file-preview]") ?? origin.current?.parentElement;
    if (!host) return;
    const { top, offset } = initial.current;
    const item = offset !== undefined ? host.querySelector(`[data-section="${offset}"]`) : null;
    host.scrollTop =
      top +
      (item
        ? item.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop
        : 0);
  }, [chunks, text.length]);
  if (text.length <= chunkLength)
    return (
      <div className="wbMarkdownPreview" data-markdown-sections="">
        <span hidden ref={origin} />
        <RichMarkdown preview text={text} callbacks={callbacks} />
      </div>
    );
  if (failed) return <p role="alert">无法预览此文档，请查看源码。</p>;
  if (!chunks) return <p role="status">正在整理文档…</p>;
  return (
    <div className="wbMarkdownPreview" data-markdown-sections="">
      <span hidden ref={origin} />
      {chunks.map((chunk) => (
        <Section
          key={chunk.offset}
          text={chunk.text}
          offset={chunk.offset}
          restore={initial.current.offset === chunk.offset}
          callbacks={callbacks}
        />
      ))}
    </div>
  );
}
