import type { FileTarget } from "./file-access.ts";

export const terminalChannel = "desktop:terminal";
export const terminalConsumed = "desktop:terminal-consumed";
export const terminalData = "desktop:terminal-data";
export type RunAction = { name: string; command: string; directory: string };
export type Script = RunAction & { id: string; custom: boolean };
export type TerminalIntent =
  | { kind: "open" | "toggle" | "scripts" }
  | { kind: "restore" | "select" | "close" | "restart" | "run" | "remove"; id: string }
  | { kind: "save" | "custom"; action: RunAction }
  | { kind: "resize"; id: string; cols: number; rows: number }
  | { kind: "link"; id: string; url: string }
  | { kind: "input"; id: string; data: string; binary?: true }
  | { kind: "dock"; dock: "bottom" | "right" };
export type TerminalRequest = FileTarget & TerminalIntent;
export type TerminalFrame = FileTarget & {
  id: string;
  data: Uint8Array;
  replay?: { cols: number; rows: number };
};
export type TerminalBridge = (input: TerminalRequest) => Promise<Script[] | undefined>;
export function terminalGesture(r: TerminalRequest) {
  return JSON.stringify([
    r.targetKey,
    r.sessionId,
    r.scope,
    r.kind === "link" ? "input" : r.kind,
    "id" in r ? r.id : null,
    r.kind === "dock" ? r.dock : null,
    ...("action" in r ? [r.action.name, r.action.command, r.action.directory] : []),
  ]);
}
function text(s: unknown): s is string {
  return typeof s === "string" && !!s.trim() && s.length <= 4096 && !/[\p{Cc}]/u.test(s);
}
export function validAction(a: RunAction) {
  return (
    a &&
    typeof a === "object" &&
    Object.keys(a).length === 3 &&
    text(a.name) &&
    typeof a.command === "string" &&
    !!a.command.trim() &&
    a.command.length <= 32768 &&
    !a.command.includes("\0") &&
    (a.directory === "" || text(a.directory))
  );
}
export function parseTerminal(args: unknown[]): TerminalRequest {
  const r = args[0] as TerminalRequest;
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
    const n = Object.keys(r).length;
    if (["open", "toggle", "scripts"].includes(r.kind) && n === 4) return r;
    if (r.kind === "dock" && n === 5 && (r.dock === "bottom" || r.dock === "right")) return r;
    if ((r.kind === "save" || r.kind === "custom") && n === 5 && validAction(r.action)) return r;
    if ("id" in r && text(r.id)) {
      if (r.kind === "link" && n === 6 && text(r.url) && /^https?:\/\//i.test(r.url)) return r;
      if (["restore", "select", "close", "restart", "run", "remove"].includes(r.kind) && n === 5)
        return r;
      if (
        r.kind === "resize" &&
        n === 7 &&
        Number.isInteger(r.cols) &&
        r.cols >= 2 &&
        r.cols <= 1000 &&
        Number.isInteger(r.rows) &&
        r.rows >= 1 &&
        r.rows <= 500
      )
        return r;
      if (
        r.kind === "input" &&
        typeof r.data === "string" &&
        r.data.length > 0 &&
        r.data.length <= 262144 &&
        ("binary" in r ? n === 7 && r.binary === true : n === 6)
      )
        return r;
    }
  }
  throw Error("拒绝访问");
}
