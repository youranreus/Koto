import { describe, expect, it } from "vitest";
import {
  assertLoopbackUrl,
  extractBearerToken,
  isLoopbackAddress,
  timingSafeTokenEqual,
  validateOrigin,
} from "./auth.ts";
import { classifyCloseEvent, computeBackoffDelay } from "./backoff.ts";
import { createKotoError } from "./errors.ts";
import { createInMemoryDuplexPair, type FrameChannel, type RawFrame } from "./frame-channel.ts";
import {
  composeSecurityDecorators,
  passthroughSecurityDecorator,
  type SecurityDecoratorContext,
  type TransportSecurityDecorator,
} from "./security.ts";
import { sanitizeCloseCode } from "./ws-frame-channel.ts";

describe("security decorator seam", () => {
  const sampleContext: SecurityDecoratorContext = {
    adapter: "local-loopback",
    direction: "outbound",
    role: "client",
    isLocal: true,
    endpoint: "ws://127.0.0.1:9000/ws",
  };

  it("returns the same channel instance with passthroughSecurityDecorator", () => {
    const { left } = createInMemoryDuplexPair();
    const wrapped = passthroughSecurityDecorator.wrap(left, sampleContext);
    expect(wrapped).toBe(left);
    left.close();
  });

  it("composes multiple decorators in order over text and binary frames", async () => {
    const { left, right } = createInMemoryDuplexPair();
    const order: string[] = [];

    const makePrefixDecorator = (tag: string): TransportSecurityDecorator => ({
      name: `prefix-${tag}`,
      async wrap(channel: FrameChannel): Promise<FrameChannel> {
        order.push(tag);
        return {
          get state() {
            return channel.state;
          },
          get bufferedBytes() {
            return channel.bufferedBytes ?? 0;
          },
          send(frame: RawFrame) {
            if (frame.kind === "text") {
              return channel.send({ kind: "text", data: `[${tag}]${frame.data}` });
            }
            const prefix = new TextEncoder().encode(`[${tag}]`);
            const merged = new Uint8Array(prefix.byteLength + frame.data.byteLength);
            merged.set(prefix, 0);
            merged.set(frame.data, prefix.byteLength);
            return channel.send({ kind: "binary", data: merged });
          },
          onFrame(listener) {
            return channel.onFrame((frame) => {
              if (frame.kind === "text") {
                listener({ kind: "text", data: frame.data.replace(`[${tag}]`, "") });
              } else {
                const prefixLen = `[${tag}]`.length;
                listener({ kind: "binary", data: frame.data.slice(prefixLen) });
              }
            });
          },
          onClose(listener) {
            return channel.onClose(listener);
          },
          close(options) {
            return channel.close(options);
          },
        };
      },
    });

    const composed = composeSecurityDecorators(makePrefixDecorator("a"), makePrefixDecorator("b"));

    const wrappedLeft = await composed.wrap(left, sampleContext);
    const wrappedRight = await composed.wrap(right, {
      ...sampleContext,
      direction: "inbound",
      role: "machine",
    });

    expect(order).toEqual(["a", "b", "a", "b"]);

    const received: RawFrame[] = [];
    wrappedRight.onFrame((f) => received.push(f));

    await wrappedLeft.send({ kind: "text", data: "hello" });
    await wrappedLeft.send({ kind: "binary", data: new Uint8Array([1, 2, 3]) });

    await new Promise((r) => setTimeout(r, 10));
    expect(received).toHaveLength(2);
    expect(received[0]).toEqual({ kind: "text", data: "hello" });
    expect(received[1]).toEqual({ kind: "binary", data: new Uint8Array([1, 2, 3]) });

    wrappedLeft.close();
  });
});

