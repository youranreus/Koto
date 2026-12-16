import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

function walkFiles(dir: string, ext: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...walkFiles(full, ext));
    } else if (entry.name.endsWith(ext)) {
      out.push(full);
    }
  }
  return out;
}

const repoRoot = resolve(import.meta.dirname, "../../..");

describe("desktop & design stylesheets", () => {
  it("contains zero raw hex or rgb/hsl color literals", () => {
    const cssFiles = [
      ...walkFiles(join(repoRoot, "apps/desktop/src"), ".css"),
      ...walkFiles(join(repoRoot, "packages/design/src"), ".css"),
    ];
    expect(cssFiles.length).toBeGreaterThan(0);

    const colorPattern = /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?)\s*\(/g;
    const violations: string[] = [];
    for (const file of cssFiles) {
      const content = readFileSync(file, "utf8");
      const matches = content.match(colorPattern);
      if (matches) {
        violations.push(`${file}: ${matches.join(", ")}`);
      }
    }
    expect(violations).toEqual([]);
  });
});

describe("desktop user-facing copy", () => {
  it("contains no forbidden internal terminology in UI literals", () => {
    const tsxFiles = walkFiles(join(repoRoot, "apps/desktop/src"), ".tsx");
    expect(tsxFiles.length).toBeGreaterThan(0);

    const forbiddenStrings = [
      "Coding Session",
      "Mind Session",
      "Mind 控制台",
      "Mind 派发",
      "Dispatch Proposal",
      "Runtime Request",
      "Panic Stop",
      "紧急熔断",
      "Diff 审阅岛",
      "Split Row",
      "智能体提供商",
      "Hub 与远程",
      "批准本次",
      "解绑 Hub",
      "确认解绑",
      "Thinking 档位",
      "Reasoning Effort",
      "注入追问",
      "SOUL.md",
      "ADR-0005",
      "ADR-0009",
    ];
    const violations: string[] = [];
    for (const file of tsxFiles) {
      const content = readFileSync(file, "utf8");
      for (const term of forbiddenStrings) {
        if (content.includes(term)) {
          violations.push(`${file} contains "${term}"`);
        }
      }
    }
    expect(violations).toEqual([]);
  });
});
