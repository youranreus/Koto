#!/usr/bin/env node
/**
 * Realistic fake Hermes v1.0.0 Sidecar binary for Hub integration tests (#46).
 * Strictly enforces the empirical #21 PoC contracts:
 *  - `gateway ensure --json` spawns/reuses a live gateway process and prints JSON readiness.
 *  - POSIX gateway.sock protocol 1: `identify`, `resolve-profile`, `session-ticket` (interactive | native-http).
 *  - WS /api/ws: accepts ONLY `interactive` ticket via subprotocols ["hermes-gateway-v1", "hermes-gateway-ticket.<t>"].
 *  - /api/plugins/kanban/* REST & WS /api/plugins/kanban/events: accepts ONLY loopback WITHOUT Origin +
 *    X-Hermes-Gateway-Ticket with `native-http` ticket; runs native `wake_due_scheduled` auto-wakeup!
 */
import { execFileSync, spawn } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as createHttpServer } from "node:http";
import { createConnection, createServer as createNetServer } from "node:net";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const HERMES_HOME = process.env.HERMES_HOME;
const HERMES_MANAGED_DIR = process.env.HERMES_MANAGED_DIR;
const GATEWAY_SOCK =
  process.env.HERMES_GATEWAY_SOCK ||
  process.env.HERMES_GATEWAY_SOCKET ||
  join(HERMES_HOME || ".", "gateway.sock");

function fail(msg) {
  process.stderr.write(`${msg}\n`);
  process.exit(1);
}

if (!HERMES_HOME) {
  fail("HERMES_HOME is required");
}
if (!HERMES_MANAGED_DIR || !existsSync(join(HERMES_MANAGED_DIR, "config.yaml"))) {
  fail(`HERMES_MANAGED_DIR/config.yaml missing: ${HERMES_MANAGED_DIR}`);
}

