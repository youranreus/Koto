import type { JsonObject } from "@koto/protocol";
import {
  createKotoError,
  dialLoopbackRawWebSocket,
  KotoTransportError,
  type RawWebSocketClient,
} from "@koto/transport";
import type { HermesControlSocketClient, HermesResolvedEndpoint } from "./control-socket.ts";

export interface HermesGatewayNotification {
  readonly type: string;
  readonly sessionId?: string;
  readonly executionGeneration?: number;
  readonly revision?: number;
  readonly sequence?: number;
  readonly payload: Record<string, unknown>;
}

export interface HermesServerRequest {
  readonly id: string | number;
  readonly method: string;
  readonly params: Record<string, unknown>;
}

export interface HermesGatewayClientOptions {
  readonly controlSocket: HermesControlSocketClient;
  readonly endpoint: HermesResolvedEndpoint;
  readonly handshakeTimeoutMs?: number;
  readonly requestTimeoutMs?: number;
  readonly onEvent?: (notification: HermesGatewayNotification) => void;
  readonly onServerRequest?: (
    request: HermesServerRequest,
  ) => Promise<Record<string, unknown> | undefined> | Record<string, unknown> | undefined;
  readonly onDisconnect?: (reason: string) => void;
}

interface PendingJsonRpc {
  readonly resolve: (result: Record<string, unknown>) => void;
  readonly reject: (err: unknown) => void;
  readonly timer: ReturnType<typeof setTimeout>;
}

export class HermesGatewayClient {
  private readonly controlSocket: HermesControlSocketClient;
  private readonly endpoint: HermesResolvedEndpoint;
  private readonly handshakeTimeoutMs: number;
  private readonly requestTimeoutMs: number;
  private readonly onEvent?: (notification: HermesGatewayNotification) => void;
  private readonly onServerRequest?: (
    request: HermesServerRequest,
  ) => Promise<Record<string, unknown> | undefined> | Record<string, unknown> | undefined;
  private readonly onDisconnect?: (reason: string) => void;

  private ws: RawWebSocketClient | null = null;
  private nextRpcId = 1;
  private readonly pending = new Map<number, PendingJsonRpc>();
  private closing = false;
  private readyPayload: Record<string, unknown> | null = null;
  private serverCapabilities: Record<string, unknown> | null = null;

  constructor(options: HermesGatewayClientOptions) {
    this.controlSocket = options.controlSocket;
    this.endpoint = options.endpoint;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 10_000;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 30_000;
    if (options.onEvent !== undefined) {
      this.onEvent = options.onEvent;
    }
    if (options.onServerRequest !== undefined) {
      this.onServerRequest = options.onServerRequest;
    }
    if (options.onDisconnect !== undefined) {
      this.onDisconnect = options.onDisconnect;
    }
  }

  get connected(): boolean {
    return this.ws !== null && this.ws.readyState === "open";
  }

  get capabilities(): Record<string, unknown> | null {
    return this.serverCapabilities;
  }

  get readyInfo(): Record<string, unknown> | null {
    return this.readyPayload;
  }

