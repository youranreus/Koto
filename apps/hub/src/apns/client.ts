import {
  type ClientHttp2Session,
  type ClientSessionOptions,
  connect as http2Connect,
  type OutgoingHttpHeaders,
  type SecureClientSessionOptions,
} from "node:http2";
import type { ApnsEnvironment } from "@koto/protocol";
import { ApnsJwtProvider } from "./jwt.ts";

export const APNS_PRODUCTION_ENDPOINT = "https://api.push.apple.com";
export const APNS_SANDBOX_ENDPOINT = "https://api.sandbox.push.apple.com";
export const DEFAULT_APNS_REQUEST_TIMEOUT_MS = 10_000;

const INVALID_TOKEN_REASONS = new Set<string>([
  "BadDeviceToken",
  "Unregistered",
  "DeviceTokenNotForTopic",
]);

const RETRYABLE_HTTP2_ERROR_CODES = new Set<string>([
  "ERR_HTTP2_INVALID_SESSION",
  "ERR_HTTP2_GOAWAY_SESSION",
  "ERR_HTTP2_SESSION_ERROR",
  "ERR_HTTP2_STREAM_CANCEL",
  "ERR_HTTP2_STREAM_ERROR",
  "ECONNRESET",
  "EPIPE",
]);

interface SendAttemptOutcome {
  readonly result: ApnsSendResult;
  readonly retryableSessionError: boolean;
  readonly endpoint: string;
  readonly session: ClientHttp2Session | null;
}

function isRetryableSessionError(err: unknown, session: ClientHttp2Session | null): boolean {
  if (session !== null && (session.closed || session.destroyed)) {
    return true;
  }
  if (err instanceof Error) {
    const code = (err as NodeJS.ErrnoException).code;
    if (typeof code === "string" && RETRYABLE_HTTP2_ERROR_CODES.has(code)) {
      return true;
    }
    if (
      err.message.includes("GOAWAY") ||
      err.message.includes("ERR_HTTP2_INVALID_SESSION") ||
      err.message.includes("ERR_HTTP2_GOAWAY_SESSION")
    ) {
      return true;
    }
  }
  return false;
}

export interface ApnsHttp2ClientOptions {
  readonly teamId: string;
  readonly keyId: string;
  readonly bundleId: string;
  readonly environment: ApnsEnvironment;
  readonly privateKeyPem: string;
  readonly endpoint?: string;
  readonly ca?: string | Buffer;
  readonly rejectUnauthorized?: boolean;
  readonly jwtRefreshIntervalMs?: number;
  readonly requestTimeoutMs?: number;
  readonly now?: () => number;
}

export interface ApnsSendRequest {
  readonly deviceToken: string;
  readonly environment?: ApnsEnvironment;
  readonly bundleId?: string;
  readonly topic?: string;
  readonly pushType: "alert" | "background" | "liveactivity";
  readonly priority: 5 | 10;
  readonly collapseId?: string;
  readonly expirationEpochSeconds?: number;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface ApnsSendResult {
  readonly ok: boolean;
  readonly status: number;
  readonly apnsId?: string;
  readonly reason?: string;
  readonly isInvalidToken: boolean;
  readonly networkError?: string;
}

export function resolveApnsEndpoint(
  environment: ApnsEnvironment,
  overrideEndpoint?: string,
): string {
  if (overrideEndpoint !== undefined && overrideEndpoint.trim().length > 0) {
    return overrideEndpoint.trim().replace(/\/+$/, "");
  }
  return environment === "sandbox" ? APNS_SANDBOX_ENDPOINT : APNS_PRODUCTION_ENDPOINT;
}

function classifyInvalidToken(status: number, reason?: string): boolean {
  if (status === 410) {
    return true;
  }
  if (status === 400 && reason !== undefined && INVALID_TOKEN_REASONS.has(reason)) {
    return true;
  }
  return false;
}

export class ApnsHttp2Client {
  private readonly jwtProvider: ApnsJwtProvider;
  private readonly defaultBundleId: string;
  private readonly defaultEnvironment: ApnsEnvironment;
  private readonly endpointOverride?: string;
  private readonly ca?: string | Buffer;
  private readonly rejectUnauthorized: boolean;
  private readonly requestTimeoutMs: number;
  private readonly sessions = new Map<string, ClientHttp2Session>();
  private readonly drainingSessions = new Set<ClientHttp2Session>();
  private readonly activeStreamCounts = new WeakMap<ClientHttp2Session, number>();
  private closed = false;

