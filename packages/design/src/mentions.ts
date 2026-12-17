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
