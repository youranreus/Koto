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
