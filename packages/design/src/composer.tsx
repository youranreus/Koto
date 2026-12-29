import { ListItemNode, ListNode } from "@lexical/list";
import { LexicalComposer } from "@lexical/react/LexicalComposer";
import { useLexicalComposerContext } from "@lexical/react/LexicalComposerContext";
import { ContentEditable } from "@lexical/react/LexicalContentEditable";
import { LexicalErrorBoundary } from "@lexical/react/LexicalErrorBoundary";
import { HistoryPlugin } from "@lexical/react/LexicalHistoryPlugin";
import { PlainTextPlugin } from "@lexical/react/LexicalPlainTextPlugin";
import {
  $createRangeSelectionFromDom,
  $createTextNode,
  $getNodeByKey,
  $getRoot,
  $getSelection,
  $hasUpdateTag,
  $isNodeSelection,
  $isRangeSelection,
  $isTextNode,
  $setSelection,
  CLEAR_HISTORY_COMMAND,
  HISTORY_MERGE_TAG,
  HISTORY_PUSH_TAG,
  PASTE_TAG,
  type RangeSelection,
  SKIP_DOM_SELECTION_TAG,
  TextNode,
} from "lexical";
import {
  type ClipboardEvent,
  Fragment,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type CommandChoice, CommandMenu } from "./command-menu.tsx";
import styles from "./composer.module.css";
import {
  $blocks,
  $listKey,
  $markdown,
  $promoteListsInSelection,
  registerComposerLists,
} from "./composer-lists.ts";
import { FileIcon } from "./file-icon.tsx";
import { MachineIcon } from "./machine-icon.tsx";
import { MentionNode } from "./mention-node.tsx";
import { kotoReferenceKind, skillDisplayName, skillMentions, workspacePath } from "./mentions.ts";
import { filterSkills } from "./skill-search.ts";
import { Icon } from "./widgets.tsx";

export type Completion = {
  displayName?: string;
  label: string;
  detail?: string;
  token: string;
  kind?:
    | "file"
    | "directory"
    | "skill"
    | "command"
    | "machine"
    | "project"
    | "session"
    | "task"
    | undefined;
  prefix?: string | undefined;
  directory?: string | undefined;
  scope?: "project" | "user" | undefined;
  path?: string | undefined;
};
export type Trigger = { kind: "file" | "skill" | "slash"; query: string };
export type Complete = (trigger: Trigger) => Promise<Completion[]>;
export type ComposerCommand = Completion & CommandChoice & { disabled?: boolean };
function isCommand(item: Completion | ComposerCommand): item is ComposerCommand {
  return "execute" in item || "choices" in item;
}
type Props = {
  commands?: (() => readonly ComposerCommand[]) | undefined;
  reservedCommands?: readonly string[] | undefined;
  label: string;
  placeholder: string;
  value: string;
  insertReferenceRef?: React.Ref<(token: string) => void> | undefined;
  disabled?: boolean;
  inline?: boolean;
  autoFocus?: boolean;
  modEnter?: boolean;
  panel?: boolean | undefined;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onPaste?: (
    event: ClipboardEvent<HTMLDivElement>,
    reserve: () => (files: readonly { label: string; token: string }[]) => boolean,
  ) => void;
  complete?: Complete | undefined;
  skillCatalog?:
    | { items: readonly Completion[] | undefined; refresh: () => void; failed: boolean }
    | undefined;
  completeEmptyMessages?: { file?: string | undefined; skill?: string | undefined } | undefined;
  context?: string;
  skillNames?: readonly string[] | undefined;
  inlineSkills?: ReadonlyMap<string, string> | undefined;
};
const noSkills: readonly string[] = [];
const LEXICAL_IME_SENTINEL = "\u200b";
function isExternalPathHref(href: string): boolean {
  return /^(?:\/|[A-Za-z]:[/\\])[^)\r\n]+$/.test(href);
}

