import type {
  ApnsActivityPhase,
  ApnsActivityRow,
  ApprovalKind,
  DispatchProposal,
  DispatchProposalAction,
} from "@koto/protocol";

export const ACTIVITY_RUNNING_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
export const ACTIVITY_WAITING_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
export const ACTIVITY_TERMINAL_TTL_MS = 15 * 60 * 1000; // 15 minutes

const MANUAL_STOP_REASONS = new Set([
  "cancelled",
  "canceled",
  "interrupted",
  "aborted",
  "manual_stop",
  "user_cancelled",
  "user_interrupted",
  "stopped",
]);

export function isManualStopReason(stopReason: string | undefined): boolean {
  if (stopReason === undefined) {
    return false;
  }
  const normalized = stopReason.trim().toLowerCase();
  return normalized.length > 0 && MANUAL_STOP_REASONS.has(normalized);
}

export function isSubagentPayload(payload: Readonly<Record<string, unknown>>): boolean {
  if (payload.isSubagent === true || payload.subagent === true) {
    return true;
  }
  const stringKeys = [
    "subagentId",
    "subagent_id",
    "parentToolCallId",
    "parent_tool_call_id",
    "parentTurnId",
    "parent_turn_id",
    "parentThreadId",
    "parent_thread_id",
    "childThreadId",
    "child_thread_id",
  ] as const;
  for (const key of stringKeys) {
    const val = payload[key];
    if (typeof val === "string" && val.trim().length > 0) {
      return true;
    }
  }
  if (typeof payload.role === "string" && payload.role.trim().toLowerCase() === "subagent") {
    return true;
  }
  return false;
}

export function activityPhasePriority(phase: ApnsActivityPhase): number {
  switch (phase) {
    case "waiting_for_approval":
    case "waiting_for_input":
      return 0;
    case "failed":
      return 1;
    case "starting":
    case "running":
      return 2;
    case "completed":
    case "stale":
      return 3;
  }
}

export function isActiveActivityPhase(phase: ApnsActivityPhase): boolean {
  return (
    phase === "waiting_for_approval" ||
    phase === "waiting_for_input" ||
    phase === "starting" ||
    phase === "running"
  );
}

export function activityPhaseStatusLabel(phase: ApnsActivityPhase): string {
  switch (phase) {
    case "waiting_for_approval":
      return "等待审批";
    case "waiting_for_input":
      return "等待回复";
    case "failed":
      return "失败";
    case "running":
      return "运行中";
    case "starting":
      return "连接中";
    case "completed":
      return "已完成";
    case "stale":
      return "状态过期";
  }
}

export function buildSessionDeepLink(sessionId: string): string {
  return `koto://session/${encodeURIComponent(sessionId)}`;
}

export function buildMindSessionDeepLink(sessionId: string): string {
  return `koto://mind/${encodeURIComponent(sessionId)}`;
}

export function buildApprovalDeepLink(kind: ApprovalKind, approvalId: string): string {
  return `koto://approvals/${kind}/${encodeURIComponent(approvalId)}`;
}

function formatDispatchActionUserLabel(action: DispatchProposalAction): string {
  switch (action) {
    case "create_coding_session":
      return "新建会话";
    case "continue_coding_session":
      return "续写会话";
    case "handoff_coding_session":
      return "跨设备交接";
    case "interrupt_coding_session":
      return "中断会话";
    default:
      return "派发请求";
  }
}

export function formatDispatchProposalActivityTitle(proposal: DispatchProposal): string {
  const title = proposal.title?.trim();
  if (title !== undefined && title.length > 0) {
    return title;
  }
  return formatDispatchActionUserLabel(proposal.action);
}

export function compareActivityRows(a: ApnsActivityRow, b: ApnsActivityRow): number {
  const pa = activityPhasePriority(a.phase);
  const pb = activityPhasePriority(b.phase);
  if (pa !== pb) {
    return pa - pb;
  }
  const ta = Date.parse(a.updatedAt);
  const tb = Date.parse(b.updatedAt);
  if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
    return tb - ta;
  }
  return a.rowKey.localeCompare(b.rowKey);
}
