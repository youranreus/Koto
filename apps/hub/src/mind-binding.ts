import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import type { DatabaseSync } from "node:sqlite";
import type { Duplex } from "node:stream";
import {
  formatKotoUri,
  type HubEventType,
  type JsonObject,
  jsonObjectSchema,
  type KanbanBoardGetParams,
  type KanbanBoardSnapshot,
  type KanbanTaskOpenMindSessionParams,
  kanbanBoardSnapshotSchema,
  type MindApprovalRespondParams,
  type MindBindingStatus,
  type MindBindingUpdateParams,
  type MindConnectorFrame,
  type MindDelivery,
  type MindDeliveryReceipt,
  type MindHubFrame,
  type MindMessage,
  type MindPromptResolveUnknownParams,
  type MindSession,
  type MindSessionGetParams,
  type MindSessionSendParams,
  type MindSkill,
  mindConnectorFrameSchema,
  mindMediaRequestSchema,
  mindMessageSchema,
  mindQuestionResponseSchema,
  parseKotoUri,
  parseMindCommand,
} from "@koto/protocol";
import {
  type ConnectionHistory,
  createKotoError,
  KotoTransportError,
  validAvatarDimensions,
  validAvatarUpload,
} from "@koto/transport";
import { htmlEnabled } from "@koto/transport/html-snapshots";
import { WebSocket, WebSocketServer } from "ws";
import type { HubMcpServerOptions } from "./context/mcp-server.ts";
import { MindTools, toolDenied } from "./context/mind-tools.ts";
import { mindAnswerText } from "./mind-answer.ts";
import { MindRequests } from "./mind-requests.ts";
import type { HubStore } from "./store.ts";

type Publish = (event: HubEventType, payload: JsonObject) => void;
type Metadata = {
  [K in Exclude<
    keyof MindBindingStatus,
    "status" | "trustedChannels" | "grants" | "avatar" | "avatarRevision" | "lastViewedReply"
  >]-?: NonNullable<MindBindingStatus[K]>;
} & { createdAt: string };
function reject(message: string): never {
  throw new KotoTransportError(createKotoError("invalid_request", message, false));
}
type PairFrame = Extract<MindConnectorFrame, { type: "pair" | "prepare" }>;
function candidate(frame: PairFrame) {
  return {
    frame,
    token: randomBytes(32).toString("hex"),
    bindingId: randomUUID(),
    sessionId: randomUUID(),
  };
}
function digest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

// A synchronous question can only resume its originating turn. Older Hubs
// completed the enclosing message without closing the nested request.
const cancelFinishedQuestions = `
  UPDATE mind_visible_messages
  SET message=json_set(message,'$.questionRequest.status','cancelled')
  WHERE role LIKE 'question:%'
    AND json_extract(message,'$.status')='complete'
    AND json_extract(message,'$.questionRequest.status')='pending'
    AND json_extract(message,'$.questionRequest.requestedSchema.async')=0
`;