  constructor(options: ApnsHttp2ClientOptions) {
    this.jwtProvider = new ApnsJwtProvider({
      teamId: options.teamId,
      keyId: options.keyId,
      privateKeyPem: options.privateKeyPem,
      ...(options.jwtRefreshIntervalMs !== undefined
        ? { refreshIntervalMs: options.jwtRefreshIntervalMs }
        : {}),
      ...(options.now !== undefined ? { now: options.now } : {}),
    });
    this.defaultBundleId = options.bundleId;
    this.defaultEnvironment = options.environment;
    if (options.endpoint !== undefined) {
      this.endpointOverride = options.endpoint;
    }
    if (options.ca !== undefined) {
      this.ca = options.ca;
    }
    this.rejectUnauthorized = options.rejectUnauthorized ?? true;
    this.requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_APNS_REQUEST_TIMEOUT_MS;
  }

  async send(request: ApnsSendRequest): Promise<ApnsSendResult> {
    if (this.closed) {
      return {
        ok: false,
        status: 0,
        isInvalidToken: false,
        networkError: "apns_client_closed",
      };
    }

    let attempt = await this.sendOnce(request);
    if (attempt.retryableSessionError && !this.closed) {
      this.teardownSession(attempt.endpoint, attempt.session);
      attempt = await this.sendOnce(request);
    }

    if (
      attempt.result.status === 403 &&
      attempt.result.reason === "ExpiredProviderToken" &&
      !this.closed
    ) {
      this.jwtProvider.invalidate();
      let jwtRetry = await this.sendOnce(request);
      if (jwtRetry.retryableSessionError && !this.closed) {
        this.teardownSession(jwtRetry.endpoint, jwtRetry.session);
        jwtRetry = await this.sendOnce(request);
      }
      return jwtRetry.result;
    }

    return attempt.result;
  }

  async close(): Promise<void> {
    this.closed = true;
    const active = [...new Set([...this.sessions.values(), ...this.drainingSessions])];
    this.sessions.clear();
    this.drainingSessions.clear();
    await Promise.all(
      active.map(
        (session) =>
          new Promise<void>((resolve) => {
            if (session.destroyed) {
              resolve();
              return;
            }
            const timer = setTimeout(() => {
              if (!session.destroyed) {
                session.destroy();
              }
              resolve();
            }, 500);
            timer.unref();
            session.close(() => {
              clearTimeout(timer);
              resolve();
            });
          }),
      ),
    );
  }

  private evictSession(endpoint: string, session: ClientHttp2Session): void {
    if (this.sessions.get(endpoint) === session) {
      this.sessions.delete(endpoint);
    }
  }

  private teardownSession(endpoint: string, session: ClientHttp2Session | null): void {
    if (session === null) {
      return;
    }
    this.evictSession(endpoint, session);
    if (session.destroyed) {
      this.drainingSessions.delete(session);
      return;
    }
    if ((this.activeStreamCounts.get(session) ?? 0) === 0) {
      this.drainingSessions.delete(session);
      try {
        session.destroy();
      } catch {
        // ignore
      }
      return;
    }
    this.drainingSessions.add(session);
    session.unref();
    if (!session.closed) {
      try {
        session.close();
      } catch {
        // ignore
      }
    }
  }

