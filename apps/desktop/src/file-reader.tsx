import { StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Button, Input } from "@koto/design";
import { useLayoutEffect, useRef, useState } from "react";
import { BinaryReader } from "./binary-reader.tsx";
import styles from "./file-reader.module.css";
import { MarkdownWindow, markdownPosition } from "./markdown-window.tsx";
import { createSourceView } from "./source-view.ts";
import { StaticVector } from "./static-vector.tsx";
export type FileReaderProps = {
  document: { path: string; revision: string; byteLength: number } & (
    | { kind: "text"; text: string }
    | { kind: "image" | "pdf"; mime: string; url: string }
  );
  line: number;
  previewTop?: number | undefined;
  previewOffset?: number | undefined;
  onPreview?: (top: number | undefined, offset?: number) => void;
  lineByteOffset?: number | undefined;
  onLine: (line: number) => void;
  onQuote: (first: number, last: number, text: string) => void;
};
// Search returns UTF-8 byte positions. CodeMirror counts UTF-16 units.
function columnAtByte(text: string, bytes: number) {
  let column = 0;
  for (const character of text) {
    if (bytes <= 0) break;
    const scalar = character.codePointAt(0) ?? 0;
    bytes -= scalar < 128 ? 1 : scalar < 2048 ? 2 : scalar < 65536 ? 3 : 4;
    if (bytes < 0) break;
    column += character.length;
  }
  return column;
}
function jump(view: EditorView, line: number, byteOffset = 0) {
  const target = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)));
  const from = target.from + (byteOffset ? columnAtByte(target.text, byteOffset) : 0);
  view.dispatch({
    selection: { anchor: from },
    effects: EditorView.scrollIntoView(from, { y: "start", x: "center" }),
  });
}
function Source({
  text,
  path,
  line,
  lineByteOffset,
  previewTop,
  previewOffset,
  onPreview,
  onLine,
  onQuote,
}: Omit<FileReaderProps, "document"> & { text: string; path: string }) {
  const host = useRef<HTMLDivElement>(null);
  const reader = useRef<ReturnType<typeof createSourceView> | null>(null);
  const [selected, setSelected] = useState(false);
  const [position, setPosition] = useState(String(line));
  const initial = useRef({ line, lineByteOffset });
  const search = useRef<HTMLInputElement>(null);
  const [missing, setMissing] = useState(false);
  const [preview, setPreview] = useState(previewTop !== undefined);
  const [count, setCount] = useState(0);
  const markdown = /\.(md|markdown|mdown)$/i.test(path);
  const vector = /\.svg$/i.test(path);
  function find(reverse: boolean) {
    const source = reader.current;
    const query = search.current?.value;
    if (!source || !query) return;
    const { view, normalized } = source;
    const { from, to } = view.state.selection.main;
    let index = reverse
      ? from >= query.length
        ? normalized.lastIndexOf(query, from - query.length)
        : -1
      : normalized.indexOf(query, to);
    if (index < 0) index = reverse ? normalized.lastIndexOf(query) : normalized.indexOf(query);
    setMissing(index < 0);
    if (index < 0) return;
    const end = index + query.length;
    view.dispatch({
      selection: { anchor: index, head: end },
      effects: EditorView.scrollIntoView(index, { y: "center", x: "center" }),
    });
    view.focus();
  }

  const report = useRef(onLine);
  report.current = onLine;
  useLayoutEffect(() => {
    if (!host.current) return;
    const source = createSourceView(host.current, path, text, setSelected);
    reader.current = source;
    const { view } = source;
    setCount(view.state.doc.lines);
    let active = true;
    void source.language.then((extension) => {
      if (active) view.dispatch({ effects: StateEffect.appendConfig.of(extension) });
    });
    jump(view, initial.current.line, initial.current.lineByteOffset);
    const shortcut = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.isComposing || event.altKey || event.shiftKey)
        return;
      const key = event.key.toLowerCase();
      if (key !== "a" && key !== "f") return;
      event.preventDefault();
      event.stopPropagation();
      if (key === "a") view.dispatch({ selection: { anchor: 0, head: view.state.doc.length } });
      else search.current?.select();
    };
    view.dom.addEventListener("keydown", shortcut);
    const scroll = () => {
      if (!view.scrollDOM.clientHeight) return;
      const first = view.state.doc.lineAt(
        view.lineBlockAtHeight(view.scrollDOM.scrollTop).from,
      ).number;
      setPosition(String(first));
      report.current(first);
    };
    view.scrollDOM.addEventListener("scroll", scroll);
    return () => {
      active = false;
      view.scrollDOM.removeEventListener("scroll", scroll);
      reader.current = null;
      view.dom.removeEventListener("keydown", shortcut);
      view.destroy();
    };
  }, [path, text]);
  return (
    <div className={styles.pane}>
      <div className={styles.tools}>
        {(markdown || vector) && (
          <Button
            size="sm"
            onClick={() => {
              setPreview(!preview);
              onPreview?.(preview ? undefined : 0);
            }}
          >
            {preview ? "源码" : "预览"}
          </Button>
        )}
        {!preview && (
          <>
            <Input
              ref={search}
              type="search"
              aria-label="在文件中查找"
              placeholder="在文件中查找"
              onChange={() => setMissing(false)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) find(e.shiftKey);
              }}
            />
            <Button variant="quiet" size="sm" onClick={() => find(true)}>
              上一处
            </Button>
            <Button variant="quiet" size="sm" onClick={() => find(false)}>
              下一处
            </Button>
            {missing && <span role="status">未找到匹配项</span>}
            <Input
              max={count}
              aria-label="跳转到行"
              type="number"
              min="1"
              value={position}
              onChange={(e) => setPosition(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && reader.current && Number.isSafeInteger(Number(position)))
                  jump(reader.current.view, Number(position));
              }}
            />
            <span>共 {count} 行</span>
            <Button
              size="sm"
              disabled={!selected}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const value = reader.current?.selection();
                if (value?.text) onQuote(value.first, value.last, value.text);
              }}
            >
              引用选区
            </Button>
          </>
        )}
      </div>
      <div className={styles.host} hidden={preview} ref={host} />
      {preview && (
        <article
          className={styles.preview}
          onScroll={(e) => {
            const pos = markdownPosition(e.currentTarget);
            onPreview?.(pos.top, pos.offset);
          }}
        >
          {vector ? (
            <StaticVector text={text} />
          ) : (
            <MarkdownWindow text={text} top={previewTop ?? 0} offset={previewOffset} />
          )}
        </article>
      )}
    </div>
  );
}
export function FileReaderPane({ document: doc, ...props }: FileReaderProps) {
  return doc.kind === "text" ? (
    <Source key={doc.revision} {...props} text={doc.text} path={doc.path} />
  ) : (
    <BinaryReader key={doc.url} doc={doc} line={props.line} onLine={props.onLine} />
  );
}
