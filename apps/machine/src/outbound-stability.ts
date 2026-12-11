import http from "node:http";
import https from "node:https";
import net from "node:net";
import { DEFAULT_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS } from "@koto/transport";

export const MIN_HAPPY_EYEBALLS_TIMEOUT_MS = 1_000 as const;
export const TARGET_HAPPY_EYEBALLS_TIMEOUT_MS = DEFAULT_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS;

const UNDICI_GLOBAL_DISPATCHER_SYMBOL = Symbol.for("undici.globalDispatcher.1");
const PATCHED_SET_TOS_SYMBOL = Symbol.for("koto.patched.setTypeOfService");

const PROXY_ENV_KEYS = [
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
] as const;

export interface SocketLikePrototype {
  setTypeOfService?: ((tos: number) => unknown) & {
    [PATCHED_SET_TOS_SYMBOL]?: boolean;
  };
}

export interface NetTimeoutApi {
  getDefaultAutoSelectFamilyAttemptTimeout?: () => number;
  setDefaultAutoSelectFamilyAttemptTimeout?: (value: number) => void;
}

export interface HttpAgentLike {
  keepAlive?: boolean;
  maxSockets?: number;
}

export interface UndiciDispatcherLike {
  readonly constructor?: { readonly name?: string };
  [key: string]: unknown;
}

export interface OutboundStabilityPatchOptions {
  readonly platform?: NodeJS.Platform;
  readonly targetHappyEyeballsTimeoutMs?: number;
  readonly socketPrototype?: SocketLikePrototype;
  readonly netApi?: NetTimeoutApi;
  readonly httpGlobalAgent?: HttpAgentLike;
  readonly httpsGlobalAgent?: HttpAgentLike;
  readonly globalTarget?: Record<PropertyKey, unknown>;
  readonly env?: NodeJS.ProcessEnv;
}

export interface OutboundStabilityPatchReport {
  readonly setTypeOfService: {
    readonly status: "applied" | "already_applied" | "skipped_non_darwin" | "unavailable";
    readonly getSuppressedEinvalCount: () => number;
  };
  readonly happyEyeballs: {
    readonly status: "raised" | "already_compliant" | "unavailable";
    readonly previousTimeoutMs: number | null;
    readonly currentTimeoutMs: number | null;
  };
  readonly envHttpProxyPooling: {
    readonly status: "preserved_env_proxy" | "http1_pooling_active";
    readonly dispatcherName: string | null;
    readonly envProxyConfigured: boolean;
    readonly nodeUseEnvProxyEnabled: boolean;
    readonly httpKeepAlive: boolean;
    readonly httpsKeepAlive: boolean;
  };
  readonly restore: () => void;
}

function isMacOsEinvalError(err: unknown): boolean {
  if (err === null || typeof err !== "object") {
    return false;
  }
  const errnoErr = err as NodeJS.ErrnoException;
  if (errnoErr.code === "EINVAL" || errnoErr.code === "ENOPROTOOPT") {
    return true;
  }
  if (errnoErr.errno === -22) {
    return true;
  }
  if (typeof errnoErr.message === "string" && errnoErr.message.includes("EINVAL")) {
    return true;
  }
  return false;
}

export function resolveProxyEnvSummary(env: NodeJS.ProcessEnv = process.env): {
  readonly configured: boolean;
  readonly keys: readonly string[];
  readonly httpProxy?: string;
  readonly httpsProxy?: string;
  readonly noProxy?: string;
} {
  const keys: string[] = [];
  for (const key of PROXY_ENV_KEYS) {
    const val = env[key];
    if (typeof val === "string" && val.trim().length > 0) {
      keys.push(key);
    }
  }
  const httpProxy = env.HTTP_PROXY?.trim() || env.http_proxy?.trim() || undefined;
  const httpsProxy = env.HTTPS_PROXY?.trim() || env.https_proxy?.trim() || undefined;
  const noProxy = env.NO_PROXY?.trim() || env.no_proxy?.trim() || undefined;
  return {
    configured: httpProxy !== undefined || httpsProxy !== undefined || keys.length > 0,
    keys,
    ...(httpProxy !== undefined ? { httpProxy } : {}),
    ...(httpsProxy !== undefined ? { httpsProxy } : {}),
    ...(noProxy !== undefined ? { noProxy } : {}),
  };
}

