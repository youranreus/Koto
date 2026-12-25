export const DESKTOP_THEME_KEY = "koto.desktop.theme";
export const DESKTOP_PREFS_KEY = "koto.desktop.prefs.v1";

export function initialTheme(live = true) {
  const override = new URLSearchParams(location.search).get("theme");
  if (override === "dark") return "深色";
  if (override === "light") return "浅色";
  if (override === "system" || !live) return "跟随系统";
  try {
    const stored = JSON.parse(localStorage.getItem(DESKTOP_PREFS_KEY) ?? "{}")?.theme;
    for (const value of [stored, localStorage.getItem(DESKTOP_THEME_KEY)]) {
      if (value === "浅色") return "浅色";
      if (value === "深色") return "深色";
      if (value === "跟随系统") return "跟随系统";
    }
  } catch {
    // Storage may be unavailable on first launch.
  }
  return "跟随系统";
}
