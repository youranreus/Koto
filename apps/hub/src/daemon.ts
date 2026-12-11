import {
  createServer as createHttpServer,
  type Server as HttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import {
  type EnrollRole,
  type EventFrame,
  formatKotoUri,
  HUB_ENROLL_CODE_MAX_TTL_SECONDS,
  HUB_ENROLL_CODE_TTL_SECONDS,
  type HubDeviceSummary,
  type HubDirectorySnapshot,
  type HubEventType,
  type HubState,
  type HubStatus,
  hubEnrollIssueMachineParamsSchema,
  hubEnrollIssueMachineResultSchema,
  hubEnrollRequestSchema,
  hubEnrollResponseSchema,
  hubEventsSubscribeParamsSchema,
  hubResyncRequiredPayloadSchema,
  hubStateSchema,
  hubStatusResultSchema,
  hubSubscribeAckResultSchema,
  type JsonObject,
  type JsonValue,
  PROTOCOL_VERSION,
  type ReqFrame,
  type ResFrame,
  resFrameSchema,
  type SubFrame,
  type UnsubFrame,
} from "@koto/protocol";
import {
  createKotoError,
  GLOBAL_EVENTS_MAX_CATCHUP_LAG,
  isKotoTransportError,
  KotoTransportError,
  parseLogicalChannel,
  type StreamMux,
  type TransportConnection,
  validateSubCursor,
  WssServerAdapter,
} from "@koto/transport";
import { type HubConfigInput, type ResolvedHubConfig, resolveHubConfig } from "./config.ts";
import { EnrollRateLimiter, resolveRequestOrigin } from "./network-security.ts";
import { HubStore, type IssuedEnrollCode } from "./store.ts";

export const HUB_DAEMON_CAPABILITIES = [
  "stream-mux",
  "hub-events",
  "hub-enroll",
  "exclude-machine-ids",
] as const;

const ENROLL_MAX_BODY_BYTES = 16 * 1024; // 16 KiB cap for enroll JSON payloads

export interface HubDaemonOptions extends HubConfigInput {
  readonly retentionMaxCount?: number;
  readonly retentionMaxAgeMs?: number;
  readonly clientActionTtlMs?: number;
  readonly maxCatchupLag?: number;
  readonly allowedOrigins?: readonly string[];
  readonly customRpcHandler?: (
    req: ReqFrame,
    device: HubDeviceSummary,
    connection: TransportConnection,
  ) => Promise<JsonValue | undefined>;
}

export interface HubListenResult {
  readonly hubId: string;
  readonly epochId: string;
  readonly host: string;
  readonly port: number;
  readonly httpUrl: string;
  readonly wsUrl: string;
  readonly publicUrl: string;
  readonly startedAt: string;
}

export interface HubShutdownResult {
  readonly drained: boolean;
  readonly timedOutRequestCount: number;
  readonly closedConnectionCount: number;
}

interface HubEventSubscriber {
  readonly connection: TransportConnection;
  readonly mux: StreamMux;
  readonly excludedMachineIds: ReadonlySet<string>;
  lastDeliveredSeq: number;
  replaying: boolean;
  readonly pendingLiveEvents: Array<{ readonly frame: EventFrame; readonly machineId?: string }>;
}

function formatHostForUrl(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

function toWsBaseUrl(httpBaseUrl: string): string {
  const parsed = new URL(httpBaseUrl);
  parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
  parsed.pathname = "/ws";
  parsed.search = "";
  parsed.hash = "";
  return parsed.toString();
}

function httpStatusForKotoError(code: string): number {
  switch (code) {
    case "invalid_request":
      return 400;
    case "unauthorized":
      return 401;
    case "forbidden":
      return 403;
    case "not_found":
      return 404;
    case "conflict":
      return 409;
    case "rate_limited":
      return 429;
    default:
      return 500;
  }
}

async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;

  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new KotoTransportError(
        createKotoError("invalid_request", `Request body exceeds ${maxBytes} bytes`, false),
      );
    }
    chunks.push(buf);
  }

  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (raw.length === 0) {
    throw new KotoTransportError(
      createKotoError("invalid_request", "Request body must not be empty", false),
    );
  }
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new KotoTransportError(
      createKotoError("invalid_request", "Malformed JSON request body", false),
    );
  }
}

export class HubDaemon {
  readonly config: ResolvedHubConfig;

  private readonly options: HubDaemonOptions;
  private readonly maxCatchupLag: number;
  private readonly rateLimiter: EnrollRateLimiter;
  private readonly authenticatedRequests = new WeakMap<IncomingMessage, HubDeviceSummary>();

