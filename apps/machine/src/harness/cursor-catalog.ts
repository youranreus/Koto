import { readFileSync } from "node:fs";
import type {
  ModelParameterDefinition,
  ModelParameterValue,
  ModelVariant,
  SDKModel,
  SDKUser,
} from "@cursor/sdk";
import type {
  HarnessAccountInfo,
  HarnessAuthSource,
  HarnessModelInfo,
  HarnessProbeStatus,
} from "@koto/protocol";
import type { ResolvedCursorCredential } from "./cursor-credentials.ts";
import { buildCursorHarnessModels } from "./cursor-model.ts";
import { asRecord } from "./shared.ts";

export const DEFAULT_CURSOR_BACKEND_URL = "https://api.cursor.com";
export const DEFAULT_CURSOR_AUTH_BACKEND_URL = "https://api2.cursor.sh";
export const CURSOR_CATALOG_TIMEOUT_MS = 15_000;
export const CURSOR_MODEL_CACHE_TTL_MS = 30 * 60_000;

const MAX_MODEL_CACHE_ENTRIES = 32;

function parseCatalogUser(raw: unknown): SDKUser | undefined {
  const rec = asRecord(raw);
  if (rec === null) {
    return undefined;
  }
  const userEmail =
    typeof rec.userEmail === "string"
      ? rec.userEmail
      : typeof rec.email === "string"
        ? rec.email
        : undefined;
  return {
    apiKeyName: typeof rec.apiKeyName === "string" ? rec.apiKeyName : "",
    createdAt: typeof rec.createdAt === "string" ? rec.createdAt : "",
    ...(typeof rec.userId === "number" ? { userId: rec.userId } : {}),
    ...(userEmail !== undefined ? { userEmail } : {}),
    ...(typeof rec.userFirstName === "string" ? { userFirstName: rec.userFirstName } : {}),
    ...(typeof rec.userLastName === "string" ? { userLastName: rec.userLastName } : {}),
  };
}

function parseParameterValue(raw: unknown): ModelParameterValue | undefined {
  const rec = asRecord(raw);
  if (rec === null || typeof rec.id !== "string" || typeof rec.value !== "string") {
    return undefined;
  }
  return { id: rec.id, value: rec.value };
}

function parseCatalogModels(raw: unknown): SDKModel[] | undefined {
  const rec = asRecord(raw);
  if (rec === null || !Array.isArray(rec.items)) {
    return undefined;
  }
  const items: SDKModel[] = [];
  for (const rawItem of rec.items) {
    const item = asRecord(rawItem);
    if (item === null || typeof item.id !== "string" || item.id.trim().length === 0) {
      return undefined;
    }
    const displayName =
      typeof item.displayName === "string" && item.displayName.trim().length > 0
        ? item.displayName
        : item.id;
    const aliases = Array.isArray(item.aliases)
      ? item.aliases.filter((alias): alias is string => typeof alias === "string")
      : undefined;

    let parameters: ModelParameterDefinition[] | undefined;
    if (Array.isArray(item.parameters)) {
      parameters = [];
      for (const rawParam of item.parameters) {
        const param = asRecord(rawParam);
        if (param === null || typeof param.id !== "string" || !Array.isArray(param.values)) {
          continue;
        }
        const values: Array<{ value: string; displayName?: string }> = [];
        for (const rawVal of param.values) {
          const val = asRecord(rawVal);
          if (val === null || typeof val.value !== "string") {
            continue;
          }
          values.push({
            value: val.value,
            ...(typeof val.displayName === "string" ? { displayName: val.displayName } : {}),
          });
        }
        parameters.push({
          id: param.id,
          ...(typeof param.displayName === "string" ? { displayName: param.displayName } : {}),
          values,
        });
      }
    }

    let variants: ModelVariant[] | undefined;
    if (Array.isArray(item.variants)) {
      variants = [];
      for (const rawVariant of item.variants) {
        const variant = asRecord(rawVariant);
        if (
          variant === null ||
          typeof variant.displayName !== "string" ||
          !Array.isArray(variant.params)
        ) {
          continue;
        }
        const params = variant.params
          .map(parseParameterValue)
          .filter((p): p is ModelParameterValue => p !== undefined);
        variants.push({
          displayName: variant.displayName,
          params,
          ...(typeof variant.description === "string" ? { description: variant.description } : {}),
          ...(typeof variant.isDefault === "boolean" ? { isDefault: variant.isDefault } : {}),
          ...(typeof variant.isMaxMode === "boolean" ? { isMaxMode: variant.isMaxMode } : {}),
        });
      }
    }

    items.push({
      id: item.id,
      displayName,
      ...(typeof item.description === "string" ? { description: item.description } : {}),
      ...(aliases !== undefined ? { aliases } : {}),
      ...(parameters !== undefined ? { parameters } : {}),
      ...(variants !== undefined ? { variants } : {}),
    });
  }
  return items;
}

