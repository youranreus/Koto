export interface StreamingCodeSplit {
  lines: number;
  prefix: string;
  tail: string;
}

/**
 * Splits a streaming code block at the last complete newline, matching Appendix B §3
 * and Appendix C measurements.txt exactly.
 */
export function splitStreamingCode(text: string, streaming: boolean): StreamingCodeSplit {
  if (text.length === 0) {
    return { lines: 1, prefix: "", tail: "" };
  }

  // Count logical lines (abc and abc\n both count as 1 line; internal empty lines preserved)
  const normalized = text.endsWith("\n") ? text.slice(0, -1) : text;
  const lines = normalized.length === 0 ? 1 : normalized.split("\n").length;

  if (!streaming) {
    return { lines, prefix: text, tail: "" };
  }

  const lastNewline = text.lastIndexOf("\n");
  if (lastNewline === -1) {
    return { lines, prefix: "", tail: text };
  }
  return {
    lines,
    prefix: text.slice(0, lastNewline + 1),
    tail: text.slice(lastNewline + 1),
  };
}

export function getLineNumberDigits(startLine: number, lineCount: number): number {
  const endLine = Math.max(1, startLine + Math.max(1, lineCount) - 1);
  return Math.max(2, String(endLine).length);
}

export interface TableData {
  headers: readonly string[];
  rows: readonly (readonly string[])[];
}

export function serializeTableToTsv(table: TableData): string {
  const clean = (cell: string) => cell.replaceAll(/\t|\r?\n/g, " ");
  const lines = [
    table.headers.map(clean).join("\t"),
    ...table.rows.map((row) => row.map(clean).join("\t")),
  ];
  return lines.join("\n");
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

export function serializeTableToHtml(table: TableData): string {
  const thead = `<thead><tr>${table.headers.map((h) => `<th>${escapeHtml(h)}</th>`).join("")}</tr></thead>`;
  const tbody = `<tbody>${table.rows
    .map((row) => `<tr>${row.map((cell) => `<td>${escapeHtml(cell)}</td>`).join("")}</tr>`)
    .join("")}</tbody>`;
  return `<table>${thead}${tbody}</table>`;
}

export function serializeTableToMarkdown(table: TableData): string {
  const escapeMd = (cell: string) => cell.replaceAll("|", "\\|").replaceAll(/\r?\n/g, " ");
  const head = `| ${table.headers.map(escapeMd).join(" | ")} |`;
  const sep = `| ${table.headers.map(() => "---").join(" | ")} |`;
  const body = table.rows.map((row) => `| ${row.map(escapeMd).join(" | ")} |`);
  return [head, sep, ...body].join("\n");
}

export interface LongMessageMetrics {
  probeHeightPx: number;
  clampedHeightPx: number;
  fadeHeightPx: number;
}

export function getLongMessageMetrics(lineHeightPx: number): LongMessageMetrics {
  return {
    probeHeightPx: Math.round(12.5 * lineHeightPx + 28),
    clampedHeightPx: Math.round(12.5 * lineHeightPx),
    fadeHeightPx: Math.round(1.5 * lineHeightPx + 1),
  };
}

export function computeAssistantBubbleWidth(containerWidthPx: number): {
  bubbleWidth: number;
  visibleContentWidth: number;
} {
  // Grok Bot formula: min(80%, 560px, 100% - 82px), horizontal padding 12px * 2 = 24px
  const bubbleWidth = Math.floor(
    Math.min(containerWidthPx * 0.8, 560, Math.max(0, containerWidthPx - 82)),
  );
  return {
    bubbleWidth,
    visibleContentWidth: Math.max(0, bubbleWidth - 24),
  };
}

export function computeOrderedListExtraCh(start: number, count: number): number {
  const end = Math.max(start, start + Math.max(1, count) - 1);
  const digits = String(end).length;
  return Math.max(0, digits - 2);
}
