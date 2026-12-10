import { randomUUID } from "node:crypto";
import {
  type Agent,
  createServer as createHttpServer,
  type Server as HttpServer,
  type IncomingMessage,
} from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import type { KotoError, ProtocolRole } from "@koto/protocol";
import { WebSocketServer } from "ws";
import {
  assertWssEndpointUrl,
  type BearerAuthPolicy,
  isLoopbackHostname,
  type OriginPolicy,
  validateOrigin,
  verifyBearerToken,
} from "./auth.ts";
import {
  type BackoffOptions,
  classifyCloseEvent,
  classifyKotoError,
  computeBackoffDelay,
  type TransportCloseEvent,
} from "./backoff.ts";
import { createTransportConnection, type TransportConnection } from "./connection.ts";
import { createKotoError, isKotoTransportError, KotoTransportError } from "./errors.ts";
import type { FrameChannelCloseOptions } from "./frame-channel.ts";
import {
  DEFAULT_HANDSHAKE_TIMEOUT_MS,
  performClientHandshake,
  performServerHandshake,
  type ServerHandshakeOptions,
} from "./handshake.ts";
import { passthroughSecurityDecorator, type TransportSecurityDecorator } from "./security.ts";
import { MAX_TEXT_FRAME_BYTES } from "./stream-mux.ts";
import {
  DEFAULT_CONNECT_TIMEOUT_MS,
  openWebSocketClient,
  rejectHttpUpgrade,
  type WebSocketTlsOptions,
} from "./ws-dial.ts";
import { WebSocketFrameChannel } from "./ws-frame-channel.ts";

export const DEFAULT_WSS_PATH = "/ws" as const;

export type WssPathMatcher = string | readonly string[] | ((pathname: string) => boolean);

export interface WssServerTlsOptions {
  readonly cert: string | Buffer;
  readonly key: string | Buffer;
  readonly ca?: string | Buffer;
  readonly passphrase?: string;
}

export interface WssServerAdapterOptions {
  readonly host?: string;
  readonly port?: number;
  readonly path?: WssPathMatcher;
  readonly tls?: WssServerTlsOptions;
  readonly auth?: BearerAuthPolicy;
  readonly originPolicy?: OriginPolicy;
  readonly securityDecorator?: TransportSecurityDecorator;
  readonly handshake?: ServerHandshakeOptions;
  readonly maxPayloadBytes?: number;
}

export interface WssServerListenResult {
  readonly host: string;
  readonly port: number;
  readonly protocol: "ws" | "wss";
  readonly url: string;
}

function matchesPath(pathname: string, matcher: WssPathMatcher): boolean {
  if (typeof matcher === "string") {
    return pathname === matcher;
  }
  if (typeof matcher === "function") {
    return matcher(pathname);
  }
  return matcher.includes(pathname);
}

function defaultPathForUrl(matcher: WssPathMatcher): string {
  if (typeof matcher === "string") {
    return matcher;
  }
  if (Array.isArray(matcher) && matcher.length > 0 && typeof matcher[0] === "string") {
    return matcher[0];
  }
  return DEFAULT_WSS_PATH;
}

export class WssServerAdapter {
  private readonly host: string;
  private readonly portOption: number;
  private readonly pathMatcher: WssPathMatcher;
  private readonly protocol: "ws" | "wss";
  private readonly auth: BearerAuthPolicy | undefined;
  private readonly originPolicy: OriginPolicy | undefined;
  private readonly securityDecorator: TransportSecurityDecorator;
  private readonly handshakeConfig: ServerHandshakeOptions;
  private readonly maxPayloadBytes: number;

  private readonly server: HttpServer | HttpsServer;
  private readonly wsServer: WebSocketServer;
  private readonly connections = new Set<TransportConnection>();
  private readonly connectionListeners = new Set<(connection: TransportConnection) => void>();
  private readonly errorListeners = new Set<(error: KotoError) => void>();

