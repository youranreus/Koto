import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const desktopDir = resolve(import.meta.dirname, "..");

function walkFiles(dir: string, exts: readonly string[]): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, exts));
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

describe("production build isolation", () => {
  it("never references dev entrypoints, Vite, or design examples from desktop production sources", () => {
    const prodSources = walkFiles(join(desktopDir, "src"), [".ts", ".tsx"]);
    expect(prodSources.length).toBeGreaterThan(0);

    const forbidden = ["../dev/", "./dev/", "@koto/design/examples", "koto-dev:", "__koto_dev"];
    const violations: string[] = [];
    for (const file of prodSources) {
      const content = readFileSync(file, "utf8");
      for (const token of forbidden) {
        if (content.includes(token)) {
          violations.push(`${file} references "${token}"`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  it("keeps production build and packaging scoped strictly to dist/app", () => {
    const buildScript = readFileSync(join(desktopDir, "scripts/build.ts"), "utf8");
    const packageScript = readFileSync(join(desktopDir, "scripts/package.ts"), "utf8");

    expect(buildScript).toContain('const out = "dist/app"');
    expect(buildScript).not.toContain("dev/");
    expect(packageScript).toContain('dir: "dist/app"');
    expect(packageScript).not.toContain("dist/dev");
  });

  it("uses design tokens exclusively in dev stylesheets", () => {
    const devCss = ["dev", "src/desktop", "src/design"].flatMap((dir) =>
      walkFiles(join(desktopDir, dir), [".css"]),
    );
    expect(devCss.length).toBeGreaterThan(0);

    const colorPattern = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/g;
    const violations: string[] = [];
    for (const file of devCss) {
      const content = readFileSync(file, "utf8");
      const matches = content.match(colorPattern);
      if (matches) {
        violations.push(`${file}: ${matches.join(", ")}`);
      }
    }
    expect(violations).toEqual([]);
  });
});
