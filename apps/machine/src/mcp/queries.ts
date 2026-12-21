import { createHmac, randomBytes } from "node:crypto";
import type { CodingSession, Project } from "@koto/protocol";
import type { MachineStore } from "../store.ts";

export function canReadAllProjects(caller: CodingSession) {
  return (
    caller.origin === "user" &&
    !caller.sourceMindSessionId &&
    !caller.sourceDispatchProposalId &&
    !caller.handoffFromSessionId &&
    !caller.handoffSource
  );
}

function unavailable(): never {
  throw new Error("找不到可访问的项目或会话");
}
function projectInfo({ projectId, name, rootPath, defaultBranch }: Project) {
  return {
    projectId,
    name: name.slice(0, 256),
    rootPath: rootPath.slice(0, 1024),
    defaultBranch: defaultBranch?.slice(0, 256),
  };
}
type Header = Pick<CodingSession, "sessionId" | "projectId" | "title" | "status" | "updatedAt">;
function info({ sessionId, projectId, title, status, updatedAt }: Header, project: Project) {
  return {
    sessionId,
    projectId,
    projectName: project.name.slice(0, 256),
    title: title.slice(0, 256),
    status,
    updatedAt,
  };
}
function match(
  store: MachineStore,
  session: Header,
  project: Project,
  query: string,
  budget: { messages: number; chars: number },
  afterSeq?: number,
) {
  function snippet(text: string) {
    const index = text.toLowerCase().indexOf(query);
    if (index >= 0) return text.slice(Math.max(0, index - 60), index + query.length + 100);
  }
  for (const text of [project.name, session.title]) {
    const hit = snippet(text);
    if (hit) return { snippet: hit, timestamp: session.updatedAt };
  }
  for (const { payload, timestamp, seq } of store.transcript(session.sessionId, false, afterSeq)) {
    if (budget.messages-- <= 0 || budget.chars <= 0) return { afterSeq: seq - 1 };
    if (typeof payload.text !== "string") continue;
    budget.chars -= payload.text.length;
    const hit = snippet(payload.text);
    if (hit) return { snippet: hit, timestamp };
  }
}

const cursorKey = randomBytes(32);
type Position = { id?: string; afterSeq?: number; offset?: number };
function pagination(
  caller: CodingSession,
  name: string,
  { cursor, ...args }: Record<string, unknown>,
) {
  const scope = JSON.stringify([
    caller.machineId,
    caller.projectId,
    caller.sessionId,
    canReadAllProjects(caller),
    name,
    Object.keys(args)
      .sort()
      .map((k) => [k, args[k]]),
  ]);
  const sign = (body: string) =>
    createHmac("sha256", cursorKey).update(scope).update(body).digest("base64url");
  function next(position: Position) {
    const body = Buffer.from(JSON.stringify(position)).toString("base64url");
    return `${body}.${sign(body)}`;
  }
  let position: Position = {};
  if (typeof cursor === "string") {
    const body = cursor.split(".")[0];
    if (!body || cursor !== `${body}.${sign(body)}`) invalid();
    position = JSON.parse(Buffer.from(body, "base64url").toString()) as Position;
  }
  return { position, next, limit: Number(args.limit ?? 20) };
}