  private store: HubStore | null = null;
  private httpServer: HttpServer | null = null;
  private wssAdapter: WssServerAdapter | null = null;
  private listenResult: HubListenResult | null = null;
  private startedAt: string | null = null;
  private status: HubStatus = "offline";
  private manuallyDegraded = false;
  private shutdownPromise: Promise<HubShutdownResult> | null = null;

  private readonly activeConnections = new Map<
    TransportConnection,
    { readonly device: HubDeviceSummary; readonly mux: StreamMux }
  >();
  private readonly eventSubscribers = new Map<TransportConnection, HubEventSubscriber>();
  private readonly inFlightRequests = new Set<Promise<unknown>>();

  constructor(options?: HubDaemonOptions) {
    this.options = options ?? {};
    this.config = resolveHubConfig(options);
    this.maxCatchupLag = options?.maxCatchupLag ?? GLOBAL_EVENTS_MAX_CATCHUP_LAG;
    this.rateLimiter = new EnrollRateLimiter(this.config.rateLimit);
  }

  getStore(): HubStore {
    if (this.store === null) {
      throw new KotoTransportError(
        createKotoError("internal_error", "HubDaemon is not started", false),
      );
    }
    return this.store;
  }

  getHubId(): string {
    return this.getStore().getHubId();
  }

  getEpochId(): string {
    return this.getStore().getEpochId();
  }

  getListenInfo(): HubListenResult | null {
    return this.listenResult;
  }

  setDegraded(degraded: boolean): void {
    this.manuallyDegraded = degraded;
    if (this.status === "ok" && degraded) {
      this.status = "degraded";
    } else if (this.status === "degraded" && !degraded) {
      this.status = "ok";
    }
  }

  getHubState(): HubState {
    const store = this.getStore();
    let connectedMachineCount = 0;
    let connectedClientCount = 0;
    for (const entry of this.activeConnections.values()) {
      if (entry.device.role === "machine") {
        connectedMachineCount += 1;
      } else {
        connectedClientCount += 1;
      }
    }

    return hubStateSchema.parse({
      hubId: store.getHubId(),
      status: this.computeEffectiveStatus(),
      epochId: store.getEpochId(),
      hubSeq: store.getLatestSeq(),
      protocolVersion: PROTOCOL_VERSION,
      connectedMachineCount,
      connectedClientCount,
      startedAt: this.startedAt ?? new Date().toISOString(),
      version: this.config.version,
    });
  }

  issueLocalEnrollCode(input: {
    readonly role: EnrollRole;
    readonly label?: string;
    readonly ttlSeconds?: number;
    readonly nowMs?: number;
  }): IssuedEnrollCode & { readonly enrollUri: string; readonly hubUrl: string } {
    const store = this.getStore();
    const issued = store.issueEnrollCode({
      role: input.role,
      issuedBy: "cli",
      ...(input.label !== undefined ? { label: input.label } : {}),
      ...(input.ttlSeconds !== undefined ? { ttlSeconds: input.ttlSeconds } : {}),
      ...(input.nowMs !== undefined ? { nowMs: input.nowMs } : {}),
    });
    const hubUrl = this.resolvePublicUrl();
    const enrollUri = formatKotoUri({
      kind: "enroll",
      hub: hubUrl,
      code: issued.code,
      role: issued.role,
    });
    return {
      ...issued,
      hubUrl,
      enrollUri,
    };
  }

  publishEvent(
    event: HubEventType,
    payload: JsonObject,
    options?: {
      readonly machineId?: string;
      readonly clientActionId?: string;
      readonly nowMs?: number;
    },
  ): EventFrame {
    const store = this.getStore();
    const frame = store.appendEvent(event, payload, options);
    this.broadcastEvent(frame, options?.machineId);
    return frame;
  }