  private getOrCreateSession(endpoint: string): ClientHttp2Session {
    const existing = this.sessions.get(endpoint);
    if (existing !== undefined && !existing.closed && !existing.destroyed) {
      return existing;
    }

    const sessionOptions: ClientSessionOptions & SecureClientSessionOptions = {
      rejectUnauthorized: this.rejectUnauthorized,
      ...(this.ca !== undefined ? { ca: this.ca } : {}),
    };

    const session = http2Connect(endpoint, sessionOptions);
    session.setMaxListeners(0);
    this.sessions.set(endpoint, session);

    const removeIfCurrent = (): void => {
      this.evictSession(endpoint, session);
    };
    session.on("close", () => {
      removeIfCurrent();
      this.drainingSessions.delete(session);
    });
    session.on("goaway", () => {
      removeIfCurrent();
      this.drainingSessions.add(session);
    });
    session.on("error", () => {
      removeIfCurrent();
    });

    return session;
  }

  private async sendOnce(request: ApnsSendRequest): Promise<SendAttemptOutcome> {
    const environment = request.environment ?? this.defaultEnvironment;
    const endpoint = resolveApnsEndpoint(environment, this.endpointOverride);
    const topic = request.topic ?? request.bundleId ?? this.defaultBundleId;
    const token = encodeURIComponent(request.deviceToken.trim().toLowerCase());
    const jwt = this.jwtProvider.getToken();
    const bodyBuffer = Buffer.from(JSON.stringify(request.payload), "utf8");

    const headers: OutgoingHttpHeaders = {
      ":method": "POST",
      ":path": `/3/device/${token}`,
      authorization: `bearer ${jwt}`,
      "apns-topic": topic,
      "apns-push-type": request.pushType,
      "apns-priority": String(request.priority),
      ...(request.collapseId !== undefined && request.collapseId.length > 0
        ? { "apns-collapse-id": request.collapseId }
        : {}),
      "content-type": "application/json; charset=utf-8",
      "content-length": bodyBuffer.byteLength,
      ...(request.expirationEpochSeconds !== undefined
        ? { "apns-expiration": String(request.expirationEpochSeconds) }
        : {}),
    };

    let session: ClientHttp2Session | null = null;
    try {
      session = this.getOrCreateSession(endpoint);
      const activeSession = session;
      return await new Promise<SendAttemptOutcome>((resolve) => {
        let settled = false;
        let receivedResponse = false;
        let status = 0;
        let apnsId: string | undefined;
        const chunks: Buffer[] = [];

        this.activeStreamCounts.set(
          activeSession,
          (this.activeStreamCounts.get(activeSession) ?? 0) + 1,
        );

        const stream = activeSession.request(headers);

        const cleanupListeners = (): void => {
          activeSession.off("goaway", onSessionGoaway);
          activeSession.off("close", onSessionClose);
          activeSession.off("error", onSessionError);
        };

        const finish = (result: ApnsSendResult, retryableSessionError: boolean): void => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          cleanupListeners();
          const remaining = Math.max(0, (this.activeStreamCounts.get(activeSession) ?? 1) - 1);
          this.activeStreamCounts.set(activeSession, remaining);
          if (remaining === 0 && this.drainingSessions.has(activeSession)) {
            this.drainingSessions.delete(activeSession);
            if (!activeSession.destroyed) {
              try {
                activeSession.destroy();
              } catch {
                // ignore
              }
            }
          }
          resolve({
            result,
            retryableSessionError,
            endpoint,
            session: activeSession,
          });
        };

        const onSessionGoaway = (errorCode: number, lastStreamID: number): void => {
          this.evictSession(endpoint, activeSession);
          const streamId = stream.id;
          if (!receivedResponse && (streamId === undefined || lastStreamID < streamId)) {
            try {
              stream.close();
            } catch {
              // ignore
            }
            finish(
              {
                ok: false,
                status: 0,
                isInvalidToken: false,
                networkError: `apns_session_goaway_${errorCode}`,
              },
              true,
            );
          }
        };

        const onSessionClose = (): void => {
          this.evictSession(endpoint, activeSession);
          finish(
            {
              ok: false,
              status: 0,
              isInvalidToken: false,
              networkError: "apns_session_closed",
            },
            !receivedResponse,
          );
        };

        const onSessionError = (err: Error): void => {
          this.evictSession(endpoint, activeSession);
          finish(
            {
              ok: false,
              status: 0,
              isInvalidToken: false,
              networkError: err.message,
            },
            !receivedResponse && isRetryableSessionError(err, activeSession),
          );
        };

        activeSession.on("goaway", onSessionGoaway);
        activeSession.on("close", onSessionClose);
        activeSession.on("error", onSessionError);

        const timer = setTimeout(() => {
          try {
            stream.close();
          } catch {
            // ignore
          }
          finish(
            {
              ok: false,
              status: 0,
              isInvalidToken: false,
              networkError: "apns_request_timeout",
            },
            false,
          );
        }, this.requestTimeoutMs);
        timer.unref();

        stream.on("response", (responseHeaders) => {
          receivedResponse = true;
          const rawStatus = responseHeaders[":status"];
          status =
            typeof rawStatus === "number"
              ? rawStatus
              : typeof rawStatus === "string"
                ? Number.parseInt(rawStatus, 10)
                : 0;
          const rawApnsId = responseHeaders["apns-id"];
          if (typeof rawApnsId === "string" && rawApnsId.length > 0) {
            apnsId = rawApnsId;
          }
        });

        stream.on("data", (chunk: Buffer | string) => {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
        });

        stream.on("end", () => {
          if (!receivedResponse || stream.aborted || stream.rstCode !== 0) {
            const rstCode = stream.rstCode;
            finish(
              {
                ok: false,
                status: 0,
                isInvalidToken: false,
                networkError:
                  rstCode !== 0
                    ? `apns_stream_rst_${rstCode}`
                    : stream.aborted
                      ? "apns_stream_aborted"
                      : "apns_stream_ended_without_response",
              },
              !receivedResponse,
            );
            return;
          }
          let reason: string | undefined;
          if (chunks.length > 0) {
            try {
              const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
                reason?: unknown;
              };
              if (typeof parsed.reason === "string" && parsed.reason.length > 0) {
                reason = parsed.reason;
              }
            } catch {
              // ignore non-JSON body
            }
          }
          const ok = status === 200;
          finish(
            {
              ok,
              status,
              ...(apnsId !== undefined ? { apnsId } : {}),
              ...(reason !== undefined ? { reason } : {}),
              isInvalidToken: !ok && classifyInvalidToken(status, reason),
            },
            false,
          );
        });

        stream.on("aborted", () => {
          finish(
            {
              ok: false,
              status: 0,
              isInvalidToken: false,
              networkError: "apns_stream_aborted",
            },
            !receivedResponse,
          );
        });

        stream.on("close", () => {
          const rstCode = stream.rstCode;
          finish(
            {
              ok: false,
              status: 0,
              isInvalidToken: false,
              networkError:
                rstCode !== 0 ? `apns_stream_closed_rst_${rstCode}` : "apns_stream_closed",
            },
            !receivedResponse,
          );
        });

        stream.on("error", (err) => {
          finish(
            {
              ok: false,
              status: 0,
              isInvalidToken: false,
              networkError: err.message,
            },
            !receivedResponse && isRetryableSessionError(err, activeSession),
          );
        });

        stream.end(bodyBuffer);
      });
    } catch (err) {
      if (session !== null) {
        const remaining = Math.max(0, (this.activeStreamCounts.get(session) ?? 1) - 1);
        this.activeStreamCounts.set(session, remaining);
      }
      return {
        result: {
          ok: false,
          status: 0,
          isInvalidToken: false,
          networkError: err instanceof Error ? err.message : String(err),
        },
        retryableSessionError: isRetryableSessionError(err, session),
        endpoint,
        session,
      };
    }
  }
}
