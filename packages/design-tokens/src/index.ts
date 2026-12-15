import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export interface AdaptiveColor {
  readonly light: string;
  readonly dark: string;
}

export interface TypeScaleEntry {
  readonly size: number;
  readonly lineHeight: number;
  readonly letterSpacingEm: number;
}

export interface HueScale {
  readonly bright: AdaptiveColor;
  readonly fill: AdaptiveColor;
  readonly hover: AdaptiveColor;
  readonly text: AdaptiveColor;
  readonly pressed: AdaptiveColor;
}

export interface KotoDesignTokenDocument {
  readonly $schema: string;
  readonly meta: {
    readonly version: string;
    readonly baseline: string;
    readonly accentHex: string;
  };
  readonly stroke: {
    readonly hairline: number;
    readonly icon: number;
  };
  readonly iconSize: Record<string, number>;
  readonly radius: Record<string, number>;
  readonly spacing: Record<string, number>;
  readonly typography: {
    readonly scale: Record<string, TypeScaleEntry>;
    readonly lineSpacing: Record<string, number>;
  };
  readonly workbench: Record<string, number>;
  readonly ade: Record<string, number>;
  readonly colors: {
    readonly surfaces: Record<string, AdaptiveColor>;
    readonly fills: Record<string, AdaptiveColor>;
    readonly bubbles: Record<string, AdaptiveColor>;
    readonly text: Record<string, AdaptiveColor>;
    readonly icons: Record<string, AdaptiveColor>;
    readonly borders: Record<string, AdaptiveColor>;
    readonly specular: Record<string, AdaptiveColor>;
    readonly elevation: Record<string, AdaptiveColor>;
    readonly accent: Record<string, AdaptiveColor>;
    readonly status: Record<string, AdaptiveColor>;
    readonly mentions: Record<string, AdaptiveColor>;
    readonly hues: Record<string, HueScale>;
    readonly dataviz: Record<string, AdaptiveColor>;
  };
}

export interface ParsedRGBA {
  readonly rgb: number;
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly alpha: number;
}

const PACKAGE_DIR = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const TOKENS_JSON_PATH = resolve(PACKAGE_DIR, "tokens.json");

export function loadDesignTokens(path: string = TOKENS_JSON_PATH): KotoDesignTokenDocument {
  return JSON.parse(readFileSync(path, "utf8")) as KotoDesignTokenDocument;
}

export function parseHexColor(hex: string): ParsedRGBA {
  const clean = hex.trim();
  const match = /^#([0-9a-fA-F]{6})([0-9a-fA-F]{2})?$/.exec(clean);
  if (!match) {
    throw new Error(`Invalid hex color literal in tokens.json: "${hex}"`);
  }
  const rgbPart = match[1] as string;
  const alphaPart = match[2];
  const rgb = Number.parseInt(rgbPart, 16);
  const r = (rgb >> 16) & 0xff;
  const g = (rgb >> 8) & 0xff;
  const b = rgb & 0xff;
  const alpha = alphaPart ? Number.parseInt(alphaPart, 16) / 255 : 1;
  return { rgb, r, g, b, alpha };
}

function toKebabCase(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
}

function formatHexLiteral(rgb: number): string {
  return `0x${rgb.toString(16).toUpperCase().padStart(6, "0")}`;
}

function formatAlpha(alpha: number): string {
  if (alpha === 1) return "1.0";
  return Number(alpha.toFixed(4)).toString();
}

function collectCssColorEntries(
  tokens: KotoDesignTokenDocument,
): ReadonlyArray<{ readonly cssVar: string; readonly value: AdaptiveColor }> {
  const entries: Array<{ cssVar: string; value: AdaptiveColor }> = [];
  const pushGroup = (prefix: string, group: Record<string, AdaptiveColor>) => {
    for (const [key, value] of Object.entries(group)) {
      entries.push({ cssVar: `--koto-${prefix}-${toKebabCase(key)}`, value });
    }
  };

  pushGroup("bg", tokens.colors.surfaces);
  pushGroup("fill", tokens.colors.fills);
  pushGroup("bubble", tokens.colors.bubbles);
  pushGroup("text", tokens.colors.text);
  pushGroup("icon", tokens.colors.icons);
  pushGroup("border", tokens.colors.borders);
  pushGroup("specular", tokens.colors.specular);
  pushGroup("elevation", tokens.colors.elevation);
  pushGroup("accent", tokens.colors.accent);
  pushGroup("status", tokens.colors.status);
  pushGroup("mention", tokens.colors.mentions);
  pushGroup("dv", tokens.colors.dataviz);

  for (const [hue, scale] of Object.entries(tokens.colors.hues)) {
    for (const [step, value] of Object.entries(scale) as Array<[string, AdaptiveColor]>) {
      entries.push({ cssVar: `--koto-hue-${hue}-${toKebabCase(step)}`, value });
    }
  }

  return entries;
}

