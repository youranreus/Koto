// Keep the original spelling for transport. Never route a decoded URL as a local path.
export function workspacePath(href: string): string | undefined {
  try {
    const decoded = decodeURIComponent(href);
    if (
      !decoded.trim() ||
      decoded.trim() !== decoded ||
      /^(?:[a-z][a-z\d+.-]*:|[/?#])/i.test(decoded) ||
      /[\p{Cc}\\]/u.test(decoded) ||
      decoded.split("/").includes("..")
    )
      return;
    return href;
  } catch {
    return;
  }
}

export function skillMentions(text: string, skillNames: readonly string[]) {
  const parts: { start: number; end: number }[] = [];
  if (!skillNames.length) return parts;
  const names = new Set(skillNames);
  for (const match of text.matchAll(/(?<![\w$./\\-])\$([\p{L}\d_-]+(?:[.:][\p{L}\d_-]+)*)/gu)) {
    if (names.has(match[1] ?? ""))
      parts.push({ start: match.index, end: match.index + match[0].length });
  }
  return parts;
}

// Keep the skill identifier intact for invocation, humanize only its label.
export function skillDisplayName(name: string) {
  return name.replace(/[-_]+/gu, " ").replace(/(^|\s)\p{Ll}/gu, (part) => part.toUpperCase());
}

export type KotoReferenceKind = "machine" | "project" | "session" | "task";

export function kotoReferenceKind(href: string): KotoReferenceKind | undefined {
  if (!href.startsWith("koto://")) return undefined;
  if (/^koto:\/\/kanban\/[^)\r\n]+$/.test(href)) return "task";
  if (
    /^koto:\/\/machine\/[^/\r\n]+\/project\/[^/\r\n]+\/session\/[^)\r\n]+$/.test(href) ||
    /^koto:\/\/session\/[^)\r\n]+$/.test(href)
  ) {
    return "session";
  }
  if (
    /^koto:\/\/machine\/[^/\r\n]+\/project\/[^)\r\n]+$/.test(href) ||
    /^koto:\/\/project\/[^)\r\n]+$/.test(href)
  ) {
    return "project";
  }
  if (/^koto:\/\/machine\/[^)\r\n]+$/.test(href)) return "machine";
  return undefined;
}

export function formatKotoMentionToken(label: string, uri: string): string {
  const escaped = label.replaceAll("\\", "\\\\").replaceAll("]", "\\]");
  return `[${escaped}](${uri})`;
}

export function extractKotoReferenceUris(text: string): string[] {
  const uris = new Set<string>();
  for (const match of text.matchAll(/\[(?:\\.|[^\]\\\r\n])+\]\(([^)\r\n]+)\)/gu)) {
    const href = match[1] ?? "";
    if (kotoReferenceKind(href)) uris.add(href);
  }
  return [...uris];
}
