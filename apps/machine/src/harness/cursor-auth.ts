import { randomUUID } from "node:crypto";
import type {
  SdkCredentialStore,
  SdkLoginOptions,
  SdkLoginResult,
  StoredSdkCredentials,
} from "@cursor/sdk";
import type {
  HarnessAccountInfo,
  HarnessAuthCancelResult,
  HarnessAuthLogoutResult,
  HarnessAuthPollResult,
  HarnessAuthStartResult,
  HarnessAuthStatus,
} from "@koto/protocol";
import {
  type CursorCatalogClient,
  type CursorCatalogProbeOutcome,
  DEFAULT_CURSOR_AUTH_BACKEND_URL,
  normalizeCursorAuthBackendUrl,
  probeCursorCatalog,
} from "./cursor-catalog.ts";

export const DEFAULT_CURSOR_AUTH_TIMEOUT_MS = 300_000;
export const DEFAULT_CURSOR_AUTH_URL_WAIT_MS = 10_000;
export const DEFAULT_CURSOR_API_KEY_NAME = "Koto - Grok Build";

const MAX_RETAINED_SESSIONS = 16;

export type CursorLoginFn = (options: SdkLoginOptions) => Promise<SdkLoginResult>;

export class CursorAuthError extends Error {
  readonly code: "invalid_request" | "internal_error";

  constructor(message: string, code: "invalid_request" | "internal_error" = "invalid_request") {
    super(message);
    this.name = "CursorAuthError";
    this.code = code;
  }
}

class PendingMemoryCredentialStore implements SdkCredentialStore {
  private credentials: StoredSdkCredentials | undefined;

  async load(): Promise<StoredSdkCredentials | undefined> {
    return this.credentials;
  }

  async save(credentials: StoredSdkCredentials): Promise<void> {
    this.credentials = credentials;
  }

  async clear(): Promise<void> {
    this.credentials = undefined;
  }
}

function formatLoginFailureMessage(cause: unknown): string {
  if (cause instanceof Error) {
    if (cause.message.startsWith("Login succeeded, but creating an SDK API key failed")) {
      return "Grok Build 登录成功，但创建 API Key 失败。你的团队策略可能限制了 API Key 创建，请联系团队管理员或在设置中配置 CURSOR_API_KEY。";
    }
    if (cause.message.startsWith("Login failed or timed out")) {
      return "Grok Build 登录失败或超时，请确认该设备可访问 Grok Build 后重试。";
    }
  }
  return "Grok Build 登录失败，请重试。";
}

async function defaultCursorLogin(options: SdkLoginOptions): Promise<SdkLoginResult> {
  const sdk = await import("@cursor/sdk");
  return sdk.Cursor.auth.login(options);
}

interface LoginSessionRecord {
  readonly loginId: string;
  readonly controller: AbortController;
  status: HarnessAuthStatus;
  authorizationUrl?: string;
  account?: HarnessAccountInfo;
  error?: string;
  timeoutTimer: ReturnType<typeof setTimeout> | undefined;
}

export interface CursorAuthManagerOptions {
  readonly store: SdkCredentialStore;
  readonly catalogClient: CursorCatalogClient;
  readonly hasApiKeyOverride: () => boolean;
  readonly getBackendUrl: () => string | undefined;
  readonly loginFn?: CursorLoginFn;
  readonly onAuthChanged?: () => Promise<void> | void;
  readonly authTimeoutMs?: number;
  readonly urlWaitTimeoutMs?: number;
  readonly apiKeyName?: string;
}

export class CursorAuthManager {
  private readonly store: SdkCredentialStore;
  private readonly catalogClient: CursorCatalogClient;
  private readonly hasApiKeyOverride: () => boolean;
  private readonly getBackendUrl: () => string | undefined;
  private readonly loginFn: CursorLoginFn;
  private readonly onAuthChanged?: () => Promise<void> | void;
  private readonly authTimeoutMs: number;
  private readonly urlWaitTimeoutMs: number;
  private readonly apiKeyName: string;

  private readonly sessions = new Map<string, LoginSessionRecord>();
  private activeLoginId: string | undefined;
  private disposed = false;

  constructor(options: CursorAuthManagerOptions) {
    this.store = options.store;
    this.catalogClient = options.catalogClient;
    this.hasApiKeyOverride = options.hasApiKeyOverride;
    this.getBackendUrl = options.getBackendUrl;
    this.loginFn = options.loginFn ?? defaultCursorLogin;
    if (options.onAuthChanged !== undefined) {
      this.onAuthChanged = options.onAuthChanged;
    }
    this.authTimeoutMs = options.authTimeoutMs ?? DEFAULT_CURSOR_AUTH_TIMEOUT_MS;
    this.urlWaitTimeoutMs = options.urlWaitTimeoutMs ?? DEFAULT_CURSOR_AUTH_URL_WAIT_MS;
    this.apiKeyName = options.apiKeyName ?? DEFAULT_CURSOR_API_KEY_NAME;
  }

