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
  params: PreviewLinkParams,
  protocol: string = typeof window !== "undefined" ? window.location.protocol : "http:",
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
