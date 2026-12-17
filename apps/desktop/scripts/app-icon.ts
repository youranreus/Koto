import { execFile } from "node:child_process";
import { copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const ICONSET_DIR = resolve(
  import.meta.dirname,
  "../../../apple/Apps/KotoMac/Assets.xcassets/AppIcon.appiconset",
);
const DESIGN_TOKENS_DIR = resolve(import.meta.dirname, "../../../packages/design-tokens");

/**
 * Render a macOS Big Sur / Sonoma-style squircle PNG (512x512 with safe-area margin)
 * from the Koto AppIcon PNG so `app.dock.setIcon(...)` in Electron dev mode matches native macOS apps.
 */
export async function writeDockIconPng(outputPath: string): Promise<void> {
  const sourcePng = await readFile(join(ICONSET_DIR, "icon-512.png"));
  const base64 = sourcePng.toString("base64");
  const svg = [
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">',
    "  <defs>",
    '    <clipPath id="squircle">',
    '      <rect x="50" y="50" width="412" height="412" rx="92" ry="92" />',
    "    </clipPath>",
    '    <filter id="shadow" x="-10%" y="-10%" width="120%" height="125%">',
    '      <feDropShadow dx="0" dy="8" stdDeviation="10" flood-color="#000000" flood-opacity="0.22" />',
    "    </filter>",
    "  </defs>",
    '  <g filter="url(#shadow)">',
    '    <rect x="50" y="50" width="412" height="412" rx="92" ry="92" fill="#e5d5bf" />',
    `    <image x="50" y="50" width="412" height="412" href="data:image/png;base64,${base64}" clip-path="url(#squircle)" preserveAspectRatio="xMidYMid slice" />`,
    "  </g>",
    "</svg>",
  ].join("\n");

  const { Resvg } = createRequire(join(DESIGN_TOKENS_DIR, "package.json"))("@resvg/resvg-js");
  const png = new Resvg(svg).render().asPng();
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, png);
}

const ICNS_ENTRIES: ReadonlyArray<[string, string]> = [
  ["icon-16.png", "icon_16x16.png"],
  ["icon-32.png", "icon_16x16@2x.png"],
  ["icon-32.png", "icon_32x32.png"],
  ["icon-64.png", "icon_32x32@2x.png"],
  ["icon-128.png", "icon_128x128.png"],
  ["icon-256.png", "icon_128x128@2x.png"],
  ["icon-256.png", "icon_256x256.png"],
  ["icon-512.png", "icon_256x256@2x.png"],
  ["icon-512.png", "icon_512x512.png"],
  ["icon-1024.png", "icon_512x512@2x.png"],
];

/**
 * Build a macOS `.icns` bundle from Koto's AppIcon.appiconset using `iconutil`.
 */
export async function writeMacIcns(outputPath: string): Promise<void> {
  const iconsetDir = `${outputPath}.iconset`;
  await rm(iconsetDir, { recursive: true, force: true });
  await mkdir(iconsetDir, { recursive: true });
  try {
    await Promise.all(
      ICNS_ENTRIES.map(([src, dest]) => copyFile(join(ICONSET_DIR, src), join(iconsetDir, dest))),
    );
    await execFileAsync("iconutil", ["-c", "icns", iconsetDir, "-o", outputPath]);
  } finally {
    await rm(iconsetDir, { recursive: true, force: true });
  }
}
