import { createConnection } from "node:net";
import type { KotoError } from "@koto/protocol";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import type { TransportCloseEvent } from "./backoff.ts";
import type { TransportConnection } from "./connection.ts";
import { createKotoError, isKotoTransportError } from "./errors.ts";
import type { FrameChannel } from "./frame-channel.ts";
import { LocalLoopbackAdapter, LocalLoopbackServer } from "./local-loopback.ts";
import type { SecurityDecoratorContext, TransportSecurityDecorator } from "./security.ts";
import {
  type ReconnectScheduledEvent,
  type WssAdapterState,
  WssOutboundAdapter,
} from "./wss-outbound.ts";
import { WssServerAdapter } from "./wss-server.ts";

function createCloseTrackingDecorator(
  name: string,
  events: {
    wraps: SecurityDecoratorContext[];
    closes: Array<{ reason?: string; code?: number }>;
  },
  options?: {
    readonly onWrapDelayMs?: number;
  },
): TransportSecurityDecorator {
  return {
    name,
    async wrap(channel: FrameChannel, context: SecurityDecoratorContext): Promise<FrameChannel> {
      events.wraps.push(context);
      if (options?.onWrapDelayMs !== undefined) {
        await new Promise((resolve) => setTimeout(resolve, options.onWrapDelayMs));
      }
      return {
        get state() {
          return channel.state;
        },
        get bufferedBytes() {
          return channel.bufferedBytes ?? 0;
        },
        send(frame) {
          return channel.send(frame);
        },
        onFrame(listener) {
          return channel.onFrame(listener);
        },
        onClose(listener) {
          return channel.onClose(listener);
        },
        close(closeOptions) {
          events.closes.push({
            ...(closeOptions?.code !== undefined ? { code: closeOptions.code } : {}),
            ...(closeOptions?.reason !== undefined ? { reason: closeOptions.reason } : {}),
          });
          return channel.close(closeOptions);
        },
      };
    },
  };
}

