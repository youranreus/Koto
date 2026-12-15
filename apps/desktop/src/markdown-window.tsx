import { markdownLanguage } from "@codemirror/lang-markdown";
import { Markdown } from "@koto/design";
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react";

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

const Section = memo(function Section({ text }: { text: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState<number | undefined>(Math.ceil(text.length / 80) * 20);
  useEffect(() => {
    const element = box.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry?.isIntersecting) setHeight(undefined);
        else if (element.childElementCount && !document.getSelection()?.containsNode(element, true))
          setHeight(Math.max(1, element.offsetHeight));
      },
      { root: element.parentElement, rootMargin: "700px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={box} style={{ height, display: "flow-root" }}>
      {height === undefined && <Markdown text={text} />}
    </div>
  );
});

export function MarkdownWindow({ text, top }: { text: string; top: number }) {
  const initial = useRef(top);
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
    const host = origin.current?.parentElement;
    if (host && initial.current) host.scrollTop = initial.current;
  }, [chunks, text.length]);
  if (text.length <= chunkLength)
    return (
      <>
        <span hidden ref={origin} />
        <Markdown text={text} />
      </>
    );
  if (failed) return <p role="alert">无法预览此文档，请查看源码。</p>;
  if (!chunks) return <p role="status">正在整理文档…</p>;
  return (
    <>
      <span hidden ref={origin} />
      {chunks.map((chunk) => (
        <Section key={chunk.offset} text={chunk.text} />
      ))}
    </>
  );
}
