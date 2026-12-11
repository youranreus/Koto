import type { IncomingMessage } from "node:http";
import { isIP } from "node:net";

export interface IpCidrRule {
  readonly raw: string;
  readonly family: 4 | 6;
  readonly network: bigint;
  readonly prefixLength: number;
  readonly mask: bigint;
}

export interface ParsedTrustedProxies {
  readonly valid: readonly IpCidrRule[];
  readonly invalid: readonly string[];
}

export interface ResolvedRequestOrigin {
  readonly directPeerIp: string;
  readonly clientIp: string;
  readonly proto: "http" | "https";
  readonly trustedProxyUsed: boolean;
}

export interface EnrollRateLimiterOptions {
  readonly maxRequestsPerWindow?: number;
  readonly windowMs?: number;
  readonly failureThreshold?: number;
  readonly failureWindowMs?: number;
  readonly circuitOpenMs?: number;
  readonly maxTrackedIps?: number;
}

export interface RateLimitDecision {
  readonly allowed: boolean;
  readonly reason?: "rate_limited" | "circuit_open";
  readonly retryAfterSeconds?: number;
}

const IPV4_BITS = 32n;
const IPV6_BITS = 128n;

export function normalizeIpAddress(raw: string | undefined): string {
  if (raw === undefined) {
    return "unknown";
  }
  let value = raw.trim();
  if (value.startsWith("[") && value.endsWith("]")) {
    value = value.slice(1, -1);
  }
  // Strip IPv6 zone identifier (e.g. fe80::1%en0)
  const zoneIdx = value.indexOf("%");
  if (zoneIdx !== -1) {
    value = value.slice(0, zoneIdx);
  }
  // Unwrap IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 -> 127.0.0.1)
  if (value.toLowerCase().startsWith("::ffff:")) {
    const candidate = value.slice(7);
    if (isIP(candidate) === 4) {
      return candidate;
    }
  }
  return value.toLowerCase();
}

function parseIpv4ToBigInt(ip: string): bigint | null {
  if (isIP(ip) !== 4) {
    return null;
  }
  const parts = ip.split(".");
  if (parts.length !== 4) {
    return null;
  }
  let acc = 0n;
  for (const part of parts) {
    const n = Number(part);
    if (!Number.isInteger(n) || n < 0 || n > 255) {
      return null;
    }
    acc = (acc << 8n) | BigInt(n);
  }
  return acc;
}

function parseIpv6ToBigInt(ip: string): bigint | null {
  if (isIP(ip) !== 6) {
    return null;
  }
  let normalized = ip.toLowerCase();
  // Handle embedded IPv4 suffix (e.g. ::ffff:192.0.2.128)
  const lastColon = normalized.lastIndexOf(":");
  if (lastColon !== -1 && normalized.slice(lastColon + 1).includes(".")) {
    const v4 = parseIpv4ToBigInt(normalized.slice(lastColon + 1));
    if (v4 === null) {
      return null;
    }
    const hi = Number((v4 >> 16n) & 0xffffn).toString(16);
    const lo = Number(v4 & 0xffffn).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) {
    return null;
  }

  const left = halves[0] ? halves[0].split(":").filter((s) => s.length > 0) : [];
  const right = halves[1] ? halves[1].split(":").filter((s) => s.length > 0) : [];

  let groups: string[];
  if (halves.length === 2) {
    const missing = 8 - (left.length + right.length);
    if (missing < 1) {
      return null;
    }
    groups = [...left, ...Array<string>(missing).fill("0"), ...right];
  } else {
    if (left.length !== 8) {
      return null;
    }
    groups = left;
  }

  let acc = 0n;
  for (const group of groups) {
    const val = Number.parseInt(group, 16);
    if (!Number.isInteger(val) || val < 0 || val > 0xffff) {
      return null;
    }
    acc = (acc << 16n) | BigInt(val);
  }
  return acc;
}

function parseIpToBigInt(raw: string): { readonly family: 4 | 6; readonly value: bigint } | null {
  const ip = normalizeIpAddress(raw);
  const v4 = parseIpv4ToBigInt(ip);
  if (v4 !== null) {
    return { family: 4, value: v4 };
  }
  const v6 = parseIpv6ToBigInt(ip);
  if (v6 !== null) {
    return { family: 6, value: v6 };
  }
  return null;
}

function buildMask(totalBits: bigint, prefixLength: number): bigint {
  if (prefixLength === 0) {
    return 0n;
  }
  const shift = totalBits - BigInt(prefixLength);
  const allOnes = (1n << totalBits) - 1n;
  return (allOnes >> shift) << shift;
}