  private _port: number | null = null;
  private _closed = false;

  constructor(options?: WssServerAdapterOptions) {
    this.host = options?.host ?? "127.0.0.1";
    this.portOption = options?.port ?? 0;
    this.pathMatcher = options?.path ?? DEFAULT_WSS_PATH;
    this.protocol = options?.tls !== undefined ? "wss" : "ws";
    this.auth = options?.auth;
    this.originPolicy = options?.originPolicy;
    this.securityDecorator = options?.securityDecorator ?? passthroughSecurityDecorator;
    this.handshakeConfig = options?.handshake ?? {
      role: "hub",
      epochId: randomUUID(),
      allowedPeerRoles: ["machine", "client"],
      capabilities: [],
    };
    this.maxPayloadBytes = options?.maxPayloadBytes ?? MAX_TEXT_FRAME_BYTES;

    this.wsServer = new WebSocketServer({
      noServer: true,
      perMessageDeflate: false,
      maxPayload: this.maxPayloadBytes,
    });

    const requestHandler = (
      _req: IncomingMessage,
      res: { statusCode: number; end(): void },
    ): void => {
      res.statusCode = 404;
      res.end();
    };

    this.server =
      options?.tls !== undefined
        ? createHttpsServer(
            {
              cert: options.tls.cert,
              key: options.tls.key,
              ...(options.tls.ca !== undefined ? { ca: options.tls.ca } : {}),
              ...(options.tls.passphrase !== undefined
                ? { passphrase: options.tls.passphrase }
                : {}),
            },
            requestHandler,
          )
        : createHttpServer(requestHandler);

    this.server.on("upgrade", (req, socket, head) => {
      void this.handleUpgrade(req, socket, head);
    });
  }

  get port(): number | null {
    return this._port;
  }

  get url(): string | null {
    if (this._port === null) {
      return null;
    }
    const hostDisplay = this.host.includes(":") ? `[${this.host}]` : this.host;
    return `${this.protocol}://${hostDisplay}:${this._port}${defaultPathForUrl(this.pathMatcher)}`;
  }

  get activeConnections(): ReadonlySet<TransportConnection> {
    return this.connections;
  }

  onConnection(listener: (connection: TransportConnection) => void): () => void {
    this.connectionListeners.add(listener);
    return () => {
      this.connectionListeners.delete(listener);
    };
  }

  onError(listener: (error: KotoError) => void): () => void {
    this.errorListeners.add(listener);
    return () => {
      this.errorListeners.delete(listener);
    };
  }

  listen(): Promise<WssServerListenResult> {
    if (this._closed) {
      return Promise.reject(
        new KotoTransportError(
          createKotoError("protocol_error", "WssServerAdapter is closed", false),
        ),
      );
    }
    if (this._port !== null && this.url !== null) {
      return Promise.resolve({
        host: this.host,
        port: this._port,
        protocol: this.protocol,
        url: this.url,
      });
    }

    return new Promise<WssServerListenResult>((resolve, reject) => {
      const onError = (err: Error): void => {
        this.server.off("listening", onListening);
        reject(
          new KotoTransportError(
            createKotoError("internal_error", err.message || "Failed to bind WSS server", false),
            { cause: err },
          ),
        );
      };
      const onListening = (): void => {
        this.server.off("error", onError);
        const addr = this.server.address() as AddressInfo | null;
        if (addr === null) {
          reject(
            new KotoTransportError(
              createKotoError("internal_error", "WSS server bound without address", false),
            ),
          );
          return;
        }
        this._port = addr.port;
        const url = this.url ?? `${this.protocol}://${this.host}:${addr.port}${DEFAULT_WSS_PATH}`;
        resolve({
          host: this.host,
          port: addr.port,
          protocol: this.protocol,
          url,
        });
      };

      this.server.once("error", onError);
      this.server.once("listening", onListening);
      this.server.listen(this.portOption, this.host);
    });
  }