  private pruneOldSessions(): void {
    while (this.sessions.size > MAX_RETAINED_SESSIONS) {
      const oldestKey = this.sessions.keys().next().value;
      if (oldestKey === undefined || oldestKey === this.activeLoginId) {
        break;
      }
      this.sessions.delete(oldestKey);
    }
  }

  private clearSessionTimer(session: LoginSessionRecord): void {
    if (session.timeoutTimer !== undefined) {
      clearTimeout(session.timeoutTimer);
      session.timeoutTimer = undefined;
    }
  }

  private cancelSessionInternal(session: LoginSessionRecord): boolean {
    if (session.status !== "pending") {
      return false;
    }
    session.status = "cancelled";
    session.error = "已取消 Grok Build 登录。";
    this.clearSessionTimer(session);
    if (this.activeLoginId === session.loginId) {
      this.activeLoginId = undefined;
    }
    session.controller.abort();
    return true;
  }

  private toStartResult(session: LoginSessionRecord): HarnessAuthStartResult {
    return {
      loginId: session.loginId,
      status: session.status,
      ...(session.authorizationUrl !== undefined
        ? { authorizationUrl: session.authorizationUrl }
        : {}),
      ...(session.error !== undefined ? { error: session.error } : {}),
    };
  }

  private toPollResult(session: LoginSessionRecord): HarnessAuthPollResult {
    return {
      loginId: session.loginId,
      status: session.status,
      ...(session.authorizationUrl !== undefined
        ? { authorizationUrl: session.authorizationUrl }
        : {}),
      ...(session.account !== undefined ? { account: session.account } : {}),
      ...(session.error !== undefined ? { error: session.error } : {}),
    };
  }

