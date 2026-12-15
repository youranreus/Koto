import type { TerminalFrame, TerminalRequest } from "./terminal-access.ts";

// DSR, CPR and device attributes as emitted by xterm 6. The preload has no
// cursor state, so accept only bounded coordinates for a pending CPR query.
const responses = new Map([
  ["5n", /^0n$/],
  ["6n", /^([1-9]\d{0,2});([1-9]\d{0,3})R$/],
  ["?6n", /^\?([1-9]\d{0,2});([1-9]\d{0,3})R$/],
  ["c", /^\?1;2c$/],
  [">c", /^>0;276;0c$/],
]);
type Input = Extract<TerminalRequest, { kind: "input" }>;
function key({ targetKey, sessionId, scope, id }: TerminalFrame | Input) {
  return JSON.stringify([targetKey, sessionId, scope, id]);
}
interface Pending {
  tail: string;
  expires: number;
  replies: { pattern: RegExp; expires: number }[];
}
const pending = new Map<string, Pending>();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

export function observeTerminalOutput(frame: TerminalFrame) {
  const id = key(frame);
  const state = pending.get(id) ?? { tail: "", expires: 0, replies: [] };
  const now = performance.now();
  if (now >= state.expires) state.tail = "";
  if (!state.tail && !frame.data.includes(27)) return;
  const text = state.tail + decoder.decode(frame.data);
  const last = text.lastIndexOf("\x1b");
  // A frame can split a query anywhere, including just after ESC.
  const suffix = last >= 0 && text.length - last <= 4 ? text.slice(last + 1) : undefined;
  state.tail =
    suffix !== undefined && /^(?:\[(?:[056?]|\?6|>0?)?)?$/.test(suffix) ? text.slice(last) : "";
  state.expires = now + 1000;
  state.replies = state.replies.filter((item) => item.expires > now);
  for (const match of text.matchAll(/\[(5n|\??6n|>?0?c)/g)) {
    if (text[match.index - 1] !== "\x1b") continue;
    if (state.replies.length >= 64) break;
    const pattern = responses.get(match[1]?.replace("0", "") ?? "");
    if (pattern) state.replies.push({ pattern, expires: now + 1000 });
  }
  pending.delete(id);
  if (state.tail || state.replies.length) pending.set(id, state);
  if (pending.size > 64) pending.delete(pending.keys().next().value ?? "");
}

export function consumeTerminalReply(request: Input) {
  if (request.binary || !request.data.startsWith("\x1b[")) return false;
  const state = pending.get(key(request));
  if (!state) return false;
  const now = performance.now();
  const index = state.replies.findIndex(({ pattern, expires }) => {
    if (expires <= now) return false;
    const match = pattern.exec(request.data.slice(2));
    return !!match && (!match[1] || (Number(match[1]) <= 500 && Number(match[2]) <= 1001));
  });
  if (index < 0) return false;
  state.replies.splice(index, 1);
  return true;
}
