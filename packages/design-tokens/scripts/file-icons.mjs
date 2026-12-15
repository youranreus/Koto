import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { getBuiltInSpriteSheet } from "@pierre/trees";
import { Resvg } from "@resvg/resvg-js";

const pkg = new URL("../", import.meta.url);
const source = new URL("file-icons/", pkg);
const trees = new URL(".", import.meta.resolve("@pierre/trees"));
const read = (file, root = source) => readFileSync(new URL(file, root), "utf8");
const rules = JSON.parse(read("extensions.json"));
const builtins = read("builtInIcons.js", trees);
const css = read("style.js", trees);

// The published resolver does not expose its tables. Read the pinned version's
// string literals without evaluating JS, and check for unparsed entries.
function table(name) {
  const body = builtins.split(`const ${name} = {\n`)[1].split("\n};")[0];
  return Object.fromEntries(
    body.split("\n").map((line) => {
      const match = line.match(/^\s*"?([\w.-]+)"?: "([\w-]+)",?$/);
      assert(match, line);
      return [match[1].toLowerCase(), match[2]];
    }),
  );
}
const names = { ...table("BUILT_IN_FILE_NAME_TOKENS"), ...rules.names };
const extensions = {
  ...table("BUILT_IN_FILE_EXTENSION_TOKENS"),
  ...table("COMPLETE_EXTENSION_OVERRIDES"),
  ...rules.extensions,
};
const palette = new Map(
  Array.from(css.matchAll(/--trees-icon-(\w+): (light-dark\([^)]+\))/g), (m) => [m[1], m[2]]),
);
const colors = new Map(
  Array.from(
    css.matchAll(/--trees-file-icon-color-(\w+): [^;]*?var\(--trees-icon-(\w+)\)/g),
    (m) => [m[1], palette.get(m[2])],
  ),
);
const images = {};
function render(sprite, count) {
  const symbols = [
    ...sprite.matchAll(
      /<symbol id="(?:file-tree-builtin-|t3-file-icon-)([\w-]+)" ([^>]+)>([\s\S]*?)<\/symbol>/g,
    ),
  ];
  assert.equal(symbols.length, count);
  for (const [, name, attrs, paths] of symbols) {
    const color = colors.get(name) ?? palette.get(name === "video" ? "purple" : "gray");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" color="${color}" ${attrs}>${paths}</svg>`;
    function png(dark) {
      const themed = svg
        .replace('stroke="#a631be"', 'stroke="currentColor"')
        .replace(/light-dark\((#\w+), (#\w+)\)/g, dark ? "$2" : "$1");
      const raster = new Resvg(themed, {
        font: { loadSystemFonts: false },
        fitTo: { mode: "width", value: 48 },
      }).render();
      assert(
        raster.pixels.some((v) => v !== 0),
        name,
      );
      return raster.asPng().toString("base64");
    }
    images[name] = { light: png(false), dark: png(true) };
    assert.notEqual(images[name].light, images[name].dark, name);
  }
}
render(getBuiltInSpriteSheet("complete"), 53);
render(read("extensions.svg"), 27);
assert.equal(Object.keys(images).length, 80);
for (const token of [...Object.values(extensions), ...Object.values(names)])
  assert(Object.hasOwn(images, token), token);
const data = `${JSON.stringify({ names, extensions, languages: rules.languages, images }, null, 2)}\n`;
for (const dir of ["generated/", "../../apple/Packages/KotoDesign/Sources/KotoDesign/Resources/"]) {
  for (const [file, content] of [
    ["file-icons.json", data],
    ["LICENSE-file-icons.txt", read("LICENSE-file-icons.txt")],
  ]) {
    const url = new URL(dir + file, pkg);
    if (process.argv.includes("--check"))
      assert(readFileSync(url, "utf8") === content, url.pathname);
    else writeFileSync(url, content);
  }
}
