import type { LocalDraft } from "@koto/client-core";
import { HARNESS_IDS, type HarnessId } from "@koto/protocol";

export const runtimeNames = {
  "approval-required": "需审批",
  "auto-accept-edits": "自动改文件",
  auto: "自动执行",
  "full-access": "完全访问",
} satisfies Record<NonNullable<LocalDraft["runtimeMode"]>, string>;
export type SessionOptions = Pick<
  LocalDraft,
  "runtimeMode" | "thinkingLevel" | "fastMode" | "contextWindow" | "createWorktree" | "worktreeId"
>;
type Target = { projectId: string; sessionId: string };
export type SessionIntent =
  | (Target & { kind: "compact" })
  | (Target & { kind: "checkoutBranch"; branch: string })
  | { kind: "reviewCreation"; projectId: string; actionId: string }
  | { kind: "newSession" | "workspaceOptions"; projectId: string }
  | {
      kind: "removeWorktree";
      projectId: string;
      worktreeId: string;
      confirmed: true;
      force?: boolean;
    }
  | { kind: "editFailed"; projectId: string; sessionId?: string; failedId: string }
  | (Target &
      (
        | { kind: "settleSession" | "reopenSession" }
        | { kind: "renameSession"; title: string }
        | { kind: "deleteSession"; confirmed: true; confirmedWorktreeId?: string }
        | { kind: "editQueued"; turnId: string; prompt: string }
        | { kind: "cancelQueued"; turnId: string; returnToDraft?: boolean }
        | ({
            kind: "previewHandoff";
            targetHarnessId: HarnessId;
            useMainWorkspace?: boolean;
            note?: string;
          } & Pick<SessionOptions, "worktreeId" | "createWorktree">)
        | ({
            kind: "handoffSession";
            targetHarnessId: HarnessId;
            model?: string;
            useMainWorkspace?: boolean;
            note?: string;
            autoStartTurn?: boolean;
          } & SessionOptions)
        | ({ kind: "strategy"; model?: string; interactionMode?: "plan" | "default" } & Pick<
            SessionOptions,
            "runtimeMode" | "thinkingLevel" | "fastMode" | "contextWindow"
          >)
      ));