describe("auth, origin, and loopback helpers", () => {
  it("compares tokens in constant time and rejects empty or mismatched tokens", () => {
    expect(timingSafeTokenEqual("secret-token-123", "secret-token-123")).toBe(true);
    expect(timingSafeTokenEqual("secret-token-123", "secret-token-124")).toBe(false);
    expect(timingSafeTokenEqual("short", "much-longer-token")).toBe(false);
    expect(timingSafeTokenEqual("", "")).toBe(false);
  });

  it("extracts Bearer tokens strictly from Authorization header", () => {
    expect(extractBearerToken("Bearer abc123")).toBe("abc123");
    expect(extractBearerToken("bearer   xyz-789  ")).toBe("xyz-789");
    expect(extractBearerToken("Basic dXNlcjpwYXNz")).toBeNull();
    expect(extractBearerToken("Bearer ")).toBeNull();
    expect(extractBearerToken(undefined)).toBeNull();
  });

  it("enforces Origin allowlist, strict-by-default allowMissingOrigin, and rejects malformed origins", () => {
    const strictDefaultPolicy = {
      allowedOrigins: ["koto://client", "http://127.0.0.1:3000"],
    };
    // Valid exact origins
    expect(validateOrigin("koto://client", strictDefaultPolicy)).toBe(true);
    expect(validateOrigin("KOTO://Client", strictDefaultPolicy)).toBe(true);
    expect(validateOrigin("http://127.0.0.1:3000", strictDefaultPolicy)).toBe(true);
    expect(validateOrigin("https://evil.example", strictDefaultPolicy)).toBe(false);
    expect(validateOrigin("null", strictDefaultPolicy)).toBe(false);

    // Strict-by-default: missing Origin is rejected unless allowMissingOrigin: true
    expect(validateOrigin(undefined, strictDefaultPolicy)).toBe(false);
    expect(
      validateOrigin(undefined, { allowedOrigins: ["koto://client"], allowMissingOrigin: false }),
    ).toBe(false);
    expect(
      validateOrigin(undefined, { allowedOrigins: ["koto://client"], allowMissingOrigin: true }),
    ).toBe(true);
    expect(
      validateOrigin("https://evil.example", {
        allowedOrigins: ["koto://client"],
        allowMissingOrigin: true,
      }),
    ).toBe(false);

    // Malformed HTTP/HTTPS origins with paths, queries, fragments, userinfo, or whitespace
    expect(validateOrigin("http://127.0.0.1:3000/evil", strictDefaultPolicy)).toBe(false);
    expect(validateOrigin("http://127.0.0.1:3000/", strictDefaultPolicy)).toBe(false);
    expect(validateOrigin("http://127.0.0.1:3000?foo=bar", strictDefaultPolicy)).toBe(false);
    expect(validateOrigin("http://127.0.0.1:3000#frag", strictDefaultPolicy)).toBe(false);
    expect(validateOrigin("http://user:pass@127.0.0.1:3000", strictDefaultPolicy)).toBe(false);
    expect(validateOrigin("http://127.0.0.1:3000 extra", strictDefaultPolicy)).toBe(false);

    // Malformed custom-scheme origins with paths, queries, fragments, userinfo, or whitespace
    expect(validateOrigin("koto://client/evil", strictDefaultPolicy)).toBe(false);
    expect(validateOrigin("koto://client/", strictDefaultPolicy)).toBe(false);
    expect(validateOrigin("koto://client?x=1", strictDefaultPolicy)).toBe(false);
    expect(validateOrigin("koto://client#frag", strictDefaultPolicy)).toBe(false);
    expect(validateOrigin("koto://user@client", strictDefaultPolicy)).toBe(false);
    expect(validateOrigin("koto://client extra", strictDefaultPolicy)).toBe(false);
  });

  it("validates strict 127.0.0.1 loopback URLs and remote addresses", () => {
    expect(assertLoopbackUrl("ws://127.0.0.1:8787/ws").hostname).toBe("127.0.0.1");
    expect(() => assertLoopbackUrl("ws://localhost:8787/ws")).toThrow();
    expect(() => assertLoopbackUrl("ws://192.168.1.10:8787/ws")).toThrow();
    expect(() => assertLoopbackUrl("wss://127.0.0.1:8787/ws")).toThrow();

    expect(isLoopbackAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackAddress("::1")).toBe(true);
    expect(isLoopbackAddress("10.0.0.2")).toBe(false);
    expect(isLoopbackAddress(undefined)).toBe(false);
  });
});

