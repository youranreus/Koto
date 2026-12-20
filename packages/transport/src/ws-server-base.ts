import {
  createServer as createHttpServer,
  type Server as HttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import { createServer as createHttpsServer, type Server as HttpsServer } from "node:https";
import type { AddressInfo } from "node:net";
import type { Duplex } from "node:stream";
import type { KotoError, ProtocolRole } from "@koto/protocol";
import { type WebSocket, WebSocketServer } from "ws";
import {
  type BearerAuthPolicy,
  isLoopbackAddress,
  type OriginPolicy,
  validateOrigin,
  verifyBearerToken,
} from "./auth.ts";
import { createTransportConnection, type TransportConnection } from "./connection.ts";
import { createKotoError, isKotoTransportError, KotoTransportError } from "./errors.ts";
import type { FrameChannel, FrameChannelCloseOptions } from "./frame-channel.ts";
import {
  type HandshakeResult,
  performServerHandshake,
  type ServerHandshakeOptions,
} from "./handshake.ts";
import type { TransportAdapterKind, TransportSecurityDecorator } from "./security.ts";
import { rejectHttpUpgrade, safeTerminateWebSocket } from "./ws-dial.ts";
import { WebSocketFrameChannel } from "./ws-frame-channel.ts";

export interface WebSocketServerBaseTlsOptions {
  readonly cert: string | Buffer;
  readonly key: string | Buffer;
  readonly ca?: string | Buffer;
  readonly passphrase?: string;
}

export interface WebSocketServerBaseConfig {
  readonly adapterId: TransportAdapterKind;
  readonly label: string;
  readonly host: string;
  readonly port: number;
  readonly pathMatcher: (pathname: string) => boolean;
  readonly defaultPath: string;
  readonly isLocal: boolean;
  readonly requireLoopbackRemoteAddress: boolean;
  readonly tls?: WebSocketServerBaseTlsOptions;
  readonly auth?: BearerAuthPolicy;
  readonly originPolicy?: OriginPolicy;
  readonly securityDecorator: TransportSecurityDecorator;
  readonly handshake: ServerHandshakeOptions | false;
  readonly capabilitiesForRequest?: (request: IncomingMessage) => readonly string[];
  readonly defaultRole: ProtocolRole;
  readonly maxPayloadBytes: number;
  readonly httpRequestHandler?: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;
}

export interface WebSocketServerListenInfo {
  readonly host: string;
  readonly port: number;
  readonly protocol: "ws" | "wss";
  readonly url: string;
}

interface PendingInboundHandshake {
  readonly rawChannel: WebSocketFrameChannel;
  channel: FrameChannel;
  readonly abortController: AbortController;
}

export function formatHostForUrl(host: string): string {
  return host.includes(":") && !host.startsWith("[") ? `[${host}]` : host;
}

async function closeChannelSafely(
  decoratedChannel: FrameChannel | null,
  rawChannel: WebSocketFrameChannel,
  options: FrameChannelCloseOptions,
): Promise<void> {
  if (decoratedChannel !== null) {
    try {
      await decoratedChannel.close(options);
    } catch {
      // Ignore decorator teardown error so underlying socket still closes cleanly.
    }
  }
  if (rawChannel.state === "open") {
    rawChannel.close(options);
  }
}

export class WebSocketServerBase {
  protected readonly adapterId: TransportAdapterKind;
  protected readonly label: string;
  protected readonly host: string;
  protected readonly portOption: number;
  protected readonly pathMatcher: (pathname: string) => boolean;
  protected readonly defaultPath: string;
  protected readonly isLocal: boolean;
  protected readonly requireLoopbackRemoteAddress: boolean;
  protected readonly protocol: "ws" | "wss";
  protected readonly auth: BearerAuthPolicy | undefined;
  protected readonly originPolicy: OriginPolicy | undefined;
  protected readonly securityDecorator: TransportSecurityDecorator;
  protected readonly handshakeConfig: ServerHandshakeOptions | false;
  private readonly capabilitiesForRequest: WebSocketServerBaseConfig["capabilitiesForRequest"];
  protected readonly defaultRole: ProtocolRole;
  protected readonly maxPayloadBytes: number;
  protected readonly httpRequestHandler:
    | ((req: IncomingMessage, res: ServerResponse) => void | Promise<void>)
    | undefined;

  protected readonly server: HttpServer | HttpsServer;
  protected readonly wsServer: WebSocketServer;
  protected readonly connections = new Set<TransportConnection>();
  private readonly pendingHandshakes = new Set<PendingInboundHandshake>();
  protected readonly connectionListeners = new Set<(connection: TransportConnection) => void>();
  protected readonly errorListeners = new Set<(error: KotoError) => void>();

  protected _port: number | null = null;
  protected _closed = false;

  constructor(config: WebSocketServerBaseConfig) {
    this.adapterId = config.adapterId;
    this.label = config.label;
    this.host = config.host;
    this.portOption = config.port;
    this.pathMatcher = config.pathMatcher;
    this.defaultPath = config.defaultPath;
    this.isLocal = config.isLocal;
    this.requireLoopbackRemoteAddress = config.requireLoopbackRemoteAddress;
    this.protocol = config.tls !== undefined ? "wss" : "ws";
    this.auth = config.auth;
    this.originPolicy = config.originPolicy;
    this.securityDecorator = config.securityDecorator;
    this.handshakeConfig = config.handshake;
    this.capabilitiesForRequest = config.capabilitiesForRequest;
    this.defaultRole = config.defaultRole;
    this.maxPayloadBytes = config.maxPayloadBytes;
    this.httpRequestHandler = config.httpRequestHandler;

    this.wsServer = new WebSocketServer({
      noServer: true,
      perMessageDeflate: false,
      maxPayload: this.maxPayloadBytes,
    });

    const requestHandler = (req: IncomingMessage, res: ServerResponse): void => {
      if (this.httpRequestHandler === undefined) {
        res.statusCode = 404;
        res.end();
        return;
      }
      void this.handleHttpRequestInternal(req, res);
    };

    this.server =
      config.tls !== undefined
        ? createHttpsServer(
            {
              cert: config.tls.cert,
              key: config.tls.key,
              ...(config.tls.ca !== undefined ? { ca: config.tls.ca } : {}),
              ...(config.tls.passphrase !== undefined ? { passphrase: config.tls.passphrase } : {}),
            },
            requestHandler,
          )
        : createHttpServer(requestHandler);

    this.server.on("upgrade", (req, socket, head) => {
      this.handleUpgradeInternal(req, socket, head).catch(() => {
        if (!socket.destroyed) {
          rejectHttpUpgrade(socket, 500, "Internal Server Error");
        }
      });
    });
  }

  get port(): number | null {
    return this._port;
  }

  get url(): string | null {
    if (this._port === null) {
      return null;
    }
    return `${this.protocol}://${formatHostForUrl(this.host)}:${this._port}${this.defaultPath}`;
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

  protected listenBase(): Promise<WebSocketServerListenInfo> {
    if (this._closed) {
      return Promise.reject(
        new KotoTransportError(createKotoError("protocol_error", `${this.label} is closed`, false)),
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

    return new Promise<WebSocketServerListenInfo>((resolve, reject) => {
      const onError = (err: Error): void => {
        this.server.off("listening", onListening);
        reject(
          new KotoTransportError(
            createKotoError("internal_error", err.message || `Failed to bind ${this.label}`, false),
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
              createKotoError("internal_error", `${this.label} bound without address`, false),
            ),
          );
          return;
        }
        this._port = addr.port;
        const url = `${this.protocol}://${formatHostForUrl(this.host)}:${addr.port}${this.defaultPath}`;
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

  async close(): Promise<void> {
    if (this._closed) {
      return;
    }
    this._closed = true;

    for (const pending of [...this.pendingHandshakes]) {
      pending.abortController.abort();
      try {
        void pending.channel.close({ code: 1001, reason: "server_shutdown" });
      } catch {
        // ignore
      }
      if (pending.channel !== pending.rawChannel && pending.rawChannel.state === "open") {
        pending.rawChannel.close({ code: 1001, reason: "server_shutdown" });
      }
    }
    this.pendingHandshakes.clear();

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

  protected async handleHttpRequestInternal(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const sendJsonError = (
      status: number,
      code: "unauthorized" | "forbidden" | "internal_error" | "not_found",
      message: string,
      extraHeaders?: Record<string, string>,
    ): void => {
      if (res.writableEnded) {
        return;
      }
      if (!res.headersSent) {
        res.writeHead(status, {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "no-store",
          ...(extraHeaders ?? {}),
        });
      }
      res.end(
        JSON.stringify({
          error: createKotoError(code, message, false),
        }),
      );
    };

    try {
      if (this._closed) {
        sendJsonError(503, "internal_error", "Service Unavailable");
        return;
      }

      if (this.requireLoopbackRemoteAddress) {
        const remoteAddress = req.socket.remoteAddress;
        if (!isLoopbackAddress(remoteAddress)) {
          sendJsonError(403, "forbidden", "Loopback remote address required");
          return;
        }
      }

      if (this.originPolicy !== undefined) {
        const rawOrigin = req.headers.origin;
        const originHeader = Array.isArray(rawOrigin) ? rawOrigin[0] : rawOrigin;
        if (!validateOrigin(originHeader, this.originPolicy)) {
          sendJsonError(403, "forbidden", "Origin not allowed");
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
          sendJsonError(401, "unauthorized", "Unauthorized", { "WWW-Authenticate": "Bearer" });
          return;
        }
      }

      if (this.httpRequestHandler === undefined) {
        sendJsonError(404, "not_found", "Not Found");
        return;
      }

      await this.httpRequestHandler(req, res);
    } catch (err) {
      sendJsonError(
        500,
        "internal_error",
        err instanceof Error ? err.message : "Internal Server Error",
      );
    }
  }

  protected async handleUpgradeInternal(
    req: IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ): Promise<void> {
    try {
      if (this._closed) {
        rejectHttpUpgrade(socket, 503, "Service Unavailable");
        return;
      }

      let requestUrl: URL;
      try {
        requestUrl = new URL(req.url ?? "/", "http://koto.local");
      } catch {
        rejectHttpUpgrade(socket, 400, "Bad Request");
        return;
      }

      if (!this.pathMatcher(requestUrl.pathname)) {
        rejectHttpUpgrade(socket, 404, "Not Found");
        return;
      }

      if (this.requireLoopbackRemoteAddress) {
        const remoteAddress = req.socket.remoteAddress;
        if (!isLoopbackAddress(remoteAddress)) {
          rejectHttpUpgrade(socket, 403, "Forbidden");
          return;
        }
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

      if (socket.destroyed) {
        return;
      }
      if (this._closed) {
        rejectHttpUpgrade(socket, 503, "Service Unavailable");
        return;
      }

      this.wsServer.handleUpgrade(req, socket, head, (ws) => {
        void this.acceptWebSocket(ws, req);
      });
    } catch {
      if (!socket.destroyed) {
        rejectHttpUpgrade(socket, 500, "Internal Server Error");
      }
    }
  }

  private async acceptWebSocket(ws: WebSocket, req: IncomingMessage): Promise<void> {
    if (this._closed) {
      safeTerminateWebSocket(ws);
      return;
    }

    const rawChannel = new WebSocketFrameChannel(ws, {
      maxTextFrameBytes: this.maxPayloadBytes,
      maxBinaryFrameBytes: this.maxPayloadBytes,
    });
    const abortController = new AbortController();
    const pending: PendingInboundHandshake = {
      rawChannel,
      channel: rawChannel,
      abortController,
    };
    this.pendingHandshakes.add(pending);

    const role = this.handshakeConfig === false ? this.defaultRole : this.handshakeConfig.role;
    const remoteAddress = req.socket.remoteAddress;
    let decoratedChannel: FrameChannel | null = null;

    try {
      decoratedChannel = await this.securityDecorator.wrap(rawChannel, {
        adapter: this.adapterId,
        direction: "inbound",
        role,
        isLocal: this.isLocal,
        ...(remoteAddress !== undefined ? { remoteAddress } : {}),
        signal: abortController.signal,
      });
      pending.channel = decoratedChannel;

      if (this._closed) {
        await closeChannelSafely(decoratedChannel, rawChannel, {
          code: 1001,
          reason: "server_shutdown",
        });
        return;
      }

      let handshake: HandshakeResult | undefined;
      if (this.handshakeConfig !== false) {
        const signal =
          this.handshakeConfig.signal !== undefined
            ? AbortSignal.any([this.handshakeConfig.signal, abortController.signal])
            : abortController.signal;
        handshake = await performServerHandshake(decoratedChannel, {
          ...this.handshakeConfig,
          ...(this.capabilitiesForRequest
            ? { capabilities: this.capabilitiesForRequest(req) }
            : {}),
          signal,
        });
      }

      if (this._closed) {
        await closeChannelSafely(decoratedChannel, rawChannel, {
          code: 1001,
          reason: "server_shutdown",
        });
        return;
      }

      this.pendingHandshakes.delete(pending);

      const connection = createTransportConnection({
        adapterId: this.adapterId,
        isLocal: this.isLocal,
        channel: decoratedChannel,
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
            err instanceof Error ? err.message : `Inbound ${this.label} connection failed`,
            false,
          );
      const closeOptions: FrameChannelCloseOptions = this._closed
        ? { code: 1001, reason: "server_shutdown" }
        : { code: 4002, reason: kotoError.code, error: kotoError };
      await closeChannelSafely(decoratedChannel, rawChannel, closeOptions);
      if (!this._closed) {
        for (const listener of [...this.errorListeners]) {
          listener(kotoError);
        }
      }
    } finally {
      this.pendingHandshakes.delete(pending);
    }
  }
}