export const optionFields = [
  "contextWindow",
  "fastMode",
  "runtimeMode",
  "thinkingLevel",
  "worktreeId",
  "createWorktree",
];
function text(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !value.includes("\0");
}
function isHarnessId(value: unknown): value is HarnessId {
  return typeof value === "string" && (HARNESS_IDS as readonly string[]).includes(value);
}
export function validOptions(
  r: Record<string, unknown>,
): r is Record<string, unknown> & SessionOptions {
  if ("runtimeMode" in r && !(text(r.runtimeMode) && Object.hasOwn(runtimeNames, r.runtimeMode)))
    return false;
  if ("contextWindow" in r && !text(r.contextWindow)) return false;
  if ("fastMode" in r && typeof r.fastMode !== "boolean") return false;
  if ("thinkingLevel" in r && !text(r.thinkingLevel)) return false;
  if ("worktreeId" in r && (!text(r.worktreeId) || "createWorktree" in r)) return false;
  if (!("createWorktree" in r)) return true;
  const w = r.createWorktree;
  return (
    !!w &&
    typeof w === "object" &&
    !Array.isArray(w) &&
    Object.entries(w).every(([key, value]) => {
      switch (key) {
        case "branch":
        case "baseBranch":
          return text(value) && !/[\r\n]/.test(value);
        case "createBranch":
        case "runSetupCommand":
          return typeof value === "boolean";
        default:
          return false;
      }
    })
  );
}
export function sessionIntent(r: Record<string, unknown>): SessionIntent | undefined {
  const { kind, projectId, sessionId, failedId, title, confirmedWorktreeId, model } = r;
  if (!text(projectId)) return;
  const keys = Object.keys(r);
  if (kind === "reviewCreation" && keys.length === 3 && text(r.actionId))
    return { kind, projectId, actionId: r.actionId };
  if ((kind === "newSession" || kind === "workspaceOptions") && keys.length === 2)
    return { kind, projectId };
  if (
    kind === "removeWorktree" &&
    r.confirmed === true &&
    text(r.worktreeId) &&
    keys.every((k) => ["kind", "projectId", "worktreeId", "confirmed", "force"].includes(k)) &&
    (r.force === undefined || typeof r.force === "boolean")
  ) {
    return {
      kind,
      projectId,
      worktreeId: r.worktreeId,
      confirmed: true,
      ...(r.force === true ? { force: true } : {}),
    };
  }
  if (kind === "editFailed" && text(failedId)) {
    if (keys.length === 3) return { kind, projectId, failedId };
    if (keys.length === 4 && text(sessionId)) return { kind, projectId, sessionId, failedId };
    return;
  }
  if (!text(sessionId)) return;
  const target = { projectId, sessionId };
  if (kind === "compact" && keys.length === 3) return { kind, ...target };
  if (kind === "checkoutBranch" && keys.length === 4 && text(r.branch) && !r.branch.startsWith("-"))
    return { kind, ...target, branch: r.branch };
  if ((kind === "settleSession" || kind === "reopenSession") && keys.length === 3)
    return { kind, ...target };
  if (kind === "renameSession" && keys.length === 4 && text(title))
    return { kind, ...target, title };
  if (kind === "deleteSession" && r.confirmed === true) {
    if (keys.length === 4) return { kind, ...target, confirmed: true };
    if (keys.length === 5 && text(confirmedWorktreeId))
      return { kind, ...target, confirmed: true, confirmedWorktreeId };
  }
  if (kind === "editQueued" && keys.length === 5 && text(r.turnId) && text(r.prompt)) {
    return { kind, ...target, turnId: r.turnId, prompt: r.prompt };
  }
  if (
    kind === "cancelQueued" &&
    text(r.turnId) &&
    keys.every((k) => ["kind", "projectId", "sessionId", "turnId", "returnToDraft"].includes(k)) &&
    (r.returnToDraft === undefined || typeof r.returnToDraft === "boolean")
  ) {
    return {
      kind,
      ...target,
      turnId: r.turnId,
      ...(r.returnToDraft ? { returnToDraft: true } : {}),
    };
  }
  if (
    kind === "previewHandoff" &&
    isHarnessId(r.targetHarnessId) &&
    keys.every((k) =>
      [
        "kind",
        "projectId",
        "sessionId",
        "targetHarnessId",
        "worktreeId",
        "createWorktree",
        "useMainWorkspace",
        "note",
      ].includes(k),
    ) &&
    validOptions(r) &&
    (r.useMainWorkspace === undefined || typeof r.useMainWorkspace === "boolean") &&
    (r.note === undefined || typeof r.note === "string")
  ) {
    return {
      kind,
      ...target,
      targetHarnessId: r.targetHarnessId,
      ...(r.worktreeId ? { worktreeId: r.worktreeId } : {}),
      ...(r.createWorktree ? { createWorktree: r.createWorktree } : {}),
      ...(r.useMainWorkspace !== undefined ? { useMainWorkspace: r.useMainWorkspace } : {}),
      ...(r.note !== undefined ? { note: r.note } : {}),
    };
  }
  if (
    kind === "handoffSession" &&
    isHarnessId(r.targetHarnessId) &&
    keys.every((k) =>
      [
        "kind",
        "projectId",
        "sessionId",
        "targetHarnessId",
        "model",
        "thinkingLevel",
        "runtimeMode",
        "worktreeId",
        "createWorktree",
        "useMainWorkspace",
        "note",
        "autoStartTurn",
      ].includes(k),
    ) &&
    validOptions(r) &&
    (!("model" in r) || text(model)) &&
    (r.useMainWorkspace === undefined || typeof r.useMainWorkspace === "boolean") &&
    (r.autoStartTurn === undefined || typeof r.autoStartTurn === "boolean") &&
    (r.note === undefined || typeof r.note === "string")
  ) {
    return {
      kind,
      ...target,
      targetHarnessId: r.targetHarnessId,
      ...(text(model) ? { model } : {}),
      ...(r.runtimeMode ? { runtimeMode: r.runtimeMode } : {}),
      ...(r.thinkingLevel ? { thinkingLevel: r.thinkingLevel } : {}),
      ...(r.worktreeId ? { worktreeId: r.worktreeId } : {}),
      ...(r.createWorktree ? { createWorktree: r.createWorktree } : {}),
      ...(r.useMainWorkspace !== undefined ? { useMainWorkspace: r.useMainWorkspace } : {}),
      ...(r.autoStartTurn !== undefined ? { autoStartTurn: r.autoStartTurn } : {}),
      ...(r.note !== undefined ? { note: r.note } : {}),
    };
  }
  if (
    kind === "strategy" &&
    keys.length > 3 &&
    keys.every((k) =>
      [
        "kind",
        "projectId",
        "sessionId",
        "runtimeMode",
        "model",
        "thinkingLevel",
        "contextWindow",
        "fastMode",
        "interactionMode",
      ].includes(k),
    ) &&
    validOptions(r) &&
    (!("interactionMode" in r) ||
      r.interactionMode === "plan" ||
      r.interactionMode === "default") &&
    (!("model" in r) || text(model))
  ) {
    return {
      kind,
      ...target,
      ...(r.interactionMode === "plan" || r.interactionMode === "default"
        ? { interactionMode: r.interactionMode }
        : {}),
      ...(r.contextWindow ? { contextWindow: r.contextWindow } : {}),
      ...(r.fastMode !== undefined ? { fastMode: r.fastMode } : {}),
      ...(text(model) ? { model } : {}),
      ...(r.runtimeMode ? { runtimeMode: r.runtimeMode } : {}),
      ...(r.thinkingLevel ? { thinkingLevel: r.thinkingLevel } : {}),
    };
  }
}
