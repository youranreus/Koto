import { HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { Compartment, EditorState, type Extension, type SelectionRange } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import { tags } from "@lezer/highlight";

async function language(path: string): Promise<Extension> {
  const suffix = path.split(".").pop()?.toLowerCase();
  switch (suffix) {
    case "js":
    case "mjs":
    case "jsx":
    case "ts":
    case "tsx":
      return (await import("@codemirror/lang-javascript")).javascript({
        jsx: suffix.endsWith("x"),
        typescript: suffix.startsWith("t"),
      });
    case "css":
      return (await import("@codemirror/lang-css")).css();
    case "html":
    case "svg":
      return (await import("@codemirror/lang-html")).html();
    case "json":
      return (await import("@codemirror/lang-json")).json();
    case "md":
    case "markdown":
      return (await import("@codemirror/lang-markdown")).markdown();
    case "py":
      return (await import("@codemirror/lang-python")).python();
    case "rs":
      return (await import("@codemirror/lang-rust")).rust();
    case "swift":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/swift")).swift);
    case "go":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/go")).go);
    case "sh":
    case "zsh":
      return StreamLanguage.define((await import("@codemirror/legacy-modes/mode/shell")).shell);
    default:
      return [];
  }
}
const syntax = HighlightStyle.define([
  { tag: [tags.keyword, tags.operatorKeyword, tags.typeName], color: "var(--koto-accent-text)" },
  { tag: [tags.string, tags.number, tags.bool], color: "var(--koto-status-online)" },
  { tag: tags.comment, color: "var(--koto-text-secondary)", fontStyle: "italic" },
  { tag: tags.heading, fontWeight: "600" },
]);
const appearance = EditorView.theme({
  "&": {
    height: "100%",
    fontSize: "var(--koto-workbench-code-font-size)",
    color: "var(--koto-text-primary)",
  },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": {
    fontFamily: "var(--koto-font-mono)",
    lineHeight: "var(--koto-workbench-code-line-height)",
    overscrollBehavior: "contain",
  },
  ".cm-gutters": {
    backgroundColor: "var(--koto-bg-pane)",
    color: "var(--koto-text-tertiary)",
    borderRightColor: "var(--koto-border-tertiary)",
  },
  ".cm-lineNumbers .cm-gutterElement": {
    padding: "0 var(--koto-spacing-md)",
    cursor: "pointer",
    userSelect: "none",
  },
});

// The editor counts a newline as one offset. Keep the original line endings in quotes.
export function sourceRange(
  state: EditorState,
  source: string,
  offsets: readonly number[],
  range: SelectionRange,
) {
  const first = state.doc.lineAt(range.from);
  const end = state.doc.lineAt(range.to);
  const start = (offsets[first.number - 1] ?? 0) + range.from - first.from;
  const stop = (offsets[end.number - 1] ?? 0) + range.to - end.from;
  return {
    first: first.number,
    last: state.doc.lineAt(Math.max(range.from, range.to - 1)).number,
    text: source.slice(start, stop),
  };
}
export function createSourceView(
  host: HTMLDivElement,
  path: string,
  text: string,
  select: (selected: boolean) => void,
  options?: { showLineNumbers?: boolean; wordWrap?: boolean },
) {
  const root = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  const offsets = [0];
  for (const entry of text.matchAll(/\r\n?|\n/g)) offsets.push(entry.index + entry[0].length);
  const selection = (state: EditorState) => sourceRange(state, text, offsets, state.selection.main);
  let anchorLine: number | null = null;
  const gutterCompartment = new Compartment();
  const wrapCompartment = new Compartment();
  const gutterExt = lineNumbers({
    domEventHandlers: {
      mousedown(reader, line, event) {
        if (!(event instanceof MouseEvent) || event.button !== 0) return false;
        event.preventDefault();
        const clicked = reader.state.doc.lineAt(line.from);
        if (event.shiftKey && anchorLine !== null) {
          const start = reader.state.doc.line(Math.min(anchorLine, clicked.number));
          const end = reader.state.doc.line(Math.max(anchorLine, clicked.number));
          reader.dispatch({ selection: { anchor: start.from, head: end.to } });
        } else {
          anchorLine = clicked.number;
          reader.dispatch({ selection: { anchor: clicked.from, head: clicked.to } });
        }
        reader.focus();
        return true;
      },
    },
  });
  const view = new EditorView({
    root,
    parent: root,
    doc: text,
    extensions: [
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      EditorView.contentAttributes.of({
        "aria-label": "只读源码",
        tabindex: "0",
        "aria-readonly": "true",
      }),
      gutterCompartment.of(options?.showLineNumbers === false ? [] : gutterExt),
      wrapCompartment.of(options?.wordWrap ? EditorView.lineWrapping : []),
      appearance,
      syntaxHighlighting(syntax),
      EditorView.updateListener.of((update) => {
        if (update.selectionSet) select(!update.state.selection.main.empty);
      }),
      EditorView.domEventHandlers({
        copy(event, reader) {
          if (!event.clipboardData || reader.state.selection.main.empty) return false;
          event.clipboardData.setData("text/plain", selection(reader.state).text);
          event.preventDefault();
          return true;
        },
      }),
    ],
  });
  return {
    view,
    normalized: text.includes("\r") ? view.state.doc.toString() : text,
    selection: () => selection(view.state),
    language: language(path),
    setLineNumbers(show: boolean) {
      view.dispatch({ effects: gutterCompartment.reconfigure(show ? gutterExt : []) });
    },
    setWordWrap(wrap: boolean) {
      view.dispatch({
        effects: wrapCompartment.reconfigure(wrap ? EditorView.lineWrapping : []),
      });
    },
  };
}
