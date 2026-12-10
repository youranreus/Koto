import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import type { KotoError } from "@koto/protocol";
import { WebSocketServer } from "ws";
import {
  assertLoopbackUrl,
  type BearerAuthPolicy,
  isLoopbackAddress,
  isStrictIpv4LoopbackHost,
  type OriginPolicy,
  validateOrigin,
  verifyBearerToken,
} from "./auth.ts";
import { createTransportConnection, type TransportConnection } from "./connection.ts";
import { createKotoError, isKotoTransportError, KotoTransportError } from "./errors.ts";
import {
  type ClientHandshakeOptions,
  type HandshakeResult,
  performClientHandshake,
  performServerHandshake,
  type ServerHandshakeOptions,
} from "./handshake.ts";
import { passthroughSecurityDecorator, type TransportSecurityDecorator } from "./security.ts";
import { MAX_TEXT_FRAME_BYTES } from "./stream-mux.ts";
import { openWebSocketClient, rejectHttpUpgrade } from "./ws-dial.ts";
import { WebSocketFrameChannel } from "./ws-frame-channel.ts";

export const LOOPBACK_HOST = "127.0.0.1" as const;
export const DEFAULT_LOOPBACK_PATH = "/ws" as const;

export interface LocalLoopbackServerOptions {
  readonly host?: typeof LOOPBACK_HOST;
  readonly port?: number;
  readonly path?: string;
  readonly auth: BearerAuthPolicy;
  readonly originPolicy?: OriginPolicy;
  readonly securityDecorator?: TransportSecurityDecorator;
  readonly handshake?: ServerHandshakeOptions | false;
  readonly maxPayloadBytes?: number;
}

export interface LocalLoopbackListenResult {
  readonly host: typeof LOOPBACK_HOST;
  readonly port: number;
  readonly url: string;
}

export class LocalLoopbackServer {
  private readonly portOption: number;
  private readonly path: string;
  private readonly auth: BearerAuthPolicy;
  private readonly originPolicy: OriginPolicy;
  private readonly securityDecorator: TransportSecurityDecorator;
  private readonly handshakeConfig: ServerHandshakeOptions | false;
  private readonly maxPayloadBytes: number;

  private readonly httpServer: Server;
  private readonly wsServer: WebSocketServer;
  private readonly connections = new Set<TransportConnection>();
  private readonly connectionListeners = new Set<(connection: TransportConnection) => void>();
  private readonly errorListeners = new Set<(error: KotoError) => void>();

  private _port: number | null = null;
  private _closed = false;

  constructor(options: LocalLoopbackServerOptions) {
    const requestedHost = options.host ?? LOOPBACK_HOST;
    if (!isStrictIpv4LoopbackHost(requestedHost)) {
      throw new KotoTransportError(
        createKotoError(
          "protocol_error",
          `LocalLoopbackServer must bind exclusively to 127.0.0.1, got "${requestedHost}"`,
          false,
          { host: requestedHost },
        ),
      );
    }

    this.portOption = options.port ?? 0;
    this.path = options.path ?? DEFAULT_LOOPBACK_PATH;
    this.auth = options.auth;
    this.originPolicy = options.originPolicy ?? {
      allowedOrigins: [],
      allowMissingOrigin: true,
    };
    this.securityDecorator = options.securityDecorator ?? passthroughSecurityDecorator;
    this.handshakeConfig =
      options.handshake === false
        ? false
        : (options.handshake ?? {
            role: "machine",
            epochId: randomUUID(),
            allowedPeerRoles: ["client"],
            capabilities: [],
          });
    this.maxPayloadBytes = options.maxPayloadBytes ?? MAX_TEXT_FRAME_BYTES;

    this.wsServer = new WebSocketServer({
      noServer: true,
      perMessageDeflate: false,
      maxPayload: this.maxPayloadBytes,
    });

    this.httpServer = createServer((_req, res) => {
      res.statusCode = 404;
      res.end();
    });

    this.httpServer.on("upgrade", (req, socket, head) => {
      void this.handleUpgrade(req, socket, head);
    });
  }

