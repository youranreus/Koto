import type { IncomingMessage } from "node:http";
import { describe, expect, it } from "vitest";
import {
  EnrollRateLimiter,
  isIpTrusted,
  parseTrustedProxies,
  resolveRequestOrigin,
} from "./network-security.ts";

function fakeRequest(options: {
  remoteAddress?: string;
  headers?: Record<string, string | string[] | undefined>;
  encrypted?: boolean;
}): IncomingMessage {
  return {
    socket: {
      remoteAddress: options.remoteAddress,
      encrypted: options.encrypted ?? false,
    },
    headers: options.headers ?? {},
  } as unknown as IncomingMessage;
}

describe("KOTO_TRUSTED_PROXIES parsing and header spoofing protection", () => {
  it("parses IPv4, IPv6, and CIDR ranges and rejects malformed entries", () => {
    const parsed = parseTrustedProxies("127.0.0.1, ::1, 172.16.0.0/12, fc00::/7, bad-cidr/999");
    expect(parsed.valid).toHaveLength(4);
    expect(parsed.invalid).toEqual(["bad-cidr/999"]);

    expect(isIpTrusted("127.0.0.1", parsed.valid)).toBe(true);
    expect(isIpTrusted("::ffff:127.0.0.1", parsed.valid)).toBe(true);
    expect(isIpTrusted("::1", parsed.valid)).toBe(true);
    expect(isIpTrusted("172.20.0.5", parsed.valid)).toBe(true);
    expect(isIpTrusted("172.32.0.1", parsed.valid)).toBe(false);
    expect(isIpTrusted("fd12:3456::1", parsed.valid)).toBe(true);
    expect(isIpTrusted("203.0.113.10", parsed.valid)).toBe(false);
  });

  it("ignores X-Forwarded-For and X-Forwarded-Proto when direct peer is NOT in KOTO_TRUSTED_PROXIES", () => {
    const trusted = parseTrustedProxies("10.0.0.1").valid;
    const req = fakeRequest({
      remoteAddress: "203.0.113.55",
      headers: {
        "x-forwarded-for": "198.51.100.77",
        "x-forwarded-proto": "https",
      },
    });

    const origin = resolveRequestOrigin(req, trusted);
    expect(origin.clientIp).toBe("203.0.113.55");
    expect(origin.proto).toBe("http");
    expect(origin.trustedProxyUsed).toBe(false);
  });

  it("trusts X-Forwarded-For (right-to-left) and X-Forwarded-Proto ONLY when direct peer IS trusted", () => {
    const trusted = parseTrustedProxies("127.0.0.1, 172.16.0.0/12").valid;

    // Attacker sends spoofed XFF "1.2.3.4", Caddy appends real client "198.51.100.42"
    const req = fakeRequest({
      remoteAddress: "::ffff:127.0.0.1",
      headers: {
        "x-forwarded-for": "1.2.3.4, 198.51.100.42, 172.18.0.2",
        "x-forwarded-proto": "https",
      },
    });

    const origin = resolveRequestOrigin(req, trusted);
    expect(origin.clientIp).toBe("198.51.100.42");
    expect(origin.proto).toBe("https");
    expect(origin.trustedProxyUsed).toBe(true);
  });

  it("ignores invalid X-Forwarded-Proto values even from trusted proxies", () => {
    const trusted = parseTrustedProxies("127.0.0.1").valid;
    const req = fakeRequest({
      remoteAddress: "127.0.0.1",
      headers: {
        "x-forwarded-for": "198.51.100.8",
        "x-forwarded-proto": "javascript:alert(1)",
      },
    });

    const origin = resolveRequestOrigin(req, trusted);
    expect(origin.clientIp).toBe("198.51.100.8");
    expect(origin.proto).toBe("http");
  });

  it("reads rightmost X-Forwarded-Proto hop so spoofed client proto cannot downgrade trusted proxy https", () => {
    const trusted = parseTrustedProxies("127.0.0.1").valid;

    // Client spoofs "http" before trusted proxy appends "https"
    const spoofedDowngrade = fakeRequest({
      remoteAddress: "127.0.0.1",
      headers: {
        "x-forwarded-for": "198.51.100.8",
        "x-forwarded-proto": "http, https",
      },
    });
    expect(resolveRequestOrigin(spoofedDowngrade, trusted).proto).toBe("https");

    // Client spoofs "https" before trusted proxy appends "http"
    const spoofedUpgrade = fakeRequest({
      remoteAddress: "127.0.0.1",
      headers: {
        "x-forwarded-for": "198.51.100.8",
        "x-forwarded-proto": "https, http",
      },
    });
    expect(resolveRequestOrigin(spoofedUpgrade, trusted).proto).toBe("http");

    // Invalid rightmost entry falls back to direct socket proto instead of trusting leftmost entry
    const invalidRightmost = fakeRequest({
      remoteAddress: "127.0.0.1",
      headers: {
        "x-forwarded-for": "198.51.100.8",
        "x-forwarded-proto": "https, javascript:alert(1)",
      },
    });
    expect(resolveRequestOrigin(invalidRightmost, trusted).proto).toBe("http");
  });
});