let cachedBundledVersion: string | undefined;

export function getBundledCursorSdkVersion(): string {
  if (cachedBundledVersion !== undefined) {
    return cachedBundledVersion;
  }
  try {
    const pkgPath = new URL("../../package.json", import.meta.url);
    const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
      dependencies?: Record<string, string>;
    };
    const raw = pkg.dependencies?.["@cursor/sdk"]?.trim();
    if (raw) {
      cachedBundledVersion = raw.replace(/^[~^]/, "");
      return cachedBundledVersion;
    }
  } catch {
    // Fallback below if package.json cannot be read in bundled layout
  }
  cachedBundledVersion = "1.7.0";
  return cachedBundledVersion;
}

export class CursorCatalogError extends Error {
  readonly authenticationFailure: boolean;
  readonly timedOut: boolean;
  readonly status?: number;
  readonly code?: string;

  constructor(options: {
    readonly message: string;
    readonly authenticationFailure: boolean;
    readonly timedOut?: boolean;
    readonly status?: number;
    readonly code?: string;
    readonly cause?: unknown;
  }) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "CursorCatalogError";
    this.authenticationFailure = options.authenticationFailure;
    this.timedOut = options.timedOut ?? false;
    if (options.status !== undefined) {
      this.status = options.status;
    }
    if (options.code !== undefined) {
      this.code = options.code;
    }
  }

  get planRequired(): boolean {
    return this.code === "plan_required";
  }

  get accountBlocked(): boolean {
    return this.status === 403 && !this.planRequired;
  }
}

export interface CursorCatalogSnapshot {
  readonly user: SDKUser | undefined;
  readonly models: readonly SDKModel[];
  readonly backendUrl: string;
}

export interface CursorCatalogClientOptions {
  readonly fetchFn?: typeof fetch;
  readonly now?: () => number;
  readonly modelCacheTtlMs?: number;
}

interface CachedModelsEntry {
  readonly models: readonly SDKModel[];
  readonly cachedAtMs: number;
}

/**
 * Normalizes a Cursor backend URL for Cloud REST API requests (`/v1/me`, `/v1/models`).
 *
 * `@cursor/sdk`'s `Cursor.auth.login()` defaults to and persists `https://api2.cursor.sh`
 * (the Connect RPC / auth host), which does not serve `/v1/*` REST routes (HTTP 404).
 * Map that default auth host onto the production Cloud REST API host `https://api.cursor.com`
 * while preserving custom enterprise/test endpoints unchanged.
 */
export function normalizeCursorBackendUrl(rawUrl?: string): string {
  const trimmed = rawUrl?.trim();
  const base = trimmed && trimmed.length > 0 ? trimmed : DEFAULT_CURSOR_BACKEND_URL;
  const normalized = base.replace(/\/+$/, "");
  if (normalized.toLowerCase() === DEFAULT_CURSOR_AUTH_BACKEND_URL) {
    return DEFAULT_CURSOR_BACKEND_URL;
  }
  return normalized;
}

/**
 * Normalizes a Cursor backend URL for `Cursor.auth.login()` (`/auth/poll` and Connect RPCs).
 *
 * Production `https://api.cursor.com` does not serve `/auth/poll`, so map it onto
 * `https://api2.cursor.sh` while preserving custom enterprise/test endpoints unchanged.
 */
export function normalizeCursorAuthBackendUrl(rawUrl?: string): string | undefined {
  const trimmed = rawUrl?.trim();
  if (!trimmed) {
    return undefined;
  }
  const normalized = trimmed.replace(/\/+$/, "");
  if (normalized.toLowerCase() === DEFAULT_CURSOR_BACKEND_URL) {
    return DEFAULT_CURSOR_AUTH_BACKEND_URL;
  }
  return normalized;
}

function parseApiErrorBody(body: unknown): { readonly code?: string; readonly message?: string } {
  const rec = asRecord(body);
  if (rec === null) {
    return {};
  }
  const nested = asRecord(rec.error);
  const source = nested ?? rec;
  return {
    ...(typeof source.code === "string" ? { code: source.code } : {}),
    ...(typeof source.message === "string" ? { message: source.message } : {}),
  };
}

function isAbortOrTimeoutError(err: unknown): boolean {
  if (!(err instanceof Error)) {
    return false;
  }
  return err.name === "AbortError" || err.name === "TimeoutError";
}

export class CursorCatalogClient {
  private readonly fetchFn: typeof fetch;
  private readonly now: () => number;
  private readonly modelCacheTtlMs: number;
  private readonly modelCache = new Map<string, CachedModelsEntry>();

