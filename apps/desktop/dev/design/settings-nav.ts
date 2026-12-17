/**
 * Clamped vertical focus navigation for the Settings sidebar.
 * Mirrors Grok Build 3.35.4 `settings-sidebar` (`ue` in Appendix C `settings.md`):
 * - ArrowDown / ArrowUp move focus clamped to [0, count - 1]
 * - Home / End jump to 0 / count - 1
 * - Enter and all other keys return null (handled by native button activation)
 */
export function nextSettingsNavIndex(
  currentIndex: number,
  count: number,
  key: string,
): number | null {
  if (count <= 0) return null;
  if (key === "ArrowDown") return Math.min(count - 1, currentIndex + 1);
  if (key === "ArrowUp") return Math.max(0, currentIndex - 1);
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

export interface PreviewLinkParams {
  theme: "light" | "dark";
  uiSize?: number | undefined;
  msgSize?: number | undefined;
  codeSize?: number | undefined;
}

/**
 * Builds a sibling preview URL between `Koto Design` and `Koto Design System`,
 * working identically on local dev HTTP server and standalone `file://` bundles.
 */
export function buildCrossPreviewHref(
  target: "design" | "design-system",
  protocol: string,
  params: PreviewLinkParams,
): string {
  const base =
    protocol === "file:"
      ? target === "design"
        ? "./koto-design.html"
        : "./koto-design-system.html"
      : target === "design"
        ? "/design"
        : "/design-system";
  const query = new URLSearchParams();
  query.set("theme", params.theme);
  if (typeof params.uiSize === "number") query.set("uiSize", String(params.uiSize));
  if (typeof params.msgSize === "number") query.set("msgSize", String(params.msgSize));
  if (typeof params.codeSize === "number") query.set("codeSize", String(params.codeSize));
  return `${base}?${query.toString()}`;
}
