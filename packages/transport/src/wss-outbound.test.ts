import type { KotoError } from "@koto/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { TransportCloseEvent } from "./backoff.ts";
import type { TransportConnection } from "./connection.ts";
import { isKotoTransportError } from "./errors.ts";
import {
  type ReconnectScheduledEvent,
  type WssAdapterState,
  WssOutboundAdapter,
  WssServerAdapter,
} from "./wss-outbound.ts";

describe("WssOutboundAdapter & WssServerAdapter", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn !== undefined) {
        await fn();
      }
    }
  });

  it("rejects insecure ws:// for non-loopback endpoints", () => {
    expect(
      () =>
        new WssOutboundAdapter({
          url: "ws://hub.example.com/ws/machine",
          role: "machine",
          token: "secret",
        }),
    ).toThrow(/wss:\/\//);

    expect(
      () =>
        new WssOutboundAdapter({
          url: "ws://hub.example.com/ws/machine",
          allowInsecureLoopbackWs: true,
          role: "machine",
          token: "secret",
        }),
    ).toThrow(/wss:\/\//);

    expect(
      () =>
        new WssOutboundAdapter({
          url: "ws://127.0.0.1:8787/ws/machine",
          role: "machine",
          token: "secret",
        }),
    ).toThrow(/wss:\/\//);
  });

  it("completes hello/hello_ack protocolVersion and capabilities negotiation for Machine and Client roles", async () => {
    const server = new WssServerAdapter({
      path: ["/ws/machine", "/ws/client"],
      auth: { token: "device-bearer-token" },
      handshake: {
        role: "hub",
        epochId: "hub-epoch-100",
        capabilities: ["stream_mux", "pty_binary", "backfill_v1", "hub_only"],
        allowedPeerRoles: ["machine", "client"],
        heartbeatIntervalMs: 10_000,
      },
    });

    const accepted: TransportConnection[] = [];
    server.onConnection((conn) => accepted.push(conn));
    const { port } = await server.listen();
    cleanups.push(() => server.close());

    const machineAdapter = new WssOutboundAdapter({
      url: `ws://127.0.0.1:${port}/ws/machine`,
      allowInsecureLoopbackWs: true,
      role: "machine",
      deviceId: "machine-dev-1",
      epochId: "machine-epoch-7",
      capabilities: ["stream_mux", "backfill_v1", "machine_only"],
      token: "device-bearer-token",
    });
    cleanups.push(() => machineAdapter.close());

    const machineConn = await machineAdapter.connect();
    expect(machineAdapter.state).toBe("connected");
    expect(machineConn.handshake).toMatchObject({
      protocolVersion: 1,
      localRole: "machine",
      peerRole: "hub",
      negotiatedCapabilities: ["stream_mux", "backfill_v1"],
      epochId: "hub-epoch-100",
      heartbeatIntervalMs: 10_000,
    });

    const clientAdapter = new WssOutboundAdapter({
      url: `ws://127.0.0.1:${port}/ws/client`,
      allowInsecureLoopbackWs: true,
      role: "client",
      deviceId: "client-mac-1",
      capabilities: ["stream_mux", "pty_binary"],
      token: "device-bearer-token",
    });
    cleanups.push(() => clientAdapter.close());

    const clientConn = await clientAdapter.connect();
    expect(clientConn.handshake).toMatchObject({
      protocolVersion: 1,
      localRole: "client",
      peerRole: "hub",
      negotiatedCapabilities: ["stream_mux", "pty_binary"],
      epochId: "hub-epoch-100",
    });

    expect(accepted).toHaveLength(2);
    expect(accepted[0]?.handshake?.peerDeviceId).toBe("machine-dev-1");
    expect(accepted[1]?.handshake?.peerDeviceId).toBe("client-mac-1");
  });

  it("stops reconnecting immediately as non-retryable protocol_error on protocol_incompatible", async () => {
    const server = new WssServerAdapter({
      auth: { token: "valid-token" },
      handshake: {
        role: "hub",
        protocolVersion: 1,
        epochId: "hub-epoch-1",
        capabilities: ["stream_mux"],
      },
    });
    const { url } = await server.listen();
    cleanups.push(() => server.close());

    const scheduled: ReconnectScheduledEvent[] = [];
    const disconnects: TransportCloseEvent[] = [];
    const reportedErrors: KotoError[] = [];

    const adapter = new WssOutboundAdapter({
      url,
      allowInsecureLoopbackWs: true,
      role: "machine",
      protocolVersion: 2,
      capabilities: ["stream_mux"],
      token: "valid-token",
      autoReconnect: true,
      backoff: { initialDelayMs: 15, maxDelayMs: 50, jitterRatio: 0 },
    });
    cleanups.push(() => adapter.close());

    adapter.onReconnectScheduled((ev) => scheduled.push(ev));
    adapter.onDisconnect((ev) => disconnects.push(ev));
    adapter.onError((err) => reportedErrors.push(err));

    await expect(adapter.connect()).rejects.toSatisfy((err: unknown) => {
      return (
        isKotoTransportError(err) && err.code === "protocol_incompatible" && err.retryable === false
      );
    });

    // Wait briefly to confirm zero reconnect attempts are scheduled
    await new Promise((r) => setTimeout(r, 60));

    expect(adapter.state).toBe("closed");
    expect(scheduled).toHaveLength(0);
    expect(disconnects).toHaveLength(1);
    expect(disconnects[0]).toMatchObject({
      category: "protocol_error",
      retryable: false,
    });
    expect(reportedErrors[0]?.code).toBe("protocol_incompatible");
    expect(reportedErrors[0]?.retryable).toBe(false);
  });

  it("stops reconnecting immediately on HTTP 401 auth rejection", async () => {
    const server = new WssServerAdapter({
      auth: { token: "good-token" },
      handshake: {
        role: "hub",
        epochId: "hub-epoch-1",
        capabilities: [],
      },
    });
    const { url } = await server.listen();
    cleanups.push(() => server.close());

    const scheduled: ReconnectScheduledEvent[] = [];
    const disconnects: TransportCloseEvent[] = [];

    const adapter = new WssOutboundAdapter({
      url,
      allowInsecureLoopbackWs: true,
      role: "machine",
      token: "revoked-token",
      autoReconnect: true,
      backoff: { initialDelayMs: 15, maxDelayMs: 50, jitterRatio: 0 },
    });
    cleanups.push(() => adapter.close());

    adapter.onReconnectScheduled((ev) => scheduled.push(ev));
    adapter.onDisconnect((ev) => disconnects.push(ev));

    await expect(adapter.connect()).rejects.toMatchObject({
      code: "unauthorized",
      retryable: false,
    });

    await new Promise((r) => setTimeout(r, 50));
    expect(adapter.state).toBe("closed");
    expect(scheduled).toHaveLength(0);
    expect(disconnects[0]).toMatchObject({
      category: "auth_rejected",
      retryable: false,
    });
  });

  it("reconnects with jittered exponential backoff after unexpected disconnect and re-establishes StreamMux", async () => {
    const serverConnections: TransportConnection[] = [];
    const server = new WssServerAdapter({
      auth: { token: "machine-token" },
      handshake: {
        role: "hub",
        epochId: "hub-epoch-2",
        capabilities: ["stream_mux"],
      },
    });
    server.onConnection((conn) => {
      serverConnections.push(conn);
      const mux = conn.createStreamMux({ heartbeat: { enabled: false } });
      mux.onRequest((req) => ({ okMethod: req.method, count: serverConnections.length }));
    });
    const { url } = await server.listen();
    cleanups.push(() => server.close());

    const scheduled: ReconnectScheduledEvent[] = [];
    const states: WssAdapterState[] = [];
    const connections: TransportConnection[] = [];

    const adapter = new WssOutboundAdapter({
      url,
      allowInsecureLoopbackWs: true,
      role: "machine",
      token: "machine-token",
      capabilities: ["stream_mux"],
      autoReconnect: true,
      backoff: {
        initialDelayMs: 25,
        maxDelayMs: 200,
        multiplier: 2,
        jitterRatio: 0.5,
        random: () => 0.5,
      },
    });
    cleanups.push(() => adapter.close());

    adapter.onStateChange((next) => states.push(next));
    adapter.onReconnectScheduled((ev) => scheduled.push(ev));

    let resolveSecondConnect!: (conn: TransportConnection) => void;
    const secondConnectPromise = new Promise<TransportConnection>((resolve) => {
      resolveSecondConnect = resolve;
    });

    adapter.onConnect((conn) => {
      connections.push(conn);
      if (connections.length === 2) {
        resolveSecondConnect(conn);
      }
    });

    const firstConn = await adapter.connect();
    const firstMux = firstConn.createStreamMux({ heartbeat: { enabled: false } });
    expect(await firstMux.request("ping.one")).toEqual({ okMethod: "ping.one", count: 1 });

    // Simulate unexpected drop from server side
    serverConnections[0]?.close({ code: 1012, reason: "hub_restart" });

    const secondConn = await secondConnectPromise;
    expect(scheduled.length).toBeGreaterThanOrEqual(1);
    expect(scheduled[0]?.attempt).toBe(1);
    // With initialDelayMs=25, jitterRatio=0.5, random=0.5 => floor=12.5 + 0.5*12.5 = 18.75 -> 19ms
    expect(scheduled[0]?.delayMs).toBe(19);
    expect(states).toContain("reconnecting");
    expect(adapter.state).toBe("connected");
    expect(adapter.reconnectAttempts).toBe(0);

    const secondMux = secondConn.createStreamMux({ heartbeat: { enabled: false } });
    expect(await secondMux.request("ping.two")).toEqual({ okMethod: "ping.two", count: 2 });
  });

  it("cancels pending reconnect timers cleanly on graceful close", async () => {
    const server = new WssServerAdapter({
      auth: { token: "tok" },
      handshake: { role: "hub", epochId: "hub-epoch-3", capabilities: [] },
    });
    const { url } = await server.listen();

    const adapter = new WssOutboundAdapter({
      url,
      allowInsecureLoopbackWs: true,
      role: "machine",
      token: "tok",
      autoReconnect: true,
      backoff: { initialDelayMs: 5_000, maxDelayMs: 30_000, jitterRatio: 0 },
    });

    await adapter.connect();

    const reconnectScheduledPromise = new Promise<ReconnectScheduledEvent>((resolve) => {
      adapter.onReconnectScheduled(resolve);
    });

    // Drop server -> adapter schedules a 5s reconnect timer
    await server.close();
    const scheduled = await reconnectScheduledPromise;
    expect(scheduled.delayMs).toBe(5_000);
    expect(adapter.state).toBe("reconnecting");

    // Graceful close must cancel timer immediately and transition to closed
    await adapter.close();
    expect(adapter.state).toBe("closed");
  });
});
