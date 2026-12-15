import { createElement, memo, type ReactNode } from "react";

const shapes = new Set([
  "svg",
  "g",
  "path",
  "circle",
  "ellipse",
  "rect",
  "polygon",
  "polyline",
  "line",
]);
const numbers = new Set([
  "cx",
  "cy",
  "r",
  "rx",
  "ry",
  "width",
  "height",
  "x",
  "y",
  "x1",
  "x2",
  "y1",
  "y2",
  "viewBox",
  "points",
  "opacity",
  "stroke-width",
]);

// Recreate only passive geometry. Never insert an imported XML node or accept
// references, style, animation, event attributes, nested documents or URLs.
function geometry(node: Element, key: number, depth: number): ReactNode {
  const name = node.localName;
  if (depth > 64 || !shapes.has(name)) return null;
  const props: Record<string, string | number> = { key };
  for (const { name: attr, value } of Array.from(node.attributes)) {
    if (numbers.has(attr) && /^[\d+.,eE\s%-]+$/.test(value))
      props[attr === "stroke-width" ? "strokeWidth" : attr] = value;
    if (attr === "d" && /^[MmZzLlHhVvCcSsQqTtAa\d+.,eE\s-]+$/.test(value)) props.d = value;
    if ((attr === "fill" || attr === "stroke") && /^(?:#[\da-f]{3,8}|[a-z]+)$/i.test(value))
      props[attr] = value;
    if (
      attr === "transform" &&
      /^(?:(?:matrix|translate|scale|rotate|skewX|skewY)\([\d+.,eE\s-]+\)[ ,]*)+$/.test(value)
    )
      props.transform = value;
  }
  if (depth === 0) {
    props.role = "img";
    props["aria-label"] = "静态图形";
  }
  return createElement(
    name,
    props,
    Array.from(node.children, (child, i) => geometry(child, i, depth + 1)),
  );
}
export const StaticVector = memo(function StaticVector({ text }: { text: string }) {
  if (!/<!DOCTYPE|<!ENTITY|<\?xml-stylesheet/i.test(text)) {
    const root = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
    if (root.localName === "svg" && !root.querySelector("parsererror")) return geometry(root, 0, 0);
  }
  return <p role="alert">无法预览此图形，请查看源码。</p>;
});