function querySocket(sockPath, payload, timeoutMs = 3000) {
  return new Promise((resolve, reject) => {
    if (!existsSync(sockPath)) {
      reject(new Error("socket missing"));
      return;
    }
    const conn = createConnection({ path: sockPath });
    let buf = "";
    const timer = setTimeout(() => {
      conn.destroy();
      reject(new Error("socket timeout"));
    }, timeoutMs);
    conn.on("connect", () => {
      conn.write(`${JSON.stringify(payload)}\n`, "utf8");
    });
    conn.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      const idx = buf.indexOf("\n");
      if (idx !== -1) {
        clearTimeout(timer);
        conn.destroy();
        try {
          resolve(JSON.parse(buf.slice(0, idx)));
        } catch (err) {
          reject(err);
        }
      }
    });
    conn.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

// ---- Minimal RFC 6455 Server WebSocket helper (zero deps) ----
class MiniWsClient {
  constructor(socket) {
    this.socket = socket;
    this.buf = Buffer.alloc(0);
    this.closed = false;
    this.messageHandlers = [];
    this.closeHandlers = [];

    socket.on("data", (chunk) => {
      this.buf = Buffer.concat([this.buf, chunk]);
      this.drainFrames();
    });
    socket.on("close", () => this.emitClose());
    socket.on("error", () => this.emitClose());
  }

  onMessage(fn) {
    this.messageHandlers.push(fn);
  }

  onClose(fn) {
    this.closeHandlers.push(fn);
  }

  sendJson(obj) {
    this.sendFrame(0x1, Buffer.from(JSON.stringify(obj), "utf8"));
  }

  sendFrame(opcode, payload) {
    if (this.closed || this.socket.destroyed) return;
    const len = payload.length;
    let header;
    if (len < 126) {
      header = Buffer.from([0x80 | opcode, len]);
    } else if (len < 65536) {
      header = Buffer.alloc(4);
      header[0] = 0x80 | opcode;
      header[1] = 126;
      header.writeUInt16BE(len, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      header[1] = 127;
      header.writeBigUInt64BE(BigInt(len), 2);
    }
    try {
      this.socket.write(Buffer.concat([header, payload]));
    } catch {
      this.emitClose();
    }
  }

  close() {
    if (this.closed) return;
    this.sendFrame(0x8, Buffer.from([0x03, 0xe8]));
    this.emitClose();
    try {
      this.socket.end();
    } catch {
      // ignore
    }
  }

  emitClose() {
    if (this.closed) return;
    this.closed = true;
    for (const fn of this.closeHandlers) fn();
  }

  drainFrames() {
    while (this.buf.length >= 2) {
      const b1 = this.buf[0];
      const b2 = this.buf[1];
      const opcode = b1 & 0x0f;
      const masked = (b2 & 0x80) !== 0;
      let length = b2 & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (this.buf.length < 4) return;
        length = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (this.buf.length < 10) return;
        length = Number(this.buf.readBigUInt64BE(2));
        offset = 10;
      }
      const maskLen = masked ? 4 : 0;
      if (this.buf.length < offset + maskLen + length) return;
      const maskKey = masked ? this.buf.subarray(offset, offset + 4) : null;
      offset += maskLen;
      const payload = Buffer.from(this.buf.subarray(offset, offset + length));
      this.buf = this.buf.subarray(offset + length);
      if (maskKey) {
        for (let i = 0; i < payload.length; i += 1) {
          payload[i] ^= maskKey[i % 4];
        }
      }
      if (opcode === 0x8) {
        this.close();
        return;
      }
      if (opcode === 0x9) {
        this.sendFrame(0x0a, payload);
        continue;
      }
      if (opcode === 0x1) {
        const text = payload.toString("utf8");
        for (const fn of this.messageHandlers) fn(text);
      }
    }
  }
}

function acceptWsUpgrade(req, socket, negotiatedProtocol) {
  const key = req.headers["sec-websocket-key"];
  const accept = createHash("sha1").update(`${key}${WS_GUID}`, "ascii").digest("base64");
  const lines = [
    "HTTP/1.1 101 Switching Protocols",
    "Upgrade: websocket",
    "Connection: Upgrade",
    `Sec-WebSocket-Accept: ${accept}`,
  ];
  if (negotiatedProtocol) {
    lines.push(`Sec-WebSocket-Protocol: ${negotiatedProtocol}`);
  }
  lines.push("", "");
  socket.write(lines.join("\r\n"));
  return new MiniWsClient(socket);
}

function rejectUpgrade(socket, status = 403, reason = "Forbidden") {
  socket.write(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  socket.destroy();
}

// ---- Gateway Server (--serve) ----
function runGatewayServer() {
  mkdirSync(HERMES_HOME, { recursive: true });
  mkdirSync(dirname(GATEWAY_SOCK), { recursive: true });
  if (existsSync(GATEWAY_SOCK)) {
    rmSync(GATEWAY_SOCK, { force: true });
  }
  if (GATEWAY_SOCK !== join(HERMES_HOME, "gateway.sock")) {
    writeFileSync(join(HERMES_HOME, "gateway.sock.path"), `${GATEWAY_SOCK}\n`, "utf8");
  }

  const stateFile = join(HERMES_HOME, "fake-gateway-state.json");
  const loadState = () => {
    if (existsSync(stateFile)) {
      try {
        const parsed = JSON.parse(readFileSync(stateFile, "utf8"));
        return {
          sessions: parsed.sessions || {},
          tasks: parsed.tasks || {},
          latestKanbanEventId: parsed.latestKanbanEventId || 0,
          configUpdates: Array.isArray(parsed.configUpdates) ? parsed.configUpdates : [],
          resumeCalls: Array.isArray(parsed.resumeCalls) ? parsed.resumeCalls : [],
          closeCalls: Array.isArray(parsed.closeCalls) ? parsed.closeCalls : [],
          lastChildEnvKeys: [],
        };
      } catch {
        // fallback
      }
    }
    return {
      sessions: {},
      tasks: {},
      latestKanbanEventId: 0,
      configUpdates: [],
      resumeCalls: [],
      closeCalls: [],
      lastChildEnvKeys: [],
    };
  };
  const state = loadState();
  // Record observed child env keys on startup for env-isolation verification.
  state.lastChildEnvKeys = Object.keys(process.env).sort();
  // Real Hermes crash recovery: any in-flight `started` admission persisted before an unclean
  // shutdown becomes `status: "unknown"` in CanonicalSnapshot.pending after restart.
  for (const s of Object.values(state.sessions)) {
    if (!Array.isArray(s.pending)) {
      s.pending = [];
    }
    for (const adm of s.pending) {
      if (adm.status === "started") {
        adm.status = "unknown";
        adm.reason = "owner restarted mid-turn";
      }
    }
    s.running = false;
  }
  const saveState = () => {
    writeFileSync(stateFile, JSON.stringify(state, null, 2), "utf8");
  };
  saveState();

  const instanceId = `fake-inst-${randomBytes(4).toString("hex")}`;
  const tickets = new Map(); // token -> { purpose, expiresAt }
  const interactiveClients = new Set();
  const kanbanEventClients = new Set();
  const runningTurns = new Map(); // storedSessionId -> { timer, turnId, admissionId }
  // Ephemeral runtime live sessions (NOT persisted across gateway restarts).
  const liveSessions = new Map(); // liveSessionId -> storedSessionId
  const storedToLive = new Map(); // storedSessionId -> liveSessionId

  const buildCanonicalSnapshot = (s, liveId) => ({
    session_id: liveId,
    stored_session_id: s.stored_session_id,
    messages: s.messages,
    message_count: s.messages.length,
    running: Boolean(s.running),
    authority_epoch: 1,
    replay_epoch: instanceId,
    last_sequence: s.last_sequence || 0,
    subscription_id: `sub-${randomBytes(4).toString("hex")}`,
    revision: s.revision || 1,
    execution_generation: s.execution_generation || 1,
    pending: Array.isArray(s.pending) ? s.pending : [],
    prompts: [],
    info: {
      title: s.title,
      model: s.model,
      provider: s.provider,
      reasoning_effort: s.reasoning_effort,
    },
  });

  const mintTicket = (purpose) => {
    const token = `${purpose}-${randomBytes(12).toString("hex")}`;
    tickets.set(token, { purpose, expiresAt: Date.now() + 30_000 });
    return token;
  };

  const consumeTicket = (token, requiredPurpose) => {
    if (!token) return false;
    const entry = tickets.get(token);
    if (!entry) return false;
    tickets.delete(token);
    if (Date.now() > entry.expiresAt) return false;
    return entry.purpose === requiredPurpose;
  };

  const broadcastInteractiveEvent = (type, sessionId, payload) => {
    const frame = {
      jsonrpc: "2.0",
      method: "event",
      params: {
        type,
        ...(sessionId ? { session_id: sessionId } : {}),
        payload,
      },
    };
    for (const client of [...interactiveClients]) {
      client.sendJson(frame);
    }
  };

  const broadcastKanbanEvent = (taskId, kind, payload = {}) => {
    state.latestKanbanEventId += 1;
    saveState();
    const ev = {
      id: state.latestKanbanEventId,
      task_id: taskId,
      kind,
      payload,
      created_at: new Date().toISOString(),
    };
    for (const client of [...kanbanEventClients]) {
      client.sendJson({ events: [ev] });
    }
  };

  const resolveDeadlineFromParams = (until, reason) => {
    let raw = typeof until === "string" && until.trim().length > 0 ? until.trim() : null;
    if (!raw && typeof reason === "string") {
      const m = /SCHEDULED_UNTIL=([^\s]+)/.exec(reason);
      if (m) raw = m[1];
    }
    if (!raw) return null;
    const ms = Date.parse(raw);
    if (Number.isNaN(ms)) {
      throw new Error(`Invalid scheduled deadline: ${raw}`);
    }
    return Math.floor(ms / 1000);
  };

  // Native Kanban dispatcher tick implementing Hermes v1.0.0 wake_due_scheduled (100ms in test mode)
  const wakeTimer = setInterval(() => {
    const nowSec = Math.floor(Date.now() / 1000);
    for (const task of Object.values(state.tasks)) {
      if (
        task.status === "scheduled" &&
        typeof task.scheduled_until === "number" &&
        task.scheduled_until <= nowSec
      ) {
        const deadline = task.scheduled_until;
        task.status = "todo";
        task.scheduled_until = null;
        task.updated_at = new Date().toISOString();
        broadcastKanbanEvent(task.id, "unblocked", {
          reason: "scheduled deadline elapsed",
          status: "todo",
          deadline,
        });
      }
    }
  }, 100);
  wakeTimer.unref();

  const sendJsonHttp = (res, status, data) => {
    const body = JSON.stringify(data);
    res.writeHead(status, {
      "Content-Type": "application/json",
      "Content-Length": Buffer.byteLength(body),
    });
    res.end(body);
  };

  const readJsonHttp = (req) =>
    new Promise((resolve, reject) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8").trim();
        if (!raw) {
          resolve({});
          return;
        }
        try {
          resolve(JSON.parse(raw));
        } catch (err) {
          reject(err);
        }
      });
      req.on("error", reject);
    });

  const httpServer = createHttpServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    const pathname = url.pathname;

    // Enforce #21 empirical auth matrix on /api/plugins/kanban/*
    if (pathname.startsWith("/api/plugins/kanban")) {
      if (req.headers.origin !== undefined) {
        sendJsonHttp(res, 403, { error: "Origin header forbidden on native-http kanban endpoint" });
        return;
      }
      const ticket = req.headers["x-hermes-gateway-ticket"];
      if (!consumeTicket(typeof ticket === "string" ? ticket : "", "native-http")) {
        sendJsonHttp(res, 403, { error: "Valid native-http ticket required" });
        return;
      }

      try {
        if (req.method === "GET" && pathname === "/api/plugins/kanban/board") {
          const allTasks = Object.values(state.tasks);
          const colStatuses = [
            "triage",
            "todo",
            "ready",
            "in_progress",
            "review",
            "scheduled",
            "blocked",
            "done",
          ];
          const columns = colStatuses.map((st) => ({
            status: st,
            title: st.replace(/_/g, " "),
            tasks: allTasks.filter((t) => t.status === st),
          }));
          sendJsonHttp(res, 200, {
            columns,
            latest_event_id: state.latestKanbanEventId,
            now: Math.floor(Date.now() / 1000),
            assignees: ["default"],
            tenants: [],
          });
          return;
        }

        if (req.method === "POST" && pathname === "/api/plugins/kanban/tasks") {
          const body = await readJsonHttp(req);
          const id = `task-${randomBytes(4).toString("hex")}`;
          const nowIso = new Date().toISOString();
          const task = {
            id,
            title: String(body.title || "Untitled Task"),
            description: String(body.description || ""),
            status: body.triage ? "triage" : String(body.status || "todo"),
            priority: String(body.priority || "normal"),
            labels: Array.isArray(body.labels) ? body.labels : [],
            parents: Array.isArray(body.parents) ? body.parents : [],
            assignee: "default",
            scheduled_until: null,
            schedule_reason: null,
            comments: [],
            created_at: nowIso,
            updated_at: nowIso,
          };
          state.tasks[id] = task;
          broadcastKanbanEvent(id, "created", { status: task.status });
          sendJsonHttp(res, 201, { task });
          return;
        }

        const taskMatch =
          /^\/api\/plugins\/kanban\/tasks\/([^/]+)(?:\/(schedule|unblock|comments))?$/.exec(
            pathname,
          );
        if (taskMatch) {
          const taskId = decodeURIComponent(taskMatch[1]);
          const action = taskMatch[2];
          const task = state.tasks[taskId];
          if (!task) {
            sendJsonHttp(res, 404, { error: `Task ${taskId} not found` });
            return;
          }

          if (!action && req.method === "GET") {
            sendJsonHttp(res, 200, { task, comments: task.comments });
            return;
          }

          if (!action && req.method === "PATCH") {
            const body = await readJsonHttp(req);
            if (typeof body.title === "string") task.title = body.title;
            if (typeof body.description === "string") task.description = body.description;
            if (typeof body.priority === "string") task.priority = body.priority;
            if (Array.isArray(body.labels)) task.labels = body.labels;
            if (typeof body.status === "string") {
              task.status = body.status;
              if (body.status !== "scheduled") {
                task.scheduled_until = null;
              }
            }
            task.updated_at = new Date().toISOString();
            broadcastKanbanEvent(taskId, "updated", { status: task.status });
            sendJsonHttp(res, 200, { task });
            return;
          }

          if (!action && req.method === "DELETE") {
            delete state.tasks[taskId];
            broadcastKanbanEvent(taskId, "deleted", {});
            sendJsonHttp(res, 200, { deleted: taskId });
            return;
          }

          if (action === "schedule" && req.method === "POST") {
            const body = await readJsonHttp(req);
            const deadline = resolveDeadlineFromParams(body.until, body.reason);
            task.status = "scheduled";
            task.scheduled_until = deadline;
            task.schedule_reason = typeof body.reason === "string" ? body.reason : null;
            task.updated_at = new Date().toISOString();
            broadcastKanbanEvent(taskId, "scheduled", {
              deadline,
              reason: task.schedule_reason,
            });
            sendJsonHttp(res, 200, { task });
            return;
          }

          if (action === "unblock" && req.method === "POST") {
            task.status = "todo";
            task.scheduled_until = null;
            task.schedule_reason = null;
            task.updated_at = new Date().toISOString();
            broadcastKanbanEvent(taskId, "unblocked", { reason: "manual unblock", status: "todo" });
            sendJsonHttp(res, 200, { task });
            return;
          }

          if (action === "comments" && req.method === "POST") {
            const body = await readJsonHttp(req);
            const comment = {
              id: `cmt-${randomBytes(4).toString("hex")}`,
              author: "user",
              body: String(body.body || ""),
              created_at: new Date().toISOString(),
            };
            task.comments.push(comment);
            task.updated_at = comment.created_at;
            broadcastKanbanEvent(taskId, "commented", { comment_id: comment.id });
            sendJsonHttp(res, 201, { comment, task });
            return;
          }
        }
      } catch (err) {
        sendJsonHttp(res, 400, { error: err instanceof Error ? err.message : String(err) });
        return;
      }
    }

    sendJsonHttp(res, 404, { error: "Not found" });
  });

  httpServer.on("upgrade", (req, socket) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");

    if (url.pathname === "/api/ws") {
      if (req.headers.origin !== undefined) {
        rejectUpgrade(socket, 403, "Forbidden");
        return;
      }
      const rawProtos = String(req.headers["sec-websocket-protocol"] || "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const hasGatewayProto = rawProtos.includes("hermes-gateway-v1");
      const ticketProto = rawProtos.find((p) => p.startsWith("hermes-gateway-ticket."));
      const token = ticketProto ? ticketProto.slice("hermes-gateway-ticket.".length) : "";
      if (!hasGatewayProto || !consumeTicket(token, "interactive")) {
        rejectUpgrade(socket, 403, "Forbidden");
        return;
      }

      const client = acceptWsUpgrade(req, socket, "hermes-gateway-v1");
      interactiveClients.add(client);
      client.onClose(() => interactiveClients.delete(client));

      // First frame MUST be event(type: "gateway.ready") per #21 PoC
      client.sendJson({
        jsonrpc: "2.0",
        method: "event",
        params: {
          type: "gateway.ready",
          payload: { session_authority: true, change_events: true },
        },
      });

      const clarifications = new Map();
      client.onMessage((raw) => {
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }
        const { id, method, params = {} } = msg;
        const reply = (result) => client.sendJson({ jsonrpc: "2.0", id, result });
        const replyErr = (code, message, data) =>
          client.sendJson({
            jsonrpc: "2.0",
            id,
            error: { code, message, ...(data !== undefined ? { data } : {}) },
          });

        if (!method && clarifications.has(id)) {
          clarifications.get(id)(msg.result);
          clarifications.delete(id);
          return;
        }
        if (method === "client.capabilities") {
          reply({
            canonical_clarify_batch: true,
            server_requests: ["approval", "clarify"],
            declines_not_shown: true,
          });
          return;
        }

        if (method === "session.create") {
          // Enforce real Hermes v1.0.0 CanonicalCreateParams contract:
          // - source must be in {'cli', 'tui', 'gui', 'acp', 'tool', 'oneshot'}
          // - reasoning_effort and messages are forbidden extra keys
          const allowedCreateKeys = new Set([
            "profile",
            "request_id",
            "source",
            "cwd",
            "row_cwd",
            "project_id",
            "model",
            "provider",
            "base_url",
            "api_key",
            "toolsets",
            "reasoning",
            "max_turns",
            "ignore_rules",
            "yolo",
            "safe_mode",
            "ignore_user_config",
            "skills",
            "checkpoints",
            "accept_hooks",
            "pass_session_id",
            "editor",
            "title",
            "hidden",
            "follow_profile_config",
            "service_tier",
            "cwd_explicit",
            "run_budget",
            "verbose",
            "client_env",
            "client",
          ]);
          const allowedSources = new Set(["cli", "tui", "gui", "acp", "tool", "oneshot"]);
          const unknownKeys = Object.keys(params).filter((k) => !allowedCreateKeys.has(k));
          if (unknownKeys.length > 0) {
            replyErr(4001, "invalid_params", { reason: "invalid_params", fields: unknownKeys });
            return;
          }
          if (params.source !== undefined && !allowedSources.has(params.source)) {
            replyErr(4001, "invalid_params", { reason: "invalid_params", fields: ["source"] });
            return;
          }
          const storedId = `mind-${randomBytes(4).toString("hex")}`;
          const liveId = `live-${randomBytes(6).toString("hex")}`;
          const nowIso = new Date().toISOString();
          const session = {
            stored_session_id: storedId,
            session_id: storedId,
            id: storedId,
            title: params.title || "",
            model: params.model || "claude-sonnet-4-6",
            provider: params.provider || "anthropic",
            reasoning_effort: params.reasoning || null,
            started_at: nowIso,
            updated_at: nowIso,
            running: false,
            last_sequence: 0,
            revision: 1,
            execution_generation: 1,
            messages: [],
            pending: [],
          };
          state.sessions[storedId] = session;
          liveSessions.set(liveId, storedId);
          storedToLive.set(storedId, liveId);
          saveState();
          reply(buildCanonicalSnapshot(session, liveId));
          return;
        }

        if (method === "session.resume") {
          const storedId = String(params.session_id || "");
          const s = state.sessions[storedId];
          if (!s) {
            replyErr(4004, `Stored session not found: ${storedId}`);
            return;
          }
          let liveId = storedToLive.get(storedId);
          if (!liveId) {
            liveId = `live-${randomBytes(6).toString("hex")}`;
            liveSessions.set(liveId, storedId);
            storedToLive.set(storedId, liveId);
          }
          state.resumeCalls.push({ storedId, liveId });
          saveState();
          reply(buildCanonicalSnapshot(s, liveId));
          return;
        }

        if (method === "session.detach") {
          const liveId = String(params.session_id || "");
          const subId = String(params.subscription_id || "");
          if (!liveId || !subId) {
            replyErr(4001, "invalid_params", { reason: "invalid_params" });
            return;
          }
          const storedId = liveSessions.get(liveId);
          if (storedId) {
            liveSessions.delete(liveId);
            if (storedToLive.get(storedId) === liveId) {
              storedToLive.delete(storedId);
            }
            state.closeCalls.push({ liveId, storedId });
            saveState();
          }
          reply({ session_id: liveId, subscription_id: subId, detached: true });
          return;
        }

        if (method === "session.mutate") {
          const storedId = String(params.session_id || "");
          const s = state.sessions[storedId];
          if (!s) {
            replyErr(4004, `Session not found: ${storedId}`, { reason: "not_found" });
            return;
          }
          if (
            typeof params.request_id !== "string" ||
            params.request_id.length === 0 ||
            typeof params.expected_revision !== "number" ||
            typeof params.operation !== "string" ||
            typeof params.payload !== "object" ||
            params.payload === null
          ) {
            replyErr(4001, "invalid_params", { reason: "invalid_params" });
            return;
          }
          if (params.expected_revision !== (s.revision || 1)) {
            replyErr(4001, "revision_conflict", {
              reason: "revision_conflict",
              revision: s.revision || 1,
              execution_generation: s.execution_generation || 1,
            });
            return;
          }
          if (params.operation === "rename") {
            const title = typeof params.payload.title === "string" ? params.payload.title : "";
            if (!title) {
              replyErr(4001, "invalid_params", { reason: "invalid_params" });
              return;
            }
            s.title = title;
            s.revision = (s.revision || 1) + 1;
            s.updated_at = new Date().toISOString();
            saveState();
            broadcastInteractiveEvent("session.title", s.stored_session_id, {
              session_id: s.stored_session_id,
              title: s.title,
            });
            reply({
              session_id: s.stored_session_id,
              operation: "rename",
              revision: s.revision,
              title: s.title,
            });
            return;
          }
          if (params.operation === "delete") {
            if (
              typeof params.expected_generation !== "number" ||
              params.expected_generation !== (s.execution_generation || 1)
            ) {
              replyErr(4001, "stale_generation", {
                reason: "stale_generation",
                revision: s.revision || 1,
                execution_generation: s.execution_generation || 1,
              });
              return;
            }
            const active = runningTurns.get(storedId);
            if (active) {
              clearTimeout(active.timer);
              runningTurns.delete(storedId);
            }
            const liveId = storedToLive.get(storedId);
            if (liveId) {
              liveSessions.delete(liveId);
              storedToLive.delete(storedId);
              state.closeCalls.push({ liveId, storedId });
            }
            delete state.sessions[storedId];
            saveState();
            reply({
              session_id: storedId,
              operation: "delete",
              revision: (s.revision || 1) + 1,
            });
            return;
          }
          replyErr(4001, "invalid_params", { reason: "invalid_params" });
          return;
        }

        if (method === "session.list") {
          const scope = params.scope || "live";
          if (scope !== "live" && scope !== "stored") {
            replyErr(4001, "invalid_params", { reason: "invalid_params", fields: ["scope"] });
            return;
          }
          if ("title" in params && "scope" in params) {
            replyErr(4001, "invalid_params", { reason: "invalid_params" });
            return;
          }
          const sessions = Object.values(state.sessions).map((s) => ({
            session_id: s.stored_session_id || s.session_id,
            id: s.stored_session_id || s.id,
            title: s.title,
            started_at: s.started_at,
            last_active_at: s.updated_at,
            message_count: s.messages.length,
            running: s.running,
            model: s.model,
            provider: s.provider,
            reasoning_effort: s.reasoning_effort,
          }));
          reply({ sessions, scope });
          return;
        }

        if (method === "session.history") {
          const s = state.sessions[params.session_id];
          if (!s) {
            replyErr(4004, `Session not found: ${params.session_id}`);
            return;
          }
          reply({
            count: s.messages.length,
            messages: s.messages,
          });
          return;
        }

        if (method === "session.interrupt") {
          const liveId = String(params.session_id || "");
          if (typeof params.execution_generation !== "number") {
            replyErr(4001, "invalid_params", {
              reason: "invalid_params",
              fields: ["execution_generation"],
            });
            return;
          }
          const storedId = liveSessions.get(liveId);
          const s = storedId ? state.sessions[storedId] : null;
          if (!s) {
            replyErr(4004, `Live session not found: ${liveId}; call session.resume first`);
            return;
          }
          const active = runningTurns.get(storedId);
          if (active) {
            clearTimeout(active.timer);
            runningTurns.delete(storedId);
            s.pending = (s.pending || []).filter((p) => p.admission_id !== active.admissionId);
          }
          s.running = false;
          saveState();
          broadcastInteractiveEvent("message.complete", liveId, {
            turn_id: active?.turnId || "turn-interrupted",
            status: "interrupted",
            text: "",
          });
          reply({
            ref: { profile_id: HERMES_HOME, session_id: storedId },
            instance_id: instanceId,
            authority_epoch: 1,
            revision: s.revision || 1,
            execution_generation: s.execution_generation || 1,
            execution_state: "idle",
          });
          return;
        }

        if (method === "prompt.submit") {
          const liveId = String(params.session_id || "");
          const submissionId = params.submission_id || params.input_id;
          if (typeof submissionId !== "string" || submissionId.length === 0) {
            replyErr(4001, "invalid_params", {
              reason: "invalid_params",
              fields: ["submission_id"],
            });
            return;
          }
          const storedId = liveSessions.get(liveId);
          const s = storedId ? state.sessions[storedId] : null;
          if (!s) {
            replyErr(4004, `Live session not found: ${liveId}; call session.resume first`);
            return;
          }
          if (Array.isArray(s.pending) && s.pending.some((p) => p.status === "unknown")) {
            replyErr(4009, "Session has unresolved unknown admission; call prompt.resolve_unknown");
            return;
          }
          const text = String(params.text || "");
          if (text.includes("[SUBMIT_ERROR]") || text.includes("[SUBMIT_UNKNOWN]")) {
            reply({ status: text.includes("[SUBMIT_ERROR]") ? "error" : "unknown" });
            return;
          }
          const turnId = `turn-${randomUUID().slice(0, 8)}`;
          const admissionId = `adm-${randomUUID().slice(0, 8)}`;
          const inputId = `inp-${randomUUID().slice(0, 8)}`;
          const nowIso = new Date().toISOString();
          s.last_sequence = (s.last_sequence || 0) + 1;
          s.messages.push({
            id: `msg-u-${randomBytes(4).toString("hex")}`,
            role: "user",
            content: text,
            turn_id: turnId,
            timestamp: nowIso,
          });
          s.running = true;
          s.updated_at = nowIso;
          saveState();

          reply({
            admission_id: admissionId,
            ref: { profile_id: HERMES_HOME, session_id: storedId },
            sequence: s.last_sequence,
            status: "started",
            outcome: null,
            authority_epoch: 1,
            execution_generation: s.execution_generation || 1,
            turn_id: turnId,
          });

          if (text.startsWith("[NATIVE_") && params.clarify_batch) {
            const requestId = "srq-" + turnId;
            broadcastInteractiveEvent("message.start", liveId, { turn_id: turnId });
            clarifications.set(requestId, (result) => {
              const content = JSON.stringify(result);
              s.messages.push({ role: "assistant", content, turn_id: turnId });
              s.running = false;
              saveState();
              broadcastInteractiveEvent("message.complete", liveId, {
                turn_id: turnId,
                status: "complete",
                text: content,
              });
            });
            client.sendJson({
              jsonrpc: "2.0",
              id: requestId,
              method: "clarify",
              params: {
                session_id: liveId,
                questions: [
                  { qid: "q0", question: "选哪些？", choices: ["甲", "乙"], multi_select: true },
                  { qid: "q1", question: "说明？", multi_select: false },
                ],
              },
            });
            if (text === "[NATIVE_TIMEOUT]")
              setTimeout(
                () =>
                  broadcastInteractiveEvent("request.cancel", liveId, {
                    id: requestId,
                    method: "clarify",
                    reason: "timeout",
                  }),
                300,
              );
            return;
          }

          if (text.includes("[TRIGGER_UNKNOWN]")) {
            s.running = false;
            s.execution_generation = 7;
            const pendingAdmission = {
              admission_id: admissionId,
              ref: { profile_id: HERMES_HOME, session_id: storedId },
              sequence: s.last_sequence,
              status: "unknown",
              outcome: null,
              authority_epoch: 1,
              execution_generation: 7,
              input_id: inputId,
              text,
              reason: "owner restarted mid-turn",
            };
            s.pending = [...(s.pending || []), pendingAdmission];
            saveState();
            if (text.includes("[PROBE_KOTO_CONTEXT_AND_MCP]")) {
              void (async () => {
                const sections = [];
                // 1. Execute the real Python zero-fork koto-context plugin pre_llm_call hook!
                try {
                  const thisFile = fileURLToPath(import.meta.url);
                  const pluginPath = resolve(
                    dirname(thisFile),
                    "../../../../../hermes/plugins/koto-context/__init__.py",
                  );
                  const pyScript = [
                    "import importlib.util, json, sys",
                    "spec = importlib.util.spec_from_file_location('koto_context', sys.argv[1])",
                    "mod = importlib.util.module_from_spec(spec)",
                    "spec.loader.exec_module(mod)",
                    "hooks = {}",
                    "class Ctx:",
                    "  def register_hook(self, name, fn): hooks[name] = fn",
                    "mod.register(Ctx())",
                    "res = hooks['pre_llm_call'](session_id=sys.argv[2], user_message=sys.argv[3])",
                    "print(json.dumps(res))",
                  ].join("\n");
                  const rawOut = execFileSync(
                    "python3",
                    ["-c", pyScript, pluginPath, storedId, text],
                    { env: process.env, encoding: "utf8", timeout: 5_000 },
                  ).trim();
                  const hookResult = JSON.parse(rawOut);
                  sections.push(
                    `[PRE_LLM_CALL_CONTEXT]\n${hookResult && typeof hookResult.context === "string" ? hookResult.context : "NONE"}`,
                  );
                } catch (err) {
                  sections.push(
                    `[PRE_LLM_CALL_ERROR]\n${err instanceof Error ? err.message : String(err)}`,
                  );
                }

                // 2. Call the live Hub loopback MCP server using managed env coordinates
                const mcpUrl = process.env.KOTO_HUB_MCP_URL;
                const token = process.env.KOTO_HUB_INTERNAL_TOKEN;
                if (mcpUrl && token) {
                  try {
                    let rpcId = 1;
                    const callMcp = async (mcpMethod, mcpParams) => {
                      const res = await fetch(mcpUrl, {
                        method: "POST",
                        headers: {
                          "Content-Type": "application/json",
                          Authorization: `Bearer ${token}`,
                        },
                        body: JSON.stringify({
                          jsonrpc: "2.0",
                          id: rpcId++,
                          method: mcpMethod,
                          ...(mcpParams !== undefined ? { params: mcpParams } : {}),
                        }),
                      });
                      return await res.json();
                    };
                    await callMcp("initialize", { protocolVersion: "2025-03-26" });
                    const toolsRes = await callMcp("tools/list");
                    const toolNames = (toolsRes?.result?.tools || []).map((t) => t.name);
                    sections.push(`[MCP_TOOLS]\n${JSON.stringify(toolNames)}`);

                    const callMatches = [
                      ...text.matchAll(/\[MCP_CALL:([a-z0-9_.-]+):(\{[^\]]*\})\]/gi),
                    ];
                    for (const m of callMatches) {
                      const toolName = m[1];
                      const toolArgs = JSON.parse(m[2]);
                      const toolOut = await callMcp("tools/call", {
                        name: toolName,
                        arguments: toolArgs,
                      });
                      sections.push(`[MCP_RESULT:${toolName}]\n${JSON.stringify(toolOut?.result)}`);
                    }
                  } catch (err) {
                    sections.push(
                      `[MCP_ERROR]\n${err instanceof Error ? err.message : String(err)}`,
                    );
                  }
                }

                sections.push(`[RECEIVED_PROMPT]\n${text}`);
                const fullText = sections.join("\n\n");

                broadcastInteractiveEvent("message.start", liveId, { turn_id: turnId });
                broadcastInteractiveEvent("message.delta", liveId, {
                  turn_id: turnId,
                  text: fullText,
                  segment: 0,
                  offset: 0,
                });
                s.messages.push({
                  id: `msg-a-${randomBytes(4).toString("hex")}`,
                  role: "assistant",
                  content: fullText,
                  turn_id: turnId,
                  timestamp: new Date().toISOString(),
                });
                s.running = false;
                s.updated_at = new Date().toISOString();
                saveState();
                broadcastInteractiveEvent("message.complete", liveId, {
                  turn_id: turnId,
                  status: "complete",
                  text: fullText,
                });
              })();
              return;
            }

            setTimeout(() => {
              broadcastInteractiveEvent("prompt.receipt", liveId, {
                ...pendingAdmission,
                session_id: liveId,
                stored_session_id: storedId,
              });
            }, 10);
            return;
          }

          if (text.includes("[SLOW_TURN]")) {
            s.execution_generation = (s.execution_generation || 1) + 1;
            const execGen = s.execution_generation;
            const startedAdmission = {
              admission_id: admissionId,
              ref: { profile_id: HERMES_HOME, session_id: storedId },
              sequence: s.last_sequence,
              status: "started",
              outcome: null,
              authority_epoch: 1,
              execution_generation: execGen,
              input_id: inputId,
              text,
            };
            s.pending = [...(s.pending || []), startedAdmission];
            saveState();
            broadcastInteractiveEvent("message.start", liveId, { turn_id: turnId });
            if (text.includes("[SLOW_TURN] partial"))
              broadcastInteractiveEvent("message.delta", liveId, {
                turn_id: turnId,
                segment: 0,
                offset: 0,
                text: "部分",
              });
            const timer = setTimeout(() => {
              runningTurns.delete(storedId);
              s.pending = (s.pending || []).filter((p) => p.admission_id !== admissionId);
              s.running = false;
              saveState();
              broadcastInteractiveEvent("message.complete", liveId, {
                turn_id: turnId,
                status: "complete",
                text: "slow complete",
              });
            }, 10_000);
            timer.unref();
            runningTurns.set(storedId, { timer, turnId, admissionId });
            return;
          }

          if (text.includes("[PROBE_KOTO_CONTEXT_AND_MCP]")) {
            void (async () => {
              const sections = [];
              // 1. Execute the real Python zero-fork koto-context plugin pre_llm_call hook!
              try {
                const thisFile = fileURLToPath(import.meta.url);
                const pluginPath = resolve(
                  dirname(thisFile),
                  "../../../../../hermes/plugins/koto-context/__init__.py",
                );
                const pyScript = [
                  "import importlib.util, json, sys",
                  "spec = importlib.util.spec_from_file_location('koto_context', sys.argv[1])",
                  "mod = importlib.util.module_from_spec(spec)",
                  "spec.loader.exec_module(mod)",
                  "hooks = {}",
                  "class Ctx:",
                  "  def register_hook(self, name, fn): hooks[name] = fn",
                  "mod.register(Ctx())",
                  "res = hooks['pre_llm_call'](session_id=sys.argv[2], user_message=sys.argv[3])",
                  "print(json.dumps(res))",
                ].join("\n");
                const rawOut = execFileSync(
                  "python3",
                  ["-c", pyScript, pluginPath, storedId, text],
                  { env: process.env, encoding: "utf8", timeout: 5_000 },
                ).trim();
                const hookResult = JSON.parse(rawOut);
                sections.push(
                  `[PRE_LLM_CALL_CONTEXT]\n${hookResult && typeof hookResult.context === "string" ? hookResult.context : "NONE"}`,
                );
              } catch (err) {
                sections.push(
                  `[PRE_LLM_CALL_ERROR]\n${err instanceof Error ? err.message : String(err)}`,
                );
              }

              // 2. Call the live Hub loopback MCP server using managed env coordinates
              const mcpUrl = process.env.KOTO_HUB_MCP_URL;
              const token = process.env.KOTO_HUB_INTERNAL_TOKEN;
              if (mcpUrl && token) {
                try {
                  let rpcId = 1;
                  const callMcp = async (mcpMethod, mcpParams) => {
                    const res = await fetch(mcpUrl, {
                      method: "POST",
                      headers: {
                        "Content-Type": "application/json",
                        Authorization: `Bearer ${token}`,
                      },
                      body: JSON.stringify({
                        jsonrpc: "2.0",
                        id: rpcId++,
                        method: mcpMethod,
                        ...(mcpParams !== undefined ? { params: mcpParams } : {}),
                      }),
                    });
                    return await res.json();
                  };
                  await callMcp("initialize", { protocolVersion: "2025-03-26" });
                  const toolsRes = await callMcp("tools/list");
                  const toolNames = (toolsRes?.result?.tools || []).map((t) => t.name);
                  sections.push(`[MCP_TOOLS]\n${JSON.stringify(toolNames)}`);

                  const callMatches = [
                    ...text.matchAll(/\[MCP_CALL:([a-z0-9_.-]+):(\{[^\]]*\})\]/gi),
                  ];
                  for (const m of callMatches) {
                    const toolName = m[1];
                    const toolArgs = JSON.parse(m[2]);
                    const toolOut = await callMcp("tools/call", {
                      name: toolName,
                      arguments: toolArgs,
                    });
                    sections.push(`[MCP_RESULT:${toolName}]\n${JSON.stringify(toolOut?.result)}`);
                  }
                } catch (err) {
                  sections.push(`[MCP_ERROR]\n${err instanceof Error ? err.message : String(err)}`);
                }
              }

              sections.push(`[RECEIVED_PROMPT]\n${text}`);
              const fullText = sections.join("\n\n");

              broadcastInteractiveEvent("message.start", liveId, { turn_id: turnId });
              broadcastInteractiveEvent("message.delta", liveId, {
                turn_id: turnId,
                text: fullText,
                segment: 0,
                offset: 0,
              });
              s.messages.push({
                id: `msg-a-${randomBytes(4).toString("hex")}`,
                role: "assistant",
                content: fullText,
                turn_id: turnId,
                timestamp: new Date().toISOString(),
              });
              s.running = false;
              s.updated_at = new Date().toISOString();
              saveState();
              broadcastInteractiveEvent("message.complete", liveId, {
                turn_id: turnId,
                status: "complete",
                text: fullText,
              });
            })();
            return;
          }

          if (text.includes("[ORDERED_MIND]")) {
            setTimeout(() => {
              const send = (type, payload) => broadcastInteractiveEvent(type, liveId, payload);
              send("message.start", { turn_id: turnId });
              send("message.delta", { turn_id: turnId, segment: 0, offset: 0, text: "适配" });
              send("tool.start", { tool_id: "B", name: "B" });
              send("subagent.start", { subagent_id: "sub", parent_id: "root", goal: "secret" });
              send("subagent.complete", {
                subagent_id: "nested",
                parent_id: "sub",
                summary: "secret",
              });
              setTimeout(() => {
                send("message.delta", { turn_id: turnId, segment: 0, offset: 2, text: "器" });
                send("message.interim", {
                  turn_id: turnId,
                  segment: 0,
                  text: "适配器",
                  already_streamed: true,
                });
                send("tool.complete", { tool_id: "B", name: "B", summary: "B" });
                send("message.delta", { turn_id: turnId, segment: 1, offset: 0, text: "总结" });
                s.messages.push(
                  { role: "assistant", row_id: 27, content: "总结" },
                  { role: "assistant", subagent_id: "sub", content: "secret" },
                  { role: "assistant", parent_thread_id: "sub", content: "secret" },
                );
                s.running = false;
                saveState();
                send("message.complete", {
                  status: "complete",
                  text: "总结",
                  persisted_turn: { row_ids: [27], complete: true, final_assistant_row_id: 27 },
                });
              }, 650);
            }, 20);
            return;
          }

          setTimeout(() => {
            broadcastInteractiveEvent("message.start", liveId, { turn_id: turnId });
            broadcastInteractiveEvent("reasoning.delta", liveId, {
              turn_id: turnId,
              text: "Thinking about your request...",
            });
            const fullText =
              text === "[QUESTION_MIND]"
                ? '准备出发\n<koto-question>{"questions":[{"id":"first","question":"路线","required":false},{"id":"route","header":"返程","question":"路线","multiSelect":true,"allowCustom":false,"options":[{"label":"海边","value":"a"},{"label":"山区","value":"b"}]},{"id":"notes","question":"时间"}]}</koto-question>'
                : `Mind reply: ${text}`;
            broadcastInteractiveEvent("message.delta", liveId, {
              turn_id: turnId,
              text: fullText.slice(0, 12),
              segment: 0,
              offset: 0,
            });
            broadcastInteractiveEvent("message.delta", liveId, {
              turn_id: turnId,
              text: fullText.slice(12),
              segment: 0,
              offset: 12,
            });
            s.messages.push({
              id: `msg-a-${randomBytes(4).toString("hex")}`,
              role: "assistant",
              content: fullText,
              reasoning: "Thinking about your request...",
              turn_id: turnId,
              timestamp: new Date().toISOString(),
            });
            s.running = false;
            s.updated_at = new Date().toISOString();
            saveState();
            broadcastInteractiveEvent("message.complete", liveId, {
              turn_id: turnId,
              status: "complete",
              text: fullText,
              reasoning: "Thinking about your request...",
            });
          }, 15);
          return;
        }

        if (method === "prompt.receipt") {
          const liveId = String(params.session_id || "");
          const storedId = liveSessions.get(liveId);
          const s = storedId ? state.sessions[storedId] : null;
          if (!s) {
            replyErr(4004, `Live session not found: ${liveId}; call session.resume first`);
            return;
          }
          const adm = (s.pending || []).find((p) => p.admission_id === params.admission_id);
          if (!adm) {
            replyErr(4004, `Admission not found: ${params.admission_id}`);
            return;
          }
          reply({
            admission_id: adm.admission_id,
            ref: adm.ref,
            sequence: adm.sequence,
            status: adm.status,
            outcome: adm.outcome,
            authority_epoch: adm.authority_epoch,
            execution_generation: adm.execution_generation,
          });
          return;
        }

        if (method === "prompt.resolve_unknown") {
          const liveId = String(params.session_id || "");
          const storedId = liveSessions.get(liveId);
          const s = storedId ? state.sessions[storedId] : null;
          if (!s) {
            replyErr(4004, `Live session not found: ${liveId}; call session.resume first`);
            return;
          }
          const unknownAdm = (s.pending || []).find((p) => p.status === "unknown");
          if (!unknownAdm) {
            replyErr(4004, "No unknown admission for session");
            return;
          }
          if (
            unknownAdm.admission_id !== params.admission_id ||
            unknownAdm.execution_generation !== params.execution_generation
          ) {
            replyErr(-32602, "Mismatched admission_id or execution_generation");
            return;
          }
          const resolved = {
            admission_id: unknownAdm.admission_id,
            ref: { profile_id: HERMES_HOME, session_id: storedId },
            sequence: unknownAdm.sequence,
            status: "terminal",
            outcome: "resolved_unknown",
            authority_epoch: unknownAdm.authority_epoch,
            execution_generation: unknownAdm.execution_generation,
          };
          s.pending = (s.pending || []).filter((p) => p.admission_id !== unknownAdm.admission_id);
          saveState();
          reply(resolved);
          return;
        }

        if (method === "reload.env") {
          const liveId = String(params.session_id || "");
          if (!liveId || !liveSessions.has(liveId)) {
            replyErr(4001, "invalid_params", {
              reason: "invalid_params",
              fields: ["session_id"],
            });
            return;
          }
          state.configUpdates.push({ method, params });
          saveState();
          reply({ updated: 1 });
          return;
        }

        if (method === "config.set" || method === "model.save_key") {
          state.configUpdates.push({ method, params });
          saveState();
          reply({ ok: true, key: params.key || method });
          return;
        }

        replyErr(-32601, `Method not found: ${method}`);
      });
      return;
    }

    if (url.pathname === "/api/plugins/kanban/events") {
      // Strictly reject Origin header and non-native-http tickets per #21 PoC
      if (req.headers.origin !== undefined) {
        rejectUpgrade(socket, 403, "Forbidden");
        return;
      }
      const ticket = req.headers["x-hermes-gateway-ticket"];
      if (!consumeTicket(typeof ticket === "string" ? ticket : "", "native-http")) {
        rejectUpgrade(socket, 403, "Forbidden");
        return;
      }
      const client = acceptWsUpgrade(req, socket);
      kanbanEventClients.add(client);
      client.onClose(() => kanbanEventClients.delete(client));
      return;
    }

    rejectUpgrade(socket, 404, "Not Found");
  });

  httpServer.listen(0, "127.0.0.1", () => {
    const addr = httpServer.address();
    const apiOrigin = `http://127.0.0.1:${addr.port}`;
    const wsUrl = `ws://127.0.0.1:${addr.port}/api/ws`;

    const udsServer = createNetServer((socket) => {
      let buf = "";
      socket.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        const idx = buf.indexOf("\n");
        if (idx === -1) return;
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 1);
        let req;
        try {
          req = JSON.parse(line);
        } catch {
          socket.write(`${JSON.stringify({ ok: false, protocol: 1, error: "JSONDecodeError" })}\n`);
          return;
        }
        const id = req.id ?? 1;
        if (req.protocol !== 1) {
          socket.write(
            `${JSON.stringify({ ok: false, protocol: 1, id, error: "PermissionError: invalid bootstrap envelope" })}\n`,
          );
          return;
        }

        if (req.verb === "identify") {
          socket.write(
            `${JSON.stringify({
              ok: true,
              protocol: 1,
              id,
              result: {
                protocol: 1,
                kind: "hermes-gateway",
                pid: process.pid,
                hermes_home: HERMES_HOME,
                profile: "default",
                code_version: "1.0.0",
                instance_id: instanceId,
                runtime_protocol: 1,
                authority_epoch: 1,
                state: "ready",
                api_origin: apiOrigin,
                served_profiles: [{ profile_id: HERMES_HOME, home: HERMES_HOME }],
                parked_profiles: {},
                capabilities: ["session-authority-v1", "durable-admission-v1", "event-replay-v1"],
              },
            })}\n`,
          );
          return;
        }

        if (req.verb === "resolve-profile") {
          const home = req.params?.home;
          if (home !== HERMES_HOME) {
            socket.write(
              `${JSON.stringify({
                ok: true,
                protocol: 1,
                id,
                result: {
                  resolve_protocol: 1,
                  state: "inaccessible",
                  reason_code: "profile_mismatch",
                  attachable: false,
                  endpoint: null,
                },
              })}\n`,
            );
            return;
          }
          socket.write(
            `${JSON.stringify({
              ok: true,
              protocol: 1,
              id,
              result: {
                resolve_protocol: 1,
                state: "ready",
                reason_code: null,
                attachable: true,
                update_fenced: false,
                control: "self",
                endpoint: {
                  profile_id: HERMES_HOME,
                  instance_id: instanceId,
                  authority_epoch: 1,
                  runtime_protocol: 1,
                  api_origin: apiOrigin,
                  supervisor: "none",
                  capabilities: ["durable-admission-v1", "event-replay-v1", "session-authority-v1"],
                  ws_url: wsUrl,
                  ws_protocol: "hermes-gateway-v1",
                  ticket_protocol_prefix: "hermes-gateway-ticket.",
                },
              },
            })}\n`,
          );
          return;
        }

        if (req.verb === "session-ticket") {
          const p = req.params || {};
          if (
            p.profile_id !== HERMES_HOME ||
            p.instance_id !== instanceId ||
            (p.purpose !== "interactive" && p.purpose !== "native-http")
          ) {
            socket.write(
              `${JSON.stringify({
                ok: false,
                protocol: 1,
                id,
                error: "PermissionError: bootstrap binding rejected",
              })}\n`,
            );
            return;
          }
          const ticket = mintTicket(p.purpose);
          socket.write(
            `${JSON.stringify({
              ok: true,
              protocol: 1,
              id,
              result: {
                ticket,
                expires_in_seconds: 30,
                instance_id: instanceId,
                profile_id: HERMES_HOME,
                runtime_protocol: 1,
              },
            })}\n`,
          );
          return;
        }

        socket.write(
          `${JSON.stringify({ ok: false, protocol: 1, id, error: `unknown verb: '${req.verb}'` })}\n`,
        );
      });
    });

    udsServer.listen(GATEWAY_SOCK);

    const shutdown = () => {
      clearInterval(wakeTimer);
      for (const c of [...interactiveClients]) c.close();
      for (const c of [...kanbanEventClients]) c.close();
      try {
        udsServer.close();
      } catch {
        // ignore
      }
      try {
        httpServer.close();
      } catch {
        // ignore
      }
      try {
        if (existsSync(GATEWAY_SOCK)) rmSync(GATEWAY_SOCK, { force: true });
      } catch {
        // ignore
      }
      process.exit(0);
    };
    process.on("SIGTERM", shutdown);
    process.on("SIGINT", shutdown);
  });
}

