import type { Completion } from "./composer.tsx";

export function filterSkills(items: readonly Completion[], query: string) {
  const needle = query.toLowerCase().replace(/^skill:/, "");
  const matches = items.flatMap((item) => {
    const names = [item.label.toLowerCase(), item.displayName?.toLowerCase() ?? ""];
    if (
      !names.some((name) => name.includes(needle)) &&
      !item.detail?.toLowerCase().includes(needle)
    )
      return [];
    const score = !needle
      ? 0
      : names.includes(needle)
        ? 2
        : Number(names.some((name) => name.startsWith(needle)));
    return [{ item, score }];
  });
  return matches
    .sort(
      (a, b) =>
        b.score - a.score ||
        Number(b.item.scope === "project") - Number(a.item.scope === "project") ||
        a.item.label.localeCompare(b.item.label),
    )
    .map(({ item }) => item);
}
