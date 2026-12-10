import type { Agent } from "node:http";
import type { KotoError, ProtocolRole } from "@koto/protocol";
import { assertWssEndpointUrl } from "./auth.ts";
import {
  type BackoffOptions,
  classifyCloseEvent,
  classifyKotoError,
  computeBackoffDelay,
  type TransportCloseEvent,
} from "./backoff.ts";
import { createTransportConnection, type TransportConnection } from "./connection.ts";
import { createKotoError, isKotoTransportError, KotoTransportError } from "./errors.ts";
import type { FrameChannel, FrameChannelCloseOptions } from "./frame-channel.ts";
import { DEFAULT_HANDSHAKE_TIMEOUT_MS, performClientHandshake } from "./handshake.ts";
import { passthroughSecurityDecorator, type TransportSecurityDecorator } from "./security.ts";
import { MAX_TEXT_FRAME_BYTES } from "./stream-mux.ts";
import {
  DEFAULT_CONNECT_TIMEOUT_MS,
  openWebSocketClient,
  safeTerminateWebSocket,
  type WebSocketTlsOptions,
} from "./ws-dial.ts";
import { WebSocketFrameChannel } from "./ws-frame-channel.ts";
import { WssServerAdapter, type WssServerAdapterOptions } from "./wss-server.ts";

export {
  DEFAULT_WSS_PATH,
  type WssPathMatcher,
  WssServerAdapter,
  type WssServerAdapterOptions,
  type WssServerListenResult,
  type WssServerTlsOptions,
} from "./wss-server.ts";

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

async function closeAttemptChannel(
  decoratedChannel: FrameChannel | null,
  rawChannel: WebSocketFrameChannel | null,
  options: FrameChannelCloseOptions,
): Promise<void> {
  if (decoratedChannel !== null) {
    try {
      await decoratedChannel.close(options);
    } catch {
      // ignore decorator teardown error so underlying socket still closes
    }
  }
  if (rawChannel !== null && rawChannel.state === "open") {
    rawChannel.close(options);
  }
}

export class WssOutboundAdapter {
  readonly id = "wss-outbound" as const;
  readonly isLocal = false as const;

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
    assertWssEndpointUrl(options.url, {
      ...(options.allowInsecureLoopbackWs !== undefined
        ? { allowInsecureLoopbackWs: options.allowInsecureLoopbackWs }
        : {}),
    });

    // Validate backoff parameters eagerly if provided
    if (options.backoff !== undefined) {
      computeBackoffDelay(0, options.backoff);
    }

    this.url = options.url;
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
    let decoratedChannel: FrameChannel | null = null;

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
        safeTerminateWebSocket(ws);
        return;
      }

      rawChannel = new WebSocketFrameChannel(ws, {
        maxTextFrameBytes: this.maxPayloadBytes,
        maxBinaryFrameBytes: this.maxPayloadBytes,
      });

      this.transitionTo("handshaking");

      decoratedChannel = await this.securityDecorator.wrap(rawChannel, {
        adapter: "wss-outbound",
        direction: "outbound",
        role: this.role,
        isLocal: this.isLocal,
        endpoint: this.url,
        ...(this.deviceId !== undefined ? { deviceId: this.deviceId } : {}),
        signal: abortController.signal,
      });

      if (this.isAttemptCancelled(attemptId)) {
        await closeAttemptChannel(decoratedChannel, rawChannel, {
          code: 1000,
          reason: "adapter_closed",
        });
        return;
      }

      const handshake = await performClientHandshake(decoratedChannel, {
        role: this.role,
        ...(this.protocolVersion !== undefined ? { protocolVersion: this.protocolVersion } : {}),
        capabilities: this.capabilities,
        ...(this.deviceId !== undefined ? { deviceId: this.deviceId } : {}),
        ...(this.epochId !== undefined ? { epochId: this.epochId } : {}),
        timeoutMs: this.handshakeTimeoutMs,
        signal: abortController.signal,
      });

      if (this.isAttemptCancelled(attemptId)) {
        await closeAttemptChannel(decoratedChannel, rawChannel, {
          code: 1000,
          reason: "adapter_closed",
        });
        return;
      }

      this.attemptAbortController = null;
      this._reconnectAttempts = 0;

      const connection = createTransportConnection({
        adapterId: "wss-outbound",
        isLocal: this.isLocal,
        channel: decoratedChannel,
        handshake,
        endpoint: this.url,
      });

      this._connection = connection;
      this.unsubActiveClose = decoratedChannel.onClose((rawCloseEvent) => {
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
      await closeAttemptChannel(decoratedChannel, rawChannel, {
        code: 4002,
        reason: "connect_failed",
      });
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
    if (this.state === "closed") {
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
    if (this.state !== "reconnecting") {
      return;
    }

    const scheduledEvent: ReconnectScheduledEvent = {
      attempt: this._reconnectAttempts,
      delayMs,
      closeEvent,
    };
    for (const listener of [...this.reconnectScheduledListeners]) {
      listener(scheduledEvent);
    }

    // Re-check after emitting listeners: a listener may have called close() or reconnectNow().
    if (this.state !== "reconnecting") {
      return;
    }

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.state !== "reconnecting") {
        return;
      }
      void this.runConnectAttempt();
    }, delayMs);
  }
}