async function runEnsure() {
  // Check if an existing gateway is already alive on GATEWAY_SOCK
  try {
    const existing = await querySocket(GATEWAY_SOCK, { protocol: 1, id: 1, verb: "identify" }, 500);
    if (existing?.ok && existing.result?.state === "ready") {
      process.stdout.write(
        `${JSON.stringify({
          state: "ready",
          endpoint: {
            api_origin: existing.result.api_origin,
            authority_epoch: existing.result.authority_epoch,
            capabilities: existing.result.capabilities,
            instance_id: existing.result.instance_id,
            profile_id: HERMES_HOME,
            runtime_protocol: 1,
            supervisor: "none",
          },
          reason_code: null,
          detail: null,
        })}\n`,
      );
      process.exit(0);
    }
  } catch {
    // Not running yet; launch below
  }

  const selfPath = fileURLToPath(import.meta.url);
  const child = spawn(process.execPath, [selfPath, "--serve"], {
    env: process.env,
    detached: true,
    stdio: "ignore",
  });
  child.unref();

  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    try {
      const reply = await querySocket(GATEWAY_SOCK, { protocol: 1, id: 1, verb: "identify" }, 300);
      if (reply?.ok && reply.result?.state === "ready") {
        process.stdout.write(
          `${JSON.stringify({
            state: "ready",
            endpoint: {
              api_origin: reply.result.api_origin,
              authority_epoch: reply.result.authority_epoch,
              capabilities: reply.result.capabilities,
              instance_id: reply.result.instance_id,
              profile_id: HERMES_HOME,
              runtime_protocol: 1,
              supervisor: "none",
            },
            reason_code: null,
            detail: null,
          })}\n`,
        );
        process.exit(0);
      }
    } catch {
      // keep polling briefly
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  fail("Fake Hermes gateway failed to become ready in time");
}

const args = process.argv.slice(2);
if (args.includes("--serve")) {
  runGatewayServer();
} else if (args[0] === "gateway" && args[1] === "ensure") {
  void runEnsure();
} else {
  fail(`Unsupported fake-hermes arguments: ${args.join(" ")}`);
}
