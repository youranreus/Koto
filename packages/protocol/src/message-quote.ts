// Keep the snapshot in the transcript. Only the model receives expanded Markdown.
export type QuotePoint = { row: string; offset: number };
export type QuoteAnchor = { start: QuotePoint; end: QuotePoint } | { message: string };
export type MessageQuote = { source: string; text: string; anchor?: QuoteAnchor };

export function quoteToken(source: string, text: string, anchor?: QuoteAnchor, preview = text) {
  const label = Array.from(preview.trim().replace(/\s+/gu, " "))
    .slice(0, 36)
    .join("")
    .replace(/[\\[\]]/gu, "\\$&");
  const value = encodeURIComponent(JSON.stringify([source, text, anchor]))
    .replaceAll("(", "%28")
    .replaceAll(")", "%29");
  return `[${label}](#selection-${value})`;
}

function point(value: unknown): value is QuotePoint {
  return (
    !!value &&
    typeof value === "object" &&
    "row" in value &&
    typeof value.row === "string" &&
    "offset" in value &&
    typeof value.offset === "number" &&
    Number.isSafeInteger(value.offset) &&
    value.offset >= 0
  );
}

export function readQuote(href: string): MessageQuote | undefined {
  if (!href.startsWith("#selection-")) return;
  try {
    const data: unknown = JSON.parse(decodeURIComponent(href.slice("#selection-".length)));
    if (!Array.isArray(data)) return;
    const [source, text, anchor] = data;
    if (typeof source !== "string" || typeof text !== "string" || !text.trim()) return;
    if (anchor && typeof anchor.message === "string")
      return { source, text, anchor: { message: anchor.message } };
    if (point(anchor?.start) && point(anchor?.end))
      return { source, text, anchor: { start: anchor.start, end: anchor.end } };
    return { source, text };
  } catch {
    return;
  }
}

export function expandSelections(prompt: string) {
  return prompt.replace(
    /\[(?:\\.|[^\]\\\r\n])+\]\((#selection-[^)\r\n]+)\)/gu,
    (token, href: string) => {
      const quote = readQuote(href);
      return quote ? "\n" + quote.text.replace(/^/gm, "> ") + "\n" : token;
    },
  );
}