describe("WssOutboundAdapter & WssServerAdapter (Hub endpoint)", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn !== undefined) {
        await fn();
      }
    }
  });

  it("rejects insecure ws:// for non-loopback Hub endpoints", () => {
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

  it("completes hello/hello_ack negotiation, reports isLocal=false on loopback Hub bind, and omits X-Koto-Device-Id header", async () => {
    const hubDecoratorContexts: SecurityDecoratorContext[] = [];
    const hub = new WssServerAdapter({
      host: "127.0.0.1",
      path: ["/ws/machine", "/ws/client"],
      auth: { token: "device-bearer-token" },
      securityDecorator: {
        name: "context-spy",
        wrap(channel, ctx) {
          hubDecoratorContexts.push(ctx);
          return channel;
        },
      },
      handshake: {
        role: "hub",
        epochId: "hub-epoch-100",
        capabilities: ["stream_mux", "pty_binary", "backfill_v1", "hub_only"],
        allowedPeerRoles: ["machine", "client"],
        heartbeatIntervalMs: 10_000,
      },
    });

    const accepted: TransportConnection[] = [];
    hub.onConnection((conn) => accepted.push(conn));
    const { port } = await hub.listen();
    cleanups.push(() => hub.close());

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
    expect(machineAdapter.isLocal).toBe(false);
    expect(machineConn.isLocal).toBe(false);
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
    expect(clientConn.isLocal).toBe(false);
    expect(clientConn.handshake).toMatchObject({
      protocolVersion: 1,
      localRole: "client",
      peerRole: "hub",
      negotiatedCapabilities: ["stream_mux", "pty_binary"],
      epochId: "hub-epoch-100",
    });

    expect(accepted).toHaveLength(2);
    // Per ADR-0009, Hub bound to 127.0.0.1 behind a reverse proxy MUST always report isLocal: false
    expect(accepted[0]?.isLocal).toBe(false);
    expect(accepted[1]?.isLocal).toBe(false);
    expect(hubDecoratorContexts.every((ctx) => ctx.isLocal === false)).toBe(true);

    // deviceId is carried strictly in the hello frame, never as X-Koto-Device-Id HTTP header
    expect(accepted[0]?.handshake?.peerDeviceId).toBe("machine-dev-1");
    expect(accepted[1]?.handshake?.peerDeviceId).toBe("client-mac-1");
    expect(accepted[0]?.request?.headers["x-koto-device-id"]).toBeUndefined();
    expect(accepted[1]?.request?.headers["x-koto-device-id"]).toBeUndefined();
  });

  it("stops reconnecting immediately as non-retryable protocol_error on protocol_incompatible", async () => {
    const hub = new WssServerAdapter({
      auth: { token: "valid-token" },
      handshake: {
        role: "hub",
        protocolVersion: 1,
        epochId: "hub-epoch-1",
        capabilities: ["stream_mux"],
      },
    });
    const { url } = await hub.listen();
    cleanups.push(() => hub.close());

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
    const hub = new WssServerAdapter({
      auth: { token: "good-token" },
      handshake: {
        role: "hub",
        epochId: "hub-epoch-1",
        capabilities: [],
      },
    });
    const { url } = await hub.listen();
    cleanups.push(() => hub.close());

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

  it("reconnects with jittered exponential backoff after unexpected Hub disconnect and re-establishes StreamMux", async () => {
    const hubConnections: TransportConnection[] = [];
    const hub = new WssServerAdapter({
      auth: { token: "machine-token" },
      handshake: {
        role: "hub",
        epochId: "hub-epoch-2",
        capabilities: ["stream_mux"],
      },
    });
    hub.onConnection((conn) => {
      hubConnections.push(conn);
      const mux = conn.createStreamMux({ heartbeat: { enabled: false } });
      mux.onRequest((req) => ({ okMethod: req.method, count: hubConnections.length }));
    });
    const { url } = await hub.listen();
    cleanups.push(() => hub.close());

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

    // Simulate unexpected drop from Hub side
    hubConnections[0]?.close({ code: 1012, reason: "hub_restart" });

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

  it("triggers automatic reconnect on local slow_consumer and StreamMux heartbeat_timeout closes", async () => {
    const hubConnections: TransportConnection[] = [];
    const hub = new WssServerAdapter({
      auth: { token: "reconnect-local-token" },
      handshake: {
        role: "hub",
        epochId: "hub-epoch-local-reconnect",
        capabilities: ["stream_mux"],
      },
    });
    hub.onConnection((conn) => {
      hubConnections.push(conn);
      // Do not mount StreamMux on the 2nd Hub connection so Machine's heartbeat times out locally
      if (hubConnections.length !== 2) {
        const mux = conn.createStreamMux({ heartbeat: { enabled: false } });
        mux.onRequest((req) => ({ method: req.method, attempt: hubConnections.length }));
      }
    });
    const { url } = await hub.listen();
    cleanups.push(() => hub.close());

    const connections: TransportConnection[] = [];
    const disconnects: TransportCloseEvent[] = [];
    const adapter = new WssOutboundAdapter({
      url,
      allowInsecureLoopbackWs: true,
      role: "machine",
      token: "reconnect-local-token",
      capabilities: ["stream_mux"],
      autoReconnect: true,
      backoff: { initialDelayMs: 20, maxDelayMs: 100, jitterRatio: 0 },
    });
    cleanups.push(() => adapter.close());

    const waiters: Array<(conn: TransportConnection) => void> = [];
    const nextConnect = (): Promise<TransportConnection> =>
      new Promise<TransportConnection>((resolve) => {
        waiters.push(resolve);
      });

    adapter.onConnect((conn) => {
      connections.push(conn);
      const waiter = waiters.shift();
      waiter?.(conn);
    });
    adapter.onDisconnect((ev) => disconnects.push(ev));

    // 1. Initial connection -> trigger local slow_consumer close
    const firstConn = await adapter.connect();
    const afterSlowConsumerPromise = nextConnect();
    firstConn.close({
      code: 4008,
      reason: "slow_consumer",
      error: createKotoError("slow_consumer", "Outbound authoritative buffer exceeded 8 MiB", true),
    });

    const secondConn = await afterSlowConsumerPromise;
    expect(disconnects[0]).toMatchObject({
      category: "network_lost",
      retryable: true,
      initiatedBy: "local",
    });
    expect(disconnects[0]?.error?.code).toBe("slow_consumer");

    // 2. Second connection -> mount StreamMux with aggressive heartbeat timeout against silent Hub peer
    const afterHeartbeatPromise = nextConnect();
    const muxWithHeartbeat = secondConn.createStreamMux({
      heartbeat: {
        enabled: true,
        intervalMs: 20,
        timeoutMs: 20,
        maxMissed: 2,
      },
    });
    cleanups.push(() => muxWithHeartbeat.close());

    const thirdConn = await afterHeartbeatPromise;
    expect(disconnects[1]).toMatchObject({
      category: "network_lost",
      retryable: true,
      initiatedBy: "local",
    });
    expect(disconnects[1]?.error?.code).toBe("timeout");

    const thirdMux = thirdConn.createStreamMux({ heartbeat: { enabled: false } });
    cleanups.push(() => thirdMux.close());
    expect(await thirdMux.request("resync.ready")).toEqual({ method: "resync.ready", attempt: 3 });
  });

  it("cancels pending reconnect timers cleanly on graceful close and re-entrant close inside onReconnectScheduled", async () => {
    const hub = new WssServerAdapter({
      auth: { token: "tok" },
      handshake: { role: "hub", epochId: "hub-epoch-3", capabilities: [] },
    });
    const { url } = await hub.listen();
    cleanups.push(() => hub.close());

    // 1. Standard close() while waiting on reconnect timer
    const adapter1 = new WssOutboundAdapter({
      url,
      allowInsecureLoopbackWs: true,
      role: "machine",
      token: "tok",
      autoReconnect: true,
      backoff: { initialDelayMs: 5_000, maxDelayMs: 30_000, jitterRatio: 0 },
    });
    const conn1 = await adapter1.connect();
    const scheduled1Promise = new Promise<ReconnectScheduledEvent>((resolve) => {
      adapter1.onReconnectScheduled(resolve);
    });
    // Drop from Hub side
    const [hubConn1] = [...hub.activeConnections];
    hubConn1?.close({ code: 1012, reason: "hub_restart" });
    const scheduled1 = await scheduled1Promise;
    expect(scheduled1.delayMs).toBe(5_000);
    expect(adapter1.state).toBe("reconnecting");
    await adapter1.close();
    expect(adapter1.state).toBe("closed");
    expect(conn1.channel.state).toBe("closed");

    // 2. Re-entrant close() called synchronously inside onReconnectScheduled must not leak a timer
    let connectCount = 0;
    const adapter2 = new WssOutboundAdapter({
      url,
      allowInsecureLoopbackWs: true,
      role: "machine",
      token: "tok",
      autoReconnect: true,
      backoff: { initialDelayMs: 15, maxDelayMs: 50, jitterRatio: 0 },
    });
    cleanups.push(() => adapter2.close());

    adapter2.onConnect(() => {
      connectCount += 1;
    });
    const reentrantCloseDone = new Promise<void>((resolve) => {
      adapter2.onReconnectScheduled(() => {
        void adapter2.close().then(resolve);
      });
    });

    await adapter2.connect();
    expect(connectCount).toBe(1);

    const [hubConn2] = [...hub.activeConnections];
    hubConn2?.close({ code: 1012, reason: "hub_restart" });
    await reentrantCloseDone;

    // Wait longer than initialDelayMs (15ms) to verify no leaked timer triggers a second connect
    await new Promise((r) => setTimeout(r, 60));
    expect(adapter2.state).toBe("closed");
    expect(connectCount).toBe(1);
  });

  it("responds with HTTP 400 on malformed HTTP upgrade URL and keeps Hub endpoint healthy", async () => {
    const hub = new WssServerAdapter({
      auth: { token: "healthy-token" },
      handshake: { role: "hub", epochId: "hub-epoch-400", capabilities: ["stream_mux"] },
    });
    const { port, url } = await hub.listen();
    cleanups.push(() => hub.close());

    const rawResponse = await new Promise<string>((resolve, reject) => {
      const socket = createConnection({ host: "127.0.0.1", port });
      let data = "";
      socket.on("connect", () => {
        socket.write(
          [
            "GET //[::1 HTTP/1.1",
            `Host: 127.0.0.1:${port}`,
            "Upgrade: websocket",
            "Connection: Upgrade",
            "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==",
            "Sec-WebSocket-Version: 13",
            "",
            "",
          ].join("\r\n"),
        );
      });
      socket.on("data", (chunk) => {
        data += chunk.toString("utf8");
      });
      socket.on("end", () => resolve(data));
      socket.on("close", () => resolve(data));
      socket.on("error", reject);
    });

    expect(rawResponse).toContain("HTTP/1.1 400 Bad Request");

    // Hub remains completely healthy for valid subsequent connections
    const client = new WssOutboundAdapter({
      url,
      allowInsecureLoopbackWs: true,
      role: "machine",
      token: "healthy-token",
      capabilities: ["stream_mux"],
    });
    cleanups.push(() => client.close());
    const conn = await client.connect();
    expect(conn.handshake?.epochId).toBe("hub-epoch-400");
  });

  it("invokes decorated channel close() on handshake failure for Hub, WssOutboundAdapter, and LocalLoopbackAdapter", async () => {
    const hubEvents = {
      wraps: [] as SecurityDecoratorContext[],
      closes: [] as Array<{ reason?: string; code?: number }>,
    };
    const outboundEvents = {
      wraps: [] as SecurityDecoratorContext[],
      closes: [] as Array<{ reason?: string; code?: number }>,
    };

    const hub = new WssServerAdapter({
      auth: { token: "dec-token" },
      securityDecorator: createCloseTrackingDecorator("hub-tracker", hubEvents),
      handshake: {
        role: "hub",
        protocolVersion: 1,
        epochId: "hub-dec-fail",
        capabilities: ["stream_mux"],
      },
    });
    const { url } = await hub.listen();
    cleanups.push(() => hub.close());

    const hubErrorPromise = new Promise<KotoError>((resolve) => {
      hub.onError(resolve);
    });

    const outbound = new WssOutboundAdapter({
      url,
      allowInsecureLoopbackWs: true,
      role: "machine",
      protocolVersion: 2, // Force handshake failure AFTER securityDecorator.wrap()
      token: "dec-token",
      autoReconnect: false,
      securityDecorator: createCloseTrackingDecorator("outbound-tracker", outboundEvents),
    });
    cleanups.push(() => outbound.close());

    await expect(outbound.connect()).rejects.toMatchObject({
      code: "protocol_incompatible",
      retryable: false,
    });
    await hubErrorPromise;

    expect(hubEvents.wraps).toHaveLength(1);
    expect(hubEvents.closes.length).toBeGreaterThanOrEqual(1);
    expect(outboundEvents.wraps).toHaveLength(1);
    expect(outboundEvents.closes.length).toBeGreaterThanOrEqual(1);

    // Also verify LocalLoopbackAdapter & LocalLoopbackServer invoke decorated close() on handshake failure
    const loopbackServerEvents = {
      wraps: [] as SecurityDecoratorContext[],
      closes: [] as Array<{ reason?: string; code?: number }>,
    };
    const loopbackClientEvents = {
      wraps: [] as SecurityDecoratorContext[],
      closes: [] as Array<{ reason?: string; code?: number }>,
    };

    const loopbackServer = new LocalLoopbackServer({
      auth: { token: "lb-dec-token" },
      originPolicy: { allowedOrigins: ["koto://client"], allowMissingOrigin: false },
      securityDecorator: createCloseTrackingDecorator("lb-server-tracker", loopbackServerEvents),
      handshake: {
        role: "machine",
        protocolVersion: 1,
        epochId: "lb-dec-fail",
        allowedPeerRoles: ["client"],
      },
    });
    const { url: lbUrl } = await loopbackServer.listen();
    cleanups.push(() => loopbackServer.close());

    const lbServerErr = new Promise<KotoError>((resolve) => {
      loopbackServer.onError(resolve);
    });

    const loopbackClient = new LocalLoopbackAdapter({
      url: lbUrl,
      token: "lb-dec-token",
      origin: "koto://client",
      securityDecorator: createCloseTrackingDecorator("lb-client-tracker", loopbackClientEvents),
      handshake: {
        role: "client",
        protocolVersion: 2,
      },
    });

    await expect(loopbackClient.connect()).rejects.toMatchObject({
      code: "protocol_incompatible",
      retryable: false,
    });
    await lbServerErr;

    expect(loopbackServerEvents.wraps).toHaveLength(1);
    expect(loopbackServerEvents.closes.length).toBeGreaterThanOrEqual(1);
    expect(loopbackClientEvents.wraps).toHaveLength(1);
    expect(loopbackClientEvents.closes.length).toBeGreaterThanOrEqual(1);
  });

  it("terminates in-flight handshakes during Hub close() and never emits onConnection", async () => {
    const decoratorEvents = {
      wraps: [] as SecurityDecoratorContext[],
      closes: [] as Array<{ reason?: string; code?: number }>,
    };
    let resolveWrapStarted!: () => void;
    const wrapStartedPromise = new Promise<void>((resolve) => {
      resolveWrapStarted = resolve;
    });

    const hub = new WssServerAdapter({
      auth: { token: "inflight-token" },
      securityDecorator: {
        name: "inflight-tracker",
        async wrap(channel, ctx) {
          decoratorEvents.wraps.push(ctx);
          resolveWrapStarted();
          return createCloseTrackingDecorator("inner-tracker", decoratorEvents).wrap(channel, ctx);
        },
      },
      handshake: {
        role: "hub",
        epochId: "hub-inflight-epoch",
        capabilities: ["stream_mux"],
        timeoutMs: 5_000,
      },
    });

    let emittedConnections = 0;
    hub.onConnection(() => {
      emittedConnections += 1;
    });

    const { url } = await hub.listen();
    cleanups.push(() => hub.close());

    // Open a raw WS connection that completes HTTP upgrade but intentionally stalls before sending hello
    const rawClient = new WebSocket(url, {
      headers: { Authorization: "Bearer inflight-token" },
    });
    cleanups.push(() => {
      rawClient.on("error", () => {});
      rawClient.terminate();
    });

    const clientClosedPromise = new Promise<number>((resolve) => {
      rawClient.once("close", (code) => resolve(code));
    });

    // Wait until the Hub has accepted the upgrade and entered the in-flight handshake
    await wrapStartedPromise;

    // Close the Hub while the handshake is in flight
    await hub.close();
    const closeCode = await clientClosedPromise;

    expect(closeCode).toBe(1001);
    expect(emittedConnections).toBe(0);
    expect(decoratorEvents.closes.length).toBeGreaterThanOrEqual(1);
  });
});