export function runQuery(
  store: MachineStore,
  caller: CodingSession,
  name: string,
  args: Record<string, unknown>,
): unknown {
  validate(name, args);
  const projects = new Map(
    store
      .listProjects()
      .filter(
        (p) =>
          p.machineId === store.machineId &&
          (canReadAllProjects(caller) || p.projectId === caller.projectId),
      )
      .map((p) => [p.projectId, p]),
  );
  if (caller.machineId !== store.machineId || !projects.has(caller.projectId)) unavailable();
  const projectId = args.projectId as string | undefined;
  if (projectId !== undefined && !projects.has(projectId)) unavailable();
  const paging = pagination(caller, name, args);
  const { limit, position, next } = paging;
  if (name === "koto_project_list") {
    const offset = position.offset ?? 0;
    const items = Array.from(projects.values())
      .slice(offset, offset + limit)
      .map(projectInfo);
    return {
      items,
      ...(projects.size > offset + limit ? { nextCursor: next({ offset: offset + limit }) } : {}),
    };
  }
  if (name === "koto_project_read")
    return projectInfo(projects.get(projectId ?? "") ?? unavailable());
  if (name === "koto_session_read") {
    const session = store.getSession(String(args.sessionId));
    if (!session || session.machineId !== store.machineId) unavailable();
    return read(store, session, projects.get(session.projectId) ?? unavailable(), args, paging);
  }
  const items = [];
  // Bound synchronous search work even for a query with no matches.
  const budget = { sessions: 512, messages: 2000, chars: 2 * 1024 * 1024 };
  const filter = canReadAllProjects(caller) ? projectId : caller.projectId;
  for (const session of store.localSessionHeaders(filter, position.id)) {
    const project = projects.get(session.projectId);
    if (!project) continue;
    if (budget.sessions-- <= 0) return { items, nextCursor: next({ id: session.sessionId }) };
    let hit: { snippet: string; timestamp: string } | undefined;
    if (name === "koto_session_search") {
      const result = match(
        store,
        session,
        project,
        String(args.query).toLowerCase(),
        budget,
        session.sessionId === position.id ? position.afterSeq : undefined,
      );
      if (!result) continue;
      if ("afterSeq" in result)
        return { items, nextCursor: next({ id: session.sessionId, afterSeq: result.afterSeq }) };
      hit = result;
    }
    if (items.length === limit) return { items, nextCursor: next({ id: session.sessionId }) };
    items.push({ ...info(session, project), ...hit });
  }
  return { items };
}

// Project only known text fields. Adapter objects may also carry binary content or reasoning.
function toolText(value: unknown, depth = 0): string {
  if (typeof value === "string") return value;
  if (depth > 4 || !value || typeof value !== "object") return "";
  if (Array.isArray(value))
    return value
      .map((v) => toolText(v, depth + 1))
      .filter(Boolean)
      .join("\n");
  const result = value as Record<string, unknown>;
  if (result.type && result.type !== "text" && result.type !== "inputText") return "";
  return toolText(
    result.output ??
      result.text ??
      result.result ??
      result.content ??
      result.error ??
      result.command,
    depth + 1,
  );
}

function read(
  store: MachineStore,
  session: CodingSession,
  project: Project,
  args: Record<string, unknown>,
  { limit, position, next }: ReturnType<typeof pagination>,
) {
  const metadata = info(session, project);
  // CodingSession has no persisted narrative summary. Handoff briefs describe the source.
  if (args.level === "summary") return { ...metadata, summary: null };
  const from = args.from ? Date.parse(String(args.from)) : 0;
  const to = args.to ? Date.parse(String(args.to)) : Infinity;
  let remaining = Number(args.maxChars ?? 16000);
  const items = [];
  let offset = position.offset ?? 0;
  for (const { seq, event, timestamp, payload } of store.transcript(
    session.sessionId,
    args.level === "events",
    position.afterSeq,
  )) {
    if (Date.parse(timestamp) < from || Date.parse(timestamp) > to) continue;
    const base = { seq, timestamp };
    let entry: {
      seq: number;
      timestamp: string;
      role: string;
      text: string;
      title?: string;
      toolCallId?: string | undefined;
      status?: string | undefined;
    };
    if (event === "session.tool_call" || event === "session.tool_call.updated") {
      const tool = payload.toolCall;
      if (
        !tool ||
        typeof tool !== "object" ||
        Array.isArray(tool) ||
        typeof tool.title !== "string"
      )
        continue;
      entry = {
        ...base,
        role: "tool",
        toolCallId: typeof tool.toolCallId === "string" ? tool.toolCallId.slice(0, 256) : undefined,
        title: tool.title.slice(0, 256),
        status: typeof tool.status === "string" ? tool.status.slice(0, 32) : undefined,
        text: toolText(tool.rawOutput ?? tool.rawInput),
      };
    } else {
      if (typeof payload.text !== "string") continue;
      entry = {
        ...base,
        role: event === "session.user_message" ? "user" : "assistant",
        text: payload.text,
      };
    }
    if (items.length === limit || !remaining)
      return { ...metadata, items, nextCursor: next({ afterSeq: seq - 1 }) };
    let end = Math.min(offset + remaining, entry.text.length);
    if (end < entry.text.length && /[\uD800-\uDBFF]/.test(entry.text.charAt(end - 1)))
      end += end - offset === 1 ? 1 : -1;
    const text = entry.text.slice(offset, end);
    items.push({ ...entry, text });
    if (end < entry.text.length)
      return { ...metadata, items, nextCursor: next({ afterSeq: seq - 1, offset: end }) };
    remaining = Math.max(0, remaining - text.length);
    offset = 0;
  }
  return { ...metadata, items };
}

