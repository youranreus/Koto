import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin";
import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $isTextNode,
  CLEAR_HISTORY_COMMAND,
  HISTORY_PUSH_TAG,
  SKIP_DOM_SELECTION_TAG,
} from "lexical";
import {
  type ClipboardEventHandler,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import styles from "./composer.module.css";
import { skillMentions, workspacePath } from "./mentions.ts";

export type Completion = { label: string; detail?: string; token: string };
export type Trigger = { kind: "file" | "skill" | "slash"; query: string };
export type Complete = (trigger: Trigger) => Promise<Completion[]>;
type Props = {
  label: string;
  placeholder: string;
  value: string;
  disabled?: boolean;
  panel?: boolean | undefined;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onPaste?: ClipboardEventHandler<HTMLDivElement>;
  complete?: Complete | undefined;
  context?: string;
  skillNames?: readonly string[] | undefined;
};
const noSkills: readonly string[] = [];
function $load(text: string, names: readonly string[] = noSkills) {
  const line = $createParagraphNode();
  const ranges = skillMentions(text, names);
  for (const match of text.matchAll(/\[(?:\\.|[^\]\\\r\n])+\]\(([^)\r\n]+)\)/gu)) {
    if (workspacePath(match[1] ?? ""))
      ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  let offset = 0;
  for (const { start, end } of ranges.sort((a, b) => a.start - b.start)) {
    if (start < offset) continue;
    if (start > offset) line.append($createTextNode(text.slice(offset, start)));
    line.append($createTextNode(text.slice(start, end)).setMode("token"));
    offset = end;
  }
  if (offset < text.length) line.append($createTextNode(text.slice(offset)));
  $getRoot().clear().append(line);
}
function $trigger() {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return;
  const node = selection.anchor.getNode();
  if (!$isTextNode(node) || node.isToken()) return;
  const offset = selection.anchor.offset;
  const prefix = node.getTextContent().slice(0, offset);
  const match = /(?:^|[^\w./\\@\-$])([@$/])([^\s@$]*)$/u.exec(prefix);
  if (!match) return;
  const query = match[2] ?? "";
  const kind: Trigger["kind"] = match[1] === "@" ? "file" : match[1] === "$" ? "skill" : "slash";
  if (
    query.length > 200 ||
    (kind === "skill" && /^\d/.test(query)) ||
    (kind === "slash" && /[\\/]/.test(query))
  )
    return;
  return { kind, query, offset, key: node.getKey() };
}
type Active = NonNullable<ReturnType<typeof $trigger>>;
function same(a?: Active, b?: Active) {
  return (
    a?.query === b?.query && a?.kind === b?.kind && a?.offset === b?.offset && a?.key === b?.key
  );
}
function Editor({
  label,
  placeholder,
  value,
  onChange,
  onPaste,
  onSubmit,
  complete,
  panel,
  disabled,
  context,
  skillNames = noSkills,
}: Props) {
  const [editor] = useLexicalComposerContext();
  const props = useRef({ onChange, complete });
  const id = useId();
  const composing = useRef(false);
  const current = useRef(value);
  const [trigger, setTrigger] = useState<Active>();
  const [results, setResults] = useState<{
    target: Active;
    context?: string | undefined;
    items: Completion[];
  }>();
  const [index, setIndex] = useState(0);
  const items =
    trigger && results?.target === trigger && context === results.context && !panel && !disabled
      ? results.items
      : [];
  const selected = items[index];
  useLayoutEffect(() => {
    props.current = { onChange, complete };
  });
  useLayoutEffect(() => editor.setEditable(!disabled), [editor, disabled]);
  useLayoutEffect(() => {
    if (current.current === value) return;
    current.current = value;
    setTrigger(undefined);
    editor.update(() => $load(value, skillNames), { tag: SKIP_DOM_SELECTION_TAG, discrete: true });
    editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined);
  }, [editor, value, skillNames]);
  // A catalog may arrive after the draft. Do not reload text or invalidate edits.
  useLayoutEffect(() => {
    editor.update(
      () => {
        for (const node of $getRoot().getAllTextNodes()) {
          if (node.isComposing()) continue;
          const text = node.getTextContent();
          if (!text.includes("$")) continue;
          if (node.isToken()) {
            if (text.startsWith("$") && !skillNames.includes(text.slice(1))) node.setMode("normal");
            continue;
          }
          const matches = skillMentions(text, skillNames);
          if (!matches.length) continue;
          const parts = node.splitText(...matches.flatMap(({ start, end }) => [start, end]));
          let offset = 0;
          const starts = new Set(matches.map((m) => m.start));
          for (const part of parts) {
            if (starts.has(offset)) part.setMode("token");
            offset += part.getTextContentSize();
          }
        }
      },
      { tag: SKIP_DOM_SELECTION_TAG },
    );
  }, [editor, skillNames]);
  useLayoutEffect(
    () =>
      editor.registerUpdateListener(({ editorState }) => {
        const { next, active } = editorState.read(() => ({
          next: $getRoot().getTextContent(),
          active: $trigger(),
        }));
        if (current.current !== next) {
          current.current = next;
          props.current.onChange(next);
        }
        if (!composing.current && editor.getRootElement() === document.activeElement)
          setTrigger((prev) => (same(prev, active) ? prev : active));
      }),
    [editor],
  );
  useEffect(() => {
    if (!trigger || disabled || panel || !props.current.complete) return;
    let valid = true;
    const timer = setTimeout(() => {
      const { kind, query } = trigger;
      void props.current.complete?.({ kind, query }).then(
        (items) => {
          if (valid) {
            setIndex(0);
            setResults({
              target: trigger,
              items: [...new Map(items.map((item) => [item.token, item])).values()],
              context,
            });
          }
        },
        () => {
          if (valid) setResults({ target: trigger, items: [], context });
        },
      );
    }, 100);
    return () => {
      valid = false;
      clearTimeout(timer);
    };
  }, [trigger, context, disabled, panel]);
  function choose(option: Completion) {
    editor.update(
      () => {
        const selection = $getSelection();
        if (!trigger || !same(trigger, $trigger()) || !$isRangeSelection(selection)) return;
        selection.anchor.set(trigger.key, trigger.offset - trigger.query.length - 1, "text");
        const token = $createTextNode(option.token).setMode("token");
        const tail = $createTextNode(" ");
        selection.insertNodes([token, tail]);
        tail.select(1, 1);
      },
      { tag: HISTORY_PUSH_TAG, discrete: true },
    );
    setTrigger(undefined);
  }
  return (
    <div
      className={styles.composer}
      onCompositionStartCapture={() => {
        composing.current = true;
        setTrigger(undefined);
      }}
      onCompositionEndCapture={() => {
        composing.current = false;
      }}
      onPasteCapture={(event) => {
        onPaste?.(event);
        if (event.defaultPrevented) event.stopPropagation();
      }}
      onKeyDownCapture={(event) => {
        const { key, nativeEvent } = event;
        if (
          panel ||
          disabled ||
          nativeEvent.isComposing ||
          nativeEvent.keyCode === 229 ||
          composing.current ||
          editor.isComposing()
        ) {
          event.stopPropagation();
          return;
        }
        if (selected && (key === "ArrowUp" || key === "ArrowDown")) {
          event.preventDefault();
          event.stopPropagation();
          setIndex((old) => (old + items.length + (key === "ArrowDown" ? 1 : -1)) % items.length);
          return;
        }
        if (trigger && key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setTrigger(undefined);
          return;
        }
        if (
          (key === "Enter" && !event.shiftKey && !event.ctrlKey && !event.altKey) ||
          (selected && key === "Tab" && !event.shiftKey)
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          if (selected) choose(selected);
          else if (
            !trigger ||
            !complete ||
            (results?.target === trigger && results.context === context)
          )
            onSubmit();
        }
      }}
    >
      <PlainTextPlugin
        ErrorBoundary={LexicalErrorBoundary}
        placeholder={<div className={styles.placeholder}>{placeholder}</div>}
        contentEditable={
          <ContentEditable
            aria-label={label}
            role="textbox"
            aria-autocomplete="list"
            aria-expanded={!!selected}
            aria-controls={selected ? id : undefined}
            aria-activedescendant={selected ? id + index : undefined}
            aria-multiline={true}
            className={styles.input}
            onBlur={() => setTrigger(undefined)}
          />
        }
      />
      <HistoryPlugin />
      {selected && (
        <div className={styles.menu} id={id} role="listbox" aria-label="补全">
          {items.map((item, i) => (
            <button
              type="button"
              role="option"
              aria-selected={i === index}
              id={id + i}
              key={item.token}
              tabIndex={-1}
              ref={(element) => {
                if (i === index) element?.scrollIntoView?.({ block: "nearest" });
              }}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(item)}
            >
              {item.label} <small>{item.detail}</small>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
export function ComposerEditor(props: Props) {
  return (
    <LexicalComposer
      initialConfig={{
        namespace: "KotoComposer",
        editable: !props.disabled,
        onError(error) {
          throw error;
        },
        editorState: () => $load(props.value, props.skillNames),
      }}
    >
      <Editor {...props} />
    </LexicalComposer>
  );
}
