import {
  $createListItemNode,
  $createListNode,
  $isListItemNode,
  $isListNode,
  type ListNode,
  registerList,
} from "@lexical/list";
import {
  $addUpdateTag,
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isParagraphNode,
  $isRangeSelection,
  $isTextNode,
  type ElementNode,
  HISTORY_PUSH_TAG,
  type LexicalEditor,
  type LexicalNode,
  TextNode,
} from "lexical";

const LIVE_LIST_MARKER_RE = /^(\u200b*)([ \t]*)(\d{1,9}\.|[-*+]) /;
const BLOCK_LIST_MARKER_RE = /^([ \t]*)(\d{1,9}\.|[-*+]) (.*)$/;

export function $markdown() {
  const lines: string[] = [];
  function visit(node: LexicalNode, indent: string) {
    if (!$isListNode(node)) {
      lines.push(node.getTextContent());
      return;
    }
    for (const item of node.getChildren()) {
      if (!$isListItemNode(item)) continue;
      const nested = item.getFirstChild();
      if ($isListNode(nested)) visit(nested, indent + "    ");
      else
        lines.push(
          indent +
            (node.getTag() === "ol" ? item.getValue() + "." : "-") +
            " " +
            item.getTextContent(),
        );
    }
  }
  for (const node of $getRoot().getChildren()) visit(node, "");
  return lines.join("\n");
}

function $tryConvertListItem(first: TextNode): boolean {
  const line = first.getParent();
  if (!line || !first.is(line.getFirstChild())) return false;
  const text = first.getTextContent();
  const marker = LIVE_LIST_MARKER_RE.exec(text);
  if (!marker) return false;
  const prefixLength = marker[0].length;
  const token = marker[3] ?? "-";
  const kind = token.endsWith(".") ? "number" : "bullet";
  const start = kind === "number" ? Number.parseInt(token, 10) : 1;

  if ($isListItemNode(line)) {
    const owner = line.getParent();
    if (
      $isListNode(owner) &&
      owner.getChildrenSize() === 1 &&
      owner.getListType() !== kind &&
      text.length === prefixLength
    ) {
      owner.setListType(kind);
      if (kind === "number") owner.setStart(start);
      first.remove();
      line.selectStart();
      $addUpdateTag(HISTORY_PUSH_TAG);
      return true;
    }
    return false;
  }

  if (
    !$isParagraphNode(line) ||
    inFence(line.getPreviousSiblings().map((node) => node.getTextContent()))
  ) {
    return false;
  }

  const selection = $getSelection();
  const prevOffset =
    $isRangeSelection(selection) && selection.isCollapsed() && selection.anchor.getNode().is(first)
      ? Math.max(0, selection.anchor.offset - prefixLength)
      : null;

  const item = $createListItemNode();
  const list = $createListNode(kind, start);
  first.spliceText(0, prefixLength, "", true);
  item.append(...line.getChildren());
  line.replace(list.append(item));

  if (prevOffset !== null && first.isAttached()) {
    const clamped = Math.min(prevOffset, first.getTextContentSize());
    first.select(clamped, clamped);
  } else if (item.isEmpty()) {
    item.selectStart();
  } else {
    item.selectEnd();
  }

  $addUpdateTag(HISTORY_PUSH_TAG);
  return true;
}

export function $promoteListsInSelection(): boolean {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return false;
  const anchor = selection.anchor.getNode();
  const line = $isParagraphNode(anchor) || $isListItemNode(anchor) ? anchor : anchor.getParent();
  if (!line) return false;
  const first = line.getFirstChild();
  if (!$isTextNode(first)) return false;
  return $tryConvertListItem(first);
}

export function registerComposerLists(editor: LexicalEditor) {
  const cleanup = registerList(editor);
  const remove = editor.registerNodeTransform(TextNode, (first) => {
    if (editor.isComposing()) return;
    $tryConvertListItem(first);
  });
  return () => {
    remove();
    cleanup();
  };
}

export function $listKey(key: string, shift: boolean) {
  const selection = $getSelection();
  if (!$isRangeSelection(selection)) return false;
  const anchor = selection.anchor.getNode();
  const item = $isListItemNode(anchor) ? anchor : anchor.getParent();
  if (key === "Enter") {
    if ($isListItemNode(item) && item.isEmpty()) {
      item.collapseAtStart(selection);
      return true;
    }
    if ($isParagraphNode(item)) {
      const first = item.getFirstChild();
      if ($isTextNode(first)) $tryConvertListItem(first);
    }
    const fresh = $getSelection();
    if (!$isRangeSelection(fresh)) return true;
    const nextAnchor = fresh.anchor.getNode();
    const nextItem = $isListItemNode(nextAnchor) ? nextAnchor : nextAnchor.getParent();
    if ($isListItemNode(nextItem) && nextItem.isEmpty()) nextItem.collapseAtStart(fresh);
    else fresh.insertParagraph();
    return true;
  }
  if (!$isListItemNode(item)) return false;
  if (key === "Tab") {
    if (shift || item.getPreviousSibling())
      item.setIndent(Math.max(0, item.getIndent() + (shift ? -1 : 1)));
    $addUpdateTag(HISTORY_PUSH_TAG);
    return true;
  }
  if (
    key === "Backspace" &&
    selection.isCollapsed() &&
    selection.anchor.offset === 0 &&
    (anchor.is(item) || anchor.is(item.getFirstChild()))
  ) {
    $addUpdateTag(HISTORY_PUSH_TAG);
    return item.collapseAtStart(selection);
  }
  return false;
}

function fenceAfter(fence: string, line: string) {
  const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
  if (!marker) return fence;
  if (!fence) return marker;
  return marker.startsWith(fence) && marker === line.trim() ? "" : fence;
}
function inFence(lines: string[]) {
  return !!lines.reduce(fenceAfter, "");
}

export function $blocks(text: string, insertionLine?: LexicalNode | null) {
  const blocks: ElementNode[] = [];
  const stack: { indent: number; list: ListNode }[] = [];
  let fence =
    insertionLine
      ?.getPreviousSiblings()
      .map((line) => line.getTextContent())
      .reduce(fenceAfter, "") ?? "";
  const lines = text.split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    if (stack.length && !raw.trim() && /^[ \t]+(?:\d{1,9}\.|[-*+]) /.test(lines[index + 1] ?? ""))
      continue;
    fence = fenceAfter(fence, raw);
    const match = !fence && BLOCK_LIST_MARKER_RE.exec(raw);
    if (!match) {
      stack.length = 0;
      const line = $createParagraphNode();
      if (raw) line.append($createTextNode(raw));
      blocks.push(line);
      continue;
    }
    const indent = match[1]?.replaceAll("\t", "    ").length ?? 0;
    const kind = match[2]?.endsWith(".") ? "number" : "bullet";
    while ((stack.at(-1)?.indent ?? 0) > indent) stack.pop();
    let parent = stack.at(-1);
    if (parent?.indent === indent && parent.list.getListType() !== kind) {
      stack.pop();
      parent = stack.at(-1);
    }
    if (!parent || parent.indent !== indent) {
      const list = $createListNode(
        kind,
        kind === "number" ? Number.parseInt(match[2] ?? "1", 10) : 1,
      );
      if (parent) parent.list.append($createListItemNode().append(list));
      else blocks.push(list);
      parent = { indent, list };
      stack.push(parent);
    }
    const item = $createListItemNode();
    if (match[3]) item.append($createTextNode(match[3]));
    parent.list.append(item);
  }
  return blocks;
}
