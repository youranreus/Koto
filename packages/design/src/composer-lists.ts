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
  type ElementNode,
  HISTORY_PUSH_TAG,
  type LexicalEditor,
  type LexicalNode,
  TextNode,
} from "lexical";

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

export function registerComposerLists(editor: LexicalEditor) {
  const cleanup = registerList(editor);
  const remove = editor.registerNodeTransform(TextNode, (first) => {
    const line = first.getParent();
    if (!line || !first.is(line.getFirstChild()) || editor.isComposing()) return;
    const marker = /^(1\.|[-*]) /.exec(first.getTextContent());
    if (!marker) return;
    const kind = marker[1] === "1." ? "number" : "bullet";
    if ($isListItemNode(line)) {
      const owner = line.getParent();
      if (
        $isListNode(owner) &&
        owner.getChildrenSize() === 1 &&
        owner.getListType() !== kind &&
        first.getTextContent() === marker[0]
      ) {
        owner.setListType(kind);
        first.remove();
        line.selectStart();
        $addUpdateTag(HISTORY_PUSH_TAG);
      }
      return;
    }
    if (
      !$isParagraphNode(line) ||
      inFence(line.getPreviousSiblings().map((node) => node.getTextContent()))
    )
      return;
    const item = $createListItemNode();
    const list = $createListNode(kind);
    first.spliceText(0, marker[0].length, "", true);
    item.append(...line.getChildren());
    line.replace(list.append(item));
    item.selectEnd();
    $addUpdateTag(HISTORY_PUSH_TAG);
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
    if ($isListItemNode(item) && item.isEmpty()) item.collapseAtStart(selection);
    else selection.insertParagraph();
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
    if (stack.length && !raw.trim() && /^[ \t]+(?:\d{1,9}\.|[-*]) /.test(lines[index + 1] ?? ""))
      continue;
    fence = fenceAfter(fence, raw);
    const match = !fence && /^([ \t]*)(\d{1,9}\.|[-*]) (.*)$/.exec(raw);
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
