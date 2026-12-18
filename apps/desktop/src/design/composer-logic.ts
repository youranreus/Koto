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

export type ComposerKeyIntent = "ime" | "submit" | "queue" | "steer" | "newline" | "ignore";

export interface ComposerKeyInput {
  key: string;
  isComposing: boolean;
  keyCode?: number | undefined;
  shiftKey: boolean;
  modKey: boolean;
  altKey: boolean;
  sendShortcut: SendShortcutMode;
  isRunning: boolean;
  canSteer: boolean;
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

  if (input.sendShortcut === "enter") {
    if (input.shiftKey) return "newline";
    if (input.modKey) {
      if (!input.hasContent) return "ignore";
      if (input.isRunning && input.canSteer) return "steer";
      return input.isRunning ? "queue" : "submit";
    }
    if (!input.hasContent) return "ignore";
    return input.isRunning ? "queue" : "submit";
  }

  // sendShortcut === "mod-enter"
  if (!input.modKey) {
    return "newline";
  }
  if (!input.hasContent) return "ignore";
  if (input.altKey && input.isRunning && input.canSteer) {
    return "steer";
  }
  return input.isRunning ? "queue" : "submit";
}

export interface ContextUsageCategory {
  id: string;
  label: string;
  tokens: number;
}

export interface ContextUsageSummary {
  showRing: boolean;
  totalTokens: number;
  capacityTokens: number;
  percent: number;
  categories: ContextUsageCategory[];
}

export function computeContextUsage(params: {
  reportedTotal?: number | undefined;
  capacity?: number | undefined;
  categories: readonly ContextUsageCategory[];
}): ContextUsageSummary {
  const positive = params.categories.filter((c) => c.tokens > 0);
  const categorySum = positive.reduce((sum, c) => sum + c.tokens, 0);
  const reported = params.reportedTotal ?? 0;
  const totalTokens = Math.max(reported, categorySum);

  const capacityTokens = params.capacity ?? 0;
  const showRing = capacityTokens > 0 && totalTokens > 0;
  const percent = showRing ? Math.min(100, Math.round((totalTokens / capacityTokens) * 100)) : 0;

  const categories = [...positive];
  const uncategorized = totalTokens - categorySum;
  if (uncategorized > 0) {
    categories.push({ id: "uncategorized", label: "未分类", tokens: uncategorized });
  }

  return {
    showRing,
    totalTokens,
    capacityTokens,
    percent,
    categories,
  };
}