type Field =
  | { type: "string"; maxLength: number; enum?: string[]; description?: string }
  | { type: "integer"; minimum: number; maximum: number };
function tool(
  name: string,
  description: string,
  properties: Record<string, Field>,
  required: string[] = [],
) {
  return {
    name,
    description,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
  };
}
const id: Field = { type: "string", maxLength: 512 };
const page = {
  limit: { type: "integer", minimum: 1, maximum: 50 },
  cursor: {
    type: "string",
    maxLength: 2048,
    description: "Use nextCursor with the same arguments.",
  },
} as const;
const time: Field = { type: "string", maxLength: 40, description: "Inclusive ISO 8601 timestamp." };
export const queryTools = [
  tool("koto_project_list", "List accessible local projects.", page),
  tool("koto_project_read", "Read a local project's path and default branch.", { projectId: id }, [
    "projectId",
  ]),
  tool(
    "koto_session_list",
    "List local coding sessions including settled sessions, optionally by project.",
    { projectId: id, ...page },
  ),
  tool(
    "koto_session_search",
    "Search project names, titles, user messages and assistant replies for literal text. One match per session. Follow nextCursor even on empty pages.",
    { projectId: id, query: { type: "string", maxLength: 256 }, ...page },
    ["query"],
  ),
  tool(
    "koto_session_read",
    "Read session messages (default), summary, or events with tools. maxChars limits text per page.",
    {
      sessionId: id,
      level: { type: "string", enum: ["summary", "messages", "events"], maxLength: 8 },
      from: time,
      to: time,
      maxChars: { type: "integer", minimum: 1, maximum: 32000 },
      ...page,
    },
    ["sessionId"],
  ),
];

function invalid(): never {
  throw new Error("请检查查询条件后重试");
}
function validate(name: string, args: Record<string, unknown>) {
  const schema = queryTools.find((t) => t.name === name)?.inputSchema ?? invalid();
  for (const key of schema.required) if (!Object.hasOwn(args, key)) invalid();
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(schema.properties, key)) invalid();
    const field = schema.properties[key] ?? invalid();
    if (field.type === "integer") {
      if (
        typeof value !== "number" ||
        !Number.isInteger(value) ||
        value < field.minimum ||
        value > field.maximum
      )
        invalid();
    } else {
      if (
        typeof value !== "string" ||
        !value.trim() ||
        value.length > field.maxLength ||
        (field.enum && !field.enum.includes(value))
      )
        invalid();
      if ((key === "from" || key === "to") && !Number.isFinite(Date.parse(value))) invalid();
    }
  }
  if (args.from && args.to && Date.parse(String(args.from)) > Date.parse(String(args.to)))
    invalid();
}