  async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    if (this._closed) {
      rejectHttpUpgrade(socket, 503, "Service Unavailable");
      return;
    }

    const requestUrl = new URL(req.url ?? "/", `http://${this.host}`);
    if (!matchesPath(requestUrl.pathname, this.pathMatcher)) {
      rejectHttpUpgrade(socket, 404, "Not Found");
      return;
    }

    if (this.originPolicy !== undefined) {
      const rawOrigin = req.headers.origin;
      const originHeader = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;
      if (!validateOrigin(originHeader, this.originPolicy)) {
        rejectHttpUpgrade(socket, 403, "Forbidden");
        return;
      }
    }

    if (this.auth !== undefined) {
      let authorized = false;
      try {
        authorized = await verifyBearerToken(req, this.auth);
      } catch {
        authorized = false;
      }
      if (!authorized) {
        rejectHttpUpgrade(socket, 401, "Unauthorized", { "WWW-Authenticate": "Bearer" });
        return;
      }
    }

    if (socket.destroyed || this._closed) {
      return;
    }

    this.wsServer.handleUpgrade(req, socket, head, (ws) => {
      void this.acceptWebSocket(ws, req);
    });
  }

  async close(): Promise<void> {
    if (this._closed) {
      return;
    }
    this._closed = true;

    for (const conn of [...this.connections]) {
      conn.close({ code: 1001, reason: "server_shutdown" });
    }
    this.connections.clear();

    await new Promise<void>((resolve) => {
      this.wsServer.close(() => {
        if (!this.server.listening) {
          resolve();
          return;
        }
        this.server.close(() => {
          resolve();
        });
        this.server.closeAllConnections?.();
      });
    });
  }

  private async acceptWebSocket(ws: import("ws").default, req: IncomingMessage): Promise<void> {
    const rawChannel = new WebSocketFrameChannel(ws, {
      maxTextFrameBytes: this.maxPayloadBytes,
      maxBinaryFrameBytes: this.maxPayloadBytes,
    });
    const remoteAddress = req.socket.remoteAddress;

    try {
      const channel = await this.securityDecorator.wrap(rawChannel, {
        adapter: "wss-outbound",
        direction: "inbound",
        role: this.handshakeConfig.role,
        isLocal: isLoopbackHostname(this.host),
        ...(remoteAddress !== undefined ? { remoteAddress } : {}),
      });

      const handshake = await performServerHandshake(channel, this.handshakeConfig);

      const connection = createTransportConnection({
        adapterId: "wss-outbound",
        isLocal: isLoopbackHostname(this.host),
        channel,
        handshake,
        ...(remoteAddress !== undefined ? { remoteAddress } : {}),
        request: req,
      });

      this.connections.add(connection);
      connection.onClose(() => {
        this.connections.delete(connection);
      });

      for (const listener of [...this.connectionListeners]) {
        listener(connection);
      }
    } catch (err) {
      const kotoError = isKotoTransportError(err)
        ? err.kotoError
        : createKotoError(
            "protocol_error",
            err instanceof Error ? err.message : "Inbound WSS connection failed",
            false,
          );
      if (rawChannel.state === "open") {
        rawChannel.close({ code: 4002, reason: kotoError.code, error: kotoError });
      }
      for (const listener of [...this.errorListeners]) {
        listener(kotoError);
      }
    }
  }
}

export type WssAdapterState =
  | "idle"
  | "connecting"
  | "handshaking"
  | "connected"
  | "reconnecting"
  | "closed";

export interface ReconnectScheduledEvent {
  readonly attempt: number;
  readonly delayMs: number;
  readonly closeEvent: TransportCloseEvent;
}