describe("EnrollRateLimiter (source-IP rate limit + failure circuit breaker)", () => {
  it("enforces per-IP sliding window rate limiting and resets after window", () => {
    const limiter = new EnrollRateLimiter({
      maxRequestsPerWindow: 3,
      windowMs: 10_000,
      failureThreshold: 10,
      circuitOpenMs: 60_000,
    });

    const t0 = 1_700_000_000_000;
    expect(limiter.consumeRequest("198.51.100.1", t0).allowed).toBe(true);
    expect(limiter.consumeRequest("198.51.100.1", t0 + 100).allowed).toBe(true);
    expect(limiter.consumeRequest("198.51.100.1", t0 + 200).allowed).toBe(true);

    const blocked = limiter.consumeRequest("198.51.100.1", t0 + 300);
    expect(blocked.allowed).toBe(false);
    expect(blocked.reason).toBe("rate_limited");
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    // Different IP is unaffected
    expect(limiter.consumeRequest("198.51.100.2", t0 + 300).allowed).toBe(true);

    // Original IP allowed again after sliding window elapses
    expect(limiter.consumeRequest("198.51.100.1", t0 + 10_500).allowed).toBe(true);
  });

  it("opens failure circuit breaker after threshold failures and resets after cooldown or success", () => {
    const limiter = new EnrollRateLimiter({
      maxRequestsPerWindow: 100,
      windowMs: 60_000,
      failureThreshold: 3,
      failureWindowMs: 30_000,
      circuitOpenMs: 60_000,
    });

    const t0 = 1_700_000_000_000;
    limiter.recordFailure("203.0.113.9", t0);
    limiter.recordFailure("203.0.113.9", t0 + 1_000);
    expect(limiter.consumeRequest("203.0.113.9", t0 + 1_500).allowed).toBe(true);

    limiter.recordFailure("203.0.113.9", t0 + 2_000);
    const circuitBlocked = limiter.consumeRequest("203.0.113.9", t0 + 2_500);
    expect(circuitBlocked.allowed).toBe(false);
    expect(circuitBlocked.reason).toBe("circuit_open");
    expect(circuitBlocked.retryAfterSeconds).toBeGreaterThanOrEqual(59);

    // After circuitOpenMs cooldown, IP is allowed again
    expect(limiter.consumeRequest("203.0.113.9", t0 + 63_000).allowed).toBe(true);

    // Success clears prior failure streak
    limiter.recordFailure("203.0.113.10", t0);
    limiter.recordFailure("203.0.113.10", t0 + 500);
    limiter.recordSuccess("203.0.113.10");
    limiter.recordFailure("203.0.113.10", t0 + 1_000);
    expect(limiter.consumeRequest("203.0.113.10", t0 + 1_500).allowed).toBe(true);
  });
});