  async start(): Promise<HubListenResult> {
    if (this.listenResult !== null) {
      return this.listenResult;
    }

    try {
      this.store = new HubStore({
        dbPath: this.config.dbPath,
        appVersion: this.config.version,
        ...(this.options.retentionMaxCount !== undefined
          ? { retentionMaxCount: this.options.retentionMaxCount }
          : {}),
        ...(this.options.retentionMaxAgeMs !== undefined
          ? { retentionMaxAgeMs: this.options.retentionMaxAgeMs }
          : {}),
        ...(this.options.clientActionTtlMs !== undefined
          ? { clientActionTtlMs: this.options.clientActionTtlMs }
          : {}),
      });

      this.wssAdapter = new WssServerAdapter({
        host: this.config.host,
        port: this.config.port,
        path: ["/ws", "/ws/client", "/ws/machine"],
        auth: {
          verifyToken: (token, req) => {
            if (this.store === null || this.status === "draining" || this.status === "offline") {
              return false;
            }
            const device = this.store.verifyDeviceCredential(token);
            if (device === null) {
              return false;
            }
            try {
              const pathname = new URL(req.url ?? "/", "http://koto.local").pathname;
              if (pathname === "/ws/client" && device.role !== "client") {
                return false;
              }
              if (pathname === "/ws/machine" && device.role !== "machine") {
                return false;
              }
            } catch {
              return false;
            }
            this.authenticatedRequests.set(req, device);
            return true;
          },
        },
        originPolicy: {
          allowMissingOrigin: true,
          ...(this.options.allowedOrigins !== undefined
            ? { allowedOrigins: this.options.allowedOrigins }
            : {}),
        },
        handshake: {
          role: "hub",
          epochId: this.store.getEpochId(),
          allowedPeerRoles: ["client", "machine"],
          capabilities: HUB_DAEMON_CAPABILITIES,
        },
      });

      this.wssAdapter.onConnection((connection) => {
        this.handleWsConnection(connection);
      });

      this.httpServer = createHttpServer((req, res) => {
        const task = this.handleHttpRequest(req, res).finally(() => {
          this.inFlightRequests.delete(task);
        });
        this.inFlightRequests.add(task);
      });

      this.httpServer.on("upgrade", (req, socket, head) => {
        if (this.status === "draining" || this.status === "offline" || this.wssAdapter === null) {
          socket.write(
            "HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Length: 0\r\n\r\n",
          );
          socket.destroy();
          return;
        }
        void this.wssAdapter.handleUpgrade(req, socket, head);
      });

      const address = await new Promise<AddressInfo>((resolve, reject) => {
        const srv = this.httpServer;
        if (srv === null) {
          reject(new Error("HTTP server not initialized"));
          return;
        }
        const onError = (err: Error): void => {
          srv.off("listening", onListening);
          reject(err);
        };
        const onListening = (): void => {
          srv.off("error", onError);
          const addr = srv.address();
          if (addr === null || typeof addr === "string") {
            reject(new Error("Hub HTTP server bound without TCP address"));
            return;
          }
          resolve(addr);
        };
        srv.once("error", onError);
        srv.once("listening", onListening);
        srv.listen(this.config.port, this.config.host);
      });

      this.startedAt = new Date().toISOString();
      this.status = this.manuallyDegraded ? "degraded" : "ok";
      const httpUrl = `http://${formatHostForUrl(this.config.host)}:${address.port}`;
      const wsUrl = `ws://${formatHostForUrl(this.config.host)}:${address.port}/ws`;
      const publicUrl = this.config.publicUrl ?? httpUrl;

      this.listenResult = {
        hubId: this.store.getHubId(),
        epochId: this.store.getEpochId(),
        host: this.config.host,
        port: address.port,
        httpUrl,
        wsUrl,
        publicUrl,
        startedAt: this.startedAt,
      };

      return this.listenResult;
    } catch (err) {
      await this.cleanupResources();
      throw err;
    }
  }

  shutdown(options?: {
    readonly reason?: string;
    readonly drainTimeoutMs?: number;
  }): Promise<HubShutdownResult> {
    if (this.shutdownPromise !== null) {
      return this.shutdownPromise;
    }

    const drainTimeoutMs = options?.drainTimeoutMs ?? this.config.drainTimeoutMs;

    this.shutdownPromise = (async (): Promise<HubShutdownResult> => {
      if (this.status === "ok" || this.status === "degraded") {
        this.status = "draining";
        if (this.store !== null) {
          try {
            const ev = this.store.appendEvent("hub.status_changed", {
              hub: this.getHubState() as unknown as JsonObject,
            });
            this.broadcastEvent(ev);
          } catch {
            // Do not block graceful shutdown if status broadcast fails.
          }
        }
      }

      const deadline = Date.now() + drainTimeoutMs;
      const drainOutcome = await this.waitForInFlightRequests(deadline);
      const closedConnectionCount = this.activeConnections.size;

      await this.cleanupResources();
      this.status = "offline";

      return {
        drained: drainOutcome.drained,
        timedOutRequestCount: drainOutcome.remainingCount,
        closedConnectionCount,
      };
    })();

    return this.shutdownPromise;
  }

