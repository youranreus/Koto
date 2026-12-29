import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { Duplex } from "node:stream";
import {
  type HubEventType,
  type JsonObject,
  jsonObjectSchema,
  type MindBindingStatus,
  type MindBindingUpdateParams,
  type MindConnectorFrame,
  type MindHubFrame,
  type MindSessionGetParams,
  type MindSessionSendParams,
  mindConnectorFrameSchema,
  mindMessageSchema,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";
import { WebSocket, WebSocketServer } from "ws";
import type { HubMcpServerOptions } from "./context/mcp-server.ts";
import { MindTools, toolDenied } from "./context/mind-tools.ts";

type Publish = (event: HubEventType, payload: JsonObject) => void;
type Metadata = {
  [K in Exclude<keyof MindBindingStatus, "status" | "trustedChannels" | "grants">]-?: NonNullable<
    MindBindingStatus[K]
  >;
} & { createdAt: string };
function reject(message: string): never {
  throw new KotoTransportError(createKotoError("invalid_request", message, false));
}
function digest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export class MindRelay {
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private code: { value: string; deadline: number } | undefined;
  private active: WebSocket | undefined;
  private readonly server = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  private readonly publish: Publish;
  constructor(db: DatabaseSync, now: () => number, publish: Publish) {
    this.publish = publish;
    this.db = db;
    this.now = now;
    db.exec(`
      CREATE TABLE IF NOT EXISTS mind_tool_receipts (binding TEXT, request TEXT, input TEXT, result TEXT, PRIMARY KEY(binding,request));
      CREATE TABLE IF NOT EXISTS mind_grants (machine TEXT PRIMARY KEY, enabled INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS mind_binding (
        singleton INTEGER PRIMARY KEY CHECK(singleton=1),
        token_hash TEXT NOT NULL,
        metadata TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mind_visible_messages (
        session_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        role TEXT NOT NULL,
        message TEXT NOT NULL,
        UNIQUE(session_id,turn_id,role)
      )
    `);
  }

  private tools?: MindTools;
  configureTools(options: HubMcpServerOptions) {
    this.tools = new MindTools(this.db, options);
  }

  allows(sessionId: string, machineId: string) {
    const current = this.getStatus().sessionId;
    // Standalone Hub MCP is also used by the authenticated internal loopback before pairing.
    return current === undefined
      ? this.enabled("")
      : current === sessionId && this.enabled(machineId);
  }
  private enabled(machineId: string) {
    // The empty key is the fallback for devices without an explicit decision.
    return (
      this.db
        .prepare(
          "SELECT enabled FROM mind_grants WHERE machine IN ('',?) ORDER BY machine DESC LIMIT 1",
        )
        .get(machineId)?.enabled !== 0
    );
  }
  update(input: MindBindingUpdateParams) {
    if (input.machineId && input.enabled !== undefined) {
      if (
        !input.bindingId ||
        this.getStatus().bindingId !== input.bindingId ||
        !this.clientStatus().grants?.some((grant) => grant.machineId === input.machineId)
      )
        reject("请刷新连接状态后重试");
      this.db
        .prepare("INSERT OR REPLACE INTO mind_grants VALUES(?,?)")
        .run(input.machineId, Number(input.enabled));
      if (!input.enabled) this.tools?.cancel(input.machineId);
      return this.clientStatus();
    }
    if (input.trustedChannels !== undefined) {
      if (this.getStatus().bindingId !== input.bindingId) reject("请刷新连接状态后重试");
      this.db
        .prepare("UPDATE mind_binding SET metadata=json_set(metadata,'$.trustedChannels',json(?))")
        .run(JSON.stringify(input.trustedChannels));
      return this.clientStatus();
    }
    const { displayName } = input;
    if (!displayName) reject("请填写显示名");
    if (!this.getStatus().bindingId) reject("请先配对");
    this.db
      .prepare("UPDATE mind_binding SET metadata=json_set(metadata,'$.displayName',?)")
      .run(displayName);
    this.publish("mind.settings.updated", { settings: { displayName } });
    this.publish("mind.session.updated", { session: this.session() });
    return this.clientStatus();
  }
  disconnect(bindingId: string) {
    if (this.getStatus().bindingId !== bindingId) reject("请刷新连接状态后重试");
    this.revoke(4401);
    return this.clientStatus();
  }
  private revoke(code: number) {
    this.tools?.cancel();
    this.db.exec(
      "BEGIN; DELETE FROM mind_binding; DELETE FROM mind_grants; INSERT INTO mind_grants VALUES('',0); DELETE FROM mind_tool_receipts; COMMIT",
    );
    this.active?.close(code);
    this.active = undefined;
    this.code = undefined;
  }

  issue() {
    const value = randomBytes(24).toString("hex");
    const deadline = this.now() + 300000;
    this.code = { value, deadline };
    return { code: value, expiresAt: new Date(deadline).toISOString() };
  }

  clientStatus(): MindBindingStatus {
    const status = this.getStatus();
    return status.bindingId
      ? { ...status, grants: this.tools?.grants((id) => this.enabled(id)) ?? [] }
      : status;
  }

  getStatus(): MindBindingStatus {
    const row = this.db.prepare("SELECT metadata FROM mind_binding").get();
    if (!row) return { status: "unpaired", displayName: "助理", capabilities: [] };
    const { createdAt: _, ...metadata } = JSON.parse(String(row.metadata)) as Metadata;
    return {
      ...metadata,

      status: this.active?.readyState === WebSocket.OPEN ? "online" : "offline",
    };
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    this.server.handleUpgrade(req, socket, head, (ws) => {
      const timer = setTimeout(() => ws.terminate(), 10000);
      let alive = true;
      const heartbeat = setInterval(() => {
        if (!alive) return ws.terminate();
        alive = false;
        if (ws.readyState === WebSocket.OPEN) ws.ping();
      }, 30_000);
      ws.on("pong", () => {
        alive = true;
      });
      ws.on("error", () => ws.terminate());
      ws.on("close", () => {
        clearInterval(heartbeat);
        clearTimeout(timer);
        if (this.active === ws) this.active = undefined;
      });
      ws.on("message", (data, binary) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        try {
          const frame = mindConnectorFrameSchema.parse(binary ? null : JSON.parse(data.toString()));
          if (frame.type === "pair" || frame.type === "resume") {
            if (this.active === ws || !this.authenticate(ws, frame)) ws.close(4401);
            else clearTimeout(timer);
            return;
          }
          if (this.active !== ws) return ws.close(4401);
          if (frame.type === "tool") {
            const status = this.getStatus();
            const send = (result: JsonObject) => {
              if (this.active === ws && ws.readyState === WebSocket.OPEN)
                ws.send(
                  JSON.stringify({
                    type: "toolResult",
                    requestId: frame.requestId,
                    result,
                  } satisfies MindHubFrame),
                );
            };
            void this.tools
              ?.call(status, frame, this.getActiveTurnId(status.sessionId ?? ""))
              .then(send, () => send(toolDenied()));
            return;
          }
          if (frame.type === "result") this.complete(frame);
          if (frame.type === "disconnect") {
            this.revoke(1000);
          }
        } catch {
          ws.close(this.active === ws ? 1011 : 4401);
        }
      });
    });
  }

  private authenticate(
    ws: WebSocket,
    frame: Extract<MindConnectorFrame, { type: "pair" | "resume" }>,
  ) {
    const now = this.now();
    let token: string;
    let metadata: Omit<Metadata, "lastConnectedAt" | "capabilities">;
    if (frame.type === "pair") {
      if (this.code?.value !== frame.code || now >= this.code.deadline) return false;
      token = randomBytes(32).toString("hex");
      metadata = {
        createdAt: new Date(now).toISOString(),
        bindingId: randomUUID(),
        sessionId: randomUUID(),
        displayName: "助理",
        adapter: frame.adapter,
      };
    } else {
      token = frame.token;
      const row = this.db
        .prepare("SELECT metadata FROM mind_binding WHERE token_hash=?")
        .get(digest(token));
      if (!row) return false;
      metadata = JSON.parse(String(row.metadata)) as Metadata;
    }
    const status = {
      ...metadata,
      lastConnectedAt: new Date(now).toISOString(),
      capabilities: frame.capabilities,
    };
    if (frame.type === "pair" && this.getStatus().bindingId) this.tools?.cancel();
    this.db
      .prepare("INSERT OR REPLACE INTO mind_binding VALUES(1,?,?)")
      .run(digest(token), JSON.stringify(status));
    if (frame.type === "pair") this.code = undefined;
    this.active?.close(4401);
    this.active = ws;
    ws.send(
      JSON.stringify({
        type: "ready",
        bindingId: status.bindingId,
        sessionId: status.sessionId,
        ...(frame.type === "pair" ? { token } : {}),
      } satisfies MindHubFrame),
    );
    if (frame.type === "pair") this.publish("mind.session.created", { session: this.session() });
    return true;
  }

  private session() {
    const row = this.db.prepare("SELECT metadata FROM mind_binding").get();
    if (!row) reject("请先配对");
    const { sessionId, createdAt, displayName } = JSON.parse(String(row.metadata)) as Metadata;
    const latest = this.latest(sessionId);
    const messageCount = Number(
      this.db
        .prepare("SELECT count(*) AS n FROM mind_visible_messages WHERE session_id=?")
        .get(sessionId)?.n,
    );
    return {
      sessionId,
      createdAt,
      title: displayName,
      messageCount,
      linkedTaskIds: [],
      updatedAt: latest?.createdAt ?? createdAt,
      status: latest?.role === "user" ? "running" : "idle",
    };
  }

  getActiveTurnId(sessionId: string) {
    const last = this.latest(sessionId);
    return last?.role === "user" ? last.turnId : undefined;
  }
  private latest(sessionId: string) {
    const row = this.db
      .prepare(
        "SELECT message FROM mind_visible_messages WHERE session_id=? ORDER BY rowid DESC LIMIT 1",
      )
      .get(sessionId);
    return row ? mindMessageSchema.parse(JSON.parse(String(row.message))) : undefined;
  }

  list() {
    return this.getStatus().bindingId ? [this.session()] : [];
  }

  getMindSession({ sessionId, limit = 500 }: MindSessionGetParams) {
    const session = this.session();
    if (sessionId !== session.sessionId) reject("当前会话不可用");
    const messages = this.db
      .prepare(
        "SELECT message FROM mind_visible_messages WHERE session_id=? ORDER BY rowid DESC LIMIT ?",
      )
      .all(sessionId, limit)
      .reverse()
      .map((row) => mindMessageSchema.parse(JSON.parse(String(row.message))));
    return { session, messages };
  }

  createMindSession() {
    return this.getMindSession({ sessionId: this.session().sessionId });
  }

  private append(
    sessionId: string,
    turnId: string,
    role: "user" | "assistant",
    text: string,
    status: "complete" | "error" | "interrupted",
  ) {
    const message = {
      messageId: randomUUID(),
      sessionId,
      turnId,
      role,
      text,
      status,
      createdAt: new Date(this.now()).toISOString(),
    };
    this.db
      .prepare("INSERT INTO mind_visible_messages VALUES(?,?,?,?)")
      .run(sessionId, turnId, role, JSON.stringify(message));
    return message;
  }

  sendMindMessage(input: MindSessionSendParams) {
    const { sessionId, text } = input;
    if (this.active?.readyState !== WebSocket.OPEN) reject("离线时无法发送消息");
    if (this.getStatus().sessionId !== sessionId) reject("当前会话不可用");
    if (
      input.attachmentIds?.length ||
      input.references?.length ||
      input.questionResponse ||
      input.linkedTaskId
    )
      reject("当前仅支持发送文字");
    if (this.latest(sessionId)?.role === "user") reject("请等待当前回复结束");
    const turnId = randomUUID();
    const message = this.append(sessionId, turnId, "user", text, "complete");
    this.active.send(
      JSON.stringify({ type: "prompt", sessionId, turnId, text } satisfies MindHubFrame),
    );
    this.publish("mind.turn.started", { sessionId, turnId, startedAt: message.createdAt });
    return { sessionId, turnId, status: "streaming" };
  }

  private complete({
    sessionId,
    turnId,
    text,
    status,
  }: Extract<MindConnectorFrame, { type: "result" }>) {
    if (this.getStatus().sessionId !== sessionId) return;
    const latest = this.latest(sessionId);
    if (latest?.role !== "user" || latest.turnId !== turnId) return;
    const message = this.append(sessionId, turnId, "assistant", text, status);
    this.publish(
      "mind.turn.completed",
      jsonObjectSchema.parse({ sessionId, turnId, text, status, message }),
    );
    this.publish("mind.session.updated", { session: this.session() });
  }

  close() {
    for (const ws of this.server.clients) ws.terminate();
    this.server.close();
  }
}
