import { describe, expect, it } from "vitest";
import {
  ephemeralFrameSchema,
  eventFrameSchema,
  helloAckFrameSchema,
  helloFrameSchema,
  kotoErrorCodeSchema,
  kotoErrorSchema,
  PROTOCOL_VERSION,
  reqFrameSchema,
  resFrameSchema,
  subFrameSchema,
  unsubFrameSchema,
  wireFrameSchema,
} from "./index.ts";

describe("@koto/protocol wire frames and KotoError", () => {
  it("parses KotoError with required fields and optional structured details", () => {
    const parsed = kotoErrorSchema.parse({
      code: "protocol_incompatible",
      message: "Client protocol version 2 is not supported",
      retryable: false,
      details: {
        supportedVersion: 1,
        receivedVersion: 2,
        upgradeRequired: true,
        tags: ["handshake", "version"],
      },
    });

    expect(parsed.code).toBe("protocol_incompatible");
    expect(parsed.retryable).toBe(false);
    expect(parsed.details?.supportedVersion).toBe(1);
  });

  it("includes all core v1 error codes and rejects unknown or empty messages", () => {
    for (const code of [
      "protocol_incompatible",
      "protocol_error",
      "slow_consumer",
      "resync_required",
      "machine_disconnected",
      "already_resolved",
      "unauthorized",
      "forbidden",
      "not_found",
      "invalid_request",
      "timeout",
      "rate_limited",
      "conflict",
      "internal_error",
    ]) {
      expect(kotoErrorCodeSchema.parse(code)).toBe(code);
    }

    expect(() =>
      kotoErrorSchema.parse({
        code: "not_a_known_code",
        message: "bad",
        retryable: false,
      }),
    ).toThrow();

    expect(() =>
      kotoErrorSchema.parse({
        code: "internal_error",
        message: "",
        retryable: true,
      }),
    ).toThrow();
  });

  it("parses hello and hello_ack handshake frames with version and capabilities", () => {
    const hello = wireFrameSchema.parse({
      type: "hello",
      protocolVersion: PROTOCOL_VERSION,
      role: "client",
      capabilities: ["stream-mux", "local-loopback"],
      deviceId: "mac-studio-01",
    });
    expect(hello.type).toBe("hello");

    const ack = wireFrameSchema.parse({
      type: "hello_ack",
      protocolVersion: PROTOCOL_VERSION,
      role: "hub",
      capabilities: ["stream-mux"],
      epochId: "epoch-2026-01",
      heartbeatIntervalMs: 15000,
    });
    expect(ack.type).toBe("hello_ack");

    const rejectedAck = helloAckFrameSchema.parse({
      type: "hello_ack",
      protocolVersion: PROTOCOL_VERSION,
      role: "hub",
      capabilities: [],
      epochId: "epoch-2026-01",
      error: {
        code: "protocol_incompatible",
        message: "Upgrade required",
        retryable: false,
      },
    });
    expect(rejectedAck.error?.code).toBe("protocol_incompatible");
  });

  it("parses req and res frames and enforces ok/error/result invariants", () => {
    const req = reqFrameSchema.parse({
      type: "req",
      id: "req-1",
      method: "session.create",
      params: { projectId: "proj-1", worktree: true },
      clientActionId: "550e8400-e29b-41d4-a716-446655440000",
      channel: "control",
    });
    expect(req.method).toBe("session.create");

    const okRes = resFrameSchema.parse({
      type: "res",
      id: "req-1",
      ok: true,
      result: { sessionId: "sess-1", count: 3, nullable: null },
    });
    expect(okRes.ok).toBe(true);

    const errRes = resFrameSchema.parse({
      type: "res",
      id: "req-1",
      ok: false,
      error: {
        code: "machine_disconnected",
        message: "Target machine went offline",
        retryable: true,
      },
    });
    expect(errRes.ok).toBe(false);

    // ok: false without error must fail
    expect(() =>
      resFrameSchema.parse({
        type: "res",
        id: "req-1",
        ok: false,
      }),
    ).toThrow();

    // ok: true with error must fail
    expect(() =>
      resFrameSchema.parse({
        type: "res",
        id: "req-1",
        ok: true,
        error: {
          code: "internal_error",
          message: "should not be here",
          retryable: false,
        },
      }),
    ).toThrow();

    // ok: false with result must fail
    expect(() =>
      resFrameSchema.parse({
        type: "res",
        id: "req-1",
        ok: false,
        result: { unexpected: true },
        error: {
          code: "invalid_request",
          message: "bad",
          retryable: false,
        },
      }),
    ).toThrow();
  });

  it("parses sub, unsub, event, and ephemeral frames with boundary checks", () => {
    const sub = subFrameSchema.parse({
      type: "sub",
      id: "sub-1",
      channel: "events",
      afterSeq: 0,
      epochId: "epoch-1",
      excludeMachineIds: ["machine-local"],
    });
    expect(sub.excludeMachineIds).toEqual(["machine-local"]);

    const unsub = unsubFrameSchema.parse({
      type: "unsub",
      id: "sub-1",
      channel: "events",
    });
    expect(unsub.type).toBe("unsub");

    const event = eventFrameSchema.parse({
      type: "event",
      channel: "session:sess-1",
      event: "message.committed",
      seq: 42,
      epochId: "epoch-1",
      timestamp: "2026-12-10T12:00:00.000Z",
      payload: { text: "hello", tokens: 12 },
      clientActionId: "550e8400-e29b-41d4-a716-446655440000",
    });
    expect(event.seq).toBe(42);

    const ephemeral = ephemeralFrameSchema.parse({
      type: "ephemeral",
      channel: "session:sess-1",
      event: "token.delta",
      payload: { delta: "world" },
      chunkIndex: 0,
    });
    expect(ephemeral.chunkIndex).toBe(0);

    // Boundary rejections
    expect(() =>
      helloFrameSchema.parse({
        type: "hello",
        protocolVersion: 0,
        role: "client",
        capabilities: [],
      }),
    ).toThrow();

    expect(() =>
      subFrameSchema.parse({
        type: "sub",
        id: "sub-1",
        channel: "events",
        afterSeq: -1,
      }),
    ).toThrow();

    expect(() =>
      eventFrameSchema.parse({
        type: "event",
        channel: "events",
        event: "session.updated",
        seq: -1,
        epochId: "epoch-1",
        timestamp: "2026-12-10T12:00:00.000Z",
        payload: {},
      }),
    ).toThrow();

    expect(() =>
      eventFrameSchema.parse({
        type: "event",
        channel: "events",
        event: "session.updated",
        seq: 1,
        epochId: "epoch-1",
        timestamp: "not-a-timestamp",
        payload: {},
      }),
    ).toThrow();

    expect(() =>
      wireFrameSchema.parse({
        type: "unknown_frame",
      }),
    ).toThrow();
  });
});