export interface WssOutboundAdapterOptions {
  readonly url: string;
  /**
   * Permit plaintext `ws://` ONLY for loopback endpoints (`127.0.0.1` / `::1`)
   * in local development or integration tests. Non-loopback endpoints always require `wss://`.
   */
  readonly allowInsecureLoopbackWs?: boolean;
  readonly role: ProtocolRole;
  readonly protocolVersion?: number;
  readonly capabilities?: readonly string[];
  readonly deviceId?: string;
  readonly epochId?: string;
  readonly token?: string;
  readonly getToken?: () => string | Promise<string>;
  readonly getAuthHeaders?: () => Record<string, string> | Promise<Record<string, string>>;
  readonly headers?: Record<string, string>;
  readonly origin?: string;
  readonly connectTimeoutMs?: number;
  readonly handshakeTimeoutMs?: number;
  readonly maxPayloadBytes?: number;
  readonly agent?: Agent;
  readonly tls?: WebSocketTlsOptions;
  readonly securityDecorator?: TransportSecurityDecorator;
  readonly autoReconnect?: boolean;
  readonly backoff?: BackoffOptions;
}

export class WssOutboundAdapter {
  readonly id = "wss-outbound" as const;
  readonly isLocal: boolean;

  private readonly url: string;
  private readonly role: ProtocolRole;
  private readonly protocolVersion: number | undefined;
  private readonly capabilities: readonly string[];
  private readonly deviceId: string | undefined;
  private readonly epochId: string | undefined;
  private readonly token: string | undefined;
  private readonly getToken: (() => string | Promise<string>) | undefined;
  private readonly getAuthHeaders:
    | (() => Record<string, string> | Promise<Record<string, string>>)
    | undefined;
  private readonly headers: Record<string, string> | undefined;
  private readonly origin: string | undefined;
  private readonly connectTimeoutMs: number;
  private readonly handshakeTimeoutMs: number;
  private readonly maxPayloadBytes: number;
  private readonly agent: Agent | undefined;
  private readonly tls: WebSocketTlsOptions | undefined;
  private readonly securityDecorator: TransportSecurityDecorator;
  private readonly autoReconnect: boolean;
  private readonly backoff: BackoffOptions | undefined;

  private _state: WssAdapterState = "idle";
  private _connection: TransportConnection | null = null;
  private _reconnectAttempts = 0;

  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private attemptAbortController: AbortController | null = null;
  private unsubActiveClose: (() => void) | null = null;
  private activeAttemptId = 0;

  private pendingConnectWaiters: Array<{
    readonly resolve: (conn: TransportConnection) => void;
    readonly reject: (err: unknown) => void;
  }> = [];

  private readonly stateListeners = new Set<
    (state: WssAdapterState, previous: WssAdapterState) => void
  >();
  private readonly connectListeners = new Set<(connection: TransportConnection) => void>();
  private readonly disconnectListeners = new Set<(event: TransportCloseEvent) => void>();
  private readonly reconnectScheduledListeners = new Set<
    (event: ReconnectScheduledEvent) => void
  >();
  private readonly errorListeners = new Set<
    (error: KotoError, closeEvent?: TransportCloseEvent) => void
  >();

  static createServer(options?: WssServerAdapterOptions): WssServerAdapter {
    return new WssServerAdapter(options);
  }

  constructor(options: WssOutboundAdapterOptions) {
    const parsed = assertWssEndpointUrl(options.url, {
      ...(options.allowInsecureLoopbackWs !== undefined
        ? { allowInsecureLoopbackWs: options.allowInsecureLoopbackWs }
        : {}),
    });

    // Validate backoff parameters eagerly if provided
    if (options.backoff !== undefined) {
      computeBackoffDelay(0, options.backoff);
    }

    this.url = options.url;
    this.isLocal = isLoopbackHostname(parsed.hostname);
    this.role = options.role;
    this.protocolVersion = options.protocolVersion;
    this.capabilities = options.capabilities ?? [];
    this.deviceId = options.deviceId;
    this.epochId = options.epochId;
    this.token = options.token;
    this.getToken = options.getToken;
    this.getAuthHeaders = options.getAuthHeaders;
    this.headers = options.headers;
    this.origin = options.origin;
    this.connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;
    this.maxPayloadBytes = options.maxPayloadBytes ?? MAX_TEXT_FRAME_BYTES;
    this.agent = options.agent;
    this.tls = options.tls;
    this.securityDecorator = options.securityDecorator ?? passthroughSecurityDecorator;
    this.autoReconnect = options.autoReconnect ?? true;
    this.backoff = options.backoff;
  }

