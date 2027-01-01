export interface FailedUserDelivery {
  id: string;
  errorMessage: string;
  canRetry: boolean;
  canEdit: boolean;
  canDiscard?: boolean | undefined;
  busy?: boolean | undefined;
}

export interface AssistantMessage {
  htmlSnapshot?: import("../snapshot-ref.ts").HtmlSnapshotRef;
  id: string;
  role: "user" | "assistant";
  text: string;
  timestampMs: number;
  questionHistory?: string;
  proposalId?: string;
  approval?: import("@koto/protocol").MindApproval;
  delivery?: string;
  mediaOnly?: boolean | undefined;
  imageCaption?: string | undefined;
  imageUrl?: string | undefined;
  imageBroken?: boolean | undefined;
  hasReplyQuote?: boolean | undefined;
  streaming?: boolean | undefined;
  stopped?: boolean | undefined;
  errorKind?: "business" | "technical" | undefined;
  errorMessage?: string | undefined;
  returnUnconfirmed?: (() => void) | undefined;
  checkReceipt?: (() => void) | undefined;
  failedDelivery?: FailedUserDelivery | undefined;
  attachments?: readonly import("./attachment-image.tsx").BubbleAttachment[] | undefined;
  references?: readonly string[] | undefined;
  systemNote?: boolean | undefined;
  contPrev?: boolean | undefined;
  contNext?: boolean | undefined;
}

export interface AssistantBubbleLayoutItem {
  id: string;
  showSeparatorBefore: boolean;
  isRunStart: boolean;
  isGroupStart: boolean;
  isContinuedFromPrev: boolean;
  isContinuedToNext: boolean;
  extraTopMarginPx: number;
}

export const TIME_SEPARATOR_GAP_MS = 900_000; // 15 minutes

function isSameLocalDay(aMs: number, bMs: number): boolean {
  const a = new Date(aMs);
  const b = new Date(bMs);
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

export function shouldInsertTimeSeparator(
  prevTimestampMs: number | undefined,
  currentTimestampMs: number,
): boolean {
  if (prevTimestampMs === undefined) return true;
  if (!isSameLocalDay(prevTimestampMs, currentTimestampMs)) return true;
  return Math.abs(currentTimestampMs - prevTimestampMs) >= TIME_SEPARATOR_GAP_MS;
}

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

export function formatTimeHm(timestampMs: number): string {
  const d = new Date(timestampMs);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

export function formatAbsoluteTime(timestampMs: number): string {
  const d = new Date(timestampMs);
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${formatTimeHm(timestampMs)}`;
}

export function formatDayDivider(timestampMs: number, nowMs = Date.now()): string {
  const d = new Date(timestampMs);
  const now = new Date(nowMs);
  const hm = formatTimeHm(timestampMs);

  if (isSameLocalDay(timestampMs, nowMs)) {
    return `今天 ${hm}`;
  }
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  if (isSameLocalDay(timestampMs, yesterday.getTime())) {
    return `昨天 ${hm}`;
  }
  if (d.getFullYear() === now.getFullYear()) {
    return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  }
  return `${d.getFullYear()}年${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
}

export function formatRelativeTime(timestampMs: number, nowMs = Date.now()): string {
  const diffSec = Math.max(0, Math.floor((nowMs - timestampMs) / 1000));
  if (diffSec < 60) return "刚刚";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} 分钟前`;
  const hours = Math.floor(diffSec / 3600);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.floor(diffSec / 86400);
  if (days < 30) return `${days} 天前`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months} 个月前`;
  return `${Math.floor(days / 365)} 年前`;
}

function canConnectProse(msg: AssistantMessage, edge: "start" | "end"): boolean {
  if (msg.mediaOnly || msg.htmlSnapshot || msg.systemNote || msg.approval || msg.proposalId)
    return false;
  if (msg.role === "assistant") {
    const blocks = msg.text.trim().split(/\n\s*\n/);
    const block = (edge === "start" ? blocks[0] : blocks.at(-1)) ?? "";
    if (/\|/.test(block) && /(?:^|\n)\s*\|?\s*:?-+:?\s*\|/.test(block)) return false;
    if (edge === "start" ? block.startsWith("![") : /!\[[^\]]*\]\([^\n]*\)$/.test(block))
      return false;
  }
  if (msg.errorKind) return false;
  return msg.text.trim().length > 0 || Boolean(msg.streaming);
}

export function computeAssistantBubbleLayout(
  messages: readonly AssistantMessage[],
  options: { hasActiveWaitingBubble?: boolean } = {},
): AssistantBubbleLayoutItem[] {
  const separators: boolean[] = [];
  for (let i = 0; i < messages.length; i++) {
    const cur = messages[i];
    const prev = i > 0 ? messages[i - 1] : undefined;
    if (!cur) continue;
    separators.push(shouldInsertTimeSeparator(prev?.timestampMs, cur.timestampMs));
  }

  return messages.map((msg, i) => {
    const prev = i > 0 ? messages[i - 1] : undefined;
    const next = i + 1 < messages.length ? messages[i + 1] : undefined;
    const showSeparatorBefore = separators[i] ?? false;
    const showSeparatorAfter = i + 1 < messages.length ? (separators[i + 1] ?? false) : false;

    const isRunStart = !prev || prev.role !== msg.role || showSeparatorBefore;
    const isGroupStart = Boolean(prev) && (prev?.role !== msg.role || showSeparatorBefore);

    const isContinuedFromPrev =
      !showSeparatorBefore &&
      Boolean(prev) &&
      prev?.role === msg.role &&
      canConnectProse(msg, "start") &&
      (prev ? canConnectProse(prev, "end") : false);

    let isContinuedToNext =
      !showSeparatorAfter &&
      Boolean(next) &&
      next?.role === msg.role &&
      canConnectProse(msg, "end") &&
      (next ? canConnectProse(next, "start") : false);

    // Last assistant prose bubble connects forward to an active waiting bubble (Appendix A B4e)
    if (
      !next &&
      options.hasActiveWaitingBubble &&
      msg.role === "assistant" &&
      canConnectProse(msg, "end")
    ) {
      isContinuedToNext = true;
    }

    const extraTopMarginPx = isGroupStart && !msg.hasReplyQuote && !showSeparatorBefore ? 12 : 0;

    return {
      id: msg.id,
      showSeparatorBefore,
      isRunStart,
      isGroupStart,
      isContinuedFromPrev,
      isContinuedToNext,
      extraTopMarginPx,
    };
  });
}

export type AssistantWaitingVariant = "none" | "working" | "typing";

export function resolveAssistantWaitingState(params: {
  isRunning: boolean;
  phase: "idle" | "working" | "composing" | "unknown";
  usageHold?: boolean | undefined;
}): AssistantWaitingVariant {
  if (!params.isRunning || params.usageHold) return "none";
  if (params.phase === "working") return "working";
  if (params.phase === "composing" || params.phase === "unknown") return "typing";
  return "none";
}
