import type { WorkspaceDiff } from "@koto/client-core";
import { type FileTarget, workspacePath } from "./file-access.ts";

export const diffChannel = "desktop:workspace-diff";
export type ReviewSummary = Awaited<ReturnType<WorkspaceDiff["summary"]>>;
export type ReviewPatch = Awaited<ReturnType<WorkspaceDiff["patch"]>>;
export type ChangeScope = ReviewPatch["scope"];
export type WriteChange =
  | { kind: "file"; reviewId: string; path: string; action: "stage" | "unstage" }
  | { kind: "file"; reviewId: string; path: string; action: "discard"; confirmed: true }
  | {
      kind: "commit";
      reviewId: string;
      message: string;
      stageAll: boolean;
      push: boolean;
      confirmed: true;
    };
export type DiffIntent =
  | { kind: "inline"; path: string; diffHash: string }
  | { kind: "summary"; baseRef?: string }
  | { kind: "check"; reviewId: string }
  | { kind: "close"; reviewId: string }
  | { kind: "validate"; reviewId: string; path: string; range: ChangeScope }
  | { kind: "patch"; reviewId: string; path: string; range: ChangeScope; context: boolean }
  | WriteChange;
export type DiffRequest = FileTarget & DiffIntent;
export type DiffResult =
  | { kind: "summary"; summary: ReviewSummary; reviewId: string; notice?: string }
  | { kind: "patch"; patch: ReviewPatch }
  | { kind: "validated" }
  | { kind: "closed" }
  | { kind: "error"; message: string };
export type DiffBridge = (input: DiffRequest) => Promise<DiffResult>;
function text(value: unknown): value is string {
  return (
    typeof value === "string" && !!value.trim() && value.length <= 4096 && !/[\p{Cc}]/u.test(value)
  );
}
export function parseDiffRequest(args: unknown[]): DiffRequest {
  const r = args[0] as DiffRequest;
  if (
    args.length === 1 &&
    r &&
    typeof r === "object" &&
    !Array.isArray(r) &&
    text(r.targetKey) &&
    text(r.sessionId) &&
    text(r.scope) &&
    /^[a-f0-9]{64}$/.test(r.scope)
  ) {
    const count = Object.keys(r).length;
    if (r.kind === "summary") {
      if (
        "baseRef" in r ? count === 5 && text(r.baseRef) && !r.baseRef.startsWith("-") : count === 4
      )
        return r;
    } else if (r.kind === "inline") {
      if (count === 6 && workspacePath(r.path) && text(r.diffHash)) return r;
    } else if (text(r.reviewId)) {
      switch (r.kind) {
        case "check":
        case "close":
          if (count === 5) return r;
          break;
        case "validate":
          if (
            count === 7 &&
            workspacePath(r.path) &&
            ["staged", "unstaged", "all"].includes(r.range)
          )
            return r;
          break;
        case "patch":
          if (
            count === 8 &&
            workspacePath(r.path) &&
            typeof r.context === "boolean" &&
            ["staged", "unstaged", "all"].includes(r.range)
          )
            return r;
          break;
        case "file":
          if (
            workspacePath(r.path) &&
            ((count === 7 && (r.action === "stage" || r.action === "unstage")) ||
              (count === 8 && r.action === "discard" && r.confirmed === true))
          )
            return r;
          break;
        case "commit":
          if (
            count === 9 &&
            typeof r.message === "string" &&
            r.message.trim() &&
            r.message.length <= 16384 &&
            !r.message.includes("\0") &&
            typeof r.stageAll === "boolean" &&
            typeof r.push === "boolean" &&
            r.confirmed === true
          )
            return r;
      }
    }
  }
  throw Error("拒绝访问");
}
export function gitGesture(r: FileTarget & WriteChange) {
  return JSON.stringify([
    r.targetKey,
    r.sessionId,
    r.scope,
    r.reviewId,
    r.kind,
    ...(r.kind === "file" ? [r.path, r.action] : [r.message, r.stageAll, r.push]),
  ]);
}
