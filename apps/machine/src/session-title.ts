import type { HarnessId } from "@koto/protocol";

export const AUTO_SESSION_TITLE_MAX_CHARS = 40;

export function formatDefaultSessionTitle(projectName: string, harnessId: HarnessId): string {
  return `${projectName} (${harnessId})`;
}

function stripMarkdownFromLine(rawLine: string): string {
  let text = rawLine.trim();

  // Skip pure code fence lines or horizontal rules
  if (/^(`{3,}|~{3,})/.test(text) || /^([-*_])\1{2,}$/.test(text)) {
    return "";
  }

  // Strip leading blockquote markers (`> `) and ATX heading prefixes (`# `)
  text = text.replace(/^(?:>\s*)+/, "");
  text = text.replace(/^#{1,6}\s+/, "");
  // Strip trailing ATX heading hashes
  text = text.replace(/\s+#{1,6}$/, "");
  // Strip leading task list / bullet / ordered list markers
  text = text.replace(/^(?:[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)/, "");

  // Replace images `![alt](url)` and links `[label](url)` with their readable text
  text = text.replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]+)\]\([^)]*\)/g, "$1");

  // Unwrap inline code spans `` `code` `` -> `code`
  text = text.replace(/`+([^`]+)`+/g, "$1");

  // Unwrap emphasis & strikethrough markers (`**bold**`, `__bold__`, `*em*`, `_em_`, `~~del~~`)
  text = text.replace(/(\*\*|__|~~)(.*?)\1/g, "$2");
  text = text.replace(/(?<!\w)(\*|_)(?!\s)([^*_]+?)(?<!\s)\1(?!\w)/g, "$2");

  // Collapse whitespace into single spaces
  text = text.replace(/\s+/g, " ").trim();
  return text;
}

/**
 * Deterministically extracts a readable session title from the first meaningful
 * sentence/line of a user prompt, stripping whitespace and Markdown syntax and
 * capping the result to `maxChars` (default 40 Unicode code points).
 */
export function extractAutoSessionTitle(
  prompt: string,
  maxChars: number = AUTO_SESSION_TITLE_MAX_CHARS,
): string | undefined {
  if (maxChars <= 0) {
    return undefined;
  }
  const lines = prompt.split(/\r?\n/);
  let cleaned = "";
  for (const rawLine of lines) {
    const candidate = stripMarkdownFromLine(rawLine);
    if (candidate.length > 0) {
      cleaned = candidate;
      break;
    }
  }

  if (cleaned.length === 0) {
    return undefined;
  }

  const chars = Array.from(cleaned);
  if (chars.length <= maxChars) {
    return cleaned;
  }
  if (maxChars === 1) {
    return chars[0];
  }
  return `${chars
    .slice(0, maxChars - 1)
    .join("")
    .trimEnd()}…`;
}
