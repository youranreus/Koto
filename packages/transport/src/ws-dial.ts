import type { Agent, ClientRequestArgs, IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import type { SecureContextOptions } from "node:tls";
import WebSocket from "ws";
import { createKotoError, KotoTransportError } from "./errors.ts";
import { MAX_TEXT_FRAME_BYTES } from "./stream-mux.ts";

export const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
/**
 * Node.js 26 Happy Eyeballs minimum attempt timeout (>= 1000ms per ADR-0009)
 * to avoid premature IPv6/IPv4 fallback races on macOS/corporate networks.
 */
export const DEFAULT_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS = 1_500;

export interface WebSocketTlsOptions {
  readonly ca?: SecureContextOptions["ca"];
  readonly cert?: SecureContextOptions["cert"];
  readonly key?: SecureContextOptions["key"];
  readonly passphrase?: string;
  readonly rejectUnauthorized?: boolean;
  readonly servername?: string;
}

export interface OpenWebSocketClientOptions {
  readonly url: string;
  readonly headers?: Record<string, string>;
  readonly origin?: string;
  readonly connectTimeoutMs?: number;
  readonly maxPayloadBytes?: number;
  readonly agent?: Agent;
  readonly tls?: WebSocketTlsOptions;
  readonly signal?: AbortSignal;
}

export function noopErrorHandler(): void {
  // Intentionally empty: absorbs late async socket errors after close/terminate.
}

export function safeTerminateWebSocket(socket: WebSocket): void {
  if (socket.listenerCount("error") === 0) {
    socket.on("error", noopErrorHandler);
  }
  try {
    socket.terminate();
  } catch {
    // ignore
  }
}

export function rejectHttpUpgrade(
  socket: Duplex,
  statusCode: number,
  statusText: string,
  extraHeaders?: Record<string, string>,
): void {
  if (socket.destroyed) {
    return;
  }
  if (socket.listenerCount("error") === 0) {
    socket.on("error", noopErrorHandler);
  }
  if (!socket.writable) {
    socket.destroy();
    return;
  }
  const headerLines = [
    `HTTP/1.1 ${statusCode} ${statusText}`,
    "Connection: close",
    "Content-Length: 0",
  ];
  if (extraHeaders !== undefined) {
    for (const [key, value] of Object.entries(extraHeaders)) {
      headerLines.push(`${key}: ${value}`);
    }
  }
  const response = `${headerLines.join("\r\n")}\r\n\r\n`;
  socket.write(response, () => {
    socket.destroy();
  });
}

function mapUnexpectedResponseError(res: IncomingMessage): KotoTransportError {
  const statusCode = res.statusCode ?? 0;
  const statusMessage = res.statusMessage ?? "Unexpected HTTP response";

  if (statusCode === 401) {
    return new KotoTransportError(
      createKotoError(
        "unauthorized",
        `WebSocket upgrade rejected (HTTP 401: ${statusMessage})`,
        false,
        {
          statusCode,
        },
      ),
    );
  }
  if (statusCode === 403) {
    return new KotoTransportError(
      createKotoError(
        "forbidden",
        `WebSocket upgrade rejected (HTTP 403: ${statusMessage})`,
        false,
        {
          statusCode,
        },
      ),
    );
  }
  if (statusCode === 404) {
    return new KotoTransportError(
      createKotoError(
        "not_found",
        `WebSocket endpoint not found (HTTP 404: ${statusMessage})`,
        false,
        {
          statusCode,
        },
      ),
    );
  }
  if (statusCode === 429 || statusCode === 503) {
    return new KotoTransportError(
      createKotoError(
        "rate_limited",
        `WebSocket endpoint temporarily unavailable (HTTP ${statusCode}: ${statusMessage})`,
        true,
        { statusCode },
      ),
    );
  }
  if (statusCode >= 400 && statusCode < 500) {
    return new KotoTransportError(
      createKotoError(
        "protocol_error",
        `WebSocket upgrade rejected (HTTP ${statusCode}: ${statusMessage})`,
        false,
        { statusCode },
      ),
    );
  }
  return new KotoTransportError(
    createKotoError(
      "internal_error",
      `WebSocket upgrade failed (HTTP ${statusCode}: ${statusMessage})`,
      true,
      { statusCode },
    ),
  );
}

export function openWebSocketClient(options: OpenWebSocketClientOptions): Promise<WebSocket> {
  return new Promise<WebSocket>((resolve, reject) => {
    if (options.signal?.aborted) {
      reject(
        new KotoTransportError(
          createKotoError("machine_disconnected", "WebSocket connection aborted", false),
        ),
      );
      return;
    }

    const wsOptions: WebSocket.ClientOptions &
      ClientRequestArgs & {
        autoSelectFamilyAttemptTimeout?: number;
      } = {
      perMessageDeflate: false,
      maxPayload: options.maxPayloadBytes ?? MAX_TEXT_FRAME_BYTES,
      handshakeTimeout: options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS,
      autoSelectFamilyAttemptTimeout: DEFAULT_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS,
      ...(options.headers !== undefined ? { headers: options.headers } : {}),
      ...(options.origin !== undefined ? { origin: options.origin } : {}),
      ...(options.agent !== undefined ? { agent: options.agent } : {}),
      ...(options.tls?.ca !== undefined ? { ca: options.tls.ca } : {}),
      ...(options.tls?.cert !== undefined ? { cert: options.tls.cert } : {}),
      ...(options.tls?.key !== undefined ? { key: options.tls.key } : {}),
      ...(options.tls?.passphrase !== undefined ? { passphrase: options.tls.passphrase } : {}),
      ...(options.tls?.rejectUnauthorized !== undefined
        ? { rejectUnauthorized: options.tls.rejectUnauthorized }
        : {}),
      ...(options.tls?.servername !== undefined ? { servername: options.tls.servername } : {}),
    };

    const socket = new WebSocket(options.url, wsOptions);
    let settled = false;

    const cleanup = (): void => {
      socket.off("open", handleOpen);
      socket.off("unexpected-response", handleUnexpectedResponse);
      socket.off("error", handleError);
      socket.off("close", handleClose);
      if (options.signal !== undefined) {
        options.signal.removeEventListener("abort", handleAbort);
      }
    };

    const fail = (err: KotoTransportError): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      // Keep a no-op error handler while terminating so Node never emits unhandled 'error'
      safeTerminateWebSocket(socket);
      reject(err);
    };

    const handleOpen = (): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(socket);
    };

    const handleUnexpectedResponse = (_req: unknown, res: IncomingMessage): void => {
      res.resume();
      fail(mapUnexpectedResponseError(res));
    };

    const handleError = (err: Error): void => {
      const code = (err as NodeJS.ErrnoException).code;
      const isTimeout = err.message.toLowerCase().includes("timed out") || code === "ETIMEDOUT";
      fail(
        new KotoTransportError(
          createKotoError(
            isTimeout ? "timeout" : "machine_disconnected",
            err.message || "WebSocket connection failed",
            true,
            code !== undefined ? { errno: code } : undefined,
          ),
          { cause: err },
        ),
      );
    };

    const handleClose = (code: number, reason: Buffer): void => {
      fail(
        new KotoTransportError(
          createKotoError(
            "machine_disconnected",
            reason.toString("utf8") || `WebSocket closed before open (code ${code})`,
            true,
            { code },
          ),
        ),
      );
    };

    const handleAbort = (): void => {
      fail(
        new KotoTransportError(
          createKotoError("machine_disconnected", "WebSocket connection aborted", false),
        ),
      );
    };

    socket.on("open", handleOpen);
    socket.on("unexpected-response", handleUnexpectedResponse);
    socket.on("error", handleError);
    socket.on("close", handleClose);

    if (options.signal !== undefined) {
      options.signal.addEventListener("abort", handleAbort, { once: true });
    }
  });
}
