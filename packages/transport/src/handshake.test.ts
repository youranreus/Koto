import { describe, expect, it } from "vitest";
import { isKotoTransportError } from "./errors.ts";
import { createInMemoryDuplexPair } from "./frame-channel.ts";
import {
  negotiateCapabilities,
  performClientHandshake,
  performServerHandshake,
} from "./handshake.ts";

describe("hello / hello_ack handshake negotiation", () => {
  it("negotiates protocolVersion and capabilities intersection cleanly", async () => {
    const { left, right } = createInMemoryDuplexPair();

    const [clientResult, serverResult] = await Promise.all([
      performClientHandshake(left, {
        role: "machine",
        capabilities: ["stream_mux", "pty_binary", "future_cap", "stream_mux"],
        deviceId: "machine-macbook",
        epochId: "machine-epoch-1",
      }),
      performServerHandshake(right, {
        role: "hub",
        epochId: "hub-epoch-42",
        capabilities: ["pty_binary", "stream_mux", "hub_only_cap"],
        allowedPeerRoles: ["machine", "client"],
        heartbeatIntervalMs: 10_000,
      }),
    ]);

    expect(clientResult).toEqual({
      protocolVersion: 1,
      localRole: "machine",
      peerRole: "hub",
      localCapabilities: ["stream_mux", "pty_binary", "future_cap"],
      peerCapabilities: ["stream_mux", "pty_binary"],
      negotiatedCapabilities: ["stream_mux", "pty_binary"],
      epochId: "hub-epoch-42",
      heartbeatIntervalMs: 10_000,
    });

    expect(serverResult).toEqual({
      protocolVersion: 1,
      localRole: "hub",
      peerRole: "machine",
      localCapabilities: ["pty_binary", "stream_mux", "hub_only_cap"],
      peerCapabilities: ["stream_mux", "pty_binary", "future_cap"],
      negotiatedCapabilities: ["stream_mux", "pty_binary"],
      peerDeviceId: "machine-macbook",
      peerEpochId: "machine-epoch-1",
      epochId: "hub-epoch-42",
      heartbeatIntervalMs: 10_000,
    });

    expect(negotiateCapabilities(["a", "b", "c"], ["c", "a", "d"])).toEqual(["a", "c"]);

    left.close();
  });

  it("rejects major protocolVersion mismatch with non-retryable protocol_incompatible", async () => {
    const { left, right } = createInMemoryDuplexPair();

    const [clientOutcome, serverOutcome] = await Promise.allSettled([
      performClientHandshake(left, {
        role: "machine",
        protocolVersion: 2,
        capabilities: ["stream_mux"],
      }),
      performServerHandshake(right, {
        role: "hub",
        protocolVersion: 1,
        epochId: "hub-epoch-1",
        capabilities: ["stream_mux"],
      }),
    ]);

    expect(clientOutcome.status).toBe("rejected");
    expect(serverOutcome.status).toBe("rejected");

    if (clientOutcome.status === "rejected") {
      expect(isKotoTransportError(clientOutcome.reason)).toBe(true);
      if (isKotoTransportError(clientOutcome.reason)) {
        expect(clientOutcome.reason.code).toBe("protocol_incompatible");
        expect(clientOutcome.reason.retryable).toBe(false);
        expect(clientOutcome.reason.details).toMatchObject({
          peerProtocolVersion: 2,
          supportedProtocolVersion: 1,
        });
      }
    }

    expect(left.state).toBe("closed");
    expect(right.state).toBe("closed");
  });

  it("rejects malformed or binary first frames as non-retryable protocol_error", async () => {
    const { left, right } = createInMemoryDuplexPair();

    const serverPromise = performServerHandshake(right, {
      role: "hub",
      epochId: "hub-epoch-1",
      capabilities: [],
    });

    await left.send({ kind: "binary", data: new Uint8Array([0x01, 0x02]) });

    await expect(serverPromise).rejects.toMatchObject({
      code: "protocol_error",
      retryable: false,
    });
    expect(right.state).toBe("closed");
  });

  it("rejects disallowed peer roles with non-retryable forbidden error", async () => {
    const { left, right } = createInMemoryDuplexPair();

    const [clientOutcome, serverOutcome] = await Promise.allSettled([
      performClientHandshake(left, {
        role: "hub",
        capabilities: [],
      }),
      performServerHandshake(right, {
        role: "machine",
        epochId: "machine-epoch-1",
        allowedPeerRoles: ["client"],
      }),
    ]);

    expect(clientOutcome.status).toBe("rejected");
    expect(serverOutcome.status).toBe("rejected");
    if (clientOutcome.status === "rejected" && isKotoTransportError(clientOutcome.reason)) {
      expect(clientOutcome.reason.code).toBe("forbidden");
      expect(clientOutcome.reason.retryable).toBe(false);
    }
  });

  it("times out cleanly when peer never replies to hello", async () => {
    const { left } = createInMemoryDuplexPair();

    await expect(
      performClientHandshake(left, {
        role: "client",
        capabilities: [],
        timeoutMs: 30,
      }),
    ).rejects.toMatchObject({
      code: "timeout",
      retryable: true,
    });

    expect(left.state).toBe("closed");
  });
});