  get state(): WssAdapterState {
    return this._state;
  }

  get connection(): TransportConnection | null {
    return this._connection;
  }

  get reconnectAttempts(): number {
    return this._reconnectAttempts;
  }

  onStateChange(listener: (state: WssAdapterState, previous: WssAdapterState) => void): () => void {
    this.stateListeners.add(listener);
    return () => {
      this.stateListeners.delete(listener);
    };
  }

  onConnect(listener: (connection: TransportConnection) => void): () => void {
    this.connectListeners.add(listener);
    return () => {
      this.connectListeners.delete(listener);
    };
  }

  onDisconnect(listener: (event: TransportCloseEvent) => void): () => void {
    this.disconnectListeners.add(listener);
    return () => {
      this.disconnectListeners.delete(listener);
    };
  }

  onReconnectScheduled(listener: (event: ReconnectScheduledEvent) => void): () => void {
    this.reconnectScheduledListeners.add(listener);
    return () => {
      this.reconnectScheduledListeners.delete(listener);
    };
  }

  onError(listener: (error: KotoError, closeEvent?: TransportCloseEvent) => void): () => void {
    this.errorListeners.add(listener);
    return () => {
      this.errorListeners.delete(listener);
    };
  }

  start(): Promise<TransportConnection> {
    return this.connect();
  }

  connect(): Promise<TransportConnection> {
    if (this._state === "closed") {
      return Promise.reject(
        new KotoTransportError(
          createKotoError("machine_disconnected", "WssOutboundAdapter is closed", false),
        ),
      );
    }

    if (this._state === "connected" && this._connection !== null) {
      return Promise.resolve(this._connection);
    }

    const promise = new Promise<TransportConnection>((resolve, reject) => {
      this.pendingConnectWaiters.push({ resolve, reject });
    });

    if (this._state === "idle") {
      void this.runConnectAttempt();
    }

    return promise;
  }

  reconnectNow(): void {
    if (this._state !== "reconnecting") {
      return;
    }
    this.clearReconnectTimer();
    void this.runConnectAttempt();
  }

  async close(options?: FrameChannelCloseOptions): Promise<void> {
    if (this._state === "closed") {
      return;
    }
    this.transitionTo("closed");
    this.clearReconnectTimer();

    if (this.attemptAbortController !== null) {
      this.attemptAbortController.abort();
      this.attemptAbortController = null;
    }

    if (this.unsubActiveClose !== null) {
      this.unsubActiveClose();
      this.unsubActiveClose = null;
    }

    const active = this._connection;
    this._connection = null;

    if (active !== null) {
      const closeEvent: TransportCloseEvent = {
        category: "normal",
        retryable: false,
        initiatedBy: "local",
        code: options?.code ?? 1000,
        ...(options?.reason !== undefined ? { reason: options.reason } : {}),
        ...(options?.error !== undefined ? { error: options.error } : {}),
      };
      active.close({
        code: options?.code ?? 1000,
        ...(options?.reason !== undefined ? { reason: options.reason } : {}),
        ...(options?.error !== undefined ? { error: options.error } : {}),
      });
      this.emitDisconnect(closeEvent);
    }

    const closeErr = new KotoTransportError(
      options?.error ?? createKotoError("machine_disconnected", "WssOutboundAdapter closed", false),
    );
    this.rejectConnectWaiters(closeErr);
  }