export function parseTrustedProxyRule(rawEntry: string): IpCidrRule | null {
  const trimmed = rawEntry.trim();
  if (trimmed.length === 0) {
    return null;
  }

  const slashIndex = trimmed.indexOf("/");
  const ipPart = slashIndex === -1 ? trimmed : trimmed.slice(0, slashIndex);
  const prefixPart = slashIndex === -1 ? undefined : trimmed.slice(slashIndex + 1);

  const parsedIp = parseIpToBigInt(ipPart);
  if (parsedIp === null) {
    return null;
  }

  const maxPrefix = parsedIp.family === 4 ? 32 : 128;
  let prefixLength = maxPrefix;
  if (prefixPart !== undefined) {
    if (!/^\d+$/.test(prefixPart)) {
      return null;
    }
    prefixLength = Number.parseInt(prefixPart, 10);
    if (!Number.isInteger(prefixLength) || prefixLength < 0 || prefixLength > maxPrefix) {
      return null;
    }
  }

  const totalBits = parsedIp.family === 4 ? IPV4_BITS : IPV6_BITS;
  const mask = buildMask(totalBits, prefixLength);
  return {
    raw: trimmed,
    family: parsedIp.family,
    network: parsedIp.value & mask,
    prefixLength,
    mask,
  };
}

export function parseTrustedProxies(
  input: string | readonly string[] | undefined,
): ParsedTrustedProxies {
  if (input === undefined) {
    return { valid: [], invalid: [] };
  }
  const rawEntries =
    typeof input === "string"
      ? input
          .split(",")
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
      : input.map((item) => item.trim()).filter((item) => item.length > 0);

  const valid: IpCidrRule[] = [];
  const invalid: string[] = [];
  for (const entry of rawEntries) {
    const rule = parseTrustedProxyRule(entry);
    if (rule === null) {
      invalid.push(entry);
    } else {
      valid.push(rule);
    }
  }
  return { valid, invalid };
}

export function isIpTrusted(ip: string | undefined, rules: readonly IpCidrRule[]): boolean {
  if (ip === undefined || rules.length === 0) {
    return false;
  }
  const parsed = parseIpToBigInt(ip);
  if (parsed === null) {
    return false;
  }
  for (const rule of rules) {
    if (rule.family !== parsed.family) {
      continue;
    }
    if ((parsed.value & rule.mask) === rule.network) {
      return true;
    }
  }
  return false;
}

function readSingleHeader(headers: IncomingMessage["headers"], name: string): string | undefined {
  const raw = headers[name];
  if (Array.isArray(raw)) {
    return raw.join(", ");
  }
  return raw;
}

export function resolveRequestOrigin(
  req: IncomingMessage,
  trustedProxies: readonly IpCidrRule[],
): ResolvedRequestOrigin {
  const directPeerIp = normalizeIpAddress(req.socket?.remoteAddress);
  const socketEncrypted = Boolean((req.socket as { encrypted?: boolean } | undefined)?.encrypted);
  const directProto: "http" | "https" = socketEncrypted ? "https" : "http";

  if (!isIpTrusted(directPeerIp, trustedProxies)) {
    return {
      directPeerIp,
      clientIp: directPeerIp,
      proto: directProto,
      trustedProxyUsed: false,
    };
  }

  let clientIp = directPeerIp;
  const xff = readSingleHeader(req.headers, "x-forwarded-for");
  if (xff !== undefined) {
    const hops = xff
      .split(",")
      .map((item) => normalizeIpAddress(item))
      .filter((item) => parseIpToBigInt(item) !== null);

    // Walk right-to-left skipping intermediate trusted proxies so spoofed client-supplied
    // leftmost entries cannot bypass rate limiting.
    for (let i = hops.length - 1; i >= 0; i -= 1) {
      const hop = hops[i];
      if (hop === undefined) {
        continue;
      }
      clientIp = hop;
      if (!isIpTrusted(hop, trustedProxies)) {
        break;
      }
    }
  }

  let proto: "http" | "https" = directProto;
  const rawProto = readSingleHeader(req.headers, "x-forwarded-proto");
  if (rawProto !== undefined) {
    // Align with right-to-left proxy trust: read the rightmost hop appended by the
    // trusted reverse proxy so a client-spoofed leftmost value cannot downgrade proto.
    const protoEntries = rawProto
      .split(",")
      .map((item) => item.trim().toLowerCase())
      .filter((item) => item.length > 0);
    const rightmostProto = protoEntries[protoEntries.length - 1];
    if (rightmostProto === "http" || rightmostProto === "https") {
      proto = rightmostProto;
    }
  }

  return {
    directPeerIp,
    clientIp,
    proto,
    trustedProxyUsed: true,
  };
}

interface IpRateState {
  requestTimestamps: number[];
  failureTimestamps: number[];
  circuitOpenUntilMs: number;
  lastSeenMs: number;
}

