import type { TerminalFrame, TerminalRequest } from "./terminal-access.ts";

// Match xterm 6's DSR, CPR, device attributes and RGB reports. The preload
// has no cursor state, so accept only bounded coordinates for a pending CPR.
type Match = (data: string) => boolean;
const queries = new Map<string, Match>();
const prefixes = new Set<string>();
function register(query: string, match: Match) {
  queries.set(query, match);
  for (let i = 1; i < query.length; i++) prefixes.add(query.slice(0, i));
}
register("\x1b[5n", (data) => data === "\x1b[0n");
for (const prefix of ["", "?"]) {
  const start = `\x1b[${prefix}`;
  register(`${start}6n`, (data) => {
    if (!data.startsWith(start)) return false;
    const match = /^([1-9]\d{0,2});([1-9]\d{0,3})R$/.exec(data.slice(start.length));
    return !!match && Number(match[1]) <= 500 && Number(match[2]) <= 1001;
  });
}
for (const param of ["", "0"]) {
  register(`\x1b[${param}c`, (data) => data === "\x1b[?1;2c");
  register(`\x1b[>${param}c`, (data) => data === "\x1b[>0;276;0c");
}
for (const id of [10, 11, 12]) {
  const start = `\x1b]${id};`;
  for (const end of ["\x07", "\x1b\\"]) {
    register(
      `${start}?${end}`,
      (data) =>
        data.startsWith(start) &&
        data.endsWith("\x1b\\") &&
        /^rgb:[0-9a-f]{4}\/[0-9a-f]{4}\/[0-9a-f]{4}$/i.test(data.slice(start.length, -2)),
    );
  }
}
type Input = Extract<TerminalRequest, { kind: "input" }>;
function key({ targetKey, sessionId, scope, id }: TerminalFrame | Input) {
  return JSON.stringify([targetKey, sessionId, scope, id]);
}
interface Pending {
  tail: string;
  expires: number;
  replies: { match: Match; expires: number; batch: symbol }[];
}
const pending = new Map<string, Pending>();
const decoder = new TextDecoder("utf-8", { ignoreBOM: true });

export function observeTerminalOutput(frame: TerminalFrame) {
  const id = key(frame);
  const state = pending.get(id) ?? { tail: "", expires: 0, replies: [] };
  const now = performance.now();
  if (now >= state.expires) state.tail = "";
  if (!state.tail && !frame.data.includes(27)) return;
  const batch = Symbol();
  const text = state.tail + decoder.decode(frame.data);
  state.tail = "";
  state.expires = now + 1000;
  state.replies = state.replies.filter((item) => item.expires > now);
  // Retain only an incomplete query across frames, including a split OSC terminator.
  for (let i = text.indexOf("\x1b"); i >= 0; i = text.indexOf("\x1b", i + 1)) {
    if (state.replies.length >= 64) break;
    let end = i + 1;
    while (end < text.length && prefixes.has(text.slice(i, end))) end++;
    const query = text.slice(i, end);
    const match = queries.get(query);
    if (match) state.replies.push({ match, expires: state.expires, batch });
    else if (prefixes.has(query)) {
      state.tail = query;
      break;
    }
  }
  pending.delete(id);
  if (state.tail || state.replies.length) pending.set(id, state);
  if (pending.size > 64) pending.delete(pending.keys().next().value ?? "");
  // A hidden or unmounted screen consumes output without sending an answer.
  // Never carry its permissions into a later activation.
  return () => {
    state.replies = state.replies.filter((item) => item.batch !== batch);
    if (!state.replies.length && !state.tail && pending.get(id) === state) pending.delete(id);
  };
}

export function consumeTerminalReply(request: Input) {
  if (request.binary || !request.data.startsWith("\x1b")) return false;
  const state = pending.get(key(request));
  if (!state) return false;
  const now = performance.now();
  const index = state.replies.findIndex(
    ({ match, expires }) => expires > now && match(request.data),
  );
  if (index < 0) return false;
  state.replies.splice(index, 1);
  return true;
}
