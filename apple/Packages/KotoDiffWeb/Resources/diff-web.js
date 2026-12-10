export const KOTO_DIFF_WEB_VERSION = "0.1.0-m0";

export function mountDiffIsland(root) {
  if (!root) {
    return;
  }
  root.setAttribute("data-mounted", "true");
}

if (typeof document !== "undefined") {
  mountDiffIsland(document.getElementById("koto-diff-root"));
}
