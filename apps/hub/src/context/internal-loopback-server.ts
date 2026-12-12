import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  createServer as createHttpServer,
  type Server as HttpServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo } from "node:net";
import { isLoopbackHostname } from "@koto/transport";
import type { HubAppendOnlyAuditLogger } from "../audit-logger.ts";
import type { DispatchEngine } from "../dispatch/dispatch-engine.ts";
import type { MachineProxyRouter } from "../machine-proxy.ts";
import type { HubStore } from "../store.ts";
import { HubReadOnlyMcpServer } from "./mcp-server.ts";
import { buildHubSituationSnapshot, type SituationTaskSummary } from "./situation.ts";

export const INTERNAL_CONTEXT_SITUATION_PATH = "/internal/v1/context/situation";
export const INTERNAL_MCP_PATH = "/mcp";
const MAX_INTERNAL_MCP_BODY_BYTES = 256 * 1024; // 256 KiB cap

export interface HubInternalLoopbackInfo {
  readonly host: "127.0.0.1";
  readonly port: number;
  readonly contextUrl: string;
  readonly mcpUrl: string;
  readonly authToken: string;
}

export interface HubInternalLoopbackServerOptions {
  readonly store: HubStore;
  readonly proxyRouter: MachineProxyRouter;
  readonly dispatchEngine?: DispatchEngine;
  readonly audit?: HubAppendOnlyAuditLogger;
  readonly version: string;
  readonly port?: number;
  readonly authToken?: string;
  readonly now?: () => number;
  readonly getTaskSummary?: () => Promise<SituationTaskSummary> | SituationTaskSummary;
}

function constantTimeTokenMatch(provided: string, expected: string): boolean {
  const providedBuf = Buffer.from(provided, "utf8");
  const expectedBuf = Buffer.from(expected, "utf8");
  if (providedBuf.length !== expectedBuf.length) {
    return false;
  }
  return timingSafeEqual(providedBuf, expectedBuf);
}

function isLoopbackRemoteAddress(remoteAddress: string | undefined): boolean {
  if (remoteAddress === undefined || remoteAddress.length === 0) {
    return false;
  }
  const normalized = remoteAddress.startsWith("::ffff:")
    ? remoteAddress.slice("::ffff:".length)
    : remoteAddress;
  return isLoopbackHostname(normalized);
}

async function readBoundedJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk, "utf8") : (chunk as Buffer);
    total += buf.byteLength;
    if (total > maxBytes) {
      throw new Error(`Request body exceeds ${maxBytes} bytes`);
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (raw.length === 0) {
    throw new SyntaxError("Empty JSON body");
  }
  return JSON.parse(raw) as unknown;
}

/**
 * Dedicated `127.0.0.1`-only internal HTTP server for Koto Hub <-> Hermes Sidecar
 * communication (ADR-0002, ADR-0003).
 *
 * Hosts:
 * - `GET /internal/v1/context/situation` (consumed by `koto-context` `pre_llm_call` hook)
 * - `POST|DELETE /mcp` (consumed by Hermes MCP client via `HERMES_MANAGED_DIR/config.yaml`)
 *
 * Security boundary:
 * - Always bound strictly to `127.0.0.1` (never `0.0.0.0`, never exposed behind public proxy).
 * - Defense-in-depth remoteAddress loopback check.
 * - Rejects any request carrying a browser `Origin` header (`403`).
 * - Requires per-process random 256-bit Bearer token verified via `timingSafeEqual` (`401`).
 */
export class HubInternalLoopbackServer {
  readonly mcpServer: HubReadOnlyMcpServer;

  private readonly store: HubStore;
  private readonly dispatchEngine?: DispatchEngine;
  private readonly port: number;
  private readonly authToken: string;
  private readonly now: () => number;
  private readonly getTaskSummary?: () => Promise<SituationTaskSummary> | SituationTaskSummary;

  private server: HttpServer | null = null;
  private info: HubInternalLoopbackInfo | null = null;

  constructor(options: HubInternalLoopbackServerOptions) {
    this.store = options.store;
    if (options.dispatchEngine !== undefined) {
      this.dispatchEngine = options.dispatchEngine;
    }
    this.port = options.port ?? 0;
    this.authToken = options.authToken ?? randomBytes(32).toString("hex");
    this.now = options.now ?? (() => Date.now());
    if (options.getTaskSummary !== undefined) {
      this.getTaskSummary = options.getTaskSummary;
    }
    this.mcpServer = new HubReadOnlyMcpServer({
      store: options.store,
      proxyRouter: options.proxyRouter,
      ...(options.dispatchEngine !== undefined ? { dispatchEngine: options.dispatchEngine } : {}),
      ...(options.audit !== undefined ? { audit: options.audit } : {}),
      version: options.version,
      now: this.now,
    });
  }

  getInfo(): HubInternalLoopbackInfo | null {
    return this.info;
  }