  async connect(): Promise<void> {
    this.closing = false;

    // Strictly mint `interactive` ticket via gateway.sock and carry via WebSocket subprotocol
    // `["hermes-gateway-v1", "hermes-gateway-ticket.<ticket>"]` with NO Origin header (#21 PoC).
    const ticket = await this.controlSocket.mintSessionTicket({
      profileId: this.endpoint.profileId,
      instanceId: this.endpoint.instanceId,
      purpose: "interactive",
    });

    const subprotocols = [
      this.endpoint.wsProtocol,
      `${this.endpoint.ticketProtocolPrefix}${ticket.ticket}`,
    ];

    const ws = await dialLoopbackRawWebSocket({
      url: this.endpoint.wsUrl,
      protocols: subprotocols,
      connectTimeoutMs: this.handshakeTimeoutMs,
    });

    if (ws.protocol !== this.endpoint.wsProtocol) {
      ws.close(1002, "unexpected_subprotocol");
      throw new KotoTransportError(
        createKotoError(
          "protocol_incompatible",
          `Hermes gateway negotiated unexpected subprotocol "${ws.protocol}"`,
          false,
        ),
      );
    }

    this.ws = ws;

    const readyPromise = new Promise<Record<string, unknown>>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        reject(
          new KotoTransportError(
            createKotoError("timeout", "Timed out waiting for Hermes gateway.ready event", true),
          ),
        );
      }, this.handshakeTimeoutMs);
      timer.unref();

      const unsubMsg = ws.onMessage((raw) => {
        this.handleRawMessage(raw, (ready) => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          resolve(ready);
        });
      });

      const unsubClose = ws.onClose((ev) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          unsubMsg();
          unsubClose();
          reject(
            new KotoTransportError(
              createKotoError(
                "machine_disconnected",
                `Hermes WS closed before gateway.ready (code=${ev.code}, reason=${ev.reason})`,
                true,
              ),
            ),
          );
          return;
        }
        this.handleDisconnect(`code=${ev.code} reason=${ev.reason}`);
      });

      ws.onError(() => {
        // Error is followed by close; handled in onClose
      });
    });

    try {
      this.readyPayload = await readyPromise;
      // Required immediately after gateway.ready per #21 PoC report.
      this.serverCapabilities = await this.call(
        "client.capabilities",
        { server_requests: true },
        this.handshakeTimeoutMs,
      );
    } catch (err) {
      this.close();
      throw err;
    }
  }

  async call(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs: number = this.requestTimeoutMs,
  ): Promise<Record<string, unknown>> {
    if (this.ws === null || this.ws.readyState !== "open") {
      throw new KotoTransportError(
        createKotoError(
          "machine_disconnected",
          `Hermes interactive WS is not connected (method=${method})`,
          true,
          { method },
        ),
      );
    }

    const id = this.nextRpcId;
    this.nextRpcId += 1;

    const frame = JSON.stringify({
      jsonrpc: "2.0",
      id,
      method,
      params,
    });

    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new KotoTransportError(
            createKotoError(
              "timeout",
              `Hermes WS RPC "${method}" timed out after ${timeoutMs}ms`,
              true,
              { method, timeoutMs },
            ),
          ),
        );
      }, timeoutMs);
      timer.unref();

      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws?.sendText(frame);
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err);
      }
    });
  }

  close(): void {
    this.closing = true;
    const ws = this.ws;
    this.ws = null;
    this.rejectAllPending("Hermes gateway client closed");
    if (ws !== null) {
      ws.close(1000, "hub_shutdown");
    }
  }

  private handleRawMessage(
    raw: string,
    onReady?: (payload: Record<string, unknown>) => void,
  ): void {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof parsed !== "object" || parsed === null) {
      return;
    }
    const msg = parsed as Record<string, unknown>;

    // JSON-RPC 2.0 response
    if (typeof msg.id === "number" && (msg.result !== undefined || msg.error !== undefined)) {
      const entry = this.pending.get(msg.id);
      if (entry === undefined) {
        return;
      }
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error !== undefined && typeof msg.error === "object" && msg.error !== null) {
        const errObj = msg.error as Record<string, unknown>;
        const codeNum = typeof errObj.code === "number" ? errObj.code : -32000;
        const rawMessage =
          typeof errObj.message === "string" ? errObj.message : "Hermes gateway RPC error";
        const errData =
          typeof errObj.data === "object" && errObj.data !== null && !Array.isArray(errObj.data)
            ? (errObj.data as Record<string, unknown>)
            : undefined;
        const reason = typeof errData?.reason === "string" ? errData.reason : undefined;
        const fields = Array.isArray(errData?.fields)
          ? errData.fields.filter((f): f is string => typeof f === "string")
          : [];
        const detail = typeof errData?.detail === "string" ? errData.detail : undefined;
        const fieldHint =
          typeof errData?.field === "string" && errData.field.length > 0
            ? errData.field
            : undefined;

        const messageParts = [rawMessage];
        if (fields.length > 0) {
          messageParts.push(`fields: ${fields.join(", ")}`);
        } else if (fieldHint !== undefined) {
          messageParts.push(`field: ${fieldHint}`);
        }
        if (detail !== undefined && detail.length > 0 && !rawMessage.includes(detail)) {
          messageParts.push(detail);
        }
        const message =
          messageParts.length > 1
            ? `${messageParts[0]} (${messageParts.slice(1).join("; ")})`
            : rawMessage;

        const isInvalidParams =
          codeNum === -32602 ||
          codeNum === 4000 ||
          reason === "invalid_params" ||
          rawMessage === "invalid_params";
        const isNotFound =
          codeNum === 4004 ||
          reason === "not_found" ||
          reason === "session_not_found" ||
          /not[_\s]?found/i.test(rawMessage);
        const isForbidden =
          codeNum === 4030 ||
          reason === "permission_denied" ||
          reason === "profile_mismatch" ||
          /forbidden|permission/i.test(rawMessage);
        const isConflict =
          codeNum === 4009 ||
          reason === "session_busy" ||
          reason === "revision_conflict" ||
          reason === "stale_generation" ||
          /conflict|busy|already/i.test(rawMessage);

        const kotoCode = isInvalidParams
          ? "invalid_request"
          : isNotFound
            ? "not_found"
            : isForbidden
              ? "forbidden"
              : isConflict
                ? "conflict"
                : codeNum === -32601
                  ? "protocol_error"
                  : "internal_error";

        const details: JsonObject = {
          hermesErrorCode: codeNum,
        };
        if (reason !== undefined) {
          details.hermesReason = reason;
        }
        if (fields.length > 0) {
          details.hermesFields = fields;
        }
        if (typeof errData?.revision === "number") {
          details.hermesRevision = errData.revision;
        }
        if (typeof errData?.execution_generation === "number") {
          details.hermesExecutionGeneration = errData.execution_generation;
        }

        entry.reject(
          new KotoTransportError(
            createKotoError(kotoCode, message, kotoCode === "internal_error", details),
          ),
        );
        return;
      }
      const resultObj =
        typeof msg.result === "object" && msg.result !== null
          ? (msg.result as Record<string, unknown>)
          : { value: msg.result };
      entry.resolve(resultObj);
      return;
    }

    // JSON-RPC 2.0 server->client request (e.g. `approval`, `clarify`)
    if (
      (typeof msg.id === "number" || typeof msg.id === "string") &&
      typeof msg.method === "string" &&
      msg.result === undefined &&
      msg.error === undefined
    ) {
      const reqParams =
        typeof msg.params === "object" && msg.params !== null && !Array.isArray(msg.params)
          ? (msg.params as Record<string, unknown>)
          : {};
      this.handleServerRequest({
        id: msg.id,
        method: msg.method,
        params: reqParams,
      });
      return;
    }

    // JSON-RPC 2.0 event notification: { jsonrpc: "2.0", method: "event", params: { type, session_id?, payload } }
    if (msg.method === "event" && typeof msg.params === "object" && msg.params !== null) {
      const params = msg.params as Record<string, unknown>;
      const type = typeof params.type === "string" ? params.type : "";
      if (type.length === 0) {
        return;
      }
      const payload =
        typeof params.payload === "object" && params.payload !== null
          ? (params.payload as Record<string, unknown>)
          : {};
      const sessionId =
        typeof params.session_id === "string"
          ? params.session_id
          : typeof payload.session_id === "string"
            ? payload.session_id
            : undefined;

      const executionGeneration =
        typeof params.execution_generation === "number" &&
        Number.isInteger(params.execution_generation)
          ? params.execution_generation
          : typeof payload.execution_generation === "number" &&
              Number.isInteger(payload.execution_generation)
            ? payload.execution_generation
            : undefined;
      const revision =
        typeof params.revision === "number" && Number.isInteger(params.revision)
          ? params.revision
          : typeof payload.revision === "number" && Number.isInteger(payload.revision)
            ? payload.revision
            : undefined;
      const sequence =
        typeof params.sequence === "number" && Number.isInteger(params.sequence)
          ? params.sequence
          : undefined;

      if (type === "gateway.ready" && onReady !== undefined) {
        onReady(payload);
      }

      try {
        this.onEvent?.({
          type,
          ...(sessionId !== undefined ? { sessionId } : {}),
          ...(executionGeneration !== undefined ? { executionGeneration } : {}),
          ...(revision !== undefined ? { revision } : {}),
          ...(sequence !== undefined ? { sequence } : {}),
          payload,
        });
      } catch {
        // Isolate notification consumer errors from the WS frame reader
      }
    }
  }

  private handleServerRequest(request: HermesServerRequest): void {
    const sendReply = (frame: Record<string, unknown>): void => {
      if (this.ws === null || this.ws.readyState !== "open") {
        return;
      }
      try {
        this.ws.sendText(JSON.stringify(frame));
      } catch {
        // Ignore send errors if socket closed concurrently
      }
    };

    if (this.onServerRequest !== undefined) {
      // Register immediately: a withdrawal can arrive in the next frame
      // of this very same WebSocket read.
      const handle = async () => this.onServerRequest?.(request);
      void handle().then(
        (result) => {
          // A queue-backed request may be settled separately via approval.respond.
          if (result === undefined) return;
          sendReply({
            jsonrpc: "2.0",
            id: request.id,
            result: result ?? {},
          });
        },
        (err: unknown) => {
          sendReply({
            jsonrpc: "2.0",
            id: request.id,
            error: {
              code: -32000,
              message: err instanceof Error ? err.message : String(err),
            },
          });
        },
      );
      return;
    }

    // Fail-closed default responses so Hermes turns never stall waiting for an unanswered server request.
    if (request.method === "approval") {
      sendReply({
        jsonrpc: "2.0",
        id: request.id,
        result: {
          choice: "deny",
          reason: "No interactive approval handler attached",
        },
      });
      return;
    }

    if (request.method === "clarify") {
      sendReply({
        jsonrpc: "2.0",
        id: request.id,
        result: {
          answers: null,
          outcome: "cancelled",
        },
      });
      return;
    }

    sendReply({
      jsonrpc: "2.0",
      id: request.id,
      error: {
        code: -32601,
        message: `Unsupported server request "${request.method}"`,
      },
    });
  }

  private handleDisconnect(reason: string): void {
    this.ws = null;
    this.rejectAllPending(`Hermes interactive WS disconnected (${reason})`);
    if (!this.closing) {
      this.onDisconnect?.(reason);
    }
  }

  private rejectAllPending(message: string): void {
    const err = new KotoTransportError(createKotoError("machine_disconnected", message, true));
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.reject(err);
      this.pending.delete(id);
    }
  }
}
