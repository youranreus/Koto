import { Icon } from "@koto/design";
import antigravityIcon from "../../../../apple/Packages/KotoDesign/Sources/KotoDesign/Resources/harness-antigravity.png";
import claudeIcon from "../../../../apple/Packages/KotoDesign/Sources/KotoDesign/Resources/harness-claude.png";
import codexIcon from "../../../../apple/Packages/KotoDesign/Sources/KotoDesign/Resources/harness-codex.png";
import type { Tool } from "./scenes.ts";

export const HARNESS_ORDER = ["codex", "claude", "cursor", "antigravity", "acp"] as const;

const GROK_BUILD_CUBE_PATH =
  "M457.43,125.94L244.42,2.96c-6.84-3.95-15.28-3.95-22.12,0L9.3,125.94c-5.75,3.32-9.3,9.46-9.3,16.11v247.99c0,6.65,3.55,12.79,9.3,16.11l213.01,122.98c6.84,3.95,15.28,3.95,22.12,0l213.01-122.98c5.75-3.32,9.3-9.46,9.3-16.11v-247.99c0-6.65-3.55-12.79-9.3-16.11h-.01ZM444.05,151.99l-205.63,356.16c-1.39,2.4-5.06,1.42-5.06-1.36v-233.21c0-4.66-2.49-8.97-6.53-11.31L24.87,145.67c-2.4-1.39-1.42-5.06,1.36-5.06h411.26c5.84,0,9.49,6.33,6.57,11.39h-.01Z";

export function toolForHarnessId(harnessId: string | undefined): Tool {
  switch (harnessId) {
    case "claude":
      return "Claude";
    case "cursor":
      return "Grok Build";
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
    case "cursor":
    case "Cursor":
    case "Grok Build":
      return "cursor";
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
    case "cursor":
    case "Cursor":
    case "Grok Build":
      return "Grok Build";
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
  if (normalized === "cursor") {
    return (
      <svg
        className="cursorMark"
        viewBox="0 0 466.73 532.09"
        width={size}
        height={size}
        fill="currentColor"
        aria-hidden={decorative ? "true" : undefined}
        role={decorative ? undefined : "img"}
        aria-label={decorative ? undefined : alt}
      >
        {!decorative && title ? <title>{title}</title> : null}
        <path d={GROK_BUILD_CUBE_PATH} />
      </svg>
    );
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