  private async waitForInFlightRequests(
    deadlineMs: number,
  ): Promise<{ readonly drained: boolean; readonly remainingCount: number }> {
    while (this.inFlightRequests.size > 0) {
      const remaining = deadlineMs - Date.now();
      if (remaining <= 0) {
        return { drained: false, remainingCount: this.inFlightRequests.size };
      }

      const batch = [...this.inFlightRequests];
      let timer: ReturnType<typeof setTimeout> | null = null;
      const timedOut = await Promise.race([
        Promise.allSettled(batch).then(() => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(true), remaining);
          timer.unref();
        }),
      ]);
      if (timer !== null) {
        clearTimeout(timer);
      }
      if (timedOut && this.inFlightRequests.size > 0) {
        return { drained: false, remainingCount: this.inFlightRequests.size };
      }
    }
    return { drained: true, remainingCount: 0 };
  }

  private async cleanupResources(): Promise<void> {
    this.eventSubscribers.clear();

    for (const [conn, entry] of [...this.activeConnections]) {
      try {
        entry.mux.close();
      } catch {
        // ignore
      }
      try {
        conn.close({ code: 1001, reason: "server_shutdown" });
      } catch {
        // ignore
      }
    }
    this.activeConnections.clear();

    if (this.wssAdapter !== null) {
      const wss = this.wssAdapter;
      this.wssAdapter = null;
      try {
        await wss.close();
      } catch {
        // ignore
      }
    }

    if (this.httpServer !== null) {
      const srv = this.httpServer;
      this.httpServer = null;
      await new Promise<void>((resolve) => {
        if (!srv.listening) {
          resolve();
          return;
        }
        srv.close(() => resolve());
        srv.closeAllConnections?.();
      });
    }

    if (this.store !== null) {
      const store = this.store;
      this.store = null;
      try {
        store.close();
      } catch {
        // ignore
      }
    }

    this.listenResult = null;
  }

  private computeEffectiveStatus(): HubStatus {
    if (this.status === "draining" || this.status === "offline") {
      return this.status;
    }
    if (this.manuallyDegraded || this.store === null || !this.store.isReadable()) {
      return "degraded";
    }
    return "ok";
  }

  private resolvePublicUrl(req?: IncomingMessage, resolvedProto?: "http" | "https"): string {
    if (this.config.publicUrl !== undefined) {
      return this.config.publicUrl;
    }
    if (req !== undefined) {
      const hostHeader = req.headers.host;
      if (typeof hostHeader === "string" && hostHeader.trim().length > 0) {
        const proto = resolvedProto ?? "http";
        return `${proto}://${hostHeader.trim()}`;
      }
    }
    if (this.listenResult !== null) {
      return this.listenResult.httpUrl;
    }
    return `http://${formatHostForUrl(this.config.host)}:${this.config.port}`;
  }

  private async handleHttpRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://koto.local").pathname;
    } catch {
      res.writeHead(400, { "Cache-Control": "no-store" });
      res.end();
      return;
    }

    if (pathname === "/healthz") {
      this.handleHealthz(req, res);
      return;
    }

    if (pathname === "/api/v1/enroll") {
      await this.handleEnrollHttp(req, res);
      return;
    }

    res.writeHead(404, { "Cache-Control": "no-store" });
    res.end();
  }

  private handleHealthz(req: IncomingMessage, res: ServerResponse): void {
    const method = (req.method ?? "GET").toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      res.writeHead(405, { "Cache-Control": "no-store" });
      res.end();
      return;
    }

    const healthy = this.computeEffectiveStatus() === "ok";
    const statusCode = healthy ? 200 : 503;
    const body = healthy ? "ok" : "degraded";

    // Strictly zero-fingerprint: exact plain-text body ("ok" | "degraded"), no Server / version / topology headers.
    res.writeHead(statusCode, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": Buffer.byteLength(body, "utf8"),
    });
    res.end(method === "HEAD" ? undefined : body);
  }

  private sendJson(
    res: ServerResponse,
    statusCode: number,
    payload: unknown,
    extraHeaders?: Record<string, string>,
  ): void {
    if (res.writableEnded) {
      return;
    }
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "Content-Length": Buffer.byteLength(body, "utf8"),
      ...(extraHeaders ?? {}),
    });
    res.end(body);
  }

  private async handleEnrollHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if ((req.method ?? "").toUpperCase() !== "POST") {
      this.sendJson(res, 405, {
        error: createKotoError("invalid_request", "Method Not Allowed", false),
      });
      return;
    }

    if (this.store === null || this.status === "draining" || this.status === "offline") {
      this.sendJson(res, 503, {
        error: createKotoError("internal_error", "Hub is not accepting enrollments", true),
      });
      return;
    }

    const origin = resolveRequestOrigin(req, this.config.trustedProxies);
    const rateDecision = this.rateLimiter.consumeRequest(origin.clientIp);
    if (!rateDecision.allowed) {
      const retryAfter = String(rateDecision.retryAfterSeconds ?? 60);
      this.sendJson(
        res,
        429,
        {
          error: createKotoError(
            "rate_limited",
            rateDecision.reason === "circuit_open"
              ? "Too many failed enrollment attempts; temporarily blocked"
              : "Enrollment rate limit exceeded",
            true,
            {
              reason: rateDecision.reason ?? "rate_limited",
              retryAfterSeconds: rateDecision.retryAfterSeconds ?? 60,
            },
          ),
        },
        { "Retry-After": retryAfter },
      );
      return;
    }

    try {
      const rawBody = await readJsonBody(req, ENROLL_MAX_BODY_BYTES);
      const parsed = hubEnrollRequestSchema.safeParse(rawBody);
      if (!parsed.success) {
        this.rateLimiter.recordFailure(origin.clientIp);
        this.sendJson(res, 400, {
          error: createKotoError(
            "invalid_request",
            parsed.error.issues[0]?.message ?? "Invalid enrollment request",
            false,
          ),
        });
        return;
      }

      const outcome = this.store.consumeEnrollCode({
        code: parsed.data.code,
        role: parsed.data.role,
        deviceName: parsed.data.deviceName,
        ...(parsed.data.deviceId !== undefined ? { deviceId: parsed.data.deviceId } : {}),
        ...(parsed.data.platform !== undefined ? { platform: parsed.data.platform } : {}),
        ...(parsed.data.arch !== undefined ? { arch: parsed.data.arch } : {}),
      });

      this.rateLimiter.recordSuccess(origin.clientIp);
      this.broadcastEvent(
        outcome.event,
        outcome.device.role === "machine" ? outcome.device.deviceId : undefined,
      );

      const hubUrl = this.resolvePublicUrl(req, origin.proto);
      const wsUrl = toWsBaseUrl(hubUrl);

      const response = hubEnrollResponseSchema.parse({
        deviceId: outcome.device.deviceId,
        role: outcome.device.role,
        credential: outcome.credential,
        hubId: this.store.getHubId(),
        epochId: this.store.getEpochId(),
        hubUrl,
        wsUrl,
        enrolledAt: outcome.device.createdAt,
      });

      this.sendJson(res, 200, response);
    } catch (err) {
      this.rateLimiter.recordFailure(origin.clientIp);
      if (isKotoTransportError(err)) {
        this.sendJson(res, httpStatusForKotoError(err.kotoError.code), {
          error: err.kotoError,
        });
        return;
      }
      this.sendJson(res, 500, {
        error: createKotoError(
          "internal_error",
          err instanceof Error ? err.message : "Enrollment failed",
          false,
        ),
      });
    }
  }

  private handleWsConnection(connection: TransportConnection): void {
    const req = connection.request;
    const device = req !== undefined ? this.authenticatedRequests.get(req) : undefined;
    if (device === undefined) {
      connection.close({
        code: 4001,
        reason: "unauthorized",
        error: createKotoError("unauthorized", "Missing authenticated device context", false),
      });
      return;
    }

    const handshake = connection.handshake;
    if (handshake === undefined || handshake.peerRole !== device.role) {
      connection.close({
        code: 4003,
        reason: "forbidden",
        error: createKotoError(
          "forbidden",
          `Credential role "${device.role}" cannot authenticate as "${handshake?.peerRole ?? "unknown"}"`,
          false,
        ),
      });
      return;
    }

    if (handshake.peerDeviceId !== undefined && handshake.peerDeviceId !== device.deviceId) {
      connection.close({
        code: 4003,
        reason: "forbidden",
        error: createKotoError(
          "forbidden",
          `Handshake deviceId "${handshake.peerDeviceId}" does not match credential deviceId`,
          false,
        ),
      });
      return;
    }

    if (this.store !== null) {
      try {
        this.store.touchDeviceLastSeen(device.deviceId);
      } catch {
        // Non-fatal telemetry update
      }
    }

    const mux = connection.createStreamMux();
    this.activeConnections.set(connection, { device, mux });

    mux.onRequest((rpcReq) => {
      const promise = this.handleRpcRequest(rpcReq, device, connection);
      const tracked = promise.then(
        () => undefined,
        () => undefined,
      );
      this.inFlightRequests.add(tracked);
      void tracked.finally(() => {
        this.inFlightRequests.delete(tracked);
      });
      return promise;
    });

    mux.onSubscribe((sub) => {
      const task = this.handleSubscribe(connection, mux, sub).finally(() => {
        this.inFlightRequests.delete(task);
      });
      this.inFlightRequests.add(task);
    });

    mux.onUnsubscribe((unsub) => {
      this.handleUnsubscribe(connection, unsub);
    });

    connection.onClose(() => {
      this.eventSubscribers.delete(connection);
      this.activeConnections.delete(connection);
    });
  }

  private async handleRpcRequest(
    req: ReqFrame,
    device: HubDeviceSummary,
    connection: TransportConnection,
  ): Promise<JsonValue | undefined> {
    if (this.store === null) {
      throw new KotoTransportError(
        createKotoError("internal_error", "Hub daemon is not initialized", true),
      );
    }

    switch (req.method) {
      case "hub.status": {
        return hubStatusResultSchema.parse({
          hub: this.getHubState(),
        }) as unknown as JsonObject;
      }

      case "hub.snapshot":
      case "hub.directory.snapshot": {
        const params = hubEventsSubscribeParamsSchema.parse(req.params ?? {});
        const snapshot = this.getDirectorySnapshot(params.excludeMachineIds);
        return snapshot as unknown as JsonObject;
      }

      case "hub.enroll.issue":
      case "hub.enroll.issue_machine": {
        if (this.status === "draining" || this.status === "offline") {
          throw new KotoTransportError(
            createKotoError("internal_error", "Hub is draining and not accepting mutations", true),
          );
        }

        // Only paired Clients may issue machine enroll codes over authenticated RPC.
        if (device.role !== "client") {
          throw new KotoTransportError(
            createKotoError(
              "forbidden",
              "Only paired clients may issue machine enroll codes over RPC",
              false,
              { role: device.role },
            ),
          );
        }

        const parsed = hubEnrollIssueMachineParamsSchema.safeParse(req.params ?? {});
        if (!parsed.success) {
          throw new KotoTransportError(
            createKotoError(
              "invalid_request",
              parsed.error.issues[0]?.message ?? "Invalid enroll issue parameters",
              false,
            ),
          );
        }

        // HARD REJECT issuing client enroll codes over network or from Client (Invariant 10 / ADR-0009).
        if (parsed.data.role !== undefined && parsed.data.role !== "machine") {
          throw new KotoTransportError(
            createKotoError(
              "forbidden",
              "Issuing client enroll codes over the network or from Client is forbidden; use VPS CLI `koto-hub enroll issue --role client`",
              false,
              { requestedRole: parsed.data.role },
            ),
          );
        }

        if (req.clientActionId !== undefined) {
          const cached = this.store.lookupClientAction(req.clientActionId, req.method);
          if (cached !== null) {
            return hubEnrollIssueMachineResultSchema.parse(cached) as unknown as JsonObject;
          }
        }

        const ttlSeconds = parsed.data.ttlSeconds ?? HUB_ENROLL_CODE_TTL_SECONDS;
        if (ttlSeconds > HUB_ENROLL_CODE_MAX_TTL_SECONDS) {
          throw new KotoTransportError(
            createKotoError(
              "invalid_request",
              `ttlSeconds cannot exceed ${HUB_ENROLL_CODE_MAX_TTL_SECONDS}`,
              false,
              { ttlSeconds, maxTtlSeconds: HUB_ENROLL_CODE_MAX_TTL_SECONDS },
            ),
          );
        }

        const issued = this.store.issueEnrollCode({
          role: "machine",
          issuedBy: `client:${device.deviceId}`,
          ...(parsed.data.label !== undefined ? { label: parsed.data.label } : {}),
          ttlSeconds,
        });

        const hubUrl = this.resolvePublicUrl();
        const enrollUri = formatKotoUri({
          kind: "enroll",
          hub: hubUrl,
          code: issued.code,
          role: "machine",
        });

        const result = hubEnrollIssueMachineResultSchema.parse({
          code: issued.code,
          role: "machine",
          enrollUri,
          hubUrl,
          expiresAt: issued.expiresAt,
          ttlSeconds: issued.ttlSeconds,
          ...(issued.label !== undefined ? { label: issued.label } : {}),
        });

        if (req.clientActionId !== undefined) {
          this.store.recordClientAction(req.clientActionId, req.method, result);
        }

        return result as unknown as JsonObject;
      }

      default: {
        if (this.options.customRpcHandler !== undefined) {
          const custom = await this.options.customRpcHandler(req, device, connection);
          if (custom !== undefined) {
            return custom;
          }
        }
        throw new KotoTransportError(
          createKotoError("not_found", `Unknown Hub RPC method "${req.method}"`, false, {
            method: req.method,
          }),
        );
      }
    }
  }

  private getDirectorySnapshot(excludeMachineIds?: readonly string[]): HubDirectorySnapshot {
    return this.getStore().buildDirectorySnapshot(this.getHubState(), {
      ...(excludeMachineIds !== undefined && excludeMachineIds.length > 0
        ? { excludeMachineIds }
        : {}),
    });
  }

  private async handleSubscribe(
    connection: TransportConnection,
    mux: StreamMux,
    sub: SubFrame,
  ): Promise<void> {
    if (this.store === null || mux.state !== "open") {
      return;
    }

    let parsedChannel: ReturnType<typeof parseLogicalChannel>;
    try {
      parsedChannel = parseLogicalChannel(sub.channel);
    } catch {
      const errRes: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: false,
        error: createKotoError("invalid_request", `Invalid channel "${sub.channel}"`, false),
      });
      await mux.sendControlFrame(errRes).catch(() => {});
      return;
    }

    if (parsedChannel.kind !== "events") {
      const errRes: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: false,
        error: createKotoError(
          "invalid_request",
          `Hub channel "${sub.channel}" is not supported yet`,
          false,
        ),
      });
      await mux.sendControlFrame(errRes).catch(() => {});
      return;
    }

    const excludedList = sub.excludeMachineIds ?? [];
    const excludedSet = new Set(excludedList);
    const currentEpochId = this.store.getEpochId();
    const latestSeq = this.store.getLatestSeq();
    const oldestRetainedSeq = this.store.getOldestRetainedSeq();

    let evaluation = validateSubCursor(sub, {
      currentEpochId,
      latestSeq,
      ...(oldestRetainedSeq !== undefined ? { oldestRetainedSeq } : {}),
      maxLag: this.maxCatchupLag,
    });

    if (evaluation.mode === "incremental" && oldestRetainedSeq === undefined && latestSeq > 0) {
      evaluation = {
        mode: "resync_required",
        reason: "history_pruned",
        error: createKotoError(
          "resync_required",
          `All retained Hub event history up to seq ${latestSeq} has been pruned`,
          true,
          {
            reason: "history_pruned",
            afterSeq: sub.afterSeq ?? 0,
            latestSeq,
          },
        ),
      };
    }

    if (evaluation.mode === "up_to_date") {
      const subscriber: HubEventSubscriber = {
        connection,
        mux,
        excludedMachineIds: excludedSet,
        lastDeliveredSeq: latestSeq,
        replaying: true,
        pendingLiveEvents: [],
      };
      this.eventSubscribers.set(connection, subscriber);

      const ackResult = hubSubscribeAckResultSchema.parse({
        status: "subscribed",
        mode: "up_to_date",
        epochId: currentEpochId,
        hubSeq: latestSeq,
        ...(excludedList.length > 0 ? { excludedMachineIds: [...excludedSet] } : {}),
      });
      const ackRes: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: true,
        result: ackResult as unknown as JsonObject,
      });

      try {
        await mux.sendControlFrame(ackRes);
      } catch {
        if (this.eventSubscribers.get(connection) === subscriber) {
          this.eventSubscribers.delete(connection);
        }
        return;
      }
      await this.drainSubscriberQueue(connection, subscriber);
      return;
    }

    if (evaluation.mode === "incremental") {
      const replayEvents = this.store.getEventsAfter(sub.afterSeq ?? 0, {
        ...(excludedList.length > 0 ? { excludeMachineIds: excludedList } : {}),
      });
      const syncedSeq = latestSeq;

      const subscriber: HubEventSubscriber = {
        connection,
        mux,
        excludedMachineIds: excludedSet,
        lastDeliveredSeq: syncedSeq,
        replaying: true,
        pendingLiveEvents: [],
      };
      this.eventSubscribers.set(connection, subscriber);

      const ackResult = hubSubscribeAckResultSchema.parse({
        status: "subscribed",
        mode: "incremental",
        epochId: currentEpochId,
        hubSeq: syncedSeq,
        replayCount: replayEvents.length,
        ...(excludedList.length > 0 ? { excludedMachineIds: [...excludedSet] } : {}),
      });
      const ackRes: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: true,
        result: ackResult as unknown as JsonObject,
      });

      try {
        await mux.sendControlFrame(ackRes);
      } catch {
        if (this.eventSubscribers.get(connection) === subscriber) {
          this.eventSubscribers.delete(connection);
        }
        return;
      }

      for (const frame of replayEvents) {
        if (mux.state !== "open" || this.eventSubscribers.get(connection) !== subscriber) {
          return;
        }
        try {
          await mux.sendEvent(frame);
        } catch {
          if (this.eventSubscribers.get(connection) === subscriber) {
            this.eventSubscribers.delete(connection);
          }
          return;
        }
      }

      await this.drainSubscriberQueue(connection, subscriber);
      return;
    }

    // resync_required: return compact directory snapshot (already filtered by excludeMachineIds)
    // and attach live subscription at snapshot.hubSeq
    const snapshot = this.getDirectorySnapshot(excludedList);
    const payload = hubResyncRequiredPayloadSchema.parse({
      reason: evaluation.reason,
      expectedEpochId: snapshot.epochId,
      ...(sub.epochId !== undefined ? { requestedEpochId: sub.epochId } : {}),
      latestHubSeq: snapshot.hubSeq,
      snapshot,
    });

    const subscriber: HubEventSubscriber = {
      connection,
      mux,
      excludedMachineIds: excludedSet,
      lastDeliveredSeq: snapshot.hubSeq,
      replaying: true,
      pendingLiveEvents: [],
    };
    this.eventSubscribers.set(connection, subscriber);

    const resyncRes: ResFrame = resFrameSchema.parse({
      type: "res",
      id: sub.id,
      ok: false,
      error: createKotoError(
        "resync_required",
        evaluation.error.message,
        true,
        payload as unknown as JsonObject,
      ),
    });

    try {
      await mux.sendControlFrame(resyncRes);
    } catch {
      if (this.eventSubscribers.get(connection) === subscriber) {
        this.eventSubscribers.delete(connection);
      }
      return;
    }
    await this.drainSubscriberQueue(connection, subscriber);
  }

  private async drainSubscriberQueue(
    connection: TransportConnection,
    subscriber: HubEventSubscriber,
  ): Promise<void> {
    while (subscriber.pendingLiveEvents.length > 0) {
      if (subscriber.mux.state !== "open" || this.eventSubscribers.get(connection) !== subscriber) {
        return;
      }
      const next = subscriber.pendingLiveEvents.shift();
      if (next === undefined || next.frame.seq <= subscriber.lastDeliveredSeq) {
        continue;
      }
      subscriber.lastDeliveredSeq = next.frame.seq;
      if (next.machineId !== undefined && subscriber.excludedMachineIds.has(next.machineId)) {
        continue;
      }
      try {
        await subscriber.mux.sendEvent(next.frame);
      } catch {
        if (this.eventSubscribers.get(connection) === subscriber) {
          this.eventSubscribers.delete(connection);
        }
        return;
      }
    }
    subscriber.replaying = false;
  }

  private handleUnsubscribe(connection: TransportConnection, unsub: UnsubFrame): void {
    if (unsub.channel === undefined) {
      this.eventSubscribers.delete(connection);
      return;
    }
    try {
      const parsed = parseLogicalChannel(unsub.channel);
      if (parsed.kind === "events") {
        this.eventSubscribers.delete(connection);
      }
    } catch {
      // ignore invalid channel on unsub
    }
  }

  private broadcastEvent(frame: EventFrame, machineId?: string): void {
    for (const [conn, subscriber] of [...this.eventSubscribers]) {
      if (subscriber.mux.state !== "open") {
        this.eventSubscribers.delete(conn);
        continue;
      }
      if (subscriber.replaying) {
        if (frame.seq > subscriber.lastDeliveredSeq) {
          subscriber.pendingLiveEvents.push({
            frame,
            ...(machineId !== undefined ? { machineId } : {}),
          });
        }
        continue;
      }
      if (frame.seq <= subscriber.lastDeliveredSeq) {
        continue;
      }
      subscriber.lastDeliveredSeq = frame.seq;
      if (machineId !== undefined && subscriber.excludedMachineIds.has(machineId)) {
        continue;
      }
      void subscriber.mux.sendEvent(frame).catch(() => {
        if (this.eventSubscribers.get(conn) === subscriber) {
          this.eventSubscribers.delete(conn);
        }
      });
    }
  }
}
