import { initialTheme } from "./theme-preference.ts";

// Blocking head script. DesignProvider takes over once the renderer mounts.
const preference = initialTheme();
const dark =
  preference === "深色" ||
  (preference === "跟随系统" && matchMedia("(prefers-color-scheme: dark)").matches);
document.documentElement.dataset.theme = dark ? "dark" : "light";