  private transitionTo(next: WssAdapterState): void {
    if (this._state === next) {
      return;
    }
    const previous = this._state;
    this._state = next;
    for (const listener of [...this.stateListeners]) {
      listener(next, previous);
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private resolveConnectWaiters(connection: TransportConnection): void {
    const waiters = this.pendingConnectWaiters.splice(0);
    for (const waiter of waiters) {
      waiter.resolve(connection);
    }
  }

  private rejectConnectWaiters(error: unknown): void {
    const waiters = this.pendingConnectWaiters.splice(0);
    for (const waiter of waiters) {
      waiter.reject(error);
    }
  }

  private emitDisconnect(event: TransportCloseEvent): void {
    for (const listener of [...this.disconnectListeners]) {
      listener(event);
    }
  }

  private emitError(error: KotoError, closeEvent?: TransportCloseEvent): void {
    for (const listener of [...this.errorListeners]) {
      listener(error, closeEvent);
    }
  }

  private async buildHeaders(): Promise<Record<string, string>> {
    const headers: Record<string, string> = {
      ...(this.headers ?? {}),
    };
    if (this.getAuthHeaders !== undefined) {
      Object.assign(headers, await this.getAuthHeaders());
    }
    const resolvedToken = this.getToken !== undefined ? await this.getToken() : this.token;
    if (
      resolvedToken !== undefined &&
      resolvedToken.length > 0 &&
      headers.Authorization === undefined &&
      headers.authorization === undefined
    ) {
      headers.Authorization = `Bearer ${resolvedToken}`;
    }
    if (this.deviceId !== undefined && headers["X-Koto-Device-Id"] === undefined) {
      headers["X-Koto-Device-Id"] = this.deviceId;
    }
    return headers;
  }

  private isAttemptCancelled(attemptId: number): boolean {
    return this._state === "closed" || attemptId !== this.activeAttemptId;
  }

  private async runConnectAttempt(): Promise<void> {
    if (this._state === "closed") {
      return;
    }

    const attemptId = ++this.activeAttemptId;
    const abortController = new AbortController();
    this.attemptAbortController = abortController;
    this.transitionTo("connecting");

    let rawChannel: WebSocketFrameChannel | null = null;

    try {
      const headers = await this.buildHeaders();
      if (this.isAttemptCancelled(attemptId)) {
        return;
      }

      const ws = await openWebSocketClient({
        url: this.url,
        headers,
        ...(this.origin !== undefined ? { origin: this.origin } : {}),
        connectTimeoutMs: this.connectTimeoutMs,
        maxPayloadBytes: this.maxPayloadBytes,
        ...(this.agent !== undefined ? { agent: this.agent } : {}),
        ...(this.tls !== undefined ? { tls: this.tls } : {}),
        signal: abortController.signal,
      });

      if (this.isAttemptCancelled(attemptId)) {
        ws.terminate();
        return;
      }

      rawChannel = new WebSocketFrameChannel(ws, {
        maxTextFrameBytes: this.maxPayloadBytes,
        maxBinaryFrameBytes: this.maxPayloadBytes,
      });

      this.transitionTo("handshaking");

      const channel = await this.securityDecorator.wrap(rawChannel, {
        adapter: "wss-outbound",
        direction: "outbound",
        role: this.role,
        isLocal: this.isLocal,
        endpoint: this.url,
        ...(this.deviceId !== undefined ? { deviceId: this.deviceId } : {}),
        signal: abortController.signal,
      });

      if (this.isAttemptCancelled(attemptId)) {
        channel.close({ code: 1000, reason: "adapter_closed" });
        return;
      }

      const handshake = await performClientHandshake(channel, {
        role: this.role,
        ...(this.protocolVersion !== undefined ? { protocolVersion: this.protocolVersion } : {}),
        capabilities: this.capabilities,
        ...(this.deviceId !== undefined ? { deviceId: this.deviceId } : {}),
        ...(this.epochId !== undefined ? { epochId: this.epochId } : {}),
        timeoutMs: this.handshakeTimeoutMs,
        signal: abortController.signal,
      });

      if (this.isAttemptCancelled(attemptId)) {
        channel.close({ code: 1000, reason: "adapter_closed" });
        return;
      }

      this.attemptAbortController = null;
      this._reconnectAttempts = 0;

      const connection = createTransportConnection({
        adapterId: "wss-outbound",
        isLocal: this.isLocal,
        channel,
        handshake,
        endpoint: this.url,
      });

      this._connection = connection;
      this.unsubActiveClose = channel.onClose((rawCloseEvent) => {
        if (this._connection !== connection) {
          return;
        }
        this._connection = null;
        if (this.unsubActiveClose !== null) {
          this.unsubActiveClose();
          this.unsubActiveClose = null;
        }
        if (this._state === "closed") {
          return;
        }

        const classified = classifyCloseEvent(rawCloseEvent);
        this.emitDisconnect(classified);
        if (classified.error !== undefined) {
          this.emitError(classified.error, classified);
        }
        this.handlePostDisconnect(classified);
      });

      this.transitionTo("connected");
      for (const listener of [...this.connectListeners]) {
        listener(connection);
      }
      this.resolveConnectWaiters(connection);
    } catch (err) {
      if (this.attemptAbortController === abortController) {
        this.attemptAbortController = null;
      }
      if (rawChannel !== null && rawChannel.state === "open") {
        rawChannel.close({ code: 4002, reason: "connect_failed" });
      }
      if (this.isAttemptCancelled(attemptId)) {
        return;
      }

      const transportErr = isKotoTransportError(err)
        ? err
        : new KotoTransportError(
            createKotoError(
              "machine_disconnected",
              err instanceof Error ? err.message : "WSS connection attempt failed",
              true,
            ),
            { cause: err },
          );

      const classified = classifyKotoError(transportErr.kotoError);
      const closeEvent: TransportCloseEvent = {
        category: classified.category,
        retryable: classified.retryable,
        initiatedBy: "remote",
        error: transportErr.kotoError,
      };

      this.emitDisconnect(closeEvent);
      this.emitError(transportErr.kotoError, closeEvent);
      this.handlePostDisconnect(closeEvent, transportErr);
    }
  }

  private handlePostDisconnect(
    closeEvent: TransportCloseEvent,
    directError?: KotoTransportError,
  ): void {
    if (this._state === "closed") {
      return;
    }

    const maxAttempts = this.backoff?.maxAttempts;
    const canRetry =
      this.autoReconnect &&
      closeEvent.retryable &&
      (maxAttempts === undefined || this._reconnectAttempts < maxAttempts);

    if (!canRetry) {
      this.transitionTo("closed");
      const fatalError =
        directError ??
        new KotoTransportError(
          closeEvent.error ??
            createKotoError(
              closeEvent.category === "auth_rejected"
                ? "unauthorized"
                : closeEvent.category === "protocol_error"
                  ? "protocol_error"
                  : "machine_disconnected",
              closeEvent.reason ?? `Connection terminated (${closeEvent.category})`,
              false,
            ),
        );
      this.rejectConnectWaiters(fatalError);
      return;
    }

    const attemptIndex = this._reconnectAttempts;
    this._reconnectAttempts += 1;
    const delayMs = computeBackoffDelay(attemptIndex, this.backoff, closeEvent.category);

    this.transitionTo("reconnecting");

    const scheduledEvent: ReconnectScheduledEvent = {
      attempt: this._reconnectAttempts,
      delayMs,
      closeEvent,
    };
    for (const listener of [...this.reconnectScheduledListeners]) {
      listener(scheduledEvent);
    }

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this._state !== "reconnecting") {
        return;
      }
      void this.runConnectAttempt();
    }, delayMs);
  }
}