export function generateCssTokens(tokens: KotoDesignTokenDocument): string {
  const colorEntries = collectCssColorEntries(tokens);
  const lines: string[] = [
    "/* AUTO-GENERATED from packages/design-tokens/tokens.json — DO NOT EDIT DIRECTLY. */",
    "/* Run `pnpm design-tokens:codegen` after modifying tokens.json. */",
    "",
    ":root {",
    "  color-scheme: light dark;",
    '  --koto-font-sans: -apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "PingFang SC", sans-serif;',
    '  --koto-font-mono: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Monaco, Consolas, monospace;',
    `  --koto-hairline-width: ${tokens.stroke.hairline}px;`,
    `  --koto-icon-stroke: ${tokens.stroke.icon};`,
  ];

  for (const [key, val] of Object.entries(tokens.iconSize)) {
    lines.push(`  --koto-icon-size-${toKebabCase(key)}: ${val}px;`);
  }

  for (const [key, val] of Object.entries(tokens.radius)) {
    lines.push(`  --koto-radius-${toKebabCase(key)}: ${val}px;`);
  }
  for (const [key, val] of Object.entries(tokens.spacing)) {
    lines.push(`  --koto-spacing-${toKebabCase(key)}: ${val}px;`);
  }
  for (const [key, entry] of Object.entries(tokens.typography.scale)) {
    lines.push(`  --koto-font-size-${toKebabCase(key)}: ${entry.size}px;`);
    lines.push(`  --koto-line-height-${toKebabCase(key)}: ${entry.lineHeight}px;`);
  }
  for (const [key, val] of Object.entries(tokens.workbench)) {
    lines.push(`  --koto-workbench-${toKebabCase(key)}: ${val}px;`);
  }
  for (const [key, val] of Object.entries(tokens.ade)) {
    const unit = key.endsWith("Ms") ? "ms" : "px";
    lines.push(`  --koto-ade-${toKebabCase(key)}: ${val}${unit};`);
  }

  lines.push("");
  for (const entry of colorEntries) {
    lines.push(`  ${entry.cssVar}: ${entry.value.light};`);
  }
  lines.push("}", "", ':root[data-theme="dark"] {');
  for (const entry of colorEntries) {
    lines.push(`  ${entry.cssVar}: ${entry.value.dark};`);
  }
  lines.push("}", "");

  return lines.join("\n");
}

export function generateTsTokens(tokens: KotoDesignTokenDocument): string {
  const css = generateCssTokens(tokens);
  return [
    "// AUTO-GENERATED from packages/design-tokens/tokens.json — DO NOT EDIT DIRECTLY.",
    "// Run `pnpm design-tokens:codegen` after modifying tokens.json.",
    "",
    `export const KOTO_TOKENS_VERSION = ${JSON.stringify(tokens.meta.version)} as const;`,
    `export const KOTO_TOKENS_CSS = ${JSON.stringify(css)};`,
    "",
  ].join("\n");
}

function emitSwiftAdaptiveDecl(indent: string, name: string, color: AdaptiveColor): string {
  const light = parseHexColor(color.light);
  const dark = parseHexColor(color.dark);
  return [
    `${indent}public static let ${name} = KotoTokenAdaptiveColor(`,
    `${indent}    light: KotoTokenRGBA(rgb: ${formatHexLiteral(light.rgb)}, alpha: ${formatAlpha(light.alpha)}),`,
    `${indent}    dark: KotoTokenRGBA(rgb: ${formatHexLiteral(dark.rgb)}, alpha: ${formatAlpha(dark.alpha)})`,
    `${indent})`,
  ].join("\n");
}

function emitSwiftColorGroup(enumName: string, group: Record<string, AdaptiveColor>): string {
  const body = Object.entries(group)
    .map(([key, value]) => emitSwiftAdaptiveDecl("        ", key, value))
    .join("\n");
  return `    public enum ${enumName}: Sendable {\n${body}\n    }`;
}

