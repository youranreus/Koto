import type { DatabaseSync } from "node:sqlite";
import type { SubagentItem, SubagentSummary } from "@koto/protocol";
import { extractAutoSessionTitle } from "./session-title.ts";

type TitleSource = "fallback" | "nickname" | "prompt" | "structured" | "auto";
const TITLE_RANK: Record<TitleSource, number> = {
  fallback: 0,
  nickname: 1,
  prompt: 2,
  structured: 3,
  auto: 4,
};
const SUBAGENT_CONCISE_MAX_GRAPHEMES = 30;
const SUBAGENT_TITLE_MAX_GRAPHEMES = 40;
const SUBAGENT_PREVIEW_MAX_GRAPHEMES = 100;
const graphemeSegmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : undefined;

export type SubagentTitleCandidate = {
  sessionId: string;
  threadId: string;
  question: string;
};

type State = {
  summary: SubagentSummary;
  description?: string;
  partial: boolean;
  cursor: number;
  messageId?: string;
  agentName?: string;
  pendingParent?: string;
  titleSource?: TitleSource;
  structuredConcise?: boolean;
  autoTitleRequested?: boolean;
  lastToolPreview?: string;
  lastTextPreview?: string;
  lastErrorPreview?: string;
  streamPreviewBuf?: string;
};
type Anchor = Pick<
  SubagentSummary,
  "sessionId" | "turnId" | "afterSeq" | "firstChunk" | "startedAt"