  constructor(options: CursorCatalogClientOptions = {}) {
    this.fetchFn = options.fetchFn ?? globalThis.fetch;
    this.now = options.now ?? (() => Date.now());
    this.modelCacheTtlMs = options.modelCacheTtlMs ?? CURSOR_MODEL_CACHE_TTL_MS;
  }

  private cacheKey(backendUrl: string, apiKey: string): string {
    return `${backendUrl}\0${apiKey}`;
  }

  getCachedModels(apiKey: string, backendUrl?: string): readonly SDKModel[] | undefined {
    const key = this.cacheKey(normalizeCursorBackendUrl(backendUrl), apiKey);
    const cached = this.modelCache.get(key);
    if (cached === undefined) {
      return undefined;
    }
    if (this.now() - cached.cachedAtMs >= this.modelCacheTtlMs) {
      this.modelCache.delete(key);
      return undefined;
    }
    return cached.models;
  }

  clearCache(apiKey?: string, backendUrl?: string): void {
    if (apiKey === undefined) {
      this.modelCache.clear();
      return;
    }
    if (backendUrl !== undefined) {
      this.modelCache.delete(this.cacheKey(normalizeCursorBackendUrl(backendUrl), apiKey));
      return;
    }
    const suffix = `\0${apiKey}`;
    for (const key of this.modelCache.keys()) {
      if (key.endsWith(suffix)) {
        this.modelCache.delete(key);
      }
    }
  }

  private putCachedModels(backendUrl: string, apiKey: string, models: readonly SDKModel[]): void {
    if (models.length === 0) {
      return;
    }
    const key = this.cacheKey(backendUrl, apiKey);
    if (this.modelCache.size >= MAX_MODEL_CACHE_ENTRIES && !this.modelCache.has(key)) {
      const oldestKey = this.modelCache.keys().next().value;
      if (oldestKey !== undefined) {
        this.modelCache.delete(oldestKey);
      }
    }
    this.modelCache.set(key, {
      models,
      cachedAtMs: this.now(),
    });
  }

  private async requestJson(
    backendUrl: string,
    path: string,
    apiKey: string,
    timeoutMs: number,
  ): Promise<unknown> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);

    try {
      const response = await this.fetchFn(`${backendUrl}${path}`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
          "x-cursor-client-type": "sdk",
          "x-cursor-client-version": getBundledCursorSdkVersion(),
        },
        signal: controller.signal,
      });

      let body: unknown;
      try {
        body = (await response.json()) as unknown;
      } catch {
        body = undefined;
      }

      if (!response.ok) {
        const parsedError = parseApiErrorBody(body);
        throw new CursorCatalogError({
          message: parsedError.message ?? `Cursor ${path} returned HTTP ${response.status}.`,
          authenticationFailure: response.status === 401,
          status: response.status,
          ...(parsedError.code !== undefined ? { code: parsedError.code } : {}),
        });
      }

      return body;
    } catch (err) {
      if (err instanceof CursorCatalogError) {
        throw err;
      }
      const timedOut = controller.signal.aborted || isAbortOrTimeoutError(err);
      throw new CursorCatalogError({
        message: timedOut
          ? `Cursor ${path} timed out after ${timeoutMs}ms.`
          : err instanceof Error
            ? err.message
            : String(err),
        authenticationFailure: false,
        timedOut,
        cause: err,
      });
    } finally {
      clearTimeout(timer);
    }
  }

  private async readOnce(
    apiKey: string,
    backendUrl: string,
    timeoutMs: number,
    bypassCache: boolean,
  ): Promise<CursorCatalogSnapshot> {
    const userPromise = this.requestJson(backendUrl, "/v1/me", apiKey, timeoutMs)
      .then((raw) => {
        const parsed = parseCatalogUser(raw);
        if (parsed === undefined) {
          throw new CursorCatalogError({
            message: "Invalid /v1/me response payload",
            authenticationFailure: false,
          });
        }
        return parsed;
      })
      .catch((err) => {
        // Enterprise teams can block /v1/me (403) while /v1/models still works.
        if (err instanceof CursorCatalogError && err.accountBlocked) {
          return undefined;
        }
        throw err;
      });

    const cachedModels = bypassCache ? undefined : this.getCachedModels(apiKey, backendUrl);
    const modelsPromise: Promise<readonly SDKModel[]> =
      cachedModels !== undefined
        ? Promise.resolve(cachedModels)
        : this.requestJson(backendUrl, "/v1/models", apiKey, timeoutMs).then((raw) => {
            const items = parseCatalogModels(raw);
            if (items === undefined) {
              throw new CursorCatalogError({
                message: "Invalid /v1/models response payload",
                authenticationFailure: false,
              });
            }
            this.putCachedModels(backendUrl, apiKey, items);
            return items;
          });

    const [user, models] = await Promise.all([userPromise, modelsPromise]);
    return { user, models, backendUrl };
  }

  async read(options: {
    readonly apiKey: string;
    readonly backendUrl?: string;
    readonly timeoutMs?: number;
    readonly bypassCache?: boolean;
  }): Promise<CursorCatalogSnapshot> {
    const backendUrl = normalizeCursorBackendUrl(options.backendUrl);
    const timeoutMs = options.timeoutMs ?? CURSOR_CATALOG_TIMEOUT_MS;
    const bypassCache = options.bypassCache ?? false;

    try {
      return await this.readOnce(options.apiKey, backendUrl, timeoutMs, bypassCache);
    } catch (err) {
      // api.cursor.com latency can spike; retry once on timeout before reporting an error.
      if (err instanceof CursorCatalogError && err.timedOut) {
        return await this.readOnce(options.apiKey, backendUrl, timeoutMs, bypassCache);
      }
      throw err;
    }
  }
}