describe("backoff and close classification", () => {
  it("bounds the retry wait on a lost network without shortening server overload backoff", () => {
    const noJitter = { jitterRatio: 0 };
    expect(computeBackoffDelay(12, noJitter, "network_lost")).toBe(2000);
    expect(computeBackoffDelay(12, noJitter, "capacity_shed")).toBe(30_000);
    expect(computeBackoffDelay(12, { ...noJitter, maxDelayMs: 8000 }, "network_lost")).toBe(8000);
  });

  it("computes bounded exponential backoff with deterministic jitter", () => {
    // No jitter: exact exponential progression capped at maxDelayMs
    expect(
      computeBackoffDelay(0, {
        initialDelayMs: 100,
        maxDelayMs: 500,
        multiplier: 2,
        jitterRatio: 0,
      }),
    ).toBe(100);
    expect(
      computeBackoffDelay(1, {
        initialDelayMs: 100,
        maxDelayMs: 500,
        multiplier: 2,
        jitterRatio: 0,
      }),
    ).toBe(200);
    expect(
      computeBackoffDelay(2, {
        initialDelayMs: 100,
        maxDelayMs: 500,
        multiplier: 2,
        jitterRatio: 0,
      }),
    ).toBe(400);
    expect(
      computeBackoffDelay(3, {
        initialDelayMs: 100,
        maxDelayMs: 500,
        multiplier: 2,
        jitterRatio: 0,
      }),
    ).toBe(500);

    // Equal jitter (0.5): [base * 0.5, base]
    expect(
      computeBackoffDelay(1, {
        initialDelayMs: 100,
        maxDelayMs: 500,
        multiplier: 2,
        jitterRatio: 0.5,
        random: () => 0,
      }),
    ).toBe(100);
    expect(
      computeBackoffDelay(1, {
        initialDelayMs: 100,
        maxDelayMs: 500,
        multiplier: 2,
        jitterRatio: 0.5,
        random: () => 1,
      }),
    ).toBe(200);

    // Full jitter (1.0): [0, base]
    expect(
      computeBackoffDelay(1, {
        initialDelayMs: 100,
        maxDelayMs: 500,
        multiplier: 2,
        jitterRatio: 1,
        random: () => 0.25,
      }),
    ).toBe(50);
  });

  it("classifies transport close events into retryable vs non-retryable categories", () => {
    expect(classifyCloseEvent({ initiatedBy: "local", code: 1000 })).toMatchObject({
      category: "normal",
      retryable: false,
    });

    expect(classifyCloseEvent({ initiatedBy: "remote", code: 1006 })).toMatchObject({
      category: "network_lost",
      retryable: true,
    });

    expect(classifyCloseEvent({ initiatedBy: "remote", code: 4008 })).toMatchObject({
      category: "network_lost",
      retryable: true,
    });

    expect(
      classifyCloseEvent({
        initiatedBy: "remote",
        code: 1008,
        error: createKotoError("protocol_incompatible", "Major mismatch", false),
      }),
    ).toMatchObject({
      category: "protocol_error",
      retryable: false,
    });

    expect(
      classifyCloseEvent({
        initiatedBy: "remote",
        code: 4001,
        error: createKotoError("unauthorized", "Bad token", false),
      }),
    ).toMatchObject({
      category: "auth_rejected",
      retryable: false,
    });

    expect(
      classifyCloseEvent({
        initiatedBy: "remote",
        error: createKotoError("rate_limited", "Busy", true),
      }),
    ).toMatchObject({
      category: "capacity_shed",
      retryable: true,
    });

    // Local slow_consumer and heartbeat_timeout closes MUST remain retryable so WssOutboundAdapter reconnects
    expect(
      classifyCloseEvent({
        initiatedBy: "local",
        code: 4008,
        reason: "slow_consumer",
        error: createKotoError("slow_consumer", "Buffer exceeded 8 MiB", true),
      }),
    ).toMatchObject({
      category: "network_lost",
      retryable: true,
    });

    expect(
      classifyCloseEvent({
        initiatedBy: "local",
        code: 4000,
        reason: "heartbeat_timeout",
        error: createKotoError("timeout", "Missed 3 heartbeats", true),
      }),
    ).toMatchObject({
      category: "network_lost",
      retryable: true,
    });

    // Local protocol_error remains non-retryable
    expect(
      classifyCloseEvent({
        initiatedBy: "local",
        code: 4002,
        reason: "protocol_error",
        error: createKotoError("protocol_error", "Malformed frame", false),
      }),
    ).toMatchObject({
      category: "protocol_error",
      retryable: false,
    });
  });

  it("sanitizes WebSocket close codes according to RFC 6455 sendable ranges", () => {
    const validCodes = [
      1000, 1001, 1002, 1003, 1007, 1008, 1009, 1010, 1011, 1012, 1013, 1014, 3000, 4008, 4999,
    ];
    for (const code of validCodes) {
      expect(sanitizeCloseCode(code)).toBe(code);
    }

    const invalidCodes = [
      undefined,
      0,
      999,
      1004,
      1005,
      1006,
      1015,
      1016,
      2999,
      5000,
      Number.NaN,
      1008.5,
    ];
    for (const code of invalidCodes) {
      expect(sanitizeCloseCode(code)).toBe(1000);
    }
  });
});
