import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import {
  assertLoopbackUrl,
  type BearerAuthPolicy,
  isStrictIpv4LoopbackHost,
  type OriginPolicy,
} from "./auth.ts";
import { createTransportConnection, type TransportConnection } from "./connection.ts";
import { createKotoError, KotoTransportError } from "./errors.ts";
import type { FrameChannel } from "./frame-channel.ts";
import {
  type ClientHandshakeOptions,
  type HandshakeResult,
  performClientHandshake,
  type ServerHandshakeOptions,
} from "./handshake.ts";
import { passthroughSecurityDecorator, type TransportSecurityDecorator } from "./security.ts";
import { MAX_TEXT_FRAME_BYTES } from "./stream-mux.ts";
import { openWebSocketClient } from "./ws-dial.ts";
import { WebSocketFrameChannel } from "./ws-frame-channel.ts";
import { WebSocketServerBase } from "./ws-server-base.ts";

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
  readonly httpRequestHandler?: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>;
}

export interface LocalLoopbackListenResult {
  readonly host: typeof LOOPBACK_HOST;
  readonly port: number;
  readonly url: string;
}

export class LocalLoopbackServer extends WebSocketServerBase {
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

    const path = options.path ?? DEFAULT_LOOPBACK_PATH;
    super({
      adapterId: "local-loopback",
      label: "LocalLoopbackServer",
      host: LOOPBACK_HOST,
      port: options.port ?? 0,
      pathMatcher: (pathname) => pathname === path,
      defaultPath: path,
      isLocal: true,
      requireLoopbackRemoteAddress: true,
      auth: options.auth,
      originPolicy: options.originPolicy ?? {
        allowedOrigins: [],
        allowMissingOrigin: true,
      },
      securityDecorator: options.securityDecorator ?? passthroughSecurityDecorator,
      handshake:
        options.handshake === false
          ? false
          : (options.handshake ?? {
              role: "machine",
              epochId: randomUUID(),
              allowedPeerRoles: ["client"],
              capabilities: [],
            }),
      defaultRole: "machine",
      maxPayloadBytes: options.maxPayloadBytes ?? MAX_TEXT_FRAME_BYTES,
      ...(options.httpRequestHandler !== undefined
        ? { httpRequestHandler: options.httpRequestHandler }
        : {}),
    });
  }

  async listen(): Promise<LocalLoopbackListenResult> {
    const info = await this.listenBase();
    return {
      host: LOOPBACK_HOST,
      port: info.port,
      url: info.url,
    };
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
    let decoratedChannel: FrameChannel | null = null;

    try {
      decoratedChannel = await this.securityDecorator.wrap(rawChannel, {
        adapter: "local-loopback",
        direction: "outbound",
        role,
        isLocal: true,
        endpoint: this.url,
        ...(signal !== undefined ? { signal } : {}),
      });

      let handshake: HandshakeResult | undefined;
      if (this.handshakeConfig !== false) {
        handshake = await performClientHandshake(decoratedChannel, {
          ...this.handshakeConfig,
          ...(signal !== undefined ? { signal } : {}),
        });
      }

      return createTransportConnection({
        adapterId: "local-loopback",
        isLocal: true,
        channel: decoratedChannel,
        ...(handshake !== undefined ? { handshake } : {}),
        endpoint: this.url,
      });
    } catch (err) {
      if (decoratedChannel !== null) {
        try {
          await decoratedChannel.close({ code: 4002, reason: "handshake_failed" });
        } catch {
          // ignore decorator teardown error so underlying socket still closes
        }
      }
      if (rawChannel.state === "open") {
        rawChannel.close({ code: 4002, reason: "handshake_failed" });
      }
      throw err;
    }
  }
}