>;
function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}
function str(value: unknown) {
  return typeof value === "string" ? value : undefined;
}
function splitGraphemes(text: string): string[] {
  return graphemeSegmenter
    ? Array.from(graphemeSegmenter.segment(text), (s) => s.segment)
    : Array.from(text);
}
function truncateGraphemes(text: string, maxGraphemes: number): string {
  const graphemes = splitGraphemes(text);
  if (graphemes.length <= maxGraphemes) return text;
  if (maxGraphemes <= 1) return graphemes[0] ?? "";
  return `${graphemes
    .slice(0, maxGraphemes - 1)
    .join("")
    .trimEnd()}…`;
}
function cleanLine(text: string, maxGraphemes: number): string | undefined {
  const extracted = extractAutoSessionTitle(text, Number.MAX_SAFE_INTEGER);
  if (!extracted) return undefined;
  return truncateGraphemes(extracted, maxGraphemes);
}
function formatAgentPath(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  if (!trimmed.includes("/")) return cleanLine(trimmed, SUBAGENT_TITLE_MAX_GRAPHEMES);
  const tail = trimmed
    .split("/")
    .map((part) => part.trim())
    .filter(Boolean)
    .at(-1);
  if (!tail) return undefined;
  const spaced = tail.replace(/[_-]+/g, " ").trim();
  if (!spaced) return undefined;
  const normalized = spaced.charAt(0).toUpperCase() + spaced.slice(1);
  return cleanLine(normalized, SUBAGENT_TITLE_MAX_GRAPHEMES);
}
function inferTitleSource(state: State): TitleSource {
  if (state.titleSource) return state.titleSource;
  if (state.summary.title === "子会话") return "fallback";
  return state.agentName && state.summary.title === state.agentName ? "nickname" : "prompt";
}
function isConciseStructured(raw: string, cleaned: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed || /[\r\n]/.test(trimmed) || /```/.test(trimmed)) return false;
  return splitGraphemes(cleaned).length <= SUBAGENT_CONCISE_MAX_GRAPHEMES;
}
function applyTitle(state: State, raw: string | undefined, source: TitleSource) {
  if (!raw?.trim()) return;
  const cleaned =
    source === "nickname" ? formatAgentPath(raw) : cleanLine(raw, SUBAGENT_TITLE_MAX_GRAPHEMES);
  if (!cleaned) return;
  const currentSource = inferTitleSource(state);
  if (source === "structured" && isConciseStructured(raw, cleaned)) {
    state.structuredConcise = true;
  }
  if (TITLE_RANK[source] < TITLE_RANK[currentSource]) return;
  if (source === "prompt" && currentSource === "prompt" && state.summary.title !== "子会话") {
    // Allow streaming ACP user_message_chunk updates while still in prompt stage.
    if (cleaned.length <= state.summary.title.length) return;
  }
  state.summary.title = cleaned;
  state.titleSource = source;
}
function needsAutoTitleRefinement(state: State): string | undefined {
  if (state.autoTitleRequested || state.structuredConcise) return undefined;
  if (state.titleSource === "auto") return undefined;
  if (state.summary.status !== "running" && state.summary.status !== "unknown") return undefined;
  const sourceText = state.description?.trim();
  if (sourceText) {
    const cleaned = cleanLine(sourceText, Number.MAX_SAFE_INTEGER);
    if (!cleaned) return undefined;
    const multiline = /[\r\n]/.test(sourceText);
    const longText = splitGraphemes(cleaned).length > SUBAGENT_CONCISE_MAX_GRAPHEMES;
    if (!multiline && !longText) return undefined;
    return sourceText;
  }
  // New Codex subAgentActivity encrypts the delegation prompt on the server side;
  // once the child emits its first substantive message, refine the fallback/path title.
  if (TITLE_RANK[inferTitleSource(state)] <= TITLE_RANK.nickname && state.lastTextPreview) {
    const hint = state.lastTextPreview.trim();
    if (hint.length >= 6) {
      return state.agentName ? `Task: ${state.agentName}\n${hint}` : hint;
    }
  }
  return undefined;
}
function syncPreview(state: State) {
  const status = state.summary.status;
  const candidate =
    status === "failed"
      ? (state.lastErrorPreview ?? state.lastTextPreview ?? state.lastToolPreview)
      : status === "running" || status === "unknown"
        ? (state.lastToolPreview ?? state.lastTextPreview)
        : (state.lastTextPreview ?? state.lastToolPreview);
  if (candidate && candidate.trim().toLowerCase() !== state.summary.title.trim().toLowerCase()) {
    state.summary.preview = candidate;
  } else {
    delete state.summary.preview;
  }
}

export function migrateSubagents(db: DatabaseSync) {
  db.exec(`
 CREATE TABLE IF NOT EXISTS subagents (
 session TEXT REFERENCES coding_sessions(session_id) ON DELETE CASCADE,
 thread TEXT, state TEXT NOT NULL, PRIMARY KEY(session,thread));
 CREATE TABLE IF NOT EXISTS subagent_seen (
 session TEXT,thread TEXT,identity TEXT,
 PRIMARY KEY(session,thread,identity), FOREIGN KEY(session,thread) REFERENCES subagents(session,thread) ON DELETE CASCADE);
 CREATE TABLE IF NOT EXISTS subagent_changes (
 session TEXT,thread TEXT,seq INTEGER,change TEXT NOT NULL,
 PRIMARY KEY(session,thread,seq), FOREIGN KEY(session,thread) REFERENCES subagents(session,thread) ON DELETE CASCADE);
 `);
  if (db.prepare("SELECT 1 FROM subagents LIMIT 1").get()) return;
  for (const row of db
    .prepare(
      `SELECT c.*,t.created_at FROM child_events c JOIN session_turns t ON c.turn_id=t.turn_id ORDER BY c.id`,
    )
    .iterate()) {
    projectChild(
      db,
      {
        sessionId: String(row.session_id),
        turnId: String(row.turn_id),
        startedAt: String(row.created_at),
        afterSeq: 0,
        firstChunk: 0,
      },
      String(row.thread_id),
      String(row.parent_id),
      JSON.parse(String(row.event_json)),
      { collectAutoTitle: false },
    );
  }
}

function stateFor(db: DatabaseSync, session: string, thread: string): State | undefined {
  const row = db
    .prepare("SELECT state FROM subagents WHERE session=? AND thread=?")
    .get(session, thread);
  return row ? JSON.parse(String(row.state)) : undefined;
}
function save(db: DatabaseSync, state: State) {
  db.prepare(
    "INSERT INTO subagents VALUES(?,?,?) ON CONFLICT(session,thread) DO UPDATE SET state=excluded.state",
  ).run(state.summary.sessionId, state.summary.threadId, JSON.stringify(state));
}
function change(db: DatabaseSync, state: State, item: SubagentItem, append = false) {
  // Keep individual changes below a page even when a tool sends its entire
  // output as one event. Swift decodes each page separately, so never split
  // the surrogate pair of a non-BMP character.
  const limit = 16 * 1024;
  if (item.text.length > limit) {
    let start = 0;
    while (start < item.text.length) {
      let end = Math.min(start + limit, item.text.length);
      const code = item.text.charCodeAt(end - 1);
      if (end < item.text.length && code >= 0xd800 && code <= 0xdbff) end--;
      change(db, state, { ...item, text: item.text.slice(start, end) }, append || start > 0);
      start = end;
    }
    return;
  }
  db.prepare("INSERT INTO subagent_changes VALUES(?,?,?,?)").run(
    state.summary.sessionId,
    state.summary.threadId,
    ++state.cursor,
    JSON.stringify({ ...item, append }),
  );
}

export function applySubagentAutoTitle(
  db: DatabaseSync,
  sessionId: string,
  threadId: string,
  rawTitle: string,
): boolean {
  const state = stateFor(db, sessionId, threadId);
  if (!state || state.structuredConcise || state.titleSource === "auto") return false;
  const cleaned = cleanLine(rawTitle, SUBAGENT_TITLE_MAX_GRAPHEMES);
  if (!cleaned) return false;
  state.summary.title = cleaned;
  state.titleSource = "auto";
  syncPreview(state);
  save(db, state);
  return true;
}

export function interruptRunningSubagents(
  db: DatabaseSync,
  endedAt: string,
  sessionId?: string,
): number {
  const rows = sessionId
    ? db.prepare("SELECT state FROM subagents WHERE session = ?").all(sessionId)
    : db.prepare("SELECT state FROM subagents").all();
  let updated = 0;
  for (const row of rows) {
    const state = JSON.parse(String(row.state)) as State;
    if (state.summary.status !== "running" && state.summary.status !== "unknown") continue;
    state.summary.status = "interrupted";
    state.summary.endedAt ??= endedAt;
    syncPreview(state);
    save(db, state);
    updated += 1;
  }
  return updated;
}

export type PublishedPages = Map<string, NonNullable<SubagentItem["htmlSnapshot"]>>;

// Only Codex supplies a structured MCP result together with the native
// child thread. Never infer the caller from arguments or tool output text.
export function childPage(event: unknown, thread: string, pages: PublishedPages) {
  const e = object(event);
  const p = object(e.params);
  const item = object(p.item);
  if (
    p.threadId !== thread ||
    item.type !== "mcpToolCall" ||
    item.server !== "koto" ||
    (item.tool !== "html_render" && item.tool !== "html_preview") ||
    !str(item.id)
  )
    return;
  const result = object(item.result);
  const id = str(object(result.structuredContent).snapshotId);
  const ref =
    e.method === "item/completed" &&
    item.tool === "html_render" &&
    item.status === "completed" &&
    !item.error &&
    !result.isError &&
    id
      ? pages.get(id)
      : undefined;
  // Strip source and screenshots before both event storage and projection.
  return {
    event: {
      method: e.method,
      params: {
        threadId: thread,
        item: {
          id: item.id,
          type: item.type,
          server: item.server,
          tool: item.tool,
          status: item.status,
        },
      },
    },
    ref,
  };
}

export function projectChild(
  db: DatabaseSync,
  anchor: Anchor,
  threadId: string,
  parent: string,
  event: unknown,
  options?: { collectAutoTitle?: boolean; htmlSnapshot?: SubagentItem["htmlSnapshot"] },
): SubagentTitleCandidate[] {
  const collectAutoTitle = options?.collectAutoTitle ?? true;
  const candidates: SubagentTitleCandidate[] = [];
  const { sessionId } = anchor;
  const e = object(event),
    p = object(e.params),
    native = object(p.item);
  if (native.type === "collabAgentToolCall" && Array.isArray(native.receiverThreadIds)) {
    for (const receiver of native.receiverThreadIds) {
      if (typeof receiver !== "string" || !receiver || receiver === p.threadId) continue;
      const launch =
        native.tool === undefined || native.tool === "spawnAgent" || native.tool === "spawn_agent";
      candidates.push(
        ...projectChild(
          db,
          anchor,
          receiver,
          launch ? (str(p.threadId) ?? parent) : receiver,
          {
            type: "delegate",
            prompt: launch ? native.prompt : undefined,
            ...object(object(native.agentsStates)[receiver]),
          },
          options,
        ),
      );
    }
    return candidates;
  }
  const existing = stateFor(db, sessionId, threadId);
  const state: State = existing ?? {
    summary: { ...anchor, threadId, origin: "native", title: "子会话", status: "unknown" },
    partial: false,
    cursor: 0,
    titleSource: "fallback",
  };
  if (!existing) save(db, state);
  // The first delta can precede the spawn notification. Accept the first real
  // parent, but never infer a different parent from later monitor/wait calls.
  if (!state.summary.parentThreadId && threadId !== parent) {
    const owner = stateFor(db, sessionId, parent);
    if (!owner) state.pendingParent = parent;
    let ancestor = owner;
    while (ancestor && ancestor.summary.threadId !== threadId && ancestor.summary.parentThreadId) {
      ancestor = stateFor(db, sessionId, ancestor.summary.parentThreadId);
    }
    if (owner && ancestor?.summary.threadId !== threadId) {
      delete state.pendingParent;
      state.summary.parentThreadId = parent;
      change(db, owner, { id: `child:${threadId}`, threadId, kind: "child", text: "" });
      const counted =
        db
          .prepare("INSERT OR IGNORE INTO subagent_seen VALUES(?,?,?)")
          .run(sessionId, parent, `childCount:${threadId}`).changes > 0;
      if (counted) owner.summary.childCount = (owner.summary.childCount ?? 0) + 1;
      save(db, owner);
    }
  }
  // Replacements are authoritative. Native event IDs, where available, are
  // distinct from text (a model can legitimately repeat the same token).
  function seen(identity: string) {
    return !db
      .prepare("INSERT OR IGNORE INTO subagent_seen VALUES(?,?,?)")
      .run(sessionId, threadId, identity).changes;
  }
  if (typeof e.uuid === "string" && seen(`uuid:${e.uuid}`)) return candidates;
  // Claude delivers nested tool results on the caller's user message.
  // Only results matching an established delegation belong to the child.
  const message = object(e.message);
  let projected = e;
  if (Array.isArray(message.content)) {
    const content = message.content.filter((raw) => {
      const block = object(raw);
      const id = str(block.tool_use_id);
      if (
        block.type !== "tool_result" ||
        !id ||
        stateFor(db, sessionId, id)?.summary.parentThreadId !== threadId
      )
        return true;
      candidates.push(...projectChild(db, anchor, id, threadId, block, options));
      return false;
    });
    projected = { ...e, message: { ...message, content } };
  }
  normalize(
    projected,
    state,
    (item, append) => {
      // Replayed starts and completions must never replace a published
      // page with an empty tool record or append a second display.
      if (item.kind === "tool" && native.type === "mcpToolCall") {
        const identity = `published:${item.id}`;
        if (options?.htmlSnapshot) {
          if (seen(identity) || seen(`snapshot:${options.htmlSnapshot.snapshotId}`)) return;
        } else if (
          db
            .prepare("SELECT 1 FROM subagent_seen WHERE session=? AND thread=? AND identity=?")
            .get(sessionId, threadId, identity)
        )
          return;
      }
      if (item.kind === "tool" && options?.htmlSnapshot) {
        item = { ...item, htmlSnapshot: options.htmlSnapshot, title: options.htmlSnapshot.title };
      }
      const key = `final:${item.id}`;
      if (
        append &&
        db
          .prepare("SELECT 1 FROM subagent_seen WHERE session=? AND thread=? AND identity=?")
          .get(sessionId, threadId, key)
      )
        return;
      if (e.method === "item/completed" || e.type === "assistant") seen(key);
      const isToolResult = item.id.startsWith("result:");
      if (
        (item.kind === "tool" || item.kind === "diff") &&
        !isToolResult &&
        !seen(`step:${item.id}`)
      ) {
        state.summary.stepCount = (state.summary.stepCount ?? 0) + 1;
      }
      if ((item.kind === "tool" || item.kind === "diff") && !isToolResult) {
        const argPreview = cleanLine(item.text, 64);
        const label = item.title?.trim() || "工具调用";
        const toolPreview = cleanLine(
          argPreview && argPreview !== label ? `${label} · ${argPreview}` : label,
          SUBAGENT_PREVIEW_MAX_GRAPHEMES,
        );
        if (toolPreview) state.lastToolPreview = toolPreview;
      } else if (item.kind === "text") {
        if (append) {
          const nextBuf = ((state.streamPreviewBuf ?? "") + item.text).slice(0, 400);
          state.streamPreviewBuf = nextBuf;
          const preview = cleanLine(nextBuf, SUBAGENT_PREVIEW_MAX_GRAPHEMES);
          if (preview) state.lastTextPreview = preview;
        } else {
          delete state.streamPreviewBuf;
          const preview = cleanLine(item.text, SUBAGENT_PREVIEW_MAX_GRAPHEMES);
          if (preview) state.lastTextPreview = preview;
        }
      } else if (item.kind === "error") {
        const preview = cleanLine(item.text, SUBAGENT_PREVIEW_MAX_GRAPHEMES);
        if (preview) state.lastErrorPreview = preview;
      }
      change(db, state, item, append);
    },
    anchor.startedAt,
  );
  if (!existing) {
    const waiting = db
      .prepare(
        "SELECT state FROM subagents WHERE session=? AND json_extract(state,'$.pendingParent')=? ORDER BY rowid",
      )
      .all(sessionId, threadId);
    for (const row of waiting) {
      const child: State = JSON.parse(String(row.state));
      let ancestor: State | undefined = state;
      while (
        ancestor?.summary.parentThreadId &&
        ancestor.summary.threadId !== child.summary.threadId
      )
        ancestor = stateFor(db, sessionId, ancestor.summary.parentThreadId);
      if (ancestor?.summary.threadId === child.summary.threadId) continue;
      delete child.pendingParent;
      child.summary.parentThreadId = threadId;
      change(db, state, {
        id: `child:${child.summary.threadId}`,
        kind: "child",
        threadId: child.summary.threadId,
        text: "",
      });
      if (!seen(`childCount:${child.summary.threadId}`)) {
        state.summary.childCount = (state.summary.childCount ?? 0) + 1;
      }
      save(db, child);
    }
  }
  syncPreview(state);
  if (collectAutoTitle) {
    const question = needsAutoTitleRefinement(state);
    if (question) {
      state.autoTitleRequested = true;
      candidates.push({ sessionId, threadId, question });
    }
  }
  save(db, state);
  return candidates;
}

function normalize(
  e: Record<string, unknown>,
  state: State,
  emit: (item: SubagentItem, append?: boolean) => void,
  at: string,
) {
  const p = object(e.params),
    native = object(p.item),
    turn = object(p.turn);
  const summary = state.summary;
  const threadObj = object(p.thread);
  const nickname =
    str(p.threadName) ||
    str(threadObj.agentNickname) ||
    str(e.agentNickname) ||
    str(threadObj.agentPath) ||
    str(e.agentPath);
  if (nickname?.trim()) {
    const formatted = formatAgentPath(nickname);
    if (formatted) state.agentName = formatted;
    applyTitle(state, nickname, "nickname");
  }
  if (!state.description && native.type === "userMessage" && Array.isArray(native.content)) {
    const task = native.content
      .map((part) => str(object(part).text))
      .filter(Boolean)
      .join("\n")
      .trim();
    if (task) {
      state.description = task;
      applyTitle(state, task, "prompt");
    }
  }
  const itemId = str(p.itemId) ?? str(native.id) ?? String(state.cursor + 1);
  const status = str(turn.status) ?? (e.sessionUpdate ? undefined : str(e.status)) ?? str(e.type);
  if (status === "failed" || status === "errored" || status === "error") summary.status = "failed";
  else if (
    status === "interrupted" ||
    status === "cancelled" ||
    status === "stopped" ||
    status === "shutdown" ||
    status === "shutdownRequested"
  )
    summary.status = "interrupted";
  else if (status === "completed") summary.status = "completed";
  else if (!summary.endedAt) summary.status = "running";
  if (summary.status !== "running") summary.endedAt ??= at;
  // Thread metadata carries no transcript item. Unknown content still sets partial below.
  switch (e.method) {
    case "thread/started":
    case "thread/status/changed":
    case "thread/name/updated":
    case "thread/tokenUsage/updated":
    case "thread/closed":
    case "item/reasoning/summaryPartAdded":
      return;
  }
  if (e.method === "turn/completed") {
    const error = str(object(turn.error).message);
    if (error) emit({ id: `error:${itemId}`, kind: "error", text: error });
    return;
  }
  // ACP can split the initial user message across chunks. Later turns must
  // never replace the original delegation.
  if (e.sessionUpdate === "user_message_chunk") {
    const text = str(object(e.content).text);
    if (text && state.cursor === 0) {
      state.description = (state.description ?? "") + text;
      if (state.description.trim()) applyTitle(state, state.description, "prompt");
    }
    return;
  }
  if (e.type === "delegate") {
    describe(state, e);
    if (typeof e.message === "string") emit({ id: "codex:result", kind: "text", text: e.message });
    return;
  }
  if (
    (e.type === "completed" || e.type === "interrupted" || e.type === "failed") &&
    Object.keys(e).length <= 2
  ) {
    return;
  }
  if (e.method === "turn/started") {
    summary.status = "running";
    delete summary.endedAt;
    return;
  }
  if (e.method === "turn/diff/updated" && typeof p.diff === "string") {
    emit({ id: `diff:${String(p.turnId ?? "")}`, kind: "diff", text: p.diff });
    return;
  }
  if (typeof p.delta === "string") {
    const kind =
      e.method === "item/agentMessage/delta"
        ? "text"
        : String(e.method).includes("reasoning")
          ? "thinking"
          : "tool";
    emit({ id: `${kind}:${itemId}`, kind, text: p.delta }, true);
    return;
  }
  if (typeof native.type === "string") {
    if (native.type === "agentMessage") {
      if (typeof native.text === "string")
        emit({ id: `text:${itemId}`, kind: "text", text: native.text });
    } else if (native.type === "reasoning") {
      const parts = [native.summary, native.content]
        .flat()
        .filter((v) => typeof v === "string" && v.length);
      if (parts.length)
        emit({ id: `thinking:${itemId}`, kind: "thinking", text: parts.join("\n") });
    } else if (native.type !== "userMessage") {
      const kind = native.type === "fileChange" ? "diff" : "tool";
      emit({
        id: `${kind}:${itemId}`,
        kind,
        title: toolTitle(native.type),
        text: format(native),
      });
    }
    return;
  }
  const tool = object(e.toolCall),
    result = object(tool.result),
    message = object(e.message),
    stream = object(e.event);
  if (e.type === "tool_use" || tool.type === "task") {
    describe(state, object(e.input ?? tool.args));
    if (e.type === "tool-call-completed") {
      const value = object(result.value);
      if (!value.isBackground) {
        summary.status = result.status === "success" ? "completed" : "failed";
        summary.endedAt = at;
      }
      if (tool.result) {
        const finalText = str(value.resultSuffix)?.trim() || format(tool.result).trim();
        if (finalText) emit({ id: "final", kind: "text", text: finalText });
      }
    }
    return;
  }
  if (e.type === "tool_result") {
    summary.status = e.is_error ? "failed" : "completed";
    summary.endedAt = at;
    if (e.content) emit({ id: "final", kind: "text", text: format(e.content) });
    return;
  }
  if (e.type === "system") {
    describe(state, e);
    if (typeof e.summary === "string")
      emit({
        id: e.subtype === "task_notification" ? "final" : "progress",
        kind: "text",
        text: e.summary,
      });
    else state.partial = true;
    return;
  }
  if (e.type === "stream_event") {
    if (stream.type === "message_start")
      state.messageId = str(object(stream.message).id) ?? String(state.cursor + 1);
    const delta = object(stream.delta);
    const text = str(delta.text) ?? str(delta.thinking);
    if (text)
      emit(
        {
          id: `block:${state.messageId}:${String(stream.index)}`,
          kind: delta.thinking ? "thinking" : "text",
          text,
        },
        true,
      );
    const block = object(stream.content_block);
    if (block.type === "tool_use" && block.name !== "Agent" && block.name !== "Task")
      emit({
        id: `tool:${String(block.id)}`,
        kind: "tool",
        title: toolTitle(block.name),
        text: format(block.input),
      });
    return;
  }
  if (Array.isArray(message.content)) {
    for (const [index, raw] of message.content.entries()) {
      const block = object(raw);
      const id = `block:${String(message.id ?? state.messageId)}:${index}`;
      if (block.type === "text" || block.type === "thinking")
        emit({ id, kind: block.type, text: format(block.text ?? block.thinking) });
      else if (block.type === "tool_use" && block.name !== "Agent" && block.name !== "Task")
        emit({
          id: `tool:${String(block.id)}`,
          kind: "tool",
          title: toolTitle(block.name),
          text: format(block.input),
        });
      else if (block.type === "tool_result")
        emit({
          id: `result:${String(block.tool_use_id)}`,
          kind: "tool",
          title: "工具结果",
          text: format(block.content),
        });
    }
    return;
  }
  if (
    e.sessionUpdate === "agent_message_chunk" ||
    e.sessionUpdate === "agent_thought_chunk" ||
    e.type === "text-delta" ||
    e.type === "thinking-delta"
  ) {
    const kind =
      e.type === "thinking-delta" || e.sessionUpdate === "agent_thought_chunk"
        ? "thinking"
        : "text";
    const text = str(e.text) ?? str(object(e.content).text);
    if (text)
      emit(
        {
          id: `${kind}:${String(e.messageId ?? object(e._meta).messageId ?? state.messageId ?? 0)}`,
          kind,
          text,
        },
        true,
      );
    return;
  }
  if (e.toolCall || e.toolCallId) {
    describe(state, object(e.input ?? tool.args ?? e));
    state.messageId = String(state.cursor + 1);
    emit({
      id: `tool:${String(e.callId ?? e.toolCallId)}`,
      kind: e.kind === "edit" ? "diff" : "tool",
      title: toolTitle(e.kind ?? tool.type),
      text: format(e.toolCall ?? e),
    });
    return;
  }
  if (typeof e.text === "string") emit({ id: str(e.id) || itemId, kind: "text", text: e.text });
  state.partial = true;
}

function describe(state: State, input: Record<string, unknown>) {
  const prompt = (str(input.prompt) ?? str(input.Prompt) ?? str(input.brief))?.trim();
  const structured = (
    str(input.description) ??
    str(input.Role) ??
    str(input.role) ??
    str(input.title)
  )?.trim();
  const description = prompt || structured;
  if (description && (prompt || !state.description)) state.description = description;
  if (structured) {
    applyTitle(state, structured, "structured");
  } else if (prompt) {
    applyTitle(state, prompt, "prompt");
  } else if (TITLE_RANK[inferTitleSource(state)] <= TITLE_RANK.nickname) {
    const summary = str(input.summary)?.trim();
    if (summary) applyTitle(state, summary, "prompt");
  }
}
function toolTitle(type: unknown) {
  switch (type) {
    case "commandExecution":
    case "Bash":
    case "execute":
    case "shell":
    case "run_command":
      return "执行命令";
    case "Read":
    case "read":
    case "read_file":
      return "读取文件";
    case "fileChange":
    case "Edit":
    case "Write":
    case "edit":
    case "edit_file":
    case "write_file":
      return "文件变更";
    case "Grep":
    case "Glob":
    case "search":
      return "搜索文件";
    case "webSearch":
    case "WebSearch":
    case "search_web":
      return "搜索网页";
    case "sleep":
      return "等待";
    default:
      return "工具调用";
  }
}
function format(value: unknown): string {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map((v) => str(object(v).text) ?? format(v)).join("\n");
  const data = object(value);
  const parts = [
    "command",
    "path",
    "file_path",
    "filePath",
    "query",
    "pattern",
    "description",
    "args",
    "arguments",
    "input",
    "changes",
    "diff",
    "old_string",
    "new_string",
    "text",
    "content",
    "aggregatedOutput",
    "output",
    "stdout",
    "stderr",
    "result",
    "value",
    "resultSuffix",
    "message",
    "error",
    "rawOutput",
  ]
    .map((key) => formatField(data[key]))
    .filter(Boolean);
  if (
    data.type === "sleep" &&
    typeof data.durationMs === "number" &&
    Number.isFinite(data.durationMs) &&
    data.durationMs > 0
  ) {
    parts.push(`${Math.max(1, Math.round(data.durationMs / 1000))} 秒`);
  }
  if (typeof data.exitCode === "number" && data.exitCode !== 0)
    parts.push(`退出码 ${data.exitCode}`);
  return parts.join("\n");
}
function formatField(value: unknown): string {
  return value === undefined || value === null ? "" : format(value);
}
export function readSubagents(
  db: DatabaseSync,
  epochId: string,
  params: {
    sessionId: string;
    threadId?: string | undefined;
    after: number;
    epochId?: string | undefined;
  },
) {
  const { sessionId, threadId } = params;
  if (!threadId)
    return {
      summaries: db
        .prepare("SELECT state FROM subagents WHERE session=? ORDER BY rowid")
        .all(sessionId)
        .map((r) => (JSON.parse(String(r.state)) as State).summary),
    };
  const state = stateFor(db, sessionId, threadId);
  if (!state) return;
  const after = epochId === params.epochId && params.after <= state.cursor ? params.after : 0;
  const changes: unknown[] = [];
  let gap = false;
  let bytes = 0;
  for (const row of db
    .prepare(
      "SELECT seq,change FROM subagent_changes WHERE session=? AND thread=? AND seq>? ORDER BY seq LIMIT 256",
    )
    .iterate(sessionId, threadId, after)) {
    // Return only the contiguous prefix. Poll again at the gap, never skip it.
    if (Number(row.seq) !== after + changes.length + 1) {
      gap = true;
      break;
    }
    changes.push(JSON.parse(String(row.change)));
    bytes += Buffer.byteLength(String(row.change));
    if (bytes >= 128 * 1024) break;
  }
  const cursor = after + changes.length;
  if (cursor < state.cursor && !changes.length) gap = true;
  return {
    summary: state.summary,
    ...(state.description ? { description: state.description } : {}),
    partial: gap || state.partial || !cursor,
    ...(gap ? { gap: true } : {}),
    epochId,
    after,
    cursor,
    changes,
    more: !gap && cursor < state.cursor,
  };
}