function mentions(text: string, names: readonly string[]) {
  const ranges = skillMentions(text, names);
  for (const match of text.matchAll(/\[(?:\\.|[^\]\\\r\n])+\]\(([^)\r\n]+)\)/gu)) {
    const href = match[1] ?? "";
    if (
      workspacePath(href) ||
      isExternalPathHref(href) ||
      kotoReferenceKind(href) ||
      /^#(?:msg-\d+|selection-[^)]+)$/.test(href) ||
      /^#att-[^)\r\n]+$/.test(href) ||
      /^#paste-\d+$/.test(href)
    )
      ranges.push({ start: match.index, end: match.index + match[0].length });
  }
  const result: typeof ranges = [];
  let offset = 0;
  for (const range of ranges.sort((a, b) => a.start - b.start)) {
    if (range.start < offset) continue;
    result.push(range);
    offset = range.end;
  }
  return result;
}

function $projectMentions(
  node: TextNode,
  names: readonly string[],
  inlineSkills?: ReadonlyMap<string, string>,
) {
  if (node.isComposing()) return;
  const text = node.getTextContent();
  if (node.isToken()) {
    if (text.startsWith("$") && !names.includes(text.slice(1))) node.setMode("normal");
    return;
  }
  const matches = mentions(text, names);
  if (!matches.length) return;
  const parts = node.splitText(...matches.flatMap(({ start, end }) => [start, end]));
  const starts = new Set(matches.map((m) => m.start));
  let offset = 0;
  for (const part of parts) {
    const start = offset;
    offset += part.getTextContentSize();
    if (!starts.has(start)) continue;
    if (!inlineSkills) {
      part.setMode("token");
      continue;
    }
    const token = part.getTextContent();
    const isLinkToken = token.startsWith("[");
    const linkHref = isLinkToken ? token.slice(token.lastIndexOf("](") + 2, -1) : "";
    const kotoKind = isLinkToken ? kotoReferenceKind(linkHref) : undefined;
    const isQuoteRef = isLinkToken && /^#(?:msg-\d+|selection-[^)]+)$/.test(linkHref);
    const isAttachmentRef =
      isLinkToken && (/^#att-[^)\r\n]+$/.test(linkHref) || /^#paste-\d+$/.test(linkHref));
    const rawLabel = isLinkToken
      ? token.slice(1, token.lastIndexOf("](")).replaceAll(/\\([\\[\]])/gu, "$1")
      : (inlineSkills.get(token.slice(1)) ?? skillDisplayName(token.slice(1)));
    const isDir =
      isLinkToken &&
      !kotoKind &&
      !isQuoteRef &&
      !isAttachmentRef &&
      (rawLabel.endsWith("/") || linkHref.endsWith("/"));
    const label = isDir && rawLabel.length > 1 ? rawLabel.replace(/\/+$/, "") : rawLabel;
    part.replace(
      new MentionNode({
        kind: kotoKind
          ? kotoKind
          : isQuoteRef
            ? "quote"
            : isLinkToken
              ? isDir
                ? "directory"
                : "file"
              : "skill",
        token,
        label,
      }),
    );
  }
}

function $load(
  text: string,
  names: readonly string[] = noSkills,
  inlineSkills?: ReadonlyMap<string, string>,
) {
  const root = $getRoot()
    .clear()
    .append(...$blocks(text));
  for (const node of root.getAllTextNodes()) $projectMentions(node, names, inlineSkills);
  root.selectEnd();
}
function $trigger(inline = false) {
  const selection = $getSelection();
  if (!$isRangeSelection(selection) || !selection.isCollapsed()) return;
  const node = selection.anchor.getNode();
  if (!$isTextNode(node) || node.isToken()) return;
  const offset = selection.anchor.offset;
  const prefix = node.getTextContent().slice(0, offset);
  const match = inline
    ? (/(?:^|\s)(\/)([^\s@$/\\]*)$/u.exec(prefix) ??
      /(?:^|[^\w./\\@\-$])(@)([^\s@]*)$/u.exec(prefix) ??
      /(?:^|[^\p{L}\p{N}_./\\@\-$])(\$)([^\s@$]*)$/u.exec(prefix))
    : (/(?:^|\s)(\/)([^\s@$/\\]*)$/u.exec(prefix) ??
      /(?:^|[^\w./\\@\-$])([@$])([^\s@$]*)$/u.exec(prefix));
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
  insertReferenceRef,
  onChange,
  onPaste,
  onSubmit,
  commands,
  reservedCommands,
  complete,
  skillCatalog,
  completeEmptyMessages,
  panel,
  disabled,
  context,
  inline,
  modEnter,
  inlineSkills,
  skillNames = noSkills,
}: Props) {
  const [editor] = useLexicalComposerContext();
  useLayoutEffect(() => registerComposerLists(editor), [editor]);
  const props = useRef({ onChange, complete });
  const id = useId();
  const composing = useRef(false);

  const savedRange = useRef<RangeSelection | null>(null);
  useImperativeHandle(
    insertReferenceRef,
    () => (token: string) => {
      editor.update(
        () => {
          const range = savedRange.current?.clone() ?? $getRoot().selectEnd();
          $setSelection(range);
          range.insertText(token);
        },
        { discrete: true, tag: [HISTORY_PUSH_TAG, PASTE_TAG] },
      );
      editor.focus();
    },
    [editor],
  );

  const current = useRef(value);
  const previousContext = useRef(context);
  const [trigger, setTrigger] = useState<Active>();
  const [results, setResults] = useState<{
    target: Active;
    context?: string | undefined;
    items: Completion[];
  }>();
  const [cursor, setIndex] = useState(0);
  const local = trigger && trigger.kind !== "file" ? skillCatalog : undefined;
  const refresh = local?.refresh;
  useEffect(() => refresh?.(), [refresh]);
  const matches = useMemo(
    () => (local?.items && trigger ? filterSkills(local.items, trigger.query) : undefined),
    [local?.items, trigger],
  );
  const resolved = local
    ? matches !== undefined
    : !!trigger && results?.target === trigger && results.context === context;
  const slash = trigger?.kind === "slash" && commands?.();
  const actions =
    slash && !panel && !disabled
      ? slash.filter((item) =>
          [item.label, item.detail].some((value) =>
            value?.toLowerCase().includes(trigger.query.toLowerCase()),
          ),
        )
      : [];
  const suggestions = !panel && !disabled && resolved ? (matches ?? results?.items ?? []) : [];
  const items = [...actions, ...suggestions];
  const index = cursor < items.length ? cursor : 0;
  const selected = items[index];
  const [submenu, setSubmenu] = useState<{ token: string; range: RangeSelection }>();
  const branch = actions.find((item) => item.token === submenu?.token);
  const nested = branch && "choices" in branch ? branch : undefined;
  useLayoutEffect(() => {
    if (!nested) setSubmenu(undefined);
  }, [nested]);
  const [waitingFor, setWaitingFor] = useState<Active>();
  useEffect(() => {
    if (!trigger || resolved || panel || disabled) return;
    const id = setTimeout(() => setWaitingFor(trigger), 200);
    return () => clearTimeout(id);
  }, [trigger, resolved, panel, disabled]);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuKind = nested
    ? "submenu"
    : selected
      ? "listbox"
      : inline && complete && trigger && !disabled && !panel && (resolved || waitingFor === trigger)
        ? "status"
        : undefined;
  useLayoutEffect(() => {
    const menu = menuRef.current;
    const anchor = menu?.offsetParent;
    if (!inline || !menuKind || !menu || !(anchor instanceof HTMLElement)) return;
    const place = () => {
      const rect = anchor.getBoundingClientRect();
      const topBoundary =
        anchor.closest(".chat")?.querySelector("header")?.getBoundingClientRect().bottom ?? 0;
      const above = rect.top - topBoundary - 16;
      const below = window.innerHeight - rect.bottom - 16;
      const down = above < 80 && below > above;
      menu.dataset.placement = down ? "bottom" : "top";
      menu.style.maxHeight = Math.max(40, Math.min(320, down ? below : above)) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(anchor);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [menuKind, inline]);
  useLayoutEffect(() => {
    if (matches) setIndex(0);
  }, [matches]);
  useLayoutEffect(() => {
    props.current = { onChange, complete };
  });
  useLayoutEffect(() => editor.setEditable(!disabled), [editor, disabled]);
  useLayoutEffect(() => {
    // Identical drafts in two sessions must not share undo history or completions.
    if (current.current === value && previousContext.current === context) return;
    const contextChanged = previousContext.current !== context;
    if (contextChanged) {
      previousContext.current = context;
      composing.current = false;
      setResults(undefined);
    }
    savedRange.current = null;
    current.current = value;
    setTrigger(undefined);
    const rootElement = editor.getRootElement();
    const isFocused =
      !contextChanged && rootElement !== null && document.activeElement === rootElement;
    editor.update(() => $load(value, skillNames, inlineSkills), {
      ...(isFocused ? {} : { tag: SKIP_DOM_SELECTION_TAG }),
      discrete: true,
    });
    editor.dispatchCommand(CLEAR_HISTORY_COMMAND, undefined);
  }, [editor, context, value, skillNames, inlineSkills]);
  // Only transform pasted text during its own history entry. Normal typing
  // must leave an unfinished skill name editable until the user confirms it.
  useLayoutEffect(
    () =>
      editor.registerNodeTransform(TextNode, (node) => {
        if ($hasUpdateTag(PASTE_TAG) && !node.isToken())
          $projectMentions(node, skillNames, inlineSkills);
      }),
    [editor, skillNames, inlineSkills],
  );
  // A catalog may arrive after the draft. Do not reload text or invalidate edits.
  useLayoutEffect(() => {
    editor.update(
      () => {
        const active = $trigger(inline);
        for (const node of $getRoot().getAllTextNodes()) {
          if (active?.kind === "skill" && active.key === node.getKey()) continue;
          $projectMentions(node, skillNames, inlineSkills);
        }
      },
      { tag: SKIP_DOM_SELECTION_TAG },
    );
  }, [editor, skillNames, inlineSkills, inline]);
  useLayoutEffect(
    () =>
      editor.registerUpdateListener(({ editorState }) => {
        const { rawNext, active } = editorState.read(() => {
          // Opening a context menu clears the live selection before its action runs.
          const selection = $getSelection();
          if (insertReferenceRef && $isRangeSelection(selection))
            savedRange.current = selection.clone();
          return { rawNext: $markdown(), active: $trigger(inline) };
        });
        const next =
          composing.current || editor.isComposing()
            ? rawNext.replaceAll(LEXICAL_IME_SENTINEL, "")
            : rawNext;
        if (current.current !== next) {
          current.current = next;
          props.current.onChange(next);
        }
        if (!composing.current && editor.getRootElement() === document.activeElement)
          setTrigger((prev) => (same(prev, active) ? prev : active));
      }),
    [editor, inline, insertReferenceRef],
  );
  useEffect(() => {
    if (!trigger || refresh || disabled || panel || !props.current.complete) return;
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
  }, [trigger, context, disabled, panel, refresh]);
  function choose(option: Completion | ComposerCommand) {
    if (isCommand(option)) {
      if (option.disabled) return;
      if ("choices" in option) {
        editor.read(() => {
          const selection = $getSelection();
          if ($isRangeSelection(selection) && same(trigger, $trigger(inline)))
            setSubmenu({ token: option.token, range: selection.clone() });
        });
        return;
      }
    }
    let consumed = false;
    editor.update(
      () => {
        if (submenu) $setSelection(submenu.range.clone());
        const selection = $getSelection();
        if (!trigger || !same(trigger, $trigger(inline)) || !$isRangeSelection(selection)) return;
        selection.anchor.set(trigger.key, trigger.offset - trigger.query.length - 1, "text");
        if ("execute" in option) {
          selection.removeText();
          consumed = true;
          return;
        }
        if (
          inline &&
          (option.kind === "file" ||
            option.kind === "directory" ||
            option.kind === "skill" ||
            option.kind === "command" ||
            option.kind === "machine" ||
            option.kind === "project" ||
            option.kind === "session" ||
            option.kind === "task")
        ) {
          const label =
            option.kind === "skill"
              ? (option.displayName ?? skillDisplayName(option.label))
              : option.kind === "command" && !option.label.startsWith("/")
                ? `/${option.label}`
                : option.kind === "directory" && option.label.length > 1
                  ? option.label.replace(/\/+$/, "")
                  : (option.displayName ?? option.label);
          const node = new MentionNode({ kind: option.kind, label, token: `${option.token} ` });
          selection.insertNodes([node]);
          node.selectNext(0, 0);
          return;
        }
        const token = $createTextNode(option.token).setMode("token");
        const tail = $createTextNode(" ");
        selection.insertNodes([token, tail]);
        tail.select(1, 1);
      },
      { tag: HISTORY_PUSH_TAG, discrete: true },
    );
    setTrigger(undefined);
    if (submenu) editor.getRootElement()?.focus();
    if (consumed && "execute" in option) option.execute();
  }
  return (
    <div
      className={styles.composer}
      data-inline-editor={inline || undefined}
      onCompositionStartCapture={(event) => {
        if (event.target instanceof HTMLInputElement) return;
        composing.current = true;
        setTrigger(undefined);
      }}
      onCompositionEndCapture={(event) => {
        if (event.target instanceof HTMLInputElement) return;
        composing.current = false;
        // Re-check auto-list conversion after Lexical clears its internal composition state.
        let attempts = 0;
        const promote = () => {
          if (composing.current) return;
          if (editor.isComposing()) {
            if (++attempts <= 2) requestAnimationFrame(promote);
            return;
          }
          editor.update(() => {
            $promoteListsInSelection();
          });
        };
        queueMicrotask(promote);
      }}
      onPasteCapture={(event) => {
        if (event.target instanceof HTMLInputElement) return;
        const range = editor.read(() => {
          const selection =
            $createRangeSelectionFromDom(window.getSelection(), editor) ?? $getSelection();
          return $isRangeSelection(selection) ? selection.clone() : null;
        });
        // Reserve the selection during the native paste event. The clipboard read
        // may finish after more keystrokes, pastes or a move to another session.
        onPaste?.(event, () => {
          if (!range) return () => false;
          let key = "";
          editor.update(
            () => {
              $setSelection(range);
              const pending = new MentionNode({ kind: "file", label: "正在粘贴…", token: "" });
              key = pending.getKey();
              range.insertNodes([pending]);
              pending.selectNext(0, 0);
            },
            { discrete: true, tag: HISTORY_PUSH_TAG },
          );
          return (files) => {
            if (previousContext.current !== context || !editor.getRootElement()) return false;
            let inserted = false;
            editor.update(
              () => {
                const pending = $getNodeByKey(key);
                if (!pending?.isAttached()) return;
                const parent = pending.getParentOrThrow();
                const index = pending.getIndexWithinParent();
                const chips = files.map(
                  ({ label, token }) => new MentionNode({ kind: "file", label, token }),
                );
                parent.splice(index, 1, chips);
                inserted = true;
              },
              {
                discrete: true,
                tag:
                  document.activeElement === editor.getRootElement()
                    ? HISTORY_MERGE_TAG
                    : SKIP_DOM_SELECTION_TAG,
              },
            );
            return inserted;
          };
        });
        const text = event.clipboardData.getData("text/plain");
        if (
          !event.defaultPrevented &&
          range &&
          (/\r?\n/.test(text) || /^([ \t]*)(\d{1,9}\.|[-*+]) /m.test(text))
        ) {
          event.preventDefault();
          editor.update(
            () => {
              $setSelection(range);
              const blocks = $blocks(text, range.getNodes()[0]?.getTopLevelElement());
              if ($getRoot().isEmpty() || !$getRoot().getTextContent()) {
                $getRoot()
                  .clear()
                  .append(...blocks)
                  .selectEnd();
              } else range.insertNodes(blocks);
            },
            { discrete: true, tag: PASTE_TAG },
          );
        }
        if (event.defaultPrevented) event.stopPropagation();
      }}
      onKeyDownCapture={(event) => {
        if (event.target instanceof HTMLInputElement) return;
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
        if (
          inline &&
          (key === "ArrowLeft" ||
            key === "ArrowRight" ||
            key === "Backspace" ||
            key === "Delete") &&
          !event.shiftKey &&
          !event.metaKey &&
          !event.altKey &&
          !event.ctrlKey
        ) {
          const mentionSelected = editor.getEditorState().read(() => {
            const selection = $getSelection();
            return $isNodeSelection(selection) && selection.getNodes()[0] instanceof MentionNode;
          });
          if (mentionSelected) {
            event.preventDefault();
            event.stopPropagation();
            editor.update(
              () => {
                const selection = $getSelection();
                const node = $isNodeSelection(selection) && selection.getNodes()[0];
                if (node instanceof MentionNode) {
                  const offset = node.getIndexWithinParent() + Number(key === "ArrowRight");
                  const parent = node.getParentOrThrow();
                  if (key === "Backspace" || key === "Delete") node.remove();
                  parent.select(offset, offset);
                }
              },
              { discrete: true },
            );
            return;
          }
        }
        if (selected && "choices" in selected && key === "ArrowRight") {
          event.preventDefault();
          event.stopPropagation();
          choose(selected);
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
          (key === "Enter" &&
            !event.shiftKey &&
            !event.altKey &&
            (selected || (modEnter ? event.metaKey || event.ctrlKey : !event.ctrlKey))) ||
          (selected && !isCommand(selected) && key === "Tab" && !event.shiftKey)
        ) {
          event.preventDefault();
          event.stopPropagation();
          if (event.repeat) return;
          if (selected) choose(selected);
          else if (
            trigger?.kind === "slash" &&
            reservedCommands?.includes(trigger.query.toLowerCase())
          )
            return;
          else if (!trigger || !complete || resolved || local?.failed) onSubmit();
          return;
        }
        if (key === "Enter" || key === "Tab" || key === "Backspace") {
          editor.update(
            () => {
              if ($listKey(key, event.shiftKey)) {
                event.preventDefault();
                event.stopPropagation();
              }
            },
            { discrete: true },
          );
        }
      }}
    >
      <div className={styles.field}>
        <PlainTextPlugin
          ErrorBoundary={LexicalErrorBoundary}
          placeholder={<div className={styles.placeholder}>{placeholder}</div>}
          contentEditable={
            <ContentEditable
              aria-label={label}
              role="textbox"
              aria-autocomplete="list"
              aria-expanded={!!selected && !nested}
              aria-controls={selected && !nested ? id : undefined}
              aria-activedescendant={selected && !nested ? id + index : undefined}
              aria-multiline={true}
              className={styles.input}
              onBlur={(e) => {
                if (!(e.relatedTarget instanceof HTMLInputElement && nested)) setTrigger(undefined);
              }}
            />
          }
        />
      </div>
      <HistoryPlugin />
      {inline &&
        complete &&
        trigger &&
        !disabled &&
        !panel &&
        !selected &&
        (resolved || waitingFor === trigger) && (
          <div ref={menuRef} className={styles.menu} role="status">
            <span className={styles.empty}>
              {!resolved
                ? "正在查找…"
                : trigger.kind === "file"
                  ? (completeEmptyMessages?.file ?? "未找到文件或目录")
                  : slash
                    ? "未找到命令或技能"
                    : (completeEmptyMessages?.skill ?? "未找到技能")}
            </span>
          </div>
        )}
      {nested && submenu && (
        <div ref={menuRef} className={styles.menu}>
          <CommandMenu
            id={id}
            title={nested.detail?.replace(/^选择/, "") ?? nested.label}
            choices={nested.choices}
            close={() => setTrigger(undefined)}
            back={() => {
              setSubmenu(undefined);
              editor.update(() => $setSelection(submenu.range.clone()), { discrete: true });
              editor.getRootElement()?.focus();
            }}
            choose={(execute) => choose({ label: nested.label, token: nested.token, execute })}
          />
        </div>
      )}
      {selected && !nested && (
        <div ref={menuRef} className={styles.menu} id={id} role="listbox" aria-label="补全">
          {items.map((item, i) => (
            <Fragment key={item.token}>
              {slash && (i === 0 || i === actions.length) && (
                <span className={styles.group}>{i < actions.length ? "命令" : "技能"}</span>
              )}
              <button
                type="button"
                role="option"
                disabled={isCommand(item) && item.disabled}
                aria-selected={i === index}
                id={id + i}
                title={item.detail}
                tabIndex={-1}
                ref={(element) => {
                  if (i === index) element?.scrollIntoView?.({ block: "nearest" });
                }}
                onMouseDown={(e) => e.preventDefault()}
                onMouseMove={() => setIndex(i)}
                onClick={() => choose(item)}
              >
                {item.kind === "file" ? (
                  <>
                    <FileIcon path={item.path ?? item.label} />
                    <span className={styles.name}>{item.label}</span>
                    {(item.directory || (item.detail && item.detail !== item.label)) && (
                      <span className={styles.dir}>{item.directory ?? item.detail}</span>
                    )}
                  </>
                ) : item.kind === "directory" ? (
                  <>
                    <Icon name="folder" size="sm" />
                    <span className={styles.name}>
                      {item.label.length > 1 ? item.label.replace(/\/+$/, "") : item.label}
                    </span>
                    {(item.directory || (item.detail && item.detail !== item.label)) && (
                      <span className={styles.dir}>{item.directory ?? item.detail}</span>
                    )}
                  </>
                ) : item.kind === "skill" ? (
                  <>
                    <span className={styles.skillIcon}>
                      <Icon name={inline ? "zap" : "book-open"} size="sm" />
                    </span>
                    <span className={styles.skillLabel}>
                      {!inline && item.prefix && (
                        <span className={styles.prefix}>{item.prefix}</span>
                      )}
                      <span className={styles.name}>
                        {inline ? (item.displayName ?? skillDisplayName(item.label)) : item.label}
                      </span>
                    </span>
                    {!inline && item.detail && <span className={styles.desc}>{item.detail}</span>}
                    {item.scope && (
                      <span className={styles.scopeBadge}>
                        <Icon name={item.scope === "project" ? "folder" : "user"} size="xs" />
                        {item.scope === "project" ? "项目" : "用户"}
                      </span>
                    )}
                  </>
                ) : item.kind === "command" ? (
                  <>
                    <span className={styles.cmdIcon}>
                      <Icon name="terminal" size="sm" />
                    </span>
                    <span className={styles.name}>
                      {item.label.startsWith("/")
                        ? item.label
                        : `${item.prefix ?? "/"}${item.label}`}
                    </span>
                    {item.detail && <span className={styles.desc}>{item.detail}</span>}
                  </>
                ) : item.kind === "machine" ||
                  item.kind === "project" ||
                  item.kind === "session" ||
                  item.kind === "task" ? (
                  <>
                    {item.kind === "machine" ? (
                      <MachineIcon target={item} size="sm" />
                    ) : (
                      <Icon
                        name={
                          item.kind === "project"
                            ? "folder"
                            : item.kind === "session"
                              ? "messages"
                              : "columns-2"
                        }
                        size="sm"
                      />
                    )}
                    <span className={styles.name}>{item.label}</span>
                    {item.detail && <span className={styles.dir}>{item.detail}</span>}
                  </>
                ) : (
                  <>
                    <span className={styles.name}>{item.label}</span>
                    {item.detail && <small>{item.detail}</small>}
                  </>
                )}
              </button>
            </Fragment>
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
        nodes: [MentionNode, ListNode, ListItemNode],
        editable: !props.disabled,
        onError(error) {
          throw error;
        },
        editorState: () => {
          $load(props.value, props.skillNames, props.inlineSkills);
          if (props.autoFocus === false) $setSelection(null);
        },
      }}
    >
      <Editor {...props} />
    </LexicalComposer>
  );
}