  get port(): number | null {
    return this._port;
  }

  get url(): string | null {
    return this._port !== null ? `ws://${LOOPBACK_HOST}:${this._port}${this.path}` : null;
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

  listen(): Promise<LocalLoopbackListenResult> {
    if (this._closed) {
      return Promise.reject(
        new KotoTransportError(
          createKotoError("protocol_error", "LocalLoopbackServer is closed", false),
        ),
      );
    }
    if (this._port !== null) {
      return Promise.resolve({
        host: LOOPBACK_HOST,
        port: this._port,
        url: `ws://${LOOPBACK_HOST}:${this._port}${this.path}`,
      });
    }

    return new Promise<LocalLoopbackListenResult>((resolve, reject) => {
      const onError = (err: Error): void => {
        this.httpServer.off("listening", onListening);
        reject(
          new KotoTransportError(
            createKotoError(
              "internal_error",
              err.message || "Failed to bind loopback server",
              false,
            ),
            { cause: err },
          ),
        );
      };
      const onListening = (): void => {
        this.httpServer.off("error", onError);
        const addr = this.httpServer.address() as AddressInfo | null;
        if (addr === null) {
          reject(
            new KotoTransportError(
              createKotoError("internal_error", "Loopback server bound without address", false),
            ),
          );
          return;
        }
        this._port = addr.port;
        resolve({
          host: LOOPBACK_HOST,
          port: addr.port,
          url: `ws://${LOOPBACK_HOST}:${addr.port}${this.path}`,
        });
      };

      this.httpServer.once("error", onError);
      this.httpServer.once("listening", onListening);
      this.httpServer.listen(this.portOption, LOOPBACK_HOST);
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
        if (!this.httpServer.listening) {
          resolve();
          return;
        }
        this.httpServer.close(() => {
          resolve();
        });
        this.httpServer.closeAllConnections?.();
      });
    });
  }

  private async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    if (this._closed) {
      rejectHttpUpgrade(socket, 503, "Service Unavailable");
      return;
    }

    const requestUrl = new URL(req.url ?? "/", `http://${LOOPBACK_HOST}`);
    if (requestUrl.pathname !== this.path) {
      rejectHttpUpgrade(socket, 404, "Not Found");
      return;
    }

    const remoteAddress = req.socket.remoteAddress;
    if (!isLoopbackAddress(remoteAddress)) {
      rejectHttpUpgrade(socket, 403, "Forbidden");
      return;
    }

    const rawOrigin = req.headers.origin;
    const originHeader = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;
    if (!validateOrigin(originHeader, this.originPolicy)) {
      rejectHttpUpgrade(socket, 403, "Forbidden");
      return;
    }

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

    if (socket.destroyed || this._closed) {
      return;
    }

    this.wsServer.handleUpgrade(req, socket, head, (ws) => {
      void this.acceptWebSocket(ws, req);
    });
  }

  private async acceptWebSocket(ws: import("ws").default, req: IncomingMessage): Promise<void> {
    const rawChannel = new WebSocketFrameChannel(ws, {
      maxTextFrameBytes: this.maxPayloadBytes,
      maxBinaryFrameBytes: this.maxPayloadBytes,
    });

    const role = this.handshakeConfig === false ? "machine" : this.handshakeConfig.role;
    const remoteAddress = req.socket.remoteAddress;

    try {
      const channel = await this.securityDecorator.wrap(rawChannel, {
        adapter: "local-loopback",
        direction: "inbound",
        role,
        isLocal: true,
        ...(remoteAddress !== undefined ? { remoteAddress } : {}),
      });

      let handshake: HandshakeResult | undefined;
      if (this.handshakeConfig !== false) {
        handshake = await performServerHandshake(channel, this.handshakeConfig);
      }

      const connection = createTransportConnection({
        adapterId: "local-loopback",
        isLocal: true,
        channel,
        ...(handshake !== undefined ? { handshake } : {}),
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
            err instanceof Error ? err.message : "Inbound loopback connection failed",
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

export interface LocalLoopbackAdapterOptions {
  readonly url: string;
  readonly token?: string;
  readonly getToken?: () => string | Promise<string>;
  readonly origin?: string;
  readonly headers?: Record<string, string>;
  readonly connectTimeoutMs?: number;
  readonly maxPayloadBytes?: number;
  readonly securityDecorator?: TransportSecurityDecorator;
  readonly handshake?: ClientHandshakeOptions | false;
}

export class LocalLoopbackAdapter {
  readonly id = "local-loopback" as const;
  readonly isLocal = true as const;

  private readonly url: string;
  private readonly token: string | undefined;
  private readonly getToken: (() => string | Promise<string>) | undefined;
  private readonly origin: string | undefined;
  private readonly headers: Record<string, string> | undefined;
  private readonly connectTimeoutMs: number | undefined;
  private readonly maxPayloadBytes: number;
  private readonly securityDecorator: TransportSecurityDecorator;
  private readonly handshakeConfig: ClientHandshakeOptions | false;

  static createServer(options: LocalLoopbackServerOptions): LocalLoopbackServer {
    return new LocalLoopbackServer(options);
  }

  constructor(options: LocalLoopbackAdapterOptions) {
    assertLoopbackUrl(options.url);
    this.url = options.url;
    this.token = options.token;
    this.getToken = options.getToken;
    this.origin = options.origin;
    this.headers = options.headers;
    this.connectTimeoutMs = options.connectTimeoutMs;
    this.maxPayloadBytes = options.maxPayloadBytes ?? MAX_TEXT_FRAME_BYTES;
    this.securityDecorator = options.securityDecorator ?? passthroughSecurityDecorator;
    this.handshakeConfig =
      options.handshake === false
        ? false
        : (options.handshake ?? {
            role: "client",
            capabilities: [],
          });
  }

  async connect(signal?: AbortSignal): Promise<TransportConnection> {
    assertLoopbackUrl(this.url);

    const resolvedToken = this.getToken !== undefined ? await this.getToken() : this.token;
    const headers: Record<string, string> = {
      ...(this.headers ?? {}),
    };
    if (resolvedToken !== undefined && resolvedToken.length > 0) {
      headers.Authorization = `Bearer ${resolvedToken}`;
    }

    const ws = await openWebSocketClient({
      url: this.url,
      headers,
      ...(this.origin !== undefined ? { origin: this.origin } : {}),
      ...(this.connectTimeoutMs !== undefined ? { connectTimeoutMs: this.connectTimeoutMs } : {}),
      maxPayloadBytes: this.maxPayloadBytes,
      ...(signal !== undefined ? { signal } : {}),
    });

    const rawChannel = new WebSocketFrameChannel(ws, {
      maxTextFrameBytes: this.maxPayloadBytes,
      maxBinaryFrameBytes: this.maxPayloadBytes,
    });

    const role = this.handshakeConfig === false ? "client" : this.handshakeConfig.role;

    try {
      const channel = await this.securityDecorator.wrap(rawChannel, {
        adapter: "local-loopback",
        direction: "outbound",
        role,
        isLocal: true,
        endpoint: this.url,
        ...(signal !== undefined ? { signal } : {}),
      });

      let handshake: HandshakeResult | undefined;
      if (this.handshakeConfig !== false) {
        handshake = await performClientHandshake(channel, {
          ...this.handshakeConfig,
          ...(signal !== undefined ? { signal } : {}),
        });
      }

      return createTransportConnection({
        adapterId: "local-loopback",
        isLocal: true,
        channel,
        ...(handshake !== undefined ? { handshake } : {}),
        endpoint: this.url,
      });
    } catch (err) {
      if (rawChannel.state === "open") {
        rawChannel.close({ code: 4002, reason: "handshake_failed" });
      }
      throw err;
    }
  }
}
