// Choose the outermost fully selected syntax (e.g. a complete link), or map
// within its text node when the selection cuts through a word or code block.
function edge(source: string, body: Element, range: Range, start: boolean) {
  const node = start ? range.startContainer : range.endContainer;
  const offset = start ? range.startOffset : range.endOffset;
  if (!body.contains(node)) return start ? 0 : source.length;
  const prefix = document.createRange();
  prefix.selectNodeContents(body);
  prefix.setEnd(node, offset);
  const before = prefix.toString().length;
  if (!before) return 0;
  if (before === body.textContent.length) return source.length;
  let result = before;
  const el = node instanceof Element ? node : node.parentElement;
  for (
    let mark = el?.closest<HTMLElement>("[data-md-start]");
    mark;
    mark = mark.parentElement?.closest<HTMLElement>("[data-md-start]")
  ) {
    const from = Number(mark.dataset.mdStart);
    const to = Number(mark.dataset.mdEnd);
    prefix.selectNodeContents(mark);
    prefix.setEnd(node, offset);
    const count = prefix.toString().length;
    const content = mark.textContent;
    if (count === 0) result = from;
    else if (count === content.length) result = to;
    else {
      const pos = source.slice(from, to).indexOf(content);
      if (pos >= 0) result = from + pos + count;
      break;
    }
  }
  return result;
}

export function selectedSource(source: string, body: Element, range: Range) {
  if (!range.intersectsNode(body)) return "";
  if (
    range.startContainer === range.endContainer &&
    range.startContainer.nodeType === Node.TEXT_NODE &&
    (range.startOffset > 0 || range.endOffset < (range.startContainer.textContent?.length ?? 0))
  ) {
    return range.toString();
  }
  return source.slice(edge(source, body, range, true), edge(source, body, range, false));
}
