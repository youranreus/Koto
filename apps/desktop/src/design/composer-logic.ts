export const COMPOSER_NARROW_THRESHOLD_PX = 500;
export const COMPOSER_DEFAULT_SINGLE_LINE_PX = 24;

export interface ComposerShapeInput {
  componentWidthPx: number;
  text: string;
  attachmentCount: number;
  hasCodeBlock?: boolean | undefined;
  wasExpanded: boolean;
  contentHeightPx: number;
  singleLineHeightPx?: number | undefined;
  scrollWidthPx: number;
  clientWidthPx: number;
}

/**
 * Evaluates whether the composer should render in single-line compact capsule mode (`true`)
 * or expanded card mode (`false`). Follows Appendix A composer.md (UOr, zOr, WOr, VOr).
 */
export function evaluateComposerCompact(input: ComposerShapeInput): boolean {
  const {
    componentWidthPx,
    text,
    attachmentCount,
    hasCodeBlock = false,
    wasExpanded,
    contentHeightPx,
    singleLineHeightPx = COMPOSER_DEFAULT_SINGLE_LINE_PX,
    scrollWidthPx,
    clientWidthPx,
  } = input;

  // Narrow layout forces expanded card: strictly 0 < width < 500 (0 skipped)
  if (componentWidthPx > 0 && componentWidthPx < COMPOSER_NARROW_THRESHOLD_PX) {
    return false;
  }

  // Attachments (images / files) force expanded card
  if (attachmentCount > 0) {
    return false;
  }

  // Hard newline or embedded code block immediately expands
  if (text.includes("\n") || hasCodeBlock) {
    return false;
  }

  // Empty or whitespace-only single paragraph with no attachments collapses back to compact
  const hasVisibleText = text.trim().length > 0;
  if (!hasVisibleText) {
    return true;
  }

  // Once expanded, shortening text to a single short word keeps card mode until fully cleared
  if (wasExpanded) {
    return false;
  }

  // While compact: expand if actual content height exceeds single-line threshold or overflows horizontally
  if (contentHeightPx > singleLineHeightPx) {
    return false;
  }
  if (clientWidthPx > 0 && scrollWidthPx > clientWidthPx) {
    return false;
  }

  return true;
}

export type SendShortcutMode = "enter" | "mod-enter";

export type ComposerKeyIntent = "ime" | "submit" | "steer" | "newline" | "ignore";

export interface ComposerKeyInput {
  key: string;
  isComposing: boolean;
  keyCode?: number | undefined;
  shiftKey: boolean;
  modKey: boolean;
  altKey: boolean;
  sendShortcut: SendShortcutMode;
  isRunning: boolean;
  hasContent: boolean;
}

export function classifyComposerKey(input: ComposerKeyInput): ComposerKeyIntent {
  // Always yield to IME composition or keyCode 229
  if (input.isComposing || input.keyCode === 229) {
    return "ime";
  }
  if (input.key !== "Enter") {
    return "ignore";
  }

  if (input.sendShortcut === "enter" ? input.shiftKey : !input.modKey) return "newline";
  if (!input.hasContent) return "ignore";
  return input.isRunning ? "steer" : "submit";
}

export interface SessionUsageTelemetry {
  generationSpeed?: import("@koto/protocol").GenerationSpeed | undefined;
  reportedTotal?: number | undefined;
  capacity?: number | undefined;
  cumulativeTokens?: number | undefined;
  turnTokens?: number | undefined;
  estimated?: boolean | undefined;
  details?: import("@koto/protocol").SessionTokenUsage | undefined;
}

export function composerUsage(
  usage: import("@koto/protocol").SessionTokenUsage | undefined,
  harnessId?: string,
): SessionUsageTelemetry {
  if (!usage) return {};
  // Older events have no scope. A bare ACP window snapshot is not billable usage.
  const scope =
    usage.scope ??
    (harnessId === "codex"
      ? "session"
      : harnessId === "antigravity" &&
          usage.outputTokens === 0 &&
          usage.totalTokens === usage.contextTokens
        ? "context"
        : ["antigravity", "cursor", "claude"].includes(harnessId ?? "")
          ? "turn"
          : "context");
  return {
    reportedTotal: usage.contextTokens,
    capacity: usage.modelContextWindow,
    estimated: usage.estimatedContext ?? (harnessId === "claude" && !usage.scope),
    cumulativeTokens: usage.sessionTokens ?? (scope === "session" ? usage.totalTokens : undefined),
    turnTokens: usage.turnTokens ?? (scope === "turn" ? usage.totalTokens : undefined),
    details:
      scope === "context"
        ? undefined
        : {
            ...usage,
            scope,
            // Historical agy input excluded cache reads. Use the reported total so
            // backends that already include cache hits never count them twice.
            inputTokens:
              harnessId === "antigravity"
                ? Math.max(0, usage.totalTokens - usage.outputTokens)
                : usage.inputTokens,
          },
  };
}

export type ContextUsageTone = "neutral" | "attention" | "danger";

export interface ContextUsageSummary {
  showRing: boolean;
  totalTokens: number;
  capacityTokens: number;
  percent: number;
  tone: ContextUsageTone;
}

export function formatCompactTokens(tokens: number): string {
  const value = Math.max(0, Math.round(tokens));
  if (value < 1_000) return String(value);
  if (value < 999_950) {
    return `${(value / 1_000).toFixed(1).replace(/\.0$/, "")}K`;
  }
  return `${(value / 1_000_000).toFixed(1).replace(/\.0$/, "")}M`;
}

export function computeContextUsage(params: {
  reportedTotal?: number | undefined;
  capacity?: number | undefined;
}): ContextUsageSummary {
  const totalTokens = Math.max(0, params.reportedTotal ?? 0);
  const capacityTokens = Math.max(0, params.capacity ?? 0);
  const showRing = capacityTokens > 0 && totalTokens > 0;
  const percent = showRing ? Math.min(100, Math.round((totalTokens / capacityTokens) * 100)) : 0;
  const tone: ContextUsageTone = percent >= 95 ? "danger" : percent >= 85 ? "attention" : "neutral";

  return {
    showRing,
    totalTokens,
    capacityTokens,
    percent,
    tone,
  };
}
