import { Icon } from "@koto/design";
import antigravityIcon from "../../../../apple/Packages/KotoDesign/Sources/KotoDesign/Resources/harness-antigravity.png";
import claudeIcon from "../../../../apple/Packages/KotoDesign/Sources/KotoDesign/Resources/harness-claude.png";
import codexIcon from "../../../../apple/Packages/KotoDesign/Sources/KotoDesign/Resources/harness-codex.png";
import type { Tool } from "./scenes.ts";

export const HARNESS_ORDER = ["codex", "claude", "antigravity", "acp"] as const;

export function toolForHarnessId(harnessId: string | undefined): Tool {
  switch (harnessId) {
    case "claude":
      return "Claude";
    case "antigravity":
      return "Antigravity";
    case "acp":
      return "ACP";
    default:
      return "Codex";
  }
}

export function harnessIdForTool(tool: Tool | string): string {
  switch (tool) {
    case "claude":
    case "Claude":
    case "Claude Code":
      return "claude";
    case "antigravity":
    case "Antigravity":
      return "antigravity";
    case "acp":
    case "ACP":
    case "Custom ACP":
      return "acp";
    default:
      return "codex";
  }
}

export function displayNameForTool(tool: Tool | string): string {
  switch (tool) {
    case "Claude":
    case "claude":
      return "Claude Code";
    case "Antigravity":
    case "antigravity":
      return "Antigravity";
    case "ACP":
    case "acp":
      return "Custom ACP";
    case "Codex":
    case "codex":
      return "Codex";
    default:
      return tool;
  }
}

export function HarnessMark({
  tool,
  size = 14,
  decorative = false,
}: {
  tool: Tool | string;
  size?: number;
  decorative?: boolean;
}) {
  const alt = decorative ? "" : displayNameForTool(tool);
  const title = decorative ? undefined : displayNameForTool(tool);
  const normalized = harnessIdForTool(tool);
  if (normalized === "codex") {
    return (
      <img
        src={codexIcon}
        alt={alt}
        title={title}
        className="codexMark"
        width={size}
        height={size}
      />
    );
  }
  if (normalized === "claude") {
    return <img src={claudeIcon} alt={alt} title={title} width={size} height={size} />;
  }
  if (normalized === "antigravity") {
    return <img src={antigravityIcon} alt={alt} title={title} width={size} height={size} />;
  }
  const style = {
    width: size,
    height: size,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
  } as const;
  if (decorative) {
    return (
      <span className="acpMark" aria-hidden="true" style={style}>
        <Icon name="cpu" size="xs" />
      </span>
    );
  }
  return (
    <span className="acpMark" role="img" aria-label={alt} title={title} style={style}>
      <Icon name="cpu" size="xs" />
    </span>
  );
}
