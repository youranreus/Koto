import type { SubscriptionWindow } from "@koto/protocol";
import { asRecord } from "./shared.ts";
import { resetTime } from "./subscription-usage.ts";

export const DEFAULT_CURSOR_USAGE_API_ENDPOINT = "https://api2.cursor.sh";
export const CURSOR_USAGE_TIMEOUT_MS = 10_000;

export interface CursorUsagePlanPayload {
  readonly totalPercentUsed?: number;
  readonly autoPercentUsed?: number;
  readonly apiPercentUsed?: number;
}

export interface CursorUsageResponsePayload {
  readonly billingCycleStart?: string | number;
  readonly billingCycleEnd?: string | number;
  readonly planUsage?: CursorUsagePlanPayload;
}

const CURSOR_USAGE_WINDOW_DEFS = [
  { id: "totalPercentUsed", group: "套餐总计" },
  { id: "autoPercentUsed", group: "Auto" },
  { id: "apiPercentUsed", group: "API" },
] as const;

function clampPercent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function parseTimestampMs(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value;
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return undefined;
    const numeric = Number(trimmed);
    if (Number.isFinite(numeric) && numeric > 0) {
      return numeric;
    }
    const parsed = Date.parse(trimmed);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return undefined;
}

/**
 * Maps Cursor's `GetCurrentPeriodUsage` response into Koto `SubscriptionWindow[]`.
 */
export function mapCursorUsageResponseToWindows(
  response: CursorUsageResponsePayload,
): SubscriptionWindow[] {
  const planUsage = response.planUsage;
  if (planUsage === undefined) {
    return [];
  }

  const endMs = parseTimestampMs(response.billingCycleEnd);
  const startMs = parseTimestampMs(response.billingCycleStart);
  const reset = endMs !== undefined ? resetTime(endMs / 1000) : {};
  const windowDurationMins =
    reset.resetsAt !== undefined && endMs !== undefined && startMs !== undefined && endMs > startMs
      ? Math.round((endMs - startMs) / 60_000)
      : 0;

  const windows: SubscriptionWindow[] = [];
  for (const { id, group } of CURSOR_USAGE_WINDOW_DEFS) {
    const usedPercent = planUsage[id];
    if (typeof usedPercent !== "number" || !Number.isFinite(usedPercent)) {
      continue;
    }
    windows.push({
      id,
      group,
      usedPercent: clampPercent(usedPercent),
      ...(windowDurationMins > 0 ? { windowDurationMins } : {}),
      ...reset,
    });
  }
  return windows;
}

function normalizeEndpoint(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function parseCursorUsageResponse(raw: unknown): CursorUsageResponsePayload {
  const rec = asRecord(raw);
  if (rec === null) {
    return {};
  }
  const rawPlan = asRecord(rec.planUsage);
  const planUsage: CursorUsagePlanPayload | undefined =
    rawPlan !== null
      ? {
          ...(typeof rawPlan.totalPercentUsed === "number"
            ? { totalPercentUsed: rawPlan.totalPercentUsed }
            : {}),
          ...(typeof rawPlan.autoPercentUsed === "number"
            ? { autoPercentUsed: rawPlan.autoPercentUsed }
            : {}),
          ...(typeof rawPlan.apiPercentUsed === "number"
            ? { apiPercentUsed: rawPlan.apiPercentUsed }
            : {}),
        }
      : undefined;

  return {
    ...(typeof rec.billingCycleStart === "string" || typeof rec.billingCycleStart === "number"
      ? { billingCycleStart: rec.billingCycleStart }
      : {}),
    ...(typeof rec.billingCycleEnd === "string" || typeof rec.billingCycleEnd === "number"
      ? { billingCycleEnd: rec.billingCycleEnd }
      : {}),
    ...(planUsage !== undefined ? { planUsage } : {}),
  };
}

export interface ReadCursorSubscriptionUsageOptions {
  readonly authToken?: string;
  readonly apiKey?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly apiEndpoint?: string;
  readonly exchangeEndpoint?: string;
  readonly fetchFn?: typeof fetch;
  readonly timeoutMs?: number;
}

async function postJson(
  fetchFn: typeof fetch,
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<unknown> {
  const response = await fetchFn(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...headers,
    },
    body: "{}",
    signal,
  });
  if (!response.ok) {
    throw new Error(`Cursor usage request to ${url} failed with HTTP ${response.status}.`);
  }
  return (await response.json()) as unknown;
}

/**
 * Reads Grok Build / Cursor current-period subscription usage via
 * `POST /auth/exchange_user_api_key` (when using an API key) +
 * `POST /aiserver.v1.DashboardService/GetCurrentPeriodUsage`.
 *
 * Returns `null` when usage is unsupported (no credentials, custom endpoint without auth token,
 * or empty planUsage), and throws on network/HTTP errors.
 */
export async function readCursorSubscriptionUsage(
  options: ReadCursorSubscriptionUsageOptions,
): Promise<SubscriptionWindow[] | null> {
  const env = options.env ?? process.env;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? CURSOR_USAGE_TIMEOUT_MS;

  const endpoint = normalizeEndpoint(
    options.apiEndpoint?.trim() ||
      env.CURSOR_API_ENDPOINT?.trim() ||
      DEFAULT_CURSOR_USAGE_API_ENDPOINT,
  );
  const exchangeEndpoint = normalizeEndpoint(
    options.exchangeEndpoint?.trim() || DEFAULT_CURSOR_USAGE_API_ENDPOINT,
  );

  let token = options.authToken?.trim() || env.CURSOR_AUTH_TOKEN?.trim() || undefined;
  const apiKey = options.apiKey?.trim() || undefined;

  if (token === undefined && apiKey !== undefined) {
    if (endpoint !== exchangeEndpoint) {
      return null;
    }
  }
  if (token === undefined && apiKey === undefined) {
    return null;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);

  try {
    if (token === undefined && apiKey !== undefined) {
      const exchanged = asRecord(
        await postJson(
          fetchFn,
          `${exchangeEndpoint}/auth/exchange_user_api_key`,
          { authorization: `Bearer ${apiKey}` },
          controller.signal,
        ),
      );
      const accessToken =
        typeof exchanged?.accessToken === "string" ? exchanged.accessToken.trim() : "";
      if (accessToken.length === 0) {
        throw new Error("Cursor /auth/exchange_user_api_key returned an empty accessToken.");
      }
      token = accessToken;
    }

    const rawUsage = await postJson(
      fetchFn,
      `${endpoint}/aiserver.v1.DashboardService/GetCurrentPeriodUsage`,
      {
        authorization: `Bearer ${token}`,
        "connect-protocol-version": "1",
        "x-cursor-client-type": "cli",
      },
      controller.signal,
    );
    const windows = mapCursorUsageResponseToWindows(parseCursorUsageResponse(rawUsage));
    return windows.length > 0 ? windows : null;
  } finally {
    clearTimeout(timer);
  }
}