export interface ProbeCursorCatalogOptions {
  readonly client: CursorCatalogClient;
  readonly credential: ResolvedCursorCredential | null;
  readonly backendUrl?: string;
  readonly timeoutMs?: number;
  readonly bypassCache?: boolean;
}

export interface CursorCatalogProbeOutcome {
  readonly status: HarnessProbeStatus;
  readonly statusMessage?: string;
  readonly version: string;
  readonly authSource?: HarnessAuthSource;
  readonly account?: HarnessAccountInfo;
  readonly models: readonly HarnessModelInfo[];
  readonly sdkModels: readonly SDKModel[];
  readonly detectedDefaultModel?: string;
  readonly detectedDefaultThinkingLevel?: string;
}

export async function probeCursorCatalog(
  options: ProbeCursorCatalogOptions,
): Promise<CursorCatalogProbeOutcome> {
  const version = getBundledCursorSdkVersion();
  const credential = options.credential;

  if (credential === null) {
    return {
      status: "not_authenticated",
      statusMessage: "请先在设置中登录 Grok Build，或配置 CURSOR_API_KEY。",
      version,
      models: [],
      sdkModels: [],
    };
  }

  const authSource = credential.source;

  try {
    const snapshot = await options.client.read({
      apiKey: credential.apiKey,
      ...(options.backendUrl !== undefined ? { backendUrl: options.backendUrl } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      ...(options.bypassCache !== undefined ? { bypassCache: options.bypassCache } : {}),
    });

    const models = buildCursorHarnessModels(snapshot.models);
    const email = snapshot.user?.userEmail?.trim() || credential.email?.trim();
    const account: HarnessAccountInfo = {
      ...(email ? { email } : {}),
      authType: authSource,
    };

    const defaultModel = models.find((m) => m.isDefault) ?? models[0];
    const detectedDefaultModel = defaultModel?.id;
    const detectedDefaultThinkingLevel = defaultModel?.defaultThinkingLevel;

    if (models.length === 0) {
      return {
        status: "error",
        statusMessage: "Grok Build 未返回可用模型列表，请稍后重试。",
        version,
        authSource,
        account,
        models: [],
        sdkModels: snapshot.models,
      };
    }

    return {
      status: "ready",
      version,
      authSource,
      account,
      models,
      sdkModels: snapshot.models,
      ...(detectedDefaultModel !== undefined ? { detectedDefaultModel } : {}),
      ...(detectedDefaultThinkingLevel !== undefined ? { detectedDefaultThinkingLevel } : {}),
    };
  } catch (err) {
    if (err instanceof CursorCatalogError) {
      if (err.authenticationFailure) {
        return {
          status: "not_authenticated",
          statusMessage:
            authSource === "oauth"
              ? "Grok Build 登录已失效，请在设置中重新登录。"
              : "Grok Build 认证失败，请检查 CURSOR_API_KEY。",
          version,
          authSource,
          models: [],
          sdkModels: [],
        };
      }
      if (err.planRequired) {
        return {
          status: "error",
          statusMessage:
            authSource === "oauth"
              ? "当前 Grok Build 账号需要付费订阅才能使用，请升级套餐或切换账号登录。"
              : "当前 CURSOR_API_KEY 对应的 Grok Build 账号需要付费订阅才能使用，请升级套餐或更换付费账号的 API Key。",
          version,
          authSource,
          models: [],
          sdkModels: [],
        };
      }
      if (err.timedOut) {
        return {
          status: "error",
          statusMessage: "连接 Grok Build 服务超时，请检查网络后重试。",
          version,
          authSource,
          models: [],
          sdkModels: [],
        };
      }
    }

    return {
      status: "error",
      statusMessage: "无法获取 Grok Build 模型目录，请检查网络或服务状态后重试。",
      version,
      authSource,
      models: [],
      sdkModels: [],
    };
  }
}
