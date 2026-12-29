import { type KotoReferenceKind, kotoReferenceKind, workspacePath } from "@koto/design";
import { type MessageQuote, readQuote } from "@koto/protocol/message-quote";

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

export type InlineMentionSegment =
  | { kind: "text"; text: string }
  | { kind: "file"; path: string; line?: number | undefined; label: string }
  | { kind: "attachment"; id: string; label: string }
  | { kind: "skill"; name: string; label: string }
  | { kind: "selection"; quote: MessageQuote; label: string }
  | { kind: "quote"; seq: number; label: string }
  | { kind: "koto"; refKind: KotoReferenceKind; uri: string; label: string };

// A sent attachment is bound by message metadata, never a workspace URL.
function sentAttachmentId(href: string): string | undefined {
  const prefix = "koto-attachment://file/";
  if (!href.startsWith(prefix)) return;
  try {
    const id = decodeURIComponent(href.slice(prefix.length));
    return /^[a-zA-Z0-9_-]{1,128}$/.test(id) ? id : undefined;
  } catch {
    return;
  }
}

/**
 * Parses inline file & skill mentions inside user messages:
 * - `[file:src/chart.ts:18-24]` or `@src/chart.ts:18-24`
 * - `[skill:Ask Matt]` or `$潮汐核对`
 */
export function parseInlineMentions(
  text: string,
  leadingReferences?: readonly string[] | undefined,
  knownSkills?: ReadonlyMap<string, string>,
): InlineMentionSegment[] {
  const segments: InlineMentionSegment[] = [];
  const seenAttachments = new Set<string>();

  if (leadingReferences && leadingReferences.length > 0) {
    for (const refStr of leadingReferences) {
      if (refStr.startsWith("skill:")) {
        const name = refStr.slice(6).trim();
        if (name) {
          segments.push({ kind: "skill", name, label: name });
          segments.push({ kind: "text", text: " " });
        }
        continue;
      }
      const m = /^([\w./-]+?)(?::(\d+)(?:-\d+)?)?$/.exec(refStr);
      const path = m?.[1] ?? refStr;
      const line = m?.[2] ? Number(m[2]) : undefined;
      segments.push({ kind: "file", path, line, label: refStr });
      segments.push({ kind: "text", text: " " });
    }
  }

  const pattern =
    /(\[(?:\\.|[^\]\\\r\n])+\]\(([^)\r\n]+)\)|\[skill:[^\]]+\]|\[file:[^\]]+\]|@[\w./-]+\.[a-z0-9]+(?::\d+(?:-\d+)?)?|\$[A-Za-z\u4e00-\u9fa5][\w\u4e00-\u9fa5-]*)/gi;
  let lastIndex = 0;
  for (const match of text.matchAll(pattern)) {
    const idx = match.index ?? 0;
    if (idx > lastIndex) {
      segments.push({ kind: "text", text: text.slice(lastIndex, idx) });
    }
    const raw = match[0] ?? "";
    if (match[2]) {
      const selection = readQuote(match[2]);
      const quoteMatch = /^#msg-(\d+)$/.exec(match[2]);
      const destination = match[2].replace(/ "path:[^"]+"$/, "");
      const attachmentId =
        sentAttachmentId(destination) ?? /^#att-([^)\r\n]+)$/.exec(destination)?.[1];
      const pasteMatch = /^#paste-(\d+)$/.exec(match[2]);
      const kotoKind = kotoReferenceKind(match[2]);
      const unescapedLabel = raw.slice(1, raw.lastIndexOf("](")).replaceAll(/\\([\\[\]])/gu, "$1");
      if (kotoKind) {
        segments.push({
          kind: "koto",
          refKind: kotoKind,
          uri: match[2],
          label: unescapedLabel,
        });
      } else if (selection) {
        segments.push({ kind: "selection", quote: selection, label: unescapedLabel });
      } else if (quoteMatch) {
        segments.push({
          kind: "quote",
          seq: Number(quoteMatch[1]),
          label: unescapedLabel,
        });
      } else if (attachmentId || pasteMatch) {
        const id = attachmentId ?? `paste-${pasteMatch?.[1] ?? ""}`;
        if (!seenAttachments.has(id)) {
          seenAttachments.add(id);
          segments.push({ kind: "attachment", id, label: unescapedLabel });
        }
      } else if (match[2].startsWith("koto-attachment:")) {
        segments.push({ kind: "text", text: unescapedLabel });
      } else if (/^(?:\/|[A-Za-z]:[/\\])[^)\r\n]+$/.test(match[2])) {
        segments.push({
          kind: "file",
          path: match[2],
          label: unescapedLabel,
        });
      } else {
        const href = workspacePath(match[2]);
        if (href)
          segments.push({
            kind: "file",
            path: decodeURIComponent(href),
            label: unescapedLabel,
          });
        else segments.push({ kind: "text", text: raw });
      }
    } else if (raw.startsWith("[skill:") && raw.endsWith("]")) {
      const name = raw.slice(7, -1).trim();
      segments.push({ kind: "skill", name, label: name });
    } else if (raw.startsWith("[file:") && raw.endsWith("]")) {
      const inner = raw.slice(6, -1).trim();
      const fm = /^([\w./-]+?)(?::(\d+)(?:-\d+)?)?$/.exec(inner);
      segments.push({
        kind: "file",
        path: fm?.[1] ?? inner,
        line: fm?.[2] ? Number(fm[2]) : undefined,
        label: inner,
      });
    } else if (raw.startsWith("@")) {
      const inner = raw.slice(1);
      const fm = /^([\w./-]+?)(?::(\d+)(?:-\d+)?)?$/.exec(inner);
      segments.push({
        kind: "file",
        path: fm?.[1] ?? inner,
        line: fm?.[2] ? Number(fm[2]) : undefined,
        label: inner,
      });
    } else if (raw.startsWith("$")) {
      const name = raw.slice(1);
      if (knownSkills && !knownSkills.has(name)) segments.push({ kind: "text", text: raw });
      else segments.push({ kind: "skill", name, label: name });
    }
    lastIndex = idx + raw.length;
  }
  if (lastIndex < text.length) {
    segments.push({ kind: "text", text: text.slice(lastIndex) });
  }
  return segments;
}

