import { randomUUID } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { BearerAuthPolicy, OriginPolicy } from "./auth.ts";
import type { ServerHandshakeOptions } from "./handshake.ts";
import { passthroughSecurityDecorator, type TransportSecurityDecorator } from "./security.ts";
import { MAX_TEXT_FRAME_BYTES } from "./stream-mux.ts";
import { WebSocketServerBase, type WebSocketServerBaseTlsOptions } from "./ws-server-base.ts";

export const DEFAULT_WSS_PATH = "/ws" as const;

export type WssPathMatcher = string | readonly string[] | ((pathname: string) => boolean);

export type WssServerTlsOptions = WebSocketServerBaseTlsOptions;

export interface WssServerAdapterOptions {
  readonly host?: string;
  readonly port?: number;
  readonly path?: WssPathMatcher;
  readonly tls?: WssServerTlsOptions;
  readonly auth?: BearerAuthPolicy;
  readonly originPolicy?: OriginPolicy;
  readonly securityDecorator?: TransportSecurityDecorator;
  readonly handshake?: ServerHandshakeOptions;
  readonly capabilitiesForRequest?: (request: IncomingMessage) => readonly string[];
  readonly maxPayloadBytes?: number;
}

export interface WssServerListenResult {
  readonly host: string;
  readonly port: number;
  readonly protocol: "ws" | "wss";
  readonly url: string;
}

function createPathMatcher(matcher: WssPathMatcher): (pathname: string) => boolean {
  if (typeof matcher === "string") {
    return (pathname) => pathname === matcher;
  }
  if (typeof matcher === "function") {
    return matcher;
  }
  return (pathname) => matcher.includes(pathname);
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

export class WssServerAdapter extends WebSocketServerBase {
  constructor(options?: WssServerAdapterOptions) {
    const pathMatcherOption = options?.path ?? DEFAULT_WSS_PATH;
    super({
      adapterId: "wss-outbound",
      label: "WssServerAdapter",
      host: options?.host ?? "127.0.0.1",
      port: options?.port ?? 0,
      pathMatcher: createPathMatcher(pathMatcherOption),
      defaultPath: defaultPathForUrl(pathMatcherOption),
      // Per ADR-0009, koto-hub binds 127.0.0.1 behind a reverse proxy (Caddy/Nginx),
      // so proxied internet connections arrive over loopback. Only LocalLoopbackServer
      // represents a local loopback transport (`isLocal: true`).
      isLocal: false,
      requireLoopbackRemoteAddress: false,
      ...(options?.tls !== undefined ? { tls: options.tls } : {}),
      ...(options?.auth !== undefined ? { auth: options.auth } : {}),
      ...(options?.originPolicy !== undefined ? { originPolicy: options.originPolicy } : {}),
      securityDecorator: options?.securityDecorator ?? passthroughSecurityDecorator,
      ...(options?.capabilitiesForRequest
        ? { capabilitiesForRequest: options.capabilitiesForRequest }
        : {}),
      handshake: options?.handshake ?? {
        role: "hub",
        epochId: randomUUID(),
        allowedPeerRoles: ["machine", "client"],
        capabilities: [],
      },
      defaultRole: "hub",
      maxPayloadBytes: options?.maxPayloadBytes ?? MAX_TEXT_FRAME_BYTES,
    });
  }

  listen(): Promise<WssServerListenResult> {
    return this.listenBase();
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    return this.handleUpgradeInternal(req, socket, head);
  }
}
