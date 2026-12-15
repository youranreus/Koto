// Text positions in the syntax tree are source offsets, whereas Range uses
// UTF-16 offsets after CommonMark escapes and character references are decoded.
function sourceOffset(raw: string, content: string, count: number) {
  const exact = raw.indexOf(content);
  if (exact >= 0) return exact + count;
  let delta = 0;
  for (const match of raw.matchAll(
    /\\[!-/:-@[-`{-~]|&(?:#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[A-Za-z][A-Za-z0-9]{1,31});/g,
  )) {
    const offset = match.index - delta;
    if (offset >= count) break;
    const token = match[0];
    let decoded = token.slice(1);
    if (token.startsWith("&")) {
      // Only the bounded reference matched above is decoded, never Markdown or HTML.
      const decoder = document.createElement("textarea");
      decoder.innerHTML = token;
      decoded = decoder.value;
    }
    if (!content.startsWith(decoded, offset)) continue;
    delta += token.length - decoded.length;
  }
  return Math.min(count + delta, raw.length);
}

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
  let result: number | undefined;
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
      // A fully selected inner link/format already contributed its delimiters.
      result ??= from + sourceOffset(source.slice(from, to), content, count);
      break;
    }
  }
  return result ?? before;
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
