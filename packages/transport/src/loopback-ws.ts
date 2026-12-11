import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import WebSocket, { type RawData, WebSocketServer } from "ws";
import { assertLoopbackUrl } from "./auth.ts";
import { createKotoError, KotoTransportError } from "./errors.ts";
import { unrefTimer } from "./timers.ts";

export const DEFAULT_LOOPBACK_RAW_WS_TIMEOUT_MS = 10_000;

export interface DialLoopbackRawWebSocketOptions {
  readonly url: string;
  readonly protocols?: readonly string[];
  readonly headers?: Readonly<Record<string, string>>;
  readonly connectTimeoutMs?: number;
}

export interface RawWebSocketCloseEvent {
  readonly code: number;
  readonly reason: string;
}

export interface RawWebSocketClient {
  readonly url: string;
  readonly protocol: string;
  readonly readyState: "open" | "closing" | "closed";
  sendText(data: string): void;
  onMessage(listener: (text: string) => void): () => void;
  onClose(listener: (event: RawWebSocketCloseEvent) => void): () => void;
  onError(listener: (error: Error) => void): () => void;
  close(code?: number, reason?: string): void;
}

function rawDataToUtf8(data: RawData): string {
  if (typeof data === "string") {
    return data;
  }
  if (Array.isArray(data)) {
    return Buffer.concat(data).toString("utf8");
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data).toString("utf8");
  }
  return data.toString("utf8");
}

function wrapWebSocket(ws: WebSocket, url: string): RawWebSocketClient {
  const messageListeners = new Set<(text: string) => void>();
  const closeListeners = new Set<(event: RawWebSocketCloseEvent) => void>();
  const errorListeners = new Set<(error: Error) => void>();
  const bufferedMessages: string[] = [];

  ws.on("message", (data, isBinary) => {
    if (isBinary) {
      return;
    }
    const text = rawDataToUtf8(data);
    if (messageListeners.size === 0) {
      bufferedMessages.push(text);
      return;
    }
    for (const listener of [...messageListeners]) {
      listener(text);
    }
  });

  ws.on("close", (code, reasonBuf) => {
    const event: RawWebSocketCloseEvent = {
      code,
      reason: reasonBuf.toString("utf8"),
    };
    for (const listener of [...closeListeners]) {
      listener(event);
    }
  });

  ws.on("error", (err) => {
    const error = err instanceof Error ? err : new Error(String(err));
    for (const listener of [...errorListeners]) {
      listener(error);
    }
  });

  return {
    url,
    get protocol() {
      return ws.protocol;
    },
    get readyState() {
      if (ws.readyState === WebSocket.OPEN) {
        return "open";
      }
      if (ws.readyState === WebSocket.CLOSING) {
        return "closing";
      }
      return "closed";
    },
    sendText(data: string): void {
      if (ws.readyState !== WebSocket.OPEN) {
        throw new KotoTransportError(
          createKotoError("machine_disconnected", "Loopback WebSocket is not open", true),
        );
      }
      ws.send(data);
    },
    onMessage(listener: (text: string) => void): () => void {
      messageListeners.add(listener);
      if (bufferedMessages.length > 0) {
        const queued = bufferedMessages.splice(0, bufferedMessages.length);
        for (const msg of queued) {
          for (const current of [...messageListeners]) {
            current(msg);
          }
        }
      }
      return () => {
        messageListeners.delete(listener);
      };
    },
    onClose(listener: (event: RawWebSocketCloseEvent) => void): () => void {
      closeListeners.add(listener);
      return () => {
        closeListeners.delete(listener);
      };
    },
    onError(listener: (error: Error) => void): () => void {
      errorListeners.add(listener);
      return () => {
        errorListeners.delete(listener);
      };
    },
    close(code?: number, reason?: string): void {
      if (ws.readyState === WebSocket.CLOSED || ws.readyState === WebSocket.CLOSING) {
        return;
      }
      try {
        if (code !== undefined) {
          ws.close(code, reason);
        } else {
          ws.close();
        }
      } catch {
        ws.terminate();
      }
    },
  };
}