export class MindRelay {
  private readonly db: DatabaseSync;
  readonly requests: MindRequests;
  requestChanged?: (message: MindMessage, created?: boolean) => void;
  private readonly now: () => number;
  private code: { value: string; deadline: number } | undefined;
  private history: ConnectionHistory | undefined;
  private active: WebSocket | undefined;
  private readonly server = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 });
  private readonly publish: Publish;
  private readonly store: HubStore | undefined;
  stream?: (sessionId: string, payload: JsonObject) => void;
  constructor(db: DatabaseSync, now: () => number, publish: Publish, store?: HubStore) {
    this.requests = new MindRequests(
      db,
      now,
      (m, created) => {
        this.requestChanged?.(m, created);
        if (m.approval)
          this.publish("mind.approval.updated", jsonObjectSchema.parse({ approval: m.approval }));
        this.publish(
          "mind.session.updated",
          jsonObjectSchema.parse({ session: this.session(m.sessionId) }),
        );
      },
      (frame) => this.active?.send(JSON.stringify(frame)),
    );
    this.store = store;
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
      CREATE TABLE IF NOT EXISTS mind_appearance (
        singleton INTEGER PRIMARY KEY REFERENCES mind_binding(singleton) ON DELETE CASCADE,
        revision TEXT, config TEXT, viewed TEXT
      );
      CREATE TABLE IF NOT EXISTS mind_avatar (
        singleton INTEGER PRIMARY KEY REFERENCES mind_binding(singleton) ON DELETE CASCADE,
        avatar TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS mind_queue(session_id TEXT,turn_id TEXT PRIMARY KEY,message TEXT,prompt TEXT);
      CREATE TABLE IF NOT EXISTS mind_board(session_id TEXT PRIMARY KEY, board TEXT);
      CREATE TABLE IF NOT EXISTS mind_history(session_id TEXT PRIMARY KEY,metadata TEXT);
      CREATE TABLE IF NOT EXISTS mind_events(session_id TEXT,turn_id TEXT,event_id TEXT,PRIMARY KEY(session_id,turn_id,event_id));
      CREATE TABLE IF NOT EXISTS mind_visible_messages (
        session_id TEXT NOT NULL,
        turn_id TEXT NOT NULL,
        role TEXT NOT NULL,
        message TEXT NOT NULL,
        UNIQUE(session_id,turn_id,role)
      );
      ${store ? `CREATE TRIGGER IF NOT EXISTS delete_mind_html AFTER DELETE ON mind_visible_messages WHEN OLD.role LIKE 'html:%' BEGIN DELETE FROM html_snapshots WHERE session_id=OLD.session_id AND id=substr(OLD.role,6);END;` : ""}
      ${cancelFinishedQuestions};
    `);
    const current = this.getStatus().sessionId;
    if (current) this.requests.restore(current);
  }

  private tools?: MindTools;
  configureTools(options: HubMcpServerOptions) {
    this.tools = new MindTools(this.db, options);
  }

  allows(sessionId: string, machineId: string) {
    const current = this.getStatus().sessionId;
    // Direct dispatch tests run without a binding. The network entry point authenticates first.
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
  appearance(bindingId: string) {
    if (this.getStatus().bindingId !== bindingId) reject("请刷新连接状态后重试");
    const row = this.db.prepare("SELECT config,revision FROM mind_appearance").get();
    return { revision: row?.revision, appearance: JSON.parse(String(row?.config ?? "null")) };
  }
  update(input: MindBindingUpdateParams) {
    if (input.lastViewedReply) {
      const current = this.getStatus();
      if (!input.bindingId || input.bindingId !== current.bindingId || !current.sessionId)
        reject("请刷新连接状态后重试");
      const last = this.db
        .prepare(
          "SELECT message FROM mind_visible_messages WHERE session_id=? AND role='assistant' AND json_extract(message,'$.status')='complete' AND trim(json_extract(message,'$.text'))!='' ORDER BY rowid DESC LIMIT 1",
        )
        .get(current.sessionId);
      if (last && JSON.parse(String(last.message)).messageId === input.lastViewedReply)
        this.db
          .prepare(
            "INSERT INTO mind_appearance(singleton,viewed) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET viewed=excluded.viewed",
          )
          .run(input.lastViewedReply);
      return this.clientStatus();
    }
    if (input.avatar !== undefined) {
      if (!input.bindingId || this.getStatus().bindingId !== input.bindingId)
        reject("请刷新连接状态后重试");
      if (input.appearance?.upload && !validAvatarUpload(input.appearance.upload))
        reject("请重新选择头像");
      if (input.avatar && !validAvatarDimensions(input.avatar)) reject("请重新选择头像");
      this.db.exec("SAVEPOINT save_avatar");
      try {
        this.db
          .prepare(
            "INSERT INTO mind_appearance(singleton,revision,config) VALUES(1,?,?) ON CONFLICT(singleton) DO UPDATE SET revision=excluded.revision,config=excluded.config",
          )
          .run(
            input.appearance ? randomUUID() : null,
            input.appearance ? JSON.stringify(input.appearance) : null,
          );
        if (input.avatar === null) this.db.exec("DELETE FROM mind_avatar");
        else {
          this.db.prepare("INSERT OR REPLACE INTO mind_avatar VALUES(1,?)").run(input.avatar);
        }
        this.db.exec("RELEASE save_avatar");
      } catch (error) {
        this.db.exec("ROLLBACK TO save_avatar; RELEASE save_avatar");
        throw error;
      }
      return this.clientStatus();
    }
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
    this.recordSession();
    this.publish("mind.settings.updated", { settings: { displayName } });
    this.publish("mind.session.updated", jsonObjectSchema.parse({ session: this.session() }));
    return this.clientStatus();
  }
  disconnect(bindingId: string) {
    if (this.getStatus().bindingId !== bindingId) reject("请刷新连接状态后重试");
    this.revoke(4401);
    return this.clientStatus();
  }
  private revoke(code: number) {
    this.tools?.cancel();
    const current = this.getStatus().sessionId;
    if (current) this.archive(current);
    this.db.exec(
      "BEGIN; DELETE FROM mind_binding; DELETE FROM mind_grants; INSERT INTO mind_grants VALUES('',0); DELETE FROM mind_tool_receipts; COMMIT",
    );
    this.resetSkills();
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
    if (!status.bindingId) return status;
    const profile = this.db.prepare("SELECT revision,viewed FROM mind_appearance").get();
    const avatar = this.db.prepare("SELECT avatar FROM mind_avatar").get()?.avatar;
    return {
      ...status,
      ...(typeof profile?.revision === "string" && { avatarRevision: profile.revision }),
      ...(typeof profile?.viewed === "string" && { lastViewedReply: profile.viewed }),
      ...(typeof avatar === "string" ? { avatar } : {}),
      grants: this.tools?.grants((id) => this.enabled(id)) ?? [],
    };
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

  private readonly mediaPeers = new WeakSet<WebSocket>();
  private readonly mediaReads = new Map<
    string,
    (frame?: Extract<MindConnectorFrame, { type: "mediaResult" }>) => void
  >();

  async mediaChunk(input: unknown) {
    const params = mindMediaRequestSchema.parse(input);
    const { sessionId, path } = params;
    const ws = this.active;
    if (
      !ws ||
      !this.mediaPeers.has(ws) ||
      this.getStatus().sessionId !== sessionId ||
      this.mediaReads.size >= 64 ||
      /[\\\r\n]/.test(path)
    )
      throw Error("media_unavailable");
    const quoted = encodeURI(path).replaceAll("(", "%28").replaceAll(")", "%29");
    const referenced = this.db
      .prepare(`SELECT 1 FROM mind_visible_messages
      WHERE session_id=? AND (role='assistant' OR role LIKE 'segment:%') AND (instr(json_extract(message,'$.text'),?) OR instr(json_extract(message,'$.text'),?)) LIMIT 1`)
      .get(sessionId, "](" + path + ")", "](" + quoted + ")");
    if (!referenced) throw Error("media_unavailable");
    const requestId = randomUUID();
    return new Promise<NonNullable<Extract<MindConnectorFrame, { type: "mediaResult" }>["chunk"]>>(
      (resolve, reject) => {
        const timer = setTimeout(() => finish(), 15000);
        const finish = (frame?: Extract<MindConnectorFrame, { type: "mediaResult" }>) => {
          clearTimeout(timer);
          this.mediaReads.delete(requestId);
          if (
            ws === this.active &&
            frame?.chunk &&
            frame.chunk.offset === params.offset &&
            this.getStatus().sessionId === sessionId &&
            (!params.revision || params.revision === frame.chunk.revision)
          )
            resolve(frame.chunk);
          else reject(Error("media_unavailable"));
        };
        this.mediaReads.set(requestId, finish);
        ws.send(JSON.stringify({ ...params, type: "mediaChunk", requestId }), (error) => {
          if (error) finish();
        });
      },
    );
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    this.server.handleUpgrade(req, socket, head, (ws) => {
      if (req.headers["x-koto-scratch-media"] === "1") this.mediaPeers.add(ws);
      const timer = setTimeout(() => ws.terminate(), 10000);
      let sent: number | undefined;
      let expired = false;
      let missed = 0;
      const heartbeat = setInterval(() => {
        if (sent !== undefined) {
          if (this.active === ws) this.history?.timeout();
          if (++missed >= 2) {
            expired = true;
            return ws.terminate();
          }
        }
        if (ws.readyState === WebSocket.OPEN) {
          sent = performance.now();
          ws.ping(String(sent));
        }
      }, 15_000);
      ws.on("pong", (payload) => {
        if (sent === undefined || payload.toString() !== String(sent)) return;
        if (this.active === ws) this.history?.sample(performance.now() - sent);
        sent = undefined;
        missed = 0;
      });
      ws.on("error", () => ws.terminate());
      ws.on("close", () => {
        clearInterval(heartbeat);
        clearTimeout(timer);
        if (this.active === ws) {
          this.history?.record("disconnected", expired ? "heartbeat_timeout" : "unknown");
          this.active = undefined;
          for (const finish of this.mediaReads.values()) finish();
          this.resetSkills();
          const current = this.getStatus().sessionId;
          if (current) this.requests.offline(current);
        }
      });
      let pending: ReturnType<typeof candidate> | undefined;
      let parts: Buffer[] = [];
      let length = 0;
      let timeout: NodeJS.Timeout | undefined;
      ws.once("close", () => clearTimeout(timeout));
      ws.on("message", (data, binary) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (this.active === ws) this.history?.communication();
        let frame: MindConnectorFrame;
        try {
          if (binary) {
            if (
              this.active !== ws ||
              !htmlEnabled() ||
              !Buffer.isBuffer(data) ||
              data.length <= 1 ||
              (data[0] !== 0 && data[0] !== 1) ||
              (data[0] === 0 && data.length !== 512 * 1024 + 1)
            )
              throw Error();
            length += data.length - 1;
            if (length > 96 * 1024 * 1024) throw Error();
            parts.push(data.subarray(1));
            clearTimeout(timeout);
            if (!data[0]) {
              timeout = setTimeout(() => ws.close(1011), 35000).unref();
              return;
            }
            const body = Buffer.concat(parts, length);
            length = 0;
            parts = [];
            frame = mindConnectorFrameSchema.parse(JSON.parse(body.toString()));
            if (
              frame.type !== "tool" ||
              frame.source.kind !== "koto" ||
              !["html_render", "html_preview"].includes(frame.name)
            )
              throw Error();
          } else frame = mindConnectorFrameSchema.parse(JSON.parse(data.toString()));
        } catch {
          return ws.close(this.active === ws ? 1011 : 4401);
        }
        try {
          if (pending) {
            if (
              frame.type !== "confirm" ||
              pending.token !== frame.token ||
              !this.authenticate(ws, pending)
            )
              return ws.close(4401);
            pending = undefined;
            clearTimeout(timer);
            return;
          }
          // A one-shot sender never acquires the interactive socket or recovers a turn.
          if (frame.type === "deliver") {
            if (this.active === ws) return ws.close(4401);
            const receipt = this.deliver(frame);
            if (!receipt) return ws.close(4401);
            ws.send(JSON.stringify(receipt));
            return ws.close(1000);
          }
          if (frame.type === "prepare" || frame.type === "pair" || frame.type === "resume") {
            if (this.active === ws) return ws.close(4401);
            if (frame.type === "prepare") {
              if (!this.validCode(frame.code)) return ws.close(4401);
              pending = candidate(frame);
              const { bindingId, sessionId, token } = pending;
              ws.send(
                JSON.stringify({
                  type: "prepared",
                  bindingId,
                  sessionId,
                  token,
                } satisfies MindHubFrame),
              );
              return;
            }
            if (
              !this.authenticate(
                ws,
                frame.type === "pair" ? candidate(frame) : { frame, token: frame.token },
              )
            )
              ws.close(4401);
            else clearTimeout(timer);
            return;
          }
          if (this.active !== ws) return ws.close(4401);
          if (frame.type === "mediaResult") {
            this.mediaReads.get(frame.requestId)?.(frame);
            return;
          }
          if (frame.type === "skills") {
            if (
              frame.sessionId === this.getStatus().sessionId &&
              frame.requestId === this.skillQuery?.id
            ) {
              this.skills = new Set(frame.skills.map((skill) => skill.name));
              this.skillQuery.finish(frame.skills);
            }
            return;
          }
          if (frame.type === "steered") {
            if (this.getActiveTurnId(frame.sessionId) === frame.turnId)
              this.settleSteer(frame.sessionId, frame.turnId, frame.accepted, frame.inputId);
            return;
          }
          if (
            frame.type === "approval" ||
            frame.type === "approvalClosed" ||
            frame.type === "approvals"
          ) {
            const status = this.getStatus();
            if (
              status.bindingId &&
              status.capabilities.includes("approvals") &&
              this.getActiveTurnId(frame.sessionId) === frame.turnId
            )
              this.requests.receive(status.bindingId, frame);
            return;
          }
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
              ?.call(
                status,
                frame,
                this.getActiveTurnId(status.sessionId ?? ""),
                (page) => {
                  if (!this.store || this.active !== ws || frame.source.kind !== "koto")
                    throw Error();
                  const { sessionId, turnId } = frame.source;
                  if (
                    this.getStatus().sessionId !== sessionId ||
                    this.getActiveTurnId(sessionId) !== turnId
                  )
                    throw Error();
                  this.db.exec("BEGIN");
                  let message: MindMessage | undefined;
                  try {
                    const { inserted, ref } = this.store.htmlSnapshots.save(
                      sessionId,
                      turnId,
                      page,
                    );
                    if (inserted) {
                      message = {
                        sessionId,
                        turnId,
                        role: "assistant",
                        messageId: `html:${ref.snapshotId}`,
                        text: ref.title,
                        htmlSnapshot: ref,
                        status: "complete",
                        createdAt: new Date(this.now()).toISOString(),
                      };
                      this.save(message, message.messageId);
                    }
                    this.db.exec("COMMIT");
                    if (message)
                      this.publish("mind.message.assistant", jsonObjectSchema.parse({ message }));
                    return ref;
                  } catch (error) {
                    if (this.db.isTransaction) this.db.exec("ROLLBACK");
                    throw error;
                  }
                },
                this.mediaPeers.has(ws),
              )
              .then(send, () => send(toolDenied()));
            return;
          }
          if (
            frame.type === "segment" ||
            frame.type === "delta" ||
            frame.type === "result" ||
            frame.type === "question"
          )
            this.receive(frame);
          if (frame.type === "board") this.updateBoard(frame.board);
          if (frame.type === "disconnect") {
            this.revoke(1000);
          }
        } catch {
          // A storage failure does not prove the credential was revoked.
          ws.close(1011);
        }
      });
    });
  }

  private deliver({
    bindingId,
    sessionId,
    token,
    key,
    text,
  }: MindDelivery): MindDeliveryReceipt | undefined {
    const row = this.db
      .prepare("SELECT metadata FROM mind_binding WHERE token_hash=?")
      .get(digest(token));
    if (!row) return;
    const owner = JSON.parse(String(row.metadata)) as Metadata;
    if (bindingId !== owner.bindingId || sessionId !== owner.sessionId) return;

    // The unique history row doubles as the durable receipt. Check retries before busy.
    const target = { bindingId, sessionId, key };
    const turnId = "delivery-" + digest(JSON.stringify([bindingId, sessionId, key]));
    const previous = this.db
      .prepare(
        "SELECT message FROM mind_visible_messages WHERE session_id=? AND turn_id=? AND role='assistant'",
      )
      .get(sessionId, turnId);
    if (previous) {
      const message = mindMessageSchema.parse(JSON.parse(String(previous.message)));
      if (message.text !== text) return { ...target, status: "conflict" };
      return { ...target, status: "duplicate", turnId, messageId: message.messageId };
    }
    if (this.session().status !== "idle") return { ...target, status: "busy" };
    const message = this.append(sessionId, turnId, "assistant", text, "complete");
    this.publish(
      "mind.turn.completed",
      jsonObjectSchema.parse({
        sessionId,
        turnId,
        text,
        status: "complete",
        message,
        timeline: [message],
      }),
    );
    this.publish("mind.session.updated", jsonObjectSchema.parse({ session: this.session() }));
    return { ...target, status: "accepted", turnId, messageId: message.messageId };
  }

  private validCode(code: string) {
    return this.code?.value === code && this.now() < this.code.deadline;
  }

  private authenticate(
    ws: WebSocket,
    auth:
      | ReturnType<typeof candidate>
      | { frame: Extract<MindConnectorFrame, { type: "resume" }>; token: string },
  ) {
    const { frame, token } = auth;
    const now = this.now();
    let metadata: Omit<Metadata, "lastConnectedAt" | "capabilities">;
    const pairing = "bindingId" in auth;
    if (pairing) {
      if (!this.validCode(auth.frame.code)) return false;
      metadata = {
        createdAt: new Date(now).toISOString(),
        bindingId: auth.bindingId,
        sessionId: auth.sessionId,
        displayName: "助理",
        adapter: auth.frame.adapter,
      };
    } else {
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
    const replacing = pairing && this.getStatus().sessionId;
    this.db.exec("BEGIN");
    try {
      // Replacing the binding cascades to the avatar. Resume preserves the original row.
      if (pairing)
        this.db
          .prepare("INSERT OR REPLACE INTO mind_binding VALUES(1,?,?)")
          .run(digest(token), JSON.stringify(status));
      else this.db.prepare("UPDATE mind_binding SET metadata=?").run(JSON.stringify(status));
      this.recordSession();
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    if (pairing) this.code = undefined;
    const previous = this.active;
    this.history = this.store?.connectionHistory("mind:" + status.bindingId);
    this.history?.record("connected");
    this.resetSkills();
    this.active = ws;
    previous?.close(4401);
    if (replacing) {
      this.tools?.cancel();
      this.archive(replacing);
    } else if (!pairing && previous) this.requests.offline(status.sessionId);
    ws.send(
      JSON.stringify({
        type: "ready",
        bindingId: status.bindingId,
        sessionId: status.sessionId,
        ...(frame.type === "pair" ? { token } : {}),
      } satisfies MindHubFrame),
    );
    if (pairing)
      this.publish("mind.session.created", jsonObjectSchema.parse({ session: this.session() }));
    const turnId = this.getActiveTurnId(status.sessionId);
    if (turnId) {
      this.requests.recover(turnId);
      ws.send(
        JSON.stringify({
          type: "recover",
          sessionId: status.sessionId,
          turnId,
        } satisfies MindHubFrame),
      );
      if (status.capabilities.includes("steer"))
        for (const m of this.pendingSteers(status.sessionId, turnId)) this.sendSteer(m);
      // A lost answer may have left the original request waiting. The connector
      // consumes each requestId once, even when recovery races its settlement.
      if (status.capabilities.includes("questions")) {
        const rows = this.db
          .prepare(
            "SELECT message FROM mind_visible_messages WHERE session_id=? AND turn_id=? AND role LIKE 'question:%' ORDER BY rowid",
          )
          .all(status.sessionId, turnId);
        for (const row of rows) {
          const q = mindMessageSchema.parse(JSON.parse(String(row.message))).questionRequest;
          if (q?.status !== "resolved" || q.requestedSchema?.async) continue;
          const questionResponse = mindQuestionResponseSchema.parse(q);
          ws.send(
            JSON.stringify({
              type: "answer",
              sessionId: status.sessionId,
              turnId,
              questionResponse,
              text: mindAnswerText(q, questionResponse),
            } satisfies MindHubFrame),
          );
        }
      }
    } else this.drain(status.sessionId);
    return true;
  }

  private archive(sessionId: string) {
    this.requests.cancel(sessionId);
    this.db
      .prepare(
        "INSERT OR IGNORE INTO mind_visible_messages SELECT session_id,turn_id,'user',json_set(message,'$.status','interrupted') FROM mind_queue WHERE session_id=? ORDER BY rowid",
      )
      .run(sessionId);
    this.db.prepare("DELETE FROM mind_queue WHERE session_id=?").run(sessionId);
  }

  private recordSession() {
    this.db.exec(
      "INSERT OR REPLACE INTO mind_history SELECT json_extract(metadata,'$.sessionId'),metadata FROM mind_binding",
    );
  }

  private session(id = this.getStatus().sessionId): MindSession {
    if (!id) reject("请先配对");
    const row = this.db.prepare("SELECT metadata FROM mind_history WHERE session_id=?").get(id);
    if (!row) reject("请先配对");
    const { sessionId, createdAt, displayName } = JSON.parse(String(row.metadata)) as Metadata;
    const archived = this.getStatus().sessionId !== sessionId;
    const latest = this.latest(sessionId);
    const messageCount = Number(
      this.db
        .prepare(
          "SELECT count(*)+(SELECT count(*) FROM mind_queue WHERE session_id=?) AS n FROM mind_visible_messages WHERE session_id=?",
        )
        .get(sessionId, sessionId)?.n,
    );
    return {
      sessionId,
      createdAt,
      title: archived ? `${displayName} · 历史记录` : displayName,
      messageCount,
      linkedTaskIds: this.store?.listLinkedTaskIds(sessionId) ?? [],
      updatedAt: latest?.createdAt ?? createdAt,
      ...(!archived && latest?.turnId && latest.status === "unknown_outcome"
        ? {
            status: "unknown_turn",
            unknownTurn: {
              sessionId,
              admissionId: latest.turnId,
              executionGeneration: 1,
              detectedAt: latest.createdAt,
            },
          }
        : { status: this.getActiveTurnId(sessionId) ? "running" : "idle" }),
    };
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
    return this.db
      .prepare("SELECT session_id FROM mind_history ORDER BY rowid DESC")
      .all()
      .map((row) => this.session(String(row.session_id)));
  }

  getMindSession({ sessionId, limit = 500 }: MindSessionGetParams) {
    const session = this.session(sessionId);
    const queued = this.db
      .prepare("SELECT message FROM mind_queue WHERE session_id=? ORDER BY rowid DESC LIMIT ?")
      .all(sessionId, limit)
      .reverse()
      .map((row) => mindMessageSchema.parse(JSON.parse(String(row.message))));
    const messages = this.db
      .prepare(
        "SELECT message FROM mind_visible_messages WHERE session_id=? ORDER BY rowid DESC LIMIT ?",
      )
      .all(sessionId, limit - queued.length)
      .reverse()
      .map((row) =>
        this.requests.annotate(mindMessageSchema.parse(JSON.parse(String(row.message)))),
      );
    if (this.getStatus().sessionId !== sessionId) {
      for (const m of messages) {
        if (m.status === "streaming") m.status = "interrupted";
      }
      return { session, messages };
    }
    const activeMessages = messages.filter((m) => m.status === "streaming");
    const activeTurnId = this.getActiveTurnId(sessionId);
    return {
      session,
      ...(activeTurnId ? { activeTurnId } : {}),
      messages: [...messages.filter((m) => m.status !== "streaming"), ...queued],
      activeMessages,
      ...(session.unknownTurn ? { unknownTurn: session.unknownTurn } : {}),
    };
  }

  listApprovals() {
    const id = this.getStatus().sessionId;
    return id ? this.requests.list(id) : { approvals: [], questions: [] };
  }
  respond(input: MindApprovalRespondParams) {
    if (
      !this.active ||
      this.active.readyState !== WebSocket.OPEN ||
      this.getActiveTurnId(input.sessionId) !== input.turnId
    )
      reject("当前无法处理这项请求");
    return this.requests.respond(input);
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

  private skills = new Set<string>();
  private skillQuery:
    | undefined
    | {
        id: string;
        result: Promise<{ skills: MindSkill[] }>;
        finish: (skills: MindSkill[]) => void;
      };

  private resetSkills() {
    this.skills.clear();
    this.skillQuery?.finish([]);
  }

  listSkills(sessionId: string) {
    const status = this.getStatus();
    if (
      status.sessionId !== sessionId ||
      status.status !== "online" ||
      !status.capabilities.includes("skills")
    )
      return { skills: [] };
    if (this.skillQuery) return this.skillQuery.result;
    const requestId = randomUUID();
    const { promise, resolve } = Promise.withResolvers<{ skills: MindSkill[] }>();
    const timer = setTimeout(() => this.resetSkills(), 10000);
    this.skillQuery = {
      id: requestId,
      result: promise,
      finish: (skills) => {
        clearTimeout(timer);
        this.skillQuery = undefined;
        resolve({ skills });
      },
    };
    this.active?.send(
      JSON.stringify({ type: "skills", sessionId, requestId } satisfies MindHubFrame),
    );
    return promise;
  }

  private resetting(sessionId: string, turnId: string) {
    const row = this.db
      .prepare(
        "SELECT message FROM mind_visible_messages WHERE session_id=? AND turn_id=? AND role='user'",
      )
      .get(sessionId, turnId);
    return (
      row &&
      parseMindCommand(mindMessageSchema.parse(JSON.parse(String(row.message))).text)?.name ===
        "new"
    );
  }

  private pendingSteers(sessionId: string, turnId: string) {
    return this.db
      .prepare(
        "SELECT message FROM mind_visible_messages WHERE session_id=? AND turn_id=? AND role LIKE 'steer:%' AND json_extract(message,'$.status')='queued' ORDER BY rowid",
      )
      .all(sessionId, turnId)
      .map((row) => mindMessageSchema.parse(JSON.parse(String(row.message))));
  }

  private sendSteer(m: MindMessage) {
    if (!m.turnId) reject("缺少消息标识");
    this.active?.send(
      JSON.stringify({
        type: "steer",
        sessionId: m.sessionId,
        turnId: m.turnId,
        inputId: m.messageId,
        text: m.text,
      } satisfies MindHubFrame),
    );
  }

  private settleSteer(sessionId: string, turnId: string, accepted: boolean, inputId?: string) {
    for (const m of this.pendingSteers(sessionId, turnId)) {
      if (inputId && m.messageId !== inputId) continue;
      m.status = accepted ? "steered" : "error";
      this.save(m, "steer:" + m.messageId);
      this.publish("mind.message.user", jsonObjectSchema.parse({ message: m }));
    }
  }

  sendMindMessage(input: MindSessionSendParams) {
    const { sessionId, questionResponse } = input;
    let text = input.text;
    if (this.active?.readyState !== WebSocket.OPEN) reject("离线时无法发送消息");
    if (this.getStatus().sessionId !== sessionId) reject("当前会话不可用");
    if (input.mode === "steer") {
      const turnId = this.getActiveTurnId(sessionId);
      if (
        !turnId ||
        turnId !== input.targetTurnId ||
        !this.getStatus().capabilities.includes("steer")
      )
        reject("当前无法立即补充");
      if (
        questionResponse ||
        input.attachmentIds?.length ||
        input.linkedTaskId ||
        input.references?.length ||
        text.trimStart().startsWith("/")
      )
        reject("立即补充仅支持普通文本");
      const messageId = randomUUID();
      const message: MindMessage = {
        messageId,
        sessionId,
        turnId,
        text,
        role: "user",
        status: "queued",
        createdAt: new Date(this.now()).toISOString(),
      };
      this.save(message, "steer:" + messageId);
      this.sendSteer(message);
      this.publish("mind.message.user", jsonObjectSchema.parse({ message }));
      return { sessionId, turnId, messageId, status: "steered" };
    }
    const command = questionResponse ? undefined : parseMindCommand(text);
    if (!questionResponse && text.trimStart().startsWith("/")) {
      const caps = this.getStatus().capabilities;
      if (
        !command ||
        (command.name === "skill"
          ? !caps.includes("skills") || !this.skills.has(command.skill)
          : !caps.includes("commands"))
      )
        reject("当前不支持这条指令");
      if (input.attachmentIds?.length || input.linkedTaskId || input.references?.length)
        reject("指令不能附带附件或引用");
    }
    const references = input.references ?? [];
    let linkedTaskId = input.linkedTaskId;
    for (const ref of references) {
      const source = parseKotoUri(ref.uri);
      if (source.kind === "kanban") linkedTaskId ??= source.taskId;
      else if (!this.getStatus().capabilities.includes("context")) reject("当前无法引用设备信息");
    }
    if (linkedTaskId) this.getKanbanTask({ taskId: linkedTaskId });
    if (references.length)
      text += references
        .filter((r) => !text.includes(r.uri))
        .map((r) => `\n@${r.uri}`)
        .join("");
    let answered: MindMessage | undefined;
    if (questionResponse) {
      const row = this.db
        .prepare("SELECT message FROM mind_visible_messages WHERE session_id=? AND role=?")
        .get(sessionId, `question:${questionResponse.requestId}`);
      if (!row || !this.getStatus().capabilities.includes("questions")) reject("这组问题已失效");
      answered = mindMessageSchema.parse(JSON.parse(String(row.message)));
      const q = answered.questionRequest;
      if (q?.status !== "pending") reject("这组问题已失效");
      text = mindAnswerText(q, questionResponse);
      Object.assign(q, questionResponse, {
        status: "resolved",
        resolvedAt: new Date(this.now()).toISOString(),
      });
      if (!q.requestedSchema?.async) {
        if (this.getActiveTurnId(sessionId) !== q.turnId) reject("这组问题已失效");
        this.save(answered);
        this.requestChanged?.(answered);
        this.active.send(
          JSON.stringify({
            type: "answer",
            sessionId,
            turnId: q.turnId,
            questionResponse,
            text,
          } satisfies MindHubFrame),
        );
        this.publish("mind.session.updated", jsonObjectSchema.parse({ session: this.session() }));
        return { sessionId, turnId: q.turnId, status: "streaming" };
      }
    }
    const state = this.session().status;
    const active = this.getActiveTurnId(sessionId);
    if (
      questionResponse &&
      ((active && this.resetting(sessionId, active)) ||
        this.db
          .prepare(
            "SELECT 1 FROM mind_queue WHERE session_id=? AND json_extract(prompt,'$.command.name')='new'",
          )
          .get(sessionId))
    )
      reject("正在开始新会话，无法再回答这组问题");
    if (state === "unknown_turn") reject("请先确认上一条消息的处理结果");
    const turnId = randomUUID();
    const ids = input.attachmentIds ?? [];
    if (ids.length > 5) reject("一次最多发送 5 个附件");
    const lines: string[] = [];
    let size = 0;
    const attachments = ids.map((id) => {
      const file = this.store?.getAttachment(id);
      if (
        !file?.storagePath ||
        file.metadata.status !== "available" ||
        file.expiresAtMs <= this.now()
      )
        reject("附件已失效，请重新上传");
      const { filename, mimeType, sizeBytes } = file.metadata;
      size += sizeBytes;
      if (size > 50 * 1024 * 1024) reject("附件总大小不能超过 50 MB");
      lines.push(
        `- [Koto Attachment] id=${id} name=${filename} mime=${mimeType} bytes=${sizeBytes} path=attachment:${id}`,
      );
      return {
        fileName: filename,
        mimeType,
        base64: readFileSync(file.storagePath).toString("base64"),
      };
    });
    if (linkedTaskId) this.openMindSessionForTask({ taskId: linkedTaskId });
    const visible = lines.length ? `${text}\n\n[Koto Attachments]\n${lines.join("\n")}` : text;
    const queued = state !== "idle";
    const message: MindMessage = {
      messageId: randomUUID(),
      sessionId,
      turnId,
      role: "user",
      text: visible,
      status: queued ? "queued" : "complete",
      createdAt: new Date(this.now()).toISOString(),
    };
    const prompt = {
      type: "prompt",
      sessionId,
      turnId,
      text,
      command,
      questionResponse,
      linkedTaskId,
      ...(attachments.length ? { attachments } : {}),
    } satisfies MindHubFrame;
    this.db.exec("BEGIN");
    try {
      if (answered) this.save(answered);
      if (queued)
        this.db
          .prepare("INSERT INTO mind_queue VALUES(?,?,?,?)")
          .run(sessionId, turnId, JSON.stringify(message), JSON.stringify(prompt));
      else this.save(message);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    if (answered) this.requestChanged?.(answered);
    this.publish("mind.message.user", jsonObjectSchema.parse({ message }));
    if (!queued) this.startPrompt(message, JSON.stringify(prompt));
    return {
      sessionId,
      turnId,
      messageId: message.messageId,
      status: queued ? "queued" : "streaming",
    };
  }

  private startPrompt(message: MindMessage, prompt: string) {
    this.active?.send(prompt);
    this.publish(
      "mind.turn.started",
      jsonObjectSchema.parse({
        sessionId: message.sessionId,
        turnId: message.turnId,
        startedAt: message.createdAt,
      }),
    );
  }

  private drain(sessionId: string) {
    if (
      this.active?.readyState !== WebSocket.OPEN ||
      this.getStatus().sessionId !== sessionId ||
      this.session().status !== "idle"
    )
      return;
    const row = this.db
      .prepare("SELECT message,prompt FROM mind_queue WHERE session_id=? ORDER BY rowid LIMIT 1")
      .get(sessionId);
    if (!row) return;
    const message = mindMessageSchema.parse(JSON.parse(String(row.message)));
    if (!message.turnId) reject("缺少消息标识");
    message.status = "complete";
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM mind_queue WHERE turn_id=?").run(message.turnId);
      this.save(message);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    this.publish("mind.message.user", jsonObjectSchema.parse({ message }));
    this.startPrompt(message, String(row.prompt));
  }

  getActiveTurnId(sessionId: string) {
    if (this.getStatus().sessionId !== sessionId) return;
    // A completed segment or an answered request does not end the turn.
    const row = this.db
      .prepare(
        `SELECT prompt.turn_id, json_extract(reply.message,'$.status') AS status
         FROM mind_visible_messages prompt
         LEFT JOIN mind_visible_messages reply
           ON reply.session_id=prompt.session_id AND reply.turn_id=prompt.turn_id AND reply.role='assistant'
         WHERE prompt.session_id=? AND prompt.role='user' ORDER BY prompt.rowid DESC LIMIT 1`,
      )
      .get(sessionId);
    if (row && (row.status == null || row.status === "streaming")) return String(row.turn_id);
  }

  interruptMindSession({ sessionId }: { sessionId: string }) {
    const turnId = this.getActiveTurnId(sessionId);
    if (
      !turnId ||
      this.active?.readyState !== WebSocket.OPEN ||
      !this.getStatus().capabilities.includes("interrupt")
    )
      reject("当前无法中断回复");
    this.active.send(
      JSON.stringify({ type: "interrupt", sessionId, turnId } satisfies MindHubFrame),
    );
    return { sessionId, interrupted: false, status: "interrupting" };
  }

  resolveUnknownPrompt(input: MindPromptResolveUnknownParams) {
    const current = this.session().unknownTurn;
    if (
      !current ||
      current.sessionId !== input.sessionId ||
      current.admissionId !== input.admissionId ||
      input.executionGeneration !== current.executionGeneration
    )
      reject("请刷新对话后重试");
    const latest = this.latest(input.sessionId);
    if (!latest) reject("请刷新对话后重试");
    this.save({ ...latest, status: "error" });
    const result = { ...input, status: "terminal", outcome: "unknown" };
    this.publish("mind.turn.resolved_unknown", result);
    this.publish("mind.session.updated", jsonObjectSchema.parse({ session: this.session() }));
    this.drain(input.sessionId);
    return result;
  }

  private save(message: MindMessage, key?: string) {
    if (!message.turnId) reject("缺少消息标识");
    this.db
      .prepare(
        "INSERT INTO mind_visible_messages VALUES(?,?,?,?) ON CONFLICT(session_id,turn_id,role) DO UPDATE SET message=excluded.message",
      )
      .run(
        message.sessionId,
        message.turnId,
        key ??
          (message.questionRequest
            ? `question:${message.questionRequest.requestId}`
            : message.role),
        JSON.stringify(message),
      );
  }
  private receive(
    frame: Extract<MindConnectorFrame, { type: "result" | "delta" | "question" | "segment" }>,
  ) {
    const { sessionId, turnId, eventId } = frame;
    if (this.getActiveTurnId(sessionId) !== turnId) return;
    if (frame.type === "segment" && !this.getStatus().capabilities.includes("segments")) return;
    if (frame.type === "delta" && !this.getStatus().capabilities.includes("streaming")) return;
    if (
      frame.type === "question" &&
      (!this.getStatus().capabilities.includes("questions") ||
        this.db
          .prepare("SELECT 1 FROM mind_visible_messages WHERE session_id=? AND role=?")
          .get(sessionId, `question:${frame.requestId}`))
    )
      return;
    const previous = this.db
      .prepare(
        "SELECT message FROM mind_visible_messages WHERE session_id=? AND turn_id=? AND role='assistant'",
      )
      .get(sessionId, turnId);
    // Hermes can deliver the final answer as an interim before the completion receipt.
    const preview =
      !previous && frame.type === "result" && frame.status === "complete" && !frame.text
        ? this.db
            .prepare(
              "SELECT role,message FROM mind_visible_messages WHERE session_id=? AND turn_id=? AND role LIKE 'segment:%' ORDER BY rowid DESC LIMIT 1",
            )
            .get(sessionId, turnId)
        : undefined;
    const current = previous ?? preview;
    const partial = current
      ? mindMessageSchema.parse(JSON.parse(String(current.message)))
      : undefined;
    const createdAt = new Date(this.now()).toISOString();
    const message: MindMessage =
      frame.type === "question"
        ? {
            messageId: randomUUID(),
            sessionId,
            turnId,
            role: "assistant",
            createdAt,
            text: "",
            status: "streaming",
            questionRequest: {
              requestId: frame.requestId,
              sessionId,
              turnId,
              kind: "elicitation",
              status: "pending",
              title: frame.group.questions[0]?.header || "补充提问",
              requestedSchema: { ...frame.group, async: frame.mode === "async" },
              options: [],
              createdAt,
            },
          }
        : {
            messageId: partial?.messageId ?? randomUUID(),
            role: "assistant",
            sessionId,
            turnId,
            createdAt: partial?.createdAt ?? new Date(this.now()).toISOString(),
            text:
              frame.type === "delta"
                ? (partial?.text ?? "") + frame.text
                : (frame.type === "result" && frame.status === "unknown") || !frame.text
                  ? (partial?.text ?? frame.text)
                  : frame.text,
            status:
              frame.type === "delta"
                ? "streaming"
                : frame.type === "segment"
                  ? "complete"
                  : frame.status === "unknown"
                    ? "unknown_outcome"
                    : frame.status,
          };
    this.db.exec("BEGIN");
    try {
      if (
        !this.db
          .prepare("INSERT OR IGNORE INTO mind_events VALUES(?,?,?)")
          .run(sessionId, turnId, eventId).changes
      ) {
        this.db.exec("ROLLBACK");
        return;
      }
      if (frame.type === "result") {
        this.db
          .prepare(
            "UPDATE mind_visible_messages SET message=json_set(message,'$.status','complete') WHERE session_id=? AND turn_id=? AND role LIKE 'question:%'",
          )
          .run(sessionId, turnId);
        this.db
          .prepare(`${cancelFinishedQuestions} AND session_id=? AND turn_id=?`)
          .run(sessionId, turnId);
      }
      if (frame.type === "segment" || frame.type === "result") {
        if (partial)
          this.db
            .prepare(
              "DELETE FROM mind_visible_messages WHERE session_id=? AND turn_id=? AND role='assistant'",
            )
            .run(sessionId, turnId);
      }
      if (preview)
        this.db
          .prepare(
            "UPDATE mind_visible_messages SET role='assistant' WHERE session_id=? AND turn_id=? AND role=?",
          )
          .run(sessionId, turnId, String(preview.role));
      this.save(message, frame.type === "segment" ? `segment:${eventId}` : undefined);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    if (frame.type === "result") {
      this.requests.cancel(
        sessionId,
        (frame.status === "complete" || frame.status === "unknown") &&
          this.resetting(sessionId, turnId)
          ? undefined
          : turnId,
      );
      this.settleSteer(sessionId, turnId, false);
    }
    if (frame.type === "segment")
      this.publish("mind.message.assistant", jsonObjectSchema.parse({ message }));
    const timeline = this.db
      .prepare(
        "SELECT message FROM mind_visible_messages WHERE session_id=? AND turn_id=? AND role!='user' AND role NOT LIKE 'steer:%' ORDER BY rowid",
      )
      .all(sessionId, turnId)
      .map((row) =>
        this.requests.annotate(mindMessageSchema.parse(JSON.parse(String(row.message)))),
      );
    if (frame.type === "question") this.requestChanged?.(message, true);
    if (frame.type === "result")
      for (const item of timeline)
        if (item.questionRequest?.status === "cancelled") this.requestChanged?.(item);
    if (frame.type !== "result") {
      if (frame.type === "question")
        this.publish("mind.session.updated", jsonObjectSchema.parse({ session: this.session() }));
      this.stream?.(
        sessionId,
        jsonObjectSchema.parse({
          sessionId,
          turnId,
          delta: frame.type === "delta" ? frame.text : "",
          timeline,
        }),
      );
      return;
    }
    const session = this.session();
    if (session.unknownTurn)
      this.publish(
        "mind.turn.unknown",
        jsonObjectSchema.parse({ unknownTurn: session.unknownTurn }),
      );
    else
      this.publish(
        "mind.turn.completed",
        jsonObjectSchema.parse({
          sessionId,
          turnId,
          text: message.text,
          status: message.status,
          message,
          timeline,
        }),
      );
    this.publish("mind.session.updated", jsonObjectSchema.parse({ session }));
    this.drain(sessionId);
  }

  private updateBoard(board: KanbanBoardSnapshot) {
    const { sessionId, capabilities } = this.getStatus();
    if (!sessionId || !capabilities.includes("kanban")) return;
    const serialized = JSON.stringify(board);
    const result = this.db
      .prepare(
        "INSERT INTO mind_board VALUES(?,?) ON CONFLICT(session_id) DO UPDATE SET board=excluded.board WHERE board<>excluded.board",
      )
      .run(sessionId, serialized);
    if (result.changes) this.publishBoard();
  }

  private publishBoard() {
    this.publish("kanban.board.synced", jsonObjectSchema.parse(this.getKanbanBoard({})));
  }

  getKanbanBoard(params: KanbanBoardGetParams) {
    const { sessionId, capabilities } = this.getStatus();
    if (!sessionId || !capabilities.includes("kanban")) reject("当前无法查看任务");
    const row = this.db.prepare("SELECT board FROM mind_board WHERE session_id=?").get(sessionId);
    if (!row) reject("正在同步任务，请稍后刷新");
    const board = kanbanBoardSnapshotSchema.parse(JSON.parse(String(row.board)));
    const links = new Set(this.store?.listLinkedTaskIds(sessionId) ?? []);
    board.tasks = board.tasks
      .filter(
        (task) =>
          (!params.status || task.status === params.status) &&
          (params.includeDone !== false || task.status !== "done"),
      )
      .map((task) => ({
        ...task,
        uri: formatKotoUri({ kind: "kanban", taskId: task.taskId }),
        linkedMindSessionIds: links.has(task.taskId) ? [sessionId] : [],
      }));
    board.epochId = this.store?.getEpochId() ?? board.epochId;
    board.hubSeq = this.store?.getLatestSeq() ?? board.hubSeq;
    return { board };
  }

  getKanbanTask({ taskId }: { taskId: string }) {
    const task = this.getKanbanBoard({}).board.tasks.find((t) => t.taskId === taskId);
    if (!task) reject("找不到任务");
    return { task };
  }

  openMindSessionForTask({
    taskId,
    mindSessionId,
    initialPrompt,
  }: KanbanTaskOpenMindSessionParams) {
    const { sessionId } = this.session();
    if (mindSessionId && mindSessionId !== sessionId) reject("只能进入当前对话");
    const { task } = this.getKanbanTask({ taskId });
    if (!this.store) reject("暂时无法关联任务");
    const link = this.store.upsertMindTaskLink({
      taskId,
      mindSessionId: sessionId,
      taskTitle: task.title,
      nowMs: this.now(),
    });
    if (!task.linkedMindSessionIds.includes(sessionId)) {
      this.publishBoard();
      this.publish("mind.session.updated", jsonObjectSchema.parse({ session: this.session() }));
    }
    if (initialPrompt)
      this.sendMindMessage({ sessionId, text: initialPrompt, linkedTaskId: taskId });
    return {
      task: { ...task, linkedMindSessionIds: [sessionId] },
      session: this.session(),
      link,
      created: false,
      injectedReference: `@${task.uri}`,
    };
  }

  close() {
    this.resetSkills();
    this.requests.close();
    if (this.active) this.history?.record("closed", "manual");
    this.active = undefined;
    for (const ws of this.server.clients) ws.terminate();
    this.server.close();
  }
}