/**
 * Applies the 3 Node.js 26 outbound networking stability patches per ADR-0009:
 * 1. macOS `Socket.prototype.setTypeOfService` `EINVAL` suppression guard
 * 2. Happy Eyeballs `autoSelectFamilyAttemptTimeout >= 1000ms`
 * 3. Preserve `EnvHttpProxyAgent` & HTTP/1.1 keep-alive connection pooling
 */
export function applyNodeOutboundStabilityPatches(
  options: OutboundStabilityPatchOptions = {},
): OutboundStabilityPatchReport {
  const platform = options.platform ?? process.platform;
  const targetTimeoutMs = Math.max(
    MIN_HAPPY_EYEBALLS_TIMEOUT_MS,
    options.targetHappyEyeballsTimeoutMs ?? TARGET_HAPPY_EYEBALLS_TIMEOUT_MS,
  );
  const socketProto =
    options.socketPrototype ?? (net.Socket.prototype as unknown as SocketLikePrototype);
  const netApi = options.netApi ?? net;
  const httpAgent = options.httpGlobalAgent ?? (http.globalAgent as unknown as HttpAgentLike);
  const httpsAgent = options.httpsGlobalAgent ?? (https.globalAgent as unknown as HttpAgentLike);
  const globalTarget =
    options.globalTarget ?? (globalThis as unknown as Record<PropertyKey, unknown>);
  const env = options.env ?? process.env;

  const restoreCallbacks: Array<() => void> = [];

  // Patch 1: macOS setTypeOfService EINVAL protection
  let suppressedEinvalCount = 0;
  let setTosStatus: OutboundStabilityPatchReport["setTypeOfService"]["status"];

  if (typeof socketProto.setTypeOfService !== "function") {
    setTosStatus = "unavailable";
  } else if (platform !== "darwin") {
    setTosStatus = "skipped_non_darwin";
  } else if (socketProto.setTypeOfService[PATCHED_SET_TOS_SYMBOL] === true) {
    setTosStatus = "already_applied";
  } else {
    const originalSetTos = socketProto.setTypeOfService;
    const wrappedSetTos = function (this: unknown, tos: number): unknown {
      try {
        return originalSetTos.call(this, tos);
      } catch (err) {
        if (isMacOsEinvalError(err)) {
          suppressedEinvalCount += 1;
          return this;
        }
        throw err;
      }
    } as NonNullable<SocketLikePrototype["setTypeOfService"]>;
    wrappedSetTos[PATCHED_SET_TOS_SYMBOL] = true;
    socketProto.setTypeOfService = wrappedSetTos;
    setTosStatus = "applied";
    restoreCallbacks.push(() => {
      if (socketProto.setTypeOfService === wrappedSetTos) {
        socketProto.setTypeOfService = originalSetTos;
      }
    });
  }

  // Patch 2: Happy Eyeballs autoSelectFamilyAttemptTimeout >= 1000ms
  let happyStatus: OutboundStabilityPatchReport["happyEyeballs"]["status"] = "unavailable";
  let previousTimeoutMs: number | null = null;
  let currentTimeoutMs: number | null = null;

  if (
    typeof netApi.getDefaultAutoSelectFamilyAttemptTimeout === "function" &&
    typeof netApi.setDefaultAutoSelectFamilyAttemptTimeout === "function"
  ) {
    previousTimeoutMs = netApi.getDefaultAutoSelectFamilyAttemptTimeout();
    if (previousTimeoutMs < targetTimeoutMs) {
      const prev = previousTimeoutMs;
      netApi.setDefaultAutoSelectFamilyAttemptTimeout(targetTimeoutMs);
      currentTimeoutMs = netApi.getDefaultAutoSelectFamilyAttemptTimeout();
      happyStatus = "raised";
      restoreCallbacks.push(() => {
        netApi.setDefaultAutoSelectFamilyAttemptTimeout?.(prev);
      });
    } else {
      currentTimeoutMs = previousTimeoutMs;
      happyStatus = "already_compliant";
    }
  }

  // Patch 3: Preserve EnvHttpProxyAgent & HTTP/1.1 keep-alive connection pooling
  const prevHttpKeepAlive = httpAgent.keepAlive;
  const prevHttpsKeepAlive = httpsAgent.keepAlive;
  if (httpAgent.keepAlive !== true) {
    httpAgent.keepAlive = true;
    restoreCallbacks.push(() => {
      if (prevHttpKeepAlive === undefined) {
        delete httpAgent.keepAlive;
      } else {
        httpAgent.keepAlive = prevHttpKeepAlive;
      }
    });
  }
  if (httpsAgent.keepAlive !== true) {
    httpsAgent.keepAlive = true;
    restoreCallbacks.push(() => {
      if (prevHttpsKeepAlive === undefined) {
        delete httpsAgent.keepAlive;
      } else {
        httpsAgent.keepAlive = prevHttpsKeepAlive;
      }
    });
  }

  const proxySummary = resolveProxyEnvSummary(env);
  const prevNodeUseEnvProxy = env.NODE_USE_ENV_PROXY;
  if (proxySummary.configured && env.NODE_USE_ENV_PROXY === undefined) {
    env.NODE_USE_ENV_PROXY = "1";
    restoreCallbacks.push(() => {
      if (prevNodeUseEnvProxy === undefined) {
        delete env.NODE_USE_ENV_PROXY;
      } else {
        env.NODE_USE_ENV_PROXY = prevNodeUseEnvProxy;
      }
    });
  }

  const rawDispatcher = globalTarget[UNDICI_GLOBAL_DISPATCHER_SYMBOL] as
    | UndiciDispatcherLike
    | undefined;
  const dispatcherName =
    rawDispatcher !== undefined && typeof rawDispatcher.constructor?.name === "string"
      ? rawDispatcher.constructor.name
      : null;

  const isEnvHttpProxyAgent = dispatcherName?.toLowerCase().includes("envhttpproxy") === true;

  // Never clobber an active EnvHttpProxyAgent; keep HTTP/1.1 connection pooling active.
  return {
    setTypeOfService: {
      status: setTosStatus,
      getSuppressedEinvalCount: () => suppressedEinvalCount,
    },
    happyEyeballs: {
      status: happyStatus,
      previousTimeoutMs,
      currentTimeoutMs,
    },
    envHttpProxyPooling: {
      status:
        isEnvHttpProxyAgent || (proxySummary.configured && env.NODE_USE_ENV_PROXY === "1")
          ? "preserved_env_proxy"
          : "http1_pooling_active",
      dispatcherName,
      envProxyConfigured: proxySummary.configured,
      nodeUseEnvProxyEnabled: env.NODE_USE_ENV_PROXY === "1",
      httpKeepAlive: httpAgent.keepAlive === true,
      httpsKeepAlive: httpsAgent.keepAlive === true,
    },
    restore: () => {
      for (let i = restoreCallbacks.length - 1; i >= 0; i -= 1) {
        restoreCallbacks[i]?.();
      }
    },
  };
}

let processStabilityReport: OutboundStabilityPatchReport | null = null;

/**
 * Idempotently applies the Node 26 outbound stability patches once for the current process.
 */
export function ensureProcessOutboundStabilityPatches(): OutboundStabilityPatchReport {
  if (processStabilityReport === null) {
    processStabilityReport = applyNodeOutboundStabilityPatches();
  }
  return processStabilityReport;
}