export async function dialLoopbackRawWebSocket(
  options: DialLoopbackRawWebSocketOptions,
): Promise<RawWebSocketClient> {
  assertLoopbackUrl(options.url);

  const timeoutMs = options.connectTimeoutMs ?? DEFAULT_LOOPBACK_RAW_WS_TIMEOUT_MS;
  const protocols =
    options.protocols !== undefined && options.protocols.length > 0
      ? [...options.protocols]
      : undefined;

  // Never send an implicit Origin header on loopback Hermes connections.
  const headers: Record<string, string> = {};
  if (options.headers !== undefined) {
    for (const [key, value] of Object.entries(options.headers)) {
      headers[key] = value;
    }
  }

  return new Promise<RawWebSocketClient>((resolve, reject) => {
    const ws =
      protocols !== undefined
        ? new WebSocket(options.url, protocols, {
            headers,
            perMessageDeflate: false,
            handshakeTimeout: timeoutMs,
          })
        : new WebSocket(options.url, {
            headers,
            perMessageDeflate: false,
            handshakeTimeout: timeoutMs,
          });

    const safeTerminate = (): void => {
      // Absorb the synchronous/async "WebSocket was closed before the connection was established" error event.
      ws.on("error", () => {});
      try {
        ws.terminate();
      } catch {
        // ignore
      }
    };

    let settled = false;
    let unexpectedStatus: number | undefined;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      safeTerminate();
      reject(
        new KotoTransportError(
          createKotoError(
            "timeout",
            `Timed out connecting to loopback WebSocket ${options.url} after ${timeoutMs}ms`,
            true,
            { url: options.url, timeoutMs },
          ),
        ),
      );
    }, timeoutMs);
    unrefTimer(timer);

    const cleanup = (): void => {
      clearTimeout(timer);
      ws.off("open", onOpen);
      ws.off("error", onError);
      ws.off("unexpected-response", onUnexpectedResponse);
    };

    const onOpen = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(wrapWebSocket(ws, options.url));
    };

    const onUnexpectedResponse = (
      _req: unknown,
      res: { readonly statusCode?: number; readonly statusMessage?: string; resume?: () => void },
    ): void => {
      unexpectedStatus = res.statusCode;
      res.resume?.();
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      safeTerminate();
      const status = res.statusCode ?? 0;
      const code =
        status === 401 ? "unauthorized" : status === 403 ? "forbidden" : "protocol_error";
      reject(
        new KotoTransportError(
          createKotoError(
            code,
            `Loopback WebSocket upgrade rejected with HTTP ${status} ${res.statusMessage ?? ""}`.trim(),
            status >= 500,
            { url: options.url, httpStatus: status },
          ),
        ),
      );
    };

    const onError = (err: Error): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(
        new KotoTransportError(
          createKotoError(
            unexpectedStatus === 403 ? "forbidden" : "machine_disconnected",
            `Loopback WebSocket connection failed: ${err.message}`,
            true,
            {
              url: options.url,
              ...(unexpectedStatus !== undefined ? { httpStatus: unexpectedStatus } : {}),
            },
          ),
          { cause: err },
        ),
      );
    };

    ws.once("open", onOpen);
    ws.once("unexpected-response", onUnexpectedResponse);
    ws.once("error", onError);
  });
}

export interface RawWebSocketServerOptions {
  readonly selectProtocol?: (
    protocols: ReadonlySet<string>,
    request: IncomingMessage,
  ) => string | false;
}

export interface RawWebSocketServerHandle {
  handleUpgrade(
    request: IncomingMessage,
    socket: Duplex,
    head: Buffer,
    onConnected: (client: RawWebSocketClient, request: IncomingMessage) => void,
  ): void;
  close(): Promise<void>;
}

export function createRawWebSocketServer(
  options?: RawWebSocketServerOptions,
): RawWebSocketServerHandle {
  const wss = new WebSocketServer({
    noServer: true,
    perMessageDeflate: false,
    ...(options?.selectProtocol !== undefined
      ? {
          handleProtocols: (protocols: Set<string>, request: IncomingMessage) =>
            options.selectProtocol?.(protocols, request) ?? false,
        }
      : {}),
  });

  return {
    handleUpgrade(request, socket, head, onConnected) {
      wss.handleUpgrade(request, socket, head, (ws) => {
        onConnected(wrapWebSocket(ws, request.url ?? "/"), request);
      });
    },
    close(): Promise<void> {
      for (const client of wss.clients) {
        try {
          client.terminate();
        } catch {
          // ignore
        }
      }
      return new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    },
  };
}
