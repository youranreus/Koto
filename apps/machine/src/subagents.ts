import type { DatabaseSync } from "node:sqlite";
import type { SubagentItem, SubagentSummary } from "@koto/protocol";

type State = {
  summary: SubagentSummary;
  description?: string;
  partial: boolean;
  cursor: number;
  messageId?: string;
  agentName?: string;
  pendingParent?: string;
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

export function projectChild(
  db: DatabaseSync,
  anchor: Anchor,
  threadId: string,
  parent: string,
  event: unknown,
) {
  const { sessionId } = anchor;
  const e = object(event),
    p = object(e.params),
    native = object(p.item);
  if (native.type === "collabAgentToolCall" && Array.isArray(native.receiverThreadIds)) {
    for (const receiver of native.receiverThreadIds) {
      if (typeof receiver !== "string" || !receiver || receiver === p.threadId) continue;
      const launch =
        native.tool === undefined || native.tool === "spawnAgent" || native.tool === "spawn_agent";
      projectChild(db, anchor, receiver, launch ? (str(p.threadId) ?? parent) : receiver, {
        type: "delegate",
        prompt: launch ? native.prompt : undefined,
        ...object(object(native.agentsStates)[receiver]),
      });
    }
    return;
  }
  const existing = stateFor(db, sessionId, threadId);
  const state: State = existing ?? {
    summary: { ...anchor, threadId, title: "子会话", status: "unknown" },
    partial: false,
    cursor: 0,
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
  if (typeof e.uuid === "string" && seen(`uuid:${e.uuid}`)) return;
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
      projectChild(db, anchor, id, threadId, block);
      return false;
    });
    projected = { ...e, message: { ...message, content } };
  }
  normalize(
    projected,
    state,
    (item, append) => {
      const key = `final:${item.id}`;
      if (
        append &&
        db
          .prepare("SELECT 1 FROM subagent_seen WHERE session=? AND thread=? AND identity=?")
          .get(sessionId, threadId, key)
      )
        return;
      if (e.method === "item/completed" || e.type === "assistant") seen(key);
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
      save(db, child);
    }
  }
  save(db, state);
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
  const name = str(p.threadName) || str(object(p.thread).agentNickname) || str(e.agentNickname);
  if (name?.trim()) {
    state.agentName = shortTitle(name);
    summary.title = state.agentName;
  }
  if (!state.description && native.type === "userMessage" && Array.isArray(native.content)) {
    const task = native.content
      .map((part) => str(object(part).text))
      .filter(Boolean)
      .join("\n")
      .trim();
    if (task) {
      state.description = task;
      if (summary.title === "子会话") summary.title = shortTitle(task);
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
      if (!state.agentName && state.description.trim())
        summary.title = shortTitle(state.description);
    }
    return;
  }
  if (e.type === "delegate") {
    describe(state, e);
    if (typeof e.message === "string") emit({ id: "codex:result", kind: "text", text: e.message });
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
      if (tool.result)
        emit({ id: "final", kind: "text", text: str(value.resultSuffix) || format(tool.result) });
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

function shortTitle(text: string) {
  return Array.from(text.trim().split("\n")[0] ?? "")
    .slice(0, 80)
    .join("");
}

function describe(state: State, input: Record<string, unknown>) {
  const prompt = str(input.prompt)?.trim();
  const description = prompt || str(input.description)?.trim();
  if (description && (prompt || !state.description)) state.description = description;
  const title =
    str(input.description)?.trim() ||
    description?.trim() ||
    (state.summary.title === "子会话" ? str(input.summary)?.trim() : undefined);
  if (title && !state.agentName) state.summary.title = shortTitle(title);
}
function toolTitle(type: unknown) {
  switch (type) {
    case "commandExecution":
    case "Bash":
    case "execute":
    case "shell":
      return "执行命令";
    case "Read":
    case "read":
      return "读取文件";
    case "fileChange":
    case "Edit":
    case "Write":
    case "edit":
      return "文件变更";
    case "Grep":
    case "Glob":
    case "search":
      return "搜索文件";
    case "webSearch":
    case "WebSearch":
      return "搜索网页";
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
  let bytes = 0;
  for (const row of db
    .prepare(
      "SELECT seq,change FROM subagent_changes WHERE session=? AND thread=? AND seq>? ORDER BY seq LIMIT 256",
    )
    .iterate(sessionId, threadId, after)) {
    if (Number(row.seq) !== after + changes.length + 1) throw Error("subagent_gap");
    changes.push(JSON.parse(String(row.change)));
    bytes += Buffer.byteLength(String(row.change));
    if (bytes >= 128 * 1024) break;
  }
  const cursor = after + changes.length;
  return {
    summary: state.summary,
    ...(state.description ? { description: state.description } : {}),
    partial: state.partial || !cursor,
    epochId,
    after,
    cursor,
    changes,
    more: cursor < state.cursor,
  };
}
