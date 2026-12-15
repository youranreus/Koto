import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  generateCssTokens,
  generateSwiftTokens,
  generateTsTokens,
  loadDesignTokens,
  parseHexColor,
} from "./index.ts";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

describe("@koto/design-tokens", () => {
  it("enforces zero-tint neutrality across all neutral surfaces, fills, text, and borders", () => {
    const tokens = loadDesignTokens();
    const neutralGroups = [
      tokens.colors.surfaces,
      tokens.colors.fills,
      tokens.colors.text,
      tokens.colors.specular,
    ];

    for (const group of neutralGroups) {
      for (const [name, pair] of Object.entries(group)) {
        for (const mode of ["light", "dark"] as const) {
          const parsed = parseHexColor(pair[mode]);
          expect(
            parsed.r === parsed.g && parsed.g === parsed.b,
            `Expected neutral zero-tint color for ${name}.${mode} (${pair[mode]})`,
          ).toBe(true);
        }
      }
    }

    // Dark surfaces must increase monotonically in luminance from sidebar -> canvas -> pane -> elevated
    const darkSidebar = parseHexColor(tokens.colors.surfaces.sidebar?.dark ?? "#000000").r;
    const darkCanvas = parseHexColor(tokens.colors.surfaces.canvas?.dark ?? "#000000").r;
    const darkPane = parseHexColor(tokens.colors.surfaces.pane?.dark ?? "#000000").r;
    const darkElevated = parseHexColor(tokens.colors.surfaces.elevated?.dark ?? "#000000").r;
    expect(darkSidebar).toBeLessThan(darkCanvas);
    expect(darkCanvas).toBeLessThan(darkPane);
    expect(darkPane).toBeLessThan(darkElevated);
  });

  it("preserves concentric radius math, 1pt subtle border, ADE reply tokens, and 2.0 Kubai Line icon stroke contract", () => {
    const tokens = loadDesignTokens();
    expect(tokens.stroke.hairline).toBe(1);
    expect(tokens.stroke.icon).toBe(2);
    expect(tokens.iconSize).toEqual({
      xs: 12,
      sm: 14,
      base: 16,
      lg: 20,
      xl: 24,
      hero: 32,
    });
    expect((tokens.radius.xxl ?? 0) - (tokens.spacing.xs ?? 0)).toBe(tokens.radius.menuRow);
    expect((tokens.radius.composer ?? 0) - (tokens.spacing.md ?? 0)).toBe(tokens.radius.menuRow);
    expect(tokens.radius.bubble).toBe(18);
    expect(tokens.radius.settingsCard).toBe(24);
    expect(tokens.typography.scale.transcript).toEqual({
      size: 15,
      lineHeight: 24,
      letterSpacingEm: 0,
    });
    expect(tokens.typography.scale.inlineCode).toEqual({
      size: 13,
      lineHeight: 13,
      letterSpacingEm: 0,
    });
    expect(tokens.typography.scale.codeBlock).toEqual({
      size: 12,
      lineHeight: 20,
      letterSpacingEm: 0,
    });
    expect(tokens.ade.laneMaxWidth).toBe(780);
    expect(tokens.ade.rowGap).toBe(14);
    expect(tokens.ade.stepPeekMaxHeight).toBe(144);
    expect(tokens.ade.stepDetailMaxHeight).toBe(260);
    expect(tokens.ade.footerCopySizeDesktop).toBe(24);
    expect(tokens.ade.footerCopySizeTouch).toBe(28);
    expect(tokens.ade.copyFeedbackDurationMs).toBe(2000);
  });

  it("maintains zero drift between tokens.json and committed generated Swift/CSS/TS outputs", () => {
    const tokens = loadDesignTokens();

    const cssPath = resolve(repoRoot, "packages/design-tokens/generated/koto-tokens.css");
    const tsPath = resolve(repoRoot, "packages/design-tokens/generated/tokens.ts");
    const swiftPath = resolve(
      repoRoot,
      "apple/Packages/KotoDesign/Sources/KotoDesign/Generated/KotoDesignTokens.generated.swift",
    );

    expect(readFileSync(cssPath, "utf8")).toBe(generateCssTokens(tokens));
    expect(readFileSync(tsPath, "utf8")).toBe(generateTsTokens(tokens));
    expect(readFileSync(swiftPath, "utf8")).toBe(generateSwiftTokens(tokens));
  });

  it("prevents bare hardcoded hex literals in @koto/diff-web stylesheet source", () => {
    const diffWebIndex = readFileSync(resolve(repoRoot, "packages/diff-web/src/index.ts"), "utf8");
    expect(diffWebIndex).not.toMatch(/#[0-9a-fA-F]{6}\b/);
    expect(diffWebIndex).toContain("KOTO_TOKENS_CSS");
  });
});

it("exposes workbench geometry and distinct neutral interaction states in both themes", () => {
  const { workbench, colors } = loadDesignTokens();
  expect(workbench).toMatchObject({
    tabBarHeight: 40,
    tabHeight: 26,
    tabMaxWidth: 160,
    toolbarHeight: 44,
    treeWidth: 160,
    treeRowHeight: 28,
    treeFontSize: 14,
    diffHeaderHeight: 36,
    codeFontSize: 12,
    codeLineHeight: 20,
    menuRowHeight: 32,
  });
  for (const mode of ["light", "dark"] as const) {
    const levels = ["workbench", "workbenchHover", "workbenchSelected"].map(
      (key) => parseHexColor(colors.surfaces[key]?.[mode] ?? "").r,
    );
    expect(new Set(levels).size).toBe(3);
    expect(levels).toEqual([...levels].sort((a, b) => (mode === "dark" ? a - b : b - a)));
  }
});
