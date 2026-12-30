import type { KotoError } from "@koto/protocol";
import { createKotoError, KotoTransportError } from "./errors.ts";
import type { FrameChannelCloseEvent } from "./frame-channel.ts";

export type TransportCloseCategory =
  | "normal"
  | "network_lost"
  | "auth_rejected"
  | "protocol_error"
  | "capacity_shed";

export interface TransportCloseEvent {
  readonly category: TransportCloseCategory;
  readonly retryable: boolean;
  readonly initiatedBy: "local" | "remote";
  readonly code?: number;
  readonly reason?: string;
  readonly error?: KotoError;
}

export interface BackoffOptions {
  readonly initialDelayMs?: number;
  readonly maxDelayMs?: number;
  readonly multiplier?: number;
  /**
   * Fraction of the computed exponential delay randomized as jitter, in `[0, 1]`.
   * - `0`: no jitter (deterministic exponential)
   * - `0.5` (default): equal jitter in `[base * 0.5, base]`
   * - `1`: full jitter in `[0, base]`
   */
  readonly jitterRatio?: number;
  /** Maximum reconnect attempts before giving up; `undefined` means unlimited. */
  readonly maxAttempts?: number;
  /** Injectable PRNG in `[0, 1]` for deterministic tests; defaults to `Math.random`. */
  readonly random?: () => number;
}

export const DEFAULT_BACKOFF_INITIAL_DELAY_MS = 1_000;
export const DEFAULT_BACKOFF_MAX_DELAY_MS = 30_000;
export const DEFAULT_BACKOFF_MULTIPLIER = 2;
export const DEFAULT_BACKOFF_JITTER_RATIO = 0.5;

export function computeBackoffDelay(
  attempt: number,
  options?: BackoffOptions,
  category?: TransportCloseCategory,
): number {
  const safeAttempt = Math.max(0, Math.floor(attempt));
  const initialDelayMs = options?.initialDelayMs ?? DEFAULT_BACKOFF_INITIAL_DELAY_MS;
  // Leave room for a handshake and the first read after connectivity returns.
  // Retain the longer curve for server throttling and explicit overrides.
  const maxDelayMs =
    options?.maxDelayMs ??
    (category === "network_lost" ? Math.max(initialDelayMs, 2_000) : DEFAULT_BACKOFF_MAX_DELAY_MS);
  const multiplier = options?.multiplier ?? DEFAULT_BACKOFF_MULTIPLIER;
  const jitterRatio = options?.jitterRatio ?? DEFAULT_BACKOFF_JITTER_RATIO;
  const random = options?.random ?? Math.random;

  if (!Number.isFinite(initialDelayMs) || initialDelayMs <= 0) {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `backoff.initialDelayMs must be positive, got ${initialDelayMs}`,
        false,
      ),
    );
  }
  if (!Number.isFinite(maxDelayMs) || maxDelayMs < initialDelayMs) {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `backoff.maxDelayMs (${maxDelayMs}) must be >= initialDelayMs (${initialDelayMs})`,
        false,
      ),
    );
  }
  if (!Number.isFinite(multiplier) || multiplier < 1) {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `backoff.multiplier must be >= 1, got ${multiplier}`,
        false,
      ),
    );
  }
  if (!Number.isFinite(jitterRatio) || jitterRatio < 0 || jitterRatio > 1) {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `backoff.jitterRatio must be in [0, 1], got ${jitterRatio}`,
        false,
      ),
    );
  }

  const categoryScale = category === "capacity_shed" ? 2 : 1;
  const baseDelay = Math.min(
    maxDelayMs,
    initialDelayMs * multiplier ** safeAttempt * categoryScale,
  );
  const floorDelay = baseDelay * (1 - jitterRatio);
  const clampedSample = Math.min(1, Math.max(0, random()));
  return Math.round(floorDelay + clampedSample * (baseDelay - floorDelay));
}

export function classifyKotoError(error: KotoError): {
  readonly category: TransportCloseCategory;
  readonly retryable: boolean;
} {
  switch (error.code) {
    case "unauthorized":
    case "forbidden":
      return { category: "auth_rejected", retryable: false };
    case "protocol_incompatible":
    case "protocol_error":
    case "invalid_request":
      return { category: "protocol_error", retryable: false };
    case "rate_limited":
      return { category: "capacity_shed", retryable: true };
    case "slow_consumer":
    case "machine_disconnected":
    case "timeout":
    case "internal_error":
      return { category: "network_lost", retryable: error.retryable };
    default:
      return {
        category: error.retryable ? "network_lost" : "protocol_error",
        retryable: error.retryable,
      };
  }
}

export function classifyCloseEvent(event: FrameChannelCloseEvent): TransportCloseEvent {
  const base = {
    initiatedBy: event.initiatedBy,
    ...(event.code !== undefined ? { code: event.code } : {}),
    ...(event.reason !== undefined ? { reason: event.reason } : {}),
    ...(event.error !== undefined ? { error: event.error } : {}),
  };

  if (event.error !== undefined) {
    const classified = classifyKotoError(event.error);
    return {
      ...base,
      category: classified.category,
      retryable: classified.retryable,
    };
  }

  if (
    event.initiatedBy === "local" &&
    (event.code === undefined || event.code === 1000 || event.code === 1001)
  ) {
    return { ...base, category: "normal", retryable: false };
  }

  if (event.code === 4001 || event.code === 4003) {
    return { ...base, category: "auth_rejected", retryable: false };
  }

  if (
    event.code === 1002 ||
    event.code === 1003 ||
    event.code === 1008 ||
    event.code === 4002 ||
    event.reason?.includes("protocol_incompatible")
  ) {
    return { ...base, category: "protocol_error", retryable: false };
  }

  if (event.code === 4029) {
    return { ...base, category: "capacity_shed", retryable: true };
  }

  return { ...base, category: "network_lost", retryable: true };
}
