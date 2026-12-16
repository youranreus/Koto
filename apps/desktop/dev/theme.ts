import type { ThemeMode } from "@koto/design";

export function isThemeMode(value: unknown): value is ThemeMode {
  return value === "light" || value === "dark" || value === "system";
}

export function readThemeParam(fallback: ThemeMode): ThemeMode {
  const value = new URLSearchParams(window.location.search).get("theme");
  return isThemeMode(value) ? value : fallback;
}
