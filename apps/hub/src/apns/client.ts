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
  readonly pushType: "alert" | "background";
  readonly priority: 5 | 10;
  readonly collapseId: string;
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

    const firstAttempt = await this.sendOnce(request);
    if (firstAttempt.status === 403 && firstAttempt.reason === "ExpiredProviderToken") {
      this.jwtProvider.invalidate();
      return await this.sendOnce(request);
    }
    return firstAttempt;
  }

  async close(): Promise<void> {
    this.closed = true;
    const active = [...this.sessions.values()];
    this.sessions.clear();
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
    this.sessions.set(endpoint, session);

    const removeIfCurrent = (): void => {
      if (this.sessions.get(endpoint) === session) {
        this.sessions.delete(endpoint);
      }
    };
    session.on("close", removeIfCurrent);
    session.on("goaway", removeIfCurrent);
    session.on("error", () => {
      removeIfCurrent();
    });

    return session;
  }

  private async sendOnce(request: ApnsSendRequest): Promise<ApnsSendResult> {
    const environment = request.environment ?? this.defaultEnvironment;
    const endpoint = resolveApnsEndpoint(environment, this.endpointOverride);
    const topic = request.bundleId ?? this.defaultBundleId;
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
      "apns-collapse-id": request.collapseId,
      "content-type": "application/json; charset=utf-8",
      "content-length": bodyBuffer.byteLength,
      ...(request.expirationEpochSeconds !== undefined
        ? { "apns-expiration": String(request.expirationEpochSeconds) }
        : {}),
    };

    try {
      const session = this.getOrCreateSession(endpoint);
      return await new Promise<ApnsSendResult>((resolve) => {
        let settled = false;
        let status = 0;
        let apnsId: string | undefined;
        const chunks: Buffer[] = [];

        const finish = (result: ApnsSendResult): void => {
          if (settled) {
            return;
          }
          settled = true;
          clearTimeout(timer);
          resolve(result);
        };

        const stream = session.request(headers);

        const timer = setTimeout(() => {
          try {
            stream.close();
          } catch {
            // ignore
          }
          finish({
            ok: false,
            status: 0,
            isInvalidToken: false,
            networkError: "apns_request_timeout",
          });
        }, this.requestTimeoutMs);
        timer.unref();

        stream.on("response", (responseHeaders) => {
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
          finish({
            ok,
            status,
            ...(apnsId !== undefined ? { apnsId } : {}),
            ...(reason !== undefined ? { reason } : {}),
            isInvalidToken: !ok && classifyInvalidToken(status, reason),
          });
        });

        stream.on("error", (err) => {
          finish({
            ok: false,
            status: 0,
            isInvalidToken: false,
            networkError: err.message,
          });
        });

        stream.end(bodyBuffer);
      });
    } catch (err) {
      return {
        ok: false,
        status: 0,
        isInvalidToken: false,
        networkError: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