export type SyntaxTokenKind =
  | "plain"
  | "comment"
  | "keyword"
  | "string"
  | "number"
  | "type"
  | "function"
  | "tag"
  | "attr"
  | "property";

export interface SyntaxToken {
  kind: SyntaxTokenKind;
  text: string;
}

const TS_KEYWORDS = new Set([
  "export",
  "import",
  "from",
  "const",
  "let",
  "var",
  "function",
  "return",
  "interface",
  "type",
  "readonly",
  "if",
  "else",
  "for",
  "while",
  "new",
  "true",
  "false",
  "null",
  "undefined",
  "async",
  "await",
  "class",
  "extends",
]);

/**
 * Lightweight, zero-dependency syntax tokenizer for preview code & inline diff lines.
 * Styled exclusively via `--koto-*` semantic CSS tokens.
 */
export function tokenizeCodeLine(line: string, lang: string): SyntaxToken[] {
  if (!line) return [{ kind: "plain", text: "" }];
  const norm = lang.toLowerCase();

  if (norm === "html" || norm === "xml") {
    return tokenizeHtmlLine(line);
  }
  if (norm === "css") {
    return tokenizeCssLine(line);
  }
  if (norm === "ts" || norm === "tsx" || norm === "js" || norm === "jsx" || norm === "typescript") {
    return tokenizeTsLine(line);
  }
  return [{ kind: "plain", text: line }];
}