  async start(): Promise<HarnessAuthStartResult> {
    if (this.disposed) {
      throw new CursorAuthError("Grok Build 认证服务已停止。", "internal_error");
    }
    if (this.hasApiKeyOverride()) {
      throw new CursorAuthError(
        "已通过环境变量 CURSOR_API_KEY 配置凭据，请先移除后再使用浏览器登录。",
      );
    }

    // Cancel any stale in-flight login before starting a fresh challenge
    if (this.activeLoginId !== undefined) {
      const prev = this.sessions.get(this.activeLoginId);
      if (prev !== undefined) {
        this.cancelSessionInternal(prev);
      }
    }

    const loginId = randomUUID();
    const controller = new AbortController();
    const session: LoginSessionRecord = {
      loginId,
      controller,
      status: "pending",
      timeoutTimer: undefined,
    };
    this.sessions.set(loginId, session);
    this.activeLoginId = loginId;
    this.pruneOldSessions();

    const backendUrl = this.getBackendUrl();
    const authBackendUrl = normalizeCursorAuthBackendUrl(backendUrl);
    const fallbackBackendUrl = authBackendUrl ?? DEFAULT_CURSOR_AUTH_BACKEND_URL;
    const pendingStore = new PendingMemoryCredentialStore();

    let resolveReady!: () => void;
    const readyPromise = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });
    const markReady = () => {
      resolveReady();
    };

    session.timeoutTimer = setTimeout(() => {
      if (session.status !== "pending") {
        return;
      }
      session.status = "failed";
      session.error = "Grok Build 登录已超时，请重新发起登录。";
      this.clearSessionTimer(session);
      if (this.activeLoginId === loginId) {
        this.activeLoginId = undefined;
      }
      controller.abort();
      markReady();
    }, this.authTimeoutMs);

    const loginOptions: SdkLoginOptions = {
      openBrowser: false,
      store: pendingStore,
      signal: controller.signal,
      apiKeyName: this.apiKeyName,
      ...(authBackendUrl !== undefined ? { backendUrl: authBackendUrl } : {}),
      onLoginUrl: (url: string) => {
        if (this.activeLoginId !== loginId || session.status !== "pending") {
          return;
        }
        const trimmed = url.trim();
        if (trimmed.length > 0) {
          session.authorizationUrl = trimmed;
          markReady();
        }
      },
    };

    const runBackground = async (): Promise<void> => {
      try {
        const result = await this.loginFn(loginOptions);
        if (
          this.disposed ||
          controller.signal.aborted ||
          session.status !== "pending" ||
          this.activeLoginId !== loginId
        ) {
          return;
        }

        const fromPendingStore = await pendingStore.load();
        const credentials: StoredSdkCredentials = fromPendingStore ?? {
          version: 1,
          backendUrl: fallbackBackendUrl,
          apiKey: result.apiKey,
          createdAtMs: Date.now(),
          ...(result.apiKeyExpiresAtMs !== undefined
            ? { apiKeyExpiresAtMs: result.apiKeyExpiresAtMs }
            : {}),
          ...(result.email !== undefined ? { email: result.email } : {}),
        };

        // Verify credentials against catalog BEFORE atomically persisting to 0600 file.
        const verified: CursorCatalogProbeOutcome = await probeCursorCatalog({
          client: this.catalogClient,
          credential: {
            apiKey: credentials.apiKey,
            source: "oauth",
            backendUrl: credentials.backendUrl,
            ...(credentials.email !== undefined ? { email: credentials.email } : {}),
            ...(credentials.apiKeyExpiresAtMs !== undefined
              ? { apiKeyExpiresAtMs: credentials.apiKeyExpiresAtMs }
              : {}),
          },
          backendUrl: credentials.backendUrl,
          bypassCache: true,
        });

        if (
          this.disposed ||
          controller.signal.aborted ||
          session.status !== "pending" ||
          this.activeLoginId !== loginId
        ) {
          return;
        }

        if (verified.status !== "ready") {
          session.status = "failed";
          session.error =
            verified.statusMessage ?? "无法验证 Grok Build 登录凭据，请重新尝试登录。";
          return;
        }

        const credentialsToSave: StoredSdkCredentials = {
          ...credentials,
          ...(verified.account?.email !== undefined ? { email: verified.account.email } : {}),
        };
        await this.store.save(credentialsToSave);

        session.status = "completed";
        if (verified.account !== undefined) {
          session.account = verified.account;
        }
        await Promise.resolve(this.onAuthChanged?.()).catch(() => undefined);
      } catch (err) {
        if (session.status !== "pending") {
          return;
        }
        if (controller.signal.aborted) {
          session.status = "cancelled";
          session.error = "已取消 Grok Build 登录。";
          return;
        }
        session.status = "failed";
        session.error = formatLoginFailureMessage(err);
      } finally {
        this.clearSessionTimer(session);
        if (this.activeLoginId === loginId) {
          this.activeLoginId = undefined;
        }
        markReady();
      }
    };

    void runBackground();

    // Non-blocking start: resolve as soon as authorizationUrl arrives, login settles, or short wait elapses.
    let waitTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        readyPromise,
        new Promise<void>((resolve) => {
          waitTimer = setTimeout(resolve, this.urlWaitTimeoutMs);
        }),
      ]);
    } finally {
      if (waitTimer !== undefined) {
        clearTimeout(waitTimer);
      }
    }

    return this.toStartResult(session);
  }

  poll(loginId: string): HarnessAuthPollResult {
    const session = this.sessions.get(loginId);
    if (session === undefined) {
      return {
        loginId,
        status: "failed",
        error: "登录会话不存在或已过期，请重新发起登录。",
      };
    }
    return this.toPollResult(session);
  }

  cancel(loginId?: string): HarnessAuthCancelResult {
    if (loginId !== undefined) {
      const session = this.sessions.get(loginId);
      if (session === undefined) {
        return { cancelled: false };
      }
      return { cancelled: this.cancelSessionInternal(session) };
    }
    if (this.activeLoginId === undefined) {
      return { cancelled: false };
    }
    const active = this.sessions.get(this.activeLoginId);
    if (active === undefined) {
      this.activeLoginId = undefined;
      return { cancelled: false };
    }
    return { cancelled: this.cancelSessionInternal(active) };
  }

  async logout(): Promise<HarnessAuthLogoutResult> {
    if (this.hasApiKeyOverride()) {
      throw new CursorAuthError(
        "当前正在使用环境变量 CURSOR_API_KEY，请先移除该环境变量以退出登录。",
      );
    }

    if (this.activeLoginId !== undefined) {
      const active = this.sessions.get(this.activeLoginId);
      if (active !== undefined) {
        this.cancelSessionInternal(active);
      }
    }

    await this.store.clear();
    this.catalogClient.clearCache();
    await Promise.resolve(this.onAuthChanged?.()).catch(() => undefined);
    return { loggedOut: true };
  }

  dispose(): void {
    this.disposed = true;
    for (const session of this.sessions.values()) {
      this.clearSessionTimer(session);
      if (session.status === "pending") {
        session.status = "cancelled";
        session.controller.abort();
      }
    }
    this.activeLoginId = undefined;
  }
}
