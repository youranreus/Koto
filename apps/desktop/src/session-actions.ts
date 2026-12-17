import type { LocalDraft } from "@koto/client-core";

export const runtimeNames = {
  "approval-required": "需审批",
  "auto-accept-edits": "自动改文件",
  auto: "自动执行",
  "full-access": "完全访问",
} satisfies Record<NonNullable<LocalDraft["runtimeMode"]>, string>;
export type SessionOptions = Pick<
  LocalDraft,
  "runtimeMode" | "thinkingLevel" | "createWorktree" | "worktreeId"
>;
type Target = { projectId: string; sessionId: string };
export type SessionIntent =
  | (Target & { kind: "checkoutBranch"; branch: string })
  | { kind: "newSession" | "workspaceOptions"; projectId: string }
  | { kind: "editFailed"; projectId: string; failedId: string }
  | (Target &
      (
        | { kind: "settleSession" | "reopenSession" }
        | { kind: "renameSession"; title: string }
        | { kind: "deleteSession"; confirmed: true; confirmedWorktreeId?: string }
        | ({ kind: "strategy"; model?: string } & Pick<
            SessionOptions,
            "runtimeMode" | "thinkingLevel"
          >)
      ));
export const optionFields = ["runtimeMode", "thinkingLevel", "worktreeId", "createWorktree"];
function text(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && !value.includes("\0");
}
export function validOptions(
  r: Record<string, unknown>,
): r is Record<string, unknown> & SessionOptions {
  if ("runtimeMode" in r && !(text(r.runtimeMode) && Object.hasOwn(runtimeNames, r.runtimeMode)))
    return false;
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
  if ((kind === "newSession" || kind === "workspaceOptions") && keys.length === 2)
    return { kind, projectId };
  if (kind === "editFailed" && keys.length === 3 && text(failedId))
    return { kind, projectId, failedId };
  if (!text(sessionId)) return;
  const target = { projectId, sessionId };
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
  if (
    kind === "strategy" &&
    keys.length > 3 &&
    keys.every((k) =>
      ["kind", "projectId", "sessionId", "runtimeMode", "model", "thinkingLevel"].includes(k),
    ) &&
    validOptions(r) &&
    (!("model" in r) || text(model))
  ) {
    return {
      kind,
      ...target,
      ...(text(model) ? { model } : {}),
      ...(r.runtimeMode ? { runtimeMode: r.runtimeMode } : {}),
      ...(r.thinkingLevel ? { thinkingLevel: r.thinkingLevel } : {}),
    };
  }
}