function tokenizeHtmlLine(line: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  // Detect CSS declaration lines inside <style> blocks
  if (/^\s*[\w-]+\s*:[^<]+;?$/.test(line) && !line.includes("<")) {
    return tokenizeCssLine(line);
  }
  if (/^\s*\.[a-zA-Z_-][\w-]*\s*\{/.test(line) && !line.includes("<")) {
    return tokenizeCssLine(line);
  }
  const re = /(<!--.*?-->|<!doctype\s+html>|<\/?[\w-]+|\s[\w-]+(?==)|"[^"]*"|'[^']*'|\/?>)/gi;
  let last = 0;
  for (const m of line.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > last) tokens.push({ kind: "plain", text: line.slice(last, idx) });
    const raw = m[0] ?? "";
    if (raw.startsWith("<!--")) {
      tokens.push({ kind: "comment", text: raw });
    } else if (
      raw.toLowerCase().startsWith("<!doctype") ||
      raw.startsWith("<") ||
      raw === ">" ||
      raw === "/>"
    ) {
      tokens.push({ kind: "tag", text: raw });
    } else if (raw.startsWith('"') || raw.startsWith("'")) {
      tokens.push({ kind: "string", text: raw });
    } else if (/^\s[\w-]+$/.test(raw)) {
      const lead = raw.slice(0, raw.length - raw.trimStart().length);
      if (lead) tokens.push({ kind: "plain", text: lead });
      tokens.push({ kind: "attr", text: raw.trimStart() });
    } else {
      tokens.push({ kind: "plain", text: raw });
    }
    last = idx + raw.length;
  }
  if (last < line.length) tokens.push({ kind: "plain", text: line.slice(last) });
  return tokens;
}

function tokenizeCssLine(line: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  const re =
    /(\/\*.*?\*\/|\.[a-zA-Z_-][\w-]*|[\w-]+(?=\s*:)|"[^"]*"|'[^']*'|\b\d+(?:\.\d+)?(?:px|rem|em|%|vh|vw)?\b)/g;
  let last = 0;
  for (const m of line.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > last) tokens.push({ kind: "plain", text: line.slice(last, idx) });
    const raw = m[0] ?? "";
    if (raw.startsWith("/*")) tokens.push({ kind: "comment", text: raw });
    else if (raw.startsWith(".")) tokens.push({ kind: "function", text: raw });
    else if (raw.startsWith('"') || raw.startsWith("'")) tokens.push({ kind: "string", text: raw });
    else if (/^\d/.test(raw)) tokens.push({ kind: "number", text: raw });
    else tokens.push({ kind: "property", text: raw });
    last = idx + raw.length;
  }
  if (last < line.length) tokens.push({ kind: "plain", text: line.slice(last) });
  return tokens;
}

function tokenizeTsLine(line: string): SyntaxToken[] {
  const tokens: SyntaxToken[] = [];
  const re =
    /(\/\/.*$|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\b\d+(?:_\d+)*(?:\.\d+)?\b|\b[A-Za-z_]\w*(?=\s*\()|\b[A-Z][A-Za-z0-9_]*\b|\b[a-z_]\w*\b)/g;
  let last = 0;
  for (const m of line.matchAll(re)) {
    const idx = m.index ?? 0;
    if (idx > last) tokens.push({ kind: "plain", text: line.slice(last, idx) });
    const raw = m[0] ?? "";
    if (raw.startsWith("//")) {
      tokens.push({ kind: "comment", text: raw });
    } else if (raw.startsWith('"') || raw.startsWith("'") || raw.startsWith("`")) {
      tokens.push({ kind: "string", text: raw });
    } else if (/^\d/.test(raw)) {
      tokens.push({ kind: "number", text: raw });
    } else if (TS_KEYWORDS.has(raw)) {
      tokens.push({ kind: "keyword", text: raw });
    } else if (/^[A-Z]/.test(raw)) {
      tokens.push({ kind: "type", text: raw });
    } else if (line[idx + raw.length] === "(") {
      tokens.push({ kind: "function", text: raw });
    } else {
      tokens.push({ kind: "plain", text: raw });
    }
    last = idx + raw.length;
  }
  if (last < line.length) tokens.push({ kind: "plain", text: line.slice(last) });
  return tokens;
}
