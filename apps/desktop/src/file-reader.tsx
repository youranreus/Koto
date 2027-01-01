import { StateEffect } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { Button, Icon, Input } from "@koto/design";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import { BinaryReader } from "./binary-reader.tsx";
import type { RichContentCallbacks } from "./design/rich-content.tsx";
import styles from "./file-reader.module.css";
import { MarkdownWindow, markdownPosition } from "./markdown-window.tsx";
import { createSourceView } from "./source-view.ts";
import { StaticVector } from "./static-vector.tsx";

export type FileViewMode = "preview" | "source";

export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown|mdown)$/i.test(path);
}

export function isVectorPath(path: string): boolean {
  return /\.svg$/i.test(path);
}

export function isPreviewablePath(path: string): boolean {
  return isMarkdownPath(path) || isVectorPath(path);
}

export function resolveInitialMode(
  path: string,
  line: number,
  lineByteOffset: number | undefined,
  previewTop: number | undefined,
  mode: FileViewMode | undefined,
): FileViewMode {
  if (!isPreviewablePath(path)) return "source";
  if (mode) return mode;
  if (previewTop !== undefined) return "preview";
  if (isMarkdownPath(path) && line === 1 && lineByteOffset === undefined) return "preview";
  return "source";
}

export type FileReaderProps = {
  document: { path: string; revision: string; byteLength: number } & (
    | { kind: "text"; text: string }
    | { kind: "image" | "pdf" | "audio" | "video"; mime: string; url: string }
  );
  line: number;
  mode?: FileViewMode | undefined;
  onModeChange?: (mode: FileViewMode) => void;
  findOpen?: boolean | undefined;
  onFindOpenChange?: (open: boolean) => void;
  embedded?: boolean | undefined;
  showLineNumbers?: boolean | undefined;
  wordWrap?: boolean | undefined;
  jumpRequest?: { line: number; token: number } | undefined;
  previewTop?: number | undefined;
  previewOffset?: number | undefined;
  onPreview?: (top: number | undefined, offset?: number) => void;
  lineByteOffset?: number | undefined;
  onLine: (line: number) => void;
  onQuote: (first: number, last: number, text: string) => void;
  markdownCallbacks?: RichContentCallbacks | undefined;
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
  mode: controlledMode,
  onModeChange,
  findOpen: controlledFindOpen,
  onFindOpenChange,
  embedded = false,
  showLineNumbers = true,
  wordWrap = false,
  jumpRequest,
  previewTop,
  previewOffset,
  onPreview,
  onLine,
  onQuote,
  markdownCallbacks,
}: Omit<FileReaderProps, "document"> & { text: string; path: string }) {
  const paneRef = useRef<HTMLDivElement>(null);
  const host = useRef<HTMLDivElement>(null);
  const reader = useRef<ReturnType<typeof createSourceView> | null>(null);
  const [selected, setSelected] = useState(false);
  const [position, setPosition] = useState(String(line));
  const initial = useRef({ line, lineByteOffset, showLineNumbers, wordWrap });
  const search = useRef<HTMLInputElement>(null);
  const [missing, setMissing] = useState(false);
  const [localMode, setLocalMode] = useState<FileViewMode>(() =>
    resolveInitialMode(path, line, lineByteOffset, previewTop, controlledMode),
  );
  const [localFindOpen, setLocalFindOpen] = useState(false);
  const [count, setCount] = useState(0);
  const vector = isVectorPath(path);
  const previewable = isPreviewablePath(path);
  const activeMode = previewable ? (controlledMode ?? localMode) : "source";
  const preview = activeMode === "preview";
  const findOpen = controlledFindOpen ?? localFindOpen;

  function setMode(next: FileViewMode) {
    setLocalMode(next);
    onModeChange?.(next);
    onPreview?.(
      next === "preview" ? (previewTop ?? 0) : undefined,
      next === "preview" ? previewOffset : undefined,
    );
  }

  function openFind() {
    if (preview) setMode("source");
    setLocalFindOpen(true);
    onFindOpenChange?.(true);
    requestAnimationFrame(() => search.current?.select());
  }

  function closeFind() {
    setLocalFindOpen(false);
    onFindOpenChange?.(false);
  }

  function find(reverse: boolean) {
    if (preview) setMode("source");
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

  const activateFind = useEffectEvent(() => {
    if (preview) setMode("source");
    requestAnimationFrame(() => search.current?.select());
  });

  useEffect(() => {
    if (findOpen) activateFind();
  }, [findOpen]);

  const onPaneKeyDown = useEffectEvent((event: KeyboardEvent) => {
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey &&
      !event.isComposing &&
      event.key.toLowerCase() === "f"
    ) {
      event.preventDefault();
      event.stopPropagation();
      openFind();
    }
  });

  useEffect(() => {
    const node = paneRef.current;
    if (!node) return;
    node.addEventListener("keydown", onPaneKeyDown);
    return () => node.removeEventListener("keydown", onPaneKeyDown);
  }, []);

  const report = useRef(onLine);
  report.current = onLine;
  const openFindRef = useRef(openFind);
  openFindRef.current = openFind;

  useLayoutEffect(() => {
    if (!host.current) return;
    const source = createSourceView(host.current, path, text, setSelected, {
      showLineNumbers: initial.current.showLineNumbers,
      wordWrap: initial.current.wordWrap,
    });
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
      else openFindRef.current();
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

  useEffect(() => {
    reader.current?.setLineNumbers(showLineNumbers);
  }, [showLineNumbers]);

  useEffect(() => {
    reader.current?.setWordWrap(wordWrap);
  }, [wordWrap]);

  const applyJump = useEffectEvent((targetLine: number) => {
    if (!reader.current) return;
    if (preview) setMode("source");
    jump(reader.current.view, targetLine);
    setPosition(String(targetLine));
  });

  useEffect(() => {
    if (!jumpRequest) return;
    applyJump(jumpRequest.line);
  }, [jumpRequest]);

  const showFindBar = !embedded ? !preview : findOpen && !preview;
  const showStandaloneTools = !embedded;

  return (
    <div className={styles.pane} ref={paneRef}>
      {(showStandaloneTools || showFindBar) && (
        <div className={styles.tools} data-file-findbar={embedded ? "" : undefined}>
          {showStandaloneTools && previewable && (
            <Button size="sm" onClick={() => setMode(preview ? "source" : "preview")}>
              {preview ? "源码" : "预览"}
            </Button>
          )}
          {showFindBar && (
            <>
              <Input
                ref={search}
                type="search"
                aria-label="在文件中查找"
                placeholder="在文件中查找"
                onChange={() => setMissing(false)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) find(e.shiftKey);
                  if (e.key === "Escape" && embedded) {
                    e.stopPropagation();
                    closeFind();
                  }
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
                  if (
                    e.key === "Enter" &&
                    reader.current &&
                    Number.isSafeInteger(Number(position))
                  ) {
                    if (preview) setMode("source");
                    jump(reader.current.view, Number(position));
                  }
                }}
              />
              <span>共 {count} 行</span>
              {!embedded && (
                <Button
                  size="sm"
                  disabled={!selected}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    const value = reader.current?.selection();
                    if (value?.text) onQuote(value.first, value.last, value.text);
                  }}
                >
                  引用追问
                </Button>
              )}
              {embedded && (
                <Button variant="quiet" size="sm" aria-label="关闭查找" onClick={closeFind}>
                  <Icon name="x" size="sm" />
                </Button>
              )}
            </>
          )}
        </div>
      )}
      <div className={styles.body}>
        <div className={styles.host} hidden={preview} ref={host} />
        {embedded && !preview && selected && (
          <div className={styles.selectionAction} data-selection-quote="">
            <Button
              size="sm"
              variant="primary"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                const value = reader.current?.selection();
                if (value?.text) onQuote(value.first, value.last, value.text);
              }}
            >
              <Icon name="text-quote" size="sm" />
              <span>引用追问</span>
            </Button>
          </div>
        )}
        {preview && (
          <div
            className={`${styles.preview} koto-scroll-area`}
            data-file-preview=""
            onScroll={(e) => {
              const pos = markdownPosition(e.currentTarget);
              onPreview?.(pos.top, pos.offset);
            }}
          >
            {vector ? (
              <StaticVector text={text} />
            ) : (
              <MarkdownWindow
                text={text}
                top={previewTop ?? 0}
                offset={previewOffset}
                callbacks={markdownCallbacks}
              />
            )}
          </div>
        )}
      </div>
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