  async start(): Promise<HubInternalLoopbackInfo> {
    if (this.info !== null) {
      return this.info;
    }

    this.server = createHttpServer((req, res) => {
      void this.handleRequest(req, res).catch(() => {
        try {
          if (!res.headersSent && !res.writableEnded && !res.destroyed) {
            this.sendJson(res, 500, { error: "internal_error" });
          } else if (!res.writableEnded && !res.destroyed) {
            res.end();
          }
        } catch {
          // ignore
        }
      });
    });

    const address = await new Promise<AddressInfo>((resolve, reject) => {
      const srv = this.server;
      if (srv === null) {
        reject(new Error("Internal loopback HTTP server not initialized"));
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
          reject(new Error("Internal loopback server bound without TCP address"));
          return;
        }
        resolve(addr);
      };
      srv.once("error", onError);
      srv.once("listening", onListening);
      srv.listen(this.port, "127.0.0.1");
    });

    const baseUrl = `http://127.0.0.1:${address.port}`;
    this.info = {
      host: "127.0.0.1",
      port: address.port,
      contextUrl: `${baseUrl}${INTERNAL_CONTEXT_SITUATION_PATH}`,
      mcpUrl: `${baseUrl}${INTERNAL_MCP_PATH}`,
      authToken: this.authToken,
    };
    return this.info;
  }

  async stop(): Promise<void> {
    const srv = this.server;
    this.server = null;
    this.info = null;
    if (srv === null) {
      return;
    }
    await new Promise<void>((resolve) => {
      if (!srv.listening) {
        resolve();
        return;
      }
      srv.close(() => resolve());
      srv.closeAllConnections?.();
    });
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    // 1. Defense-in-depth loopback peer check
    if (!isLoopbackRemoteAddress(req.socket.remoteAddress)) {
      this.sendJson(res, 403, { error: "forbidden", message: "Loopback access only" });
      return;
    }

    // 2. Reject browser Origin header (CSRF / DNS rebinding defense)
    if (req.headers.origin !== undefined) {
      this.sendJson(res, 403, { error: "forbidden", message: "Origin header is not allowed" });
      return;
    }

    // 3. Per-process internal bearer token check
    const rawAuthHeader = req.headers.authorization;
    const authHeader = Array.isArray(rawAuthHeader) ? rawAuthHeader[0] : rawAuthHeader;
    const match =
      typeof authHeader === "string" ? /^Bearer\s+(.+)$/i.exec(authHeader.trim()) : null;
    const providedToken = match?.[1]?.trim() ?? "";
    if (providedToken.length === 0 || !constantTimeTokenMatch(providedToken, this.authToken)) {
      this.sendJson(res, 401, {
        error: "unauthorized",
        message: "Invalid internal loopback token",
      });
      return;
    }

    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
    } catch {
      this.sendJson(res, 400, { error: "invalid_request" });
      return;
    }

    const method = (req.method ?? "GET").toUpperCase();

    if (pathname === INTERNAL_CONTEXT_SITUATION_PATH) {
      if (method !== "GET") {
        this.sendJson(res, 405, { error: "method_not_allowed" });
        return;
      }
      const snapshot = await buildHubSituationSnapshot({
        store: this.store,
        ...(this.dispatchEngine !== undefined ? { dispatchEngine: this.dispatchEngine } : {}),
        ...(this.getTaskSummary !== undefined ? { getTaskSummary: this.getTaskSummary } : {}),
        nowMs: this.now(),
      });
      this.sendJson(res, 200, snapshot);
      return;
    }

    if (pathname === INTERNAL_MCP_PATH) {
      const rawSessionId = req.headers["mcp-session-id"];
      const sessionId = Array.isArray(rawSessionId) ? rawSessionId[0] : rawSessionId;

      if (method === "DELETE") {
        if (typeof sessionId === "string" && sessionId.length > 0) {
          this.mcpServer.deleteSession(sessionId);
        }
        res.writeHead(204, { "Cache-Control": "no-store" });
        res.end();
        return;
      }

      if (method !== "POST") {
        res.writeHead(405, {
          Allow: "POST, DELETE",
          "Cache-Control": "no-store",
        });
        res.end();
        return;
      }

      let parsedBody: unknown;
      try {
        parsedBody = await readBoundedJsonBody(req, MAX_INTERNAL_MCP_BODY_BYTES);
      } catch (err) {
        const isParseErr = err instanceof SyntaxError;
        this.sendJson(res, 400, {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: isParseErr ? -32700 : -32600,
            message: err instanceof Error ? err.message : "Invalid JSON body",
          },
        });
        return;
      }

      const rpcRes = await this.mcpServer.handleJsonRpc(parsedBody, sessionId);
      const extraHeaders: Record<string, string> = {};
      if (rpcRes.sessionId !== undefined) {
        extraHeaders["Mcp-Session-Id"] = rpcRes.sessionId;
      }
      if (rpcRes.body === undefined) {
        res.writeHead(rpcRes.statusCode, {
          "Cache-Control": "no-store",
          ...extraHeaders,
        });
        res.end();
        return;
      }
      this.sendJson(res, rpcRes.statusCode, rpcRes.body, extraHeaders);
      return;
    }

    this.sendJson(res, 404, { error: "not_found" });
  }

  private sendJson(
    res: ServerResponse,
    statusCode: number,
    payload: unknown,
    extraHeaders?: Record<string, string>,
  ): void {
    const body = JSON.stringify(payload);
    res.writeHead(statusCode, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Length": Buffer.byteLength(body, "utf8"),
      "Cache-Control": "no-store",
      ...extraHeaders,
    });
    res.end(body);
  }
}