export function generateSwiftTokens(tokens: KotoDesignTokenDocument): string {
  const iconSizeLines = Object.entries(tokens.iconSize)
    .map(([key, val]) => `        public static let ${key}: CGFloat = ${val}`)
    .join("\n");

  const radiusLines = Object.entries(tokens.radius)
    .map(([key, val]) => `        public static let ${key}: CGFloat = ${val}`)
    .join("\n");

  const spacingLines = Object.entries(tokens.spacing)
    .map(([key, val]) => `        public static let ${key}: CGFloat = ${val}`)
    .join("\n");

  const typeScaleLines = Object.entries(tokens.typography.scale)
    .map(
      ([key, entry]) =>
        `        public static let ${key} = KotoTokenTypeStep(size: ${entry.size}, lineHeight: ${entry.lineHeight}, letterSpacingEm: ${entry.letterSpacingEm})`,
    )
    .join("\n");

  const lineSpacingLines = Object.entries(tokens.typography.lineSpacing)
    .map(([key, val]) => `        public static let ${key}: CGFloat = ${val}`)
    .join("\n");

  const adeLines = Object.entries(tokens.ade)
    .map(([key, val]) => {
      if (key.endsWith("Ms")) {
        return `        public static let ${key}: Int = ${val}`;
      }
      return `        public static let ${key}: CGFloat = ${val}`;
    })
    .join("\n");

  const hueBlocks = Object.entries(tokens.colors.hues)
    .map(([hue, scale]) => {
      const capHue = hue.charAt(0).toUpperCase() + hue.slice(1);
      const decls = (Object.entries(scale) as Array<[string, AdaptiveColor]>)
        .map(([step, color]) => emitSwiftAdaptiveDecl("            ", step, color))
        .join("\n");
      return `        public enum ${capHue}: Sendable {\n${decls}\n        }`;
    })
    .join("\n\n");

  return `// AUTO-GENERATED from packages/design-tokens/tokens.json — DO NOT EDIT DIRECTLY.
// Run \`pnpm design-tokens:codegen\` after modifying tokens.json.

import CoreGraphics

public struct KotoTokenRGBA: Equatable, Sendable {
    public let rgb: UInt32
    public let alpha: Double

    public init(rgb: UInt32, alpha: Double = 1.0) {
        self.rgb = rgb
        self.alpha = alpha
    }
}

public struct KotoTokenAdaptiveColor: Equatable, Sendable {
    public let light: KotoTokenRGBA
    public let dark: KotoTokenRGBA

    public init(light: KotoTokenRGBA, dark: KotoTokenRGBA) {
        self.light = light
        self.dark = dark
    }
}

public struct KotoTokenTypeStep: Equatable, Sendable {
    public let size: CGFloat
    public let lineHeight: CGFloat
    public let letterSpacingEm: CGFloat

    public init(size: CGFloat, lineHeight: CGFloat, letterSpacingEm: CGFloat) {
        self.size = size
        self.lineHeight = lineHeight
        self.letterSpacingEm = letterSpacingEm
    }
}

public enum KotoGeneratedTokens: Sendable {
    public static let version: String = ${JSON.stringify(tokens.meta.version)}
    public static let accentHex: String = ${JSON.stringify(tokens.meta.accentHex)}
    public static let hairlineWidth: CGFloat = ${tokens.stroke.hairline}
    public static let iconStrokeWidth: Double = ${tokens.stroke.icon}

    public enum IconSize: Sendable {
${iconSizeLines}
    }

    public enum Radius: Sendable {
${radiusLines}
    }

    public enum Spacing: Sendable {
${spacingLines}
    }

    public enum TypographyScale: Sendable {
${typeScaleLines}
    }

    public enum LineSpacing: Sendable {
${lineSpacingLines}
    }

    public enum Workbench: Sendable {
${Object.entries(tokens.workbench)
  .map(([key, val]) => `        public static let ${key}: CGFloat = ${val}`)
  .join("\n")}
    }

    public enum ADE: Sendable {
${adeLines}
    }

${emitSwiftColorGroup("Surfaces", tokens.colors.surfaces)}

${emitSwiftColorGroup("Fills", tokens.colors.fills)}

${emitSwiftColorGroup("Bubbles", tokens.colors.bubbles)}

${emitSwiftColorGroup("Text", tokens.colors.text)}

${emitSwiftColorGroup("Icons", tokens.colors.icons)}

${emitSwiftColorGroup("Borders", tokens.colors.borders)}

${emitSwiftColorGroup("Specular", tokens.colors.specular)}

${emitSwiftColorGroup("Elevation", tokens.colors.elevation)}

${emitSwiftColorGroup("Accent", tokens.colors.accent)}

${emitSwiftColorGroup("Status", tokens.colors.status)}

${emitSwiftColorGroup("Mentions", tokens.colors.mentions)}

${emitSwiftColorGroup("DataViz", tokens.colors.dataviz)}

    public enum Hues: Sendable {
${hueBlocks}
    }
}
`;
}