export const DEFAULT_ENROLL_MAX_REQUESTS_PER_WINDOW = 10;
export const DEFAULT_ENROLL_WINDOW_MS = 60_000;
export const DEFAULT_ENROLL_FAILURE_THRESHOLD = 5;
export const DEFAULT_ENROLL_FAILURE_WINDOW_MS = 5 * 60_000;
export const DEFAULT_ENROLL_CIRCUIT_OPEN_MS = 15 * 60_000;

export class EnrollRateLimiter {
  private readonly maxRequestsPerWindow: number;
  private readonly windowMs: number;
  private readonly failureThreshold: number;
  private readonly failureWindowMs: number;
  private readonly circuitOpenMs: number;
  private readonly maxTrackedIps: number;
  private readonly states = new Map<string, IpRateState>();

  constructor(options?: EnrollRateLimiterOptions) {
    this.maxRequestsPerWindow =
      options?.maxRequestsPerWindow ?? DEFAULT_ENROLL_MAX_REQUESTS_PER_WINDOW;
    this.windowMs = options?.windowMs ?? DEFAULT_ENROLL_WINDOW_MS;
    this.failureThreshold = options?.failureThreshold ?? DEFAULT_ENROLL_FAILURE_THRESHOLD;
    this.failureWindowMs = options?.failureWindowMs ?? DEFAULT_ENROLL_FAILURE_WINDOW_MS;
    this.circuitOpenMs = options?.circuitOpenMs ?? DEFAULT_ENROLL_CIRCUIT_OPEN_MS;
    this.maxTrackedIps = options?.maxTrackedIps ?? 10_000;
  }

  consumeRequest(clientIp: string, nowMs: number = Date.now()): RateLimitDecision {
    const state = this.getOrCreateState(clientIp, nowMs);

    if (state.circuitOpenUntilMs > nowMs) {
      const retryAfterSeconds = Math.max(1, Math.ceil((state.circuitOpenUntilMs - nowMs) / 1000));
      return {
        allowed: false,
        reason: "circuit_open",
        retryAfterSeconds,
      };
    }

    const windowStart = nowMs - this.windowMs;
    state.requestTimestamps = state.requestTimestamps.filter((ts) => ts > windowStart);

    if (state.requestTimestamps.length >= this.maxRequestsPerWindow) {
      const oldest = state.requestTimestamps[0] ?? nowMs;
      const retryAfterSeconds = Math.max(1, Math.ceil((oldest + this.windowMs - nowMs) / 1000));
      return {
        allowed: false,
        reason: "rate_limited",
        retryAfterSeconds,
      };
    }

    state.requestTimestamps.push(nowMs);
    state.lastSeenMs = nowMs;
    return { allowed: true };
  }

  recordFailure(clientIp: string, nowMs: number = Date.now()): { readonly circuitOpened: boolean } {
    const state = this.getOrCreateState(clientIp, nowMs);
    const cutoff = nowMs - this.failureWindowMs;
    state.failureTimestamps = state.failureTimestamps.filter((ts) => ts > cutoff);
    state.failureTimestamps.push(nowMs);
    state.lastSeenMs = nowMs;

    if (state.failureTimestamps.length >= this.failureThreshold) {
      state.circuitOpenUntilMs = Math.max(state.circuitOpenUntilMs, nowMs + this.circuitOpenMs);
      state.failureTimestamps = [];
      return { circuitOpened: true };
    }
    return { circuitOpened: false };
  }

  recordSuccess(clientIp: string): void {
    const state = this.states.get(clientIp);
    if (state === undefined) {
      return;
    }
    state.failureTimestamps = [];
    state.circuitOpenUntilMs = 0;
  }

  private getOrCreateState(clientIp: string, nowMs: number): IpRateState {
    let state = this.states.get(clientIp);
    if (state !== undefined) {
      return state;
    }
    if (this.states.size >= this.maxTrackedIps) {
      this.evictStale(nowMs);
    }
    state = {
      requestTimestamps: [],
      failureTimestamps: [],
      circuitOpenUntilMs: 0,
      lastSeenMs: nowMs,
    };
    this.states.set(clientIp, state);
    return state;
  }

  private evictStale(nowMs: number): void {
    const staleThreshold =
      nowMs - Math.max(this.windowMs, this.failureWindowMs, this.circuitOpenMs);
    for (const [ip, st] of this.states) {
      if (st.lastSeenMs < staleThreshold && st.circuitOpenUntilMs <= nowMs) {
        this.states.delete(ip);
      }
    }
    // If still at cap, drop oldest insertion entry
    if (this.states.size >= this.maxTrackedIps) {
      const oldestKey = this.states.keys().next().value;
      if (oldestKey !== undefined) {
        this.states.delete(oldestKey);
      }
    }
  }
}
