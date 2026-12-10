import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  composeSecurityDecorators,
  type FrameChannel,
  isKotoTransportError,
  LocalLoopbackAdapter,
  LocalLoopbackServer,
  passthroughSecurityDecorator,
  type RawFrame,
  type ReconnectScheduledEvent,
  type SecurityDecoratorContext,
  StreamMux,
  type TransportConnection,
  type TransportSecurityDecorator,
  WssOutboundAdapter,
  WssServerAdapter,
} from "./index.ts";

const ENVELOPE_MAGIC_0 = 0x4b; // 'K'
const ENVELOPE_MAGIC_1 = 0x53; // 'S'
const KIND_TEXT = 0x01;
const KIND_BINARY = 0x02;

/**
 * Sample custom frame-wrapping security decorator (simulating an envelope/AEAD layer
 * such as Noise NK without binding to a concrete cipher library).
 *
 * Encodes every outbound text or binary RawFrame into a tagged XOR-masked binary frame
 * on the wire, and decodes inbound frames back to their original RawFrame shape.
 */
function createXorEnvelopeDecorator(
  keyByte: number,
  wireSpy?: { outbound: RawFrame[]; inbound: RawFrame[]; contexts: SecurityDecoratorContext[] },
): TransportSecurityDecorator {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();

  const xorBytes = (input: Uint8Array): Uint8Array => {
    const out = new Uint8Array(input.byteLength);
    for (let i = 0; i < input.byteLength; i += 1) {
      out[i] = (input[i] ?? 0) ^ keyByte;
    }
    return out;
  };

  return {
    name: `xor-envelope-0x${keyByte.toString(16)}`,
    wrap(channel: FrameChannel, context: SecurityDecoratorContext): FrameChannel {
      wireSpy?.contexts.push(context);
      return {
        get state() {
          return channel.state;
        },
        get bufferedBytes() {
          return channel.bufferedBytes ?? 0;
        },
        send(frame: RawFrame) {
          const payloadBytes = frame.kind === "text" ? encoder.encode(frame.data) : frame.data;
          const masked = xorBytes(payloadBytes);
          const wrapped = new Uint8Array(3 + masked.byteLength);
          wrapped[0] = ENVELOPE_MAGIC_0;
          wrapped[1] = ENVELOPE_MAGIC_1;
          wrapped[2] = frame.kind === "text" ? KIND_TEXT : KIND_BINARY;
          wrapped.set(masked, 3);
          const wireFrame: RawFrame = { kind: "binary", data: wrapped };
          wireSpy?.outbound.push(wireFrame);
          return channel.send(wireFrame);
        },
        onFrame(listener) {
          return channel.onFrame((wireFrame) => {
            wireSpy?.inbound.push(wireFrame);
            if (
              wireFrame.kind !== "binary" ||
              wireFrame.data.byteLength < 3 ||
              wireFrame.data[0] !== ENVELOPE_MAGIC_0 ||
              wireFrame.data[1] !== ENVELOPE_MAGIC_1
            ) {
              throw new Error("Unexpected unwrapped wire frame");
            }
            const kindByte = wireFrame.data[2];
            const unmasked = xorBytes(wireFrame.data.subarray(3));
            if (kindByte === KIND_TEXT) {
              listener({ kind: "text", data: decoder.decode(unmasked) });
            } else if (kindByte === KIND_BINARY) {
              listener({ kind: "binary", data: unmasked });
            } else {
              throw new Error(`Unknown envelope frame kind: ${kindByte}`);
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
  };
}

describe("end-to-end real WebSocket transport contract", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn !== undefined) {
        await fn();
      }
    }
  });

  it("multiplexes all 4 logical channels concurrently over a real loopback WebSocket with passthrough decorator", async () => {
    const server = new LocalLoopbackServer({
      auth: { token: "e2e-loopback-secret" },
      originPolicy: {
        allowedOrigins: ["koto://client"],
        allowMissingOrigin: false,
      },
      securityDecorator: passthroughSecurityDecorator,
      handshake: {
        role: "machine",
        epochId: "machine-epoch-e2e",
        capabilities: ["stream_mux", "pty_binary"],
        allowedPeerRoles: ["client"],
        heartbeatIntervalMs: 15_000,
      },
    });

    const serverConnPromise = new Promise<TransportConnection>((resolve) => {
      server.onConnection(resolve);
    });
    const { url } = await server.listen();
    cleanups.push(() => server.close());

    const adapter = new LocalLoopbackAdapter({
      url,
      token: "e2e-loopback-secret",
      origin: "koto://client",
      securityDecorator: passthroughSecurityDecorator,
      handshake: {
        role: "client",
        capabilities: ["stream_mux", "pty_binary"],
      },
    });

    const clientConn = await adapter.connect();
    const serverConn = await serverConnPromise;
    cleanups.push(() => clientConn.close());

    const clientMux = new StreamMux(clientConn.channel, { heartbeat: { enabled: false } });
    const serverMux = new StreamMux(serverConn.channel, { heartbeat: { enabled: false } });
    cleanups.push(() => {
      clientMux.close();
      serverMux.close();
    });

    serverMux.onRequest(async (req) => ({
      handled: req.method,
      n: req.params?.n ?? 0,
    }));

    const receivedGlobalEvents: number[] = [];
    const receivedSessionEvents: number[] = [];
    const receivedEphemerals: string[] = [];
    const receivedPtyChunks: Uint8Array[] = [];

    const allEventsDone = new Promise<void>((resolve) => {
      clientMux.onChannelEvent("events", (ev) => {
        receivedGlobalEvents.push(ev.seq);
        if (receivedGlobalEvents.length === 10) {
          resolve();
        }
      });
    });

    const allSessionDone = new Promise<void>((resolve) => {
      clientMux.onChannelEvent("session:coding-1", (ev) => {
        receivedSessionEvents.push(ev.seq);
        if (receivedSessionEvents.length === 10) {
          resolve();
        }
      });
    });

    clientMux.onChannelEphemeral("session:coding-1", (ep) => {
      receivedEphemerals.push(String(ep.payload.delta ?? ""));
    });

    // Server echoes PTY binary bytes back to client
    serverMux.onPtyStream((stream) => {
      stream.onData(async (chunk) => {
        await stream.send(chunk);
      });
    });

    const ptyStream = clientMux.openPty("pty-e2e-1");
    const expectedPtyBytes = 8 * 1024;
    let totalEchoedBytes = 0;
    const ptyEchoDone = new Promise<void>((resolve) => {
      ptyStream.onData((chunk) => {
        receivedPtyChunks.push(chunk);
        totalEchoedBytes += chunk.byteLength;
        if (totalEchoedBytes >= expectedPtyBytes) {
          resolve();
        }
      });
    });

    // Run all 4 channels concurrently!
    const rpcPromises = Array.from({ length: 10 }, (_, idx) =>
      clientMux.request("session.status", { n: idx }),
    );

    const globalEventPromises = Array.from({ length: 10 }, (_, idx) =>
      serverMux.sendEvent({
        type: "event",
        channel: "events",
        event: "machine.tick",
        seq: idx + 1,
        epochId: "machine-epoch-e2e",
        timestamp: "2026-12-10T13:20:00.000Z",
        payload: { idx },
      }),
    );

    const sessionEventPromises = Array.from({ length: 10 }, (_, idx) =>
      serverMux.sendEvent({
        type: "event",
        channel: "session:coding-1",
        event: "assistant.message",
        seq: idx + 1,
        epochId: "machine-epoch-e2e",
        timestamp: "2026-12-10T13:20:01.000Z",
        payload: { part: idx },
      }),
    );

    for (let i = 0; i < 5; i += 1) {
      serverMux.sendEphemeral({
        type: "ephemeral",
        channel: "session:coding-1",
        event: "token.delta",
        payload: { delta: `chunk-${i}` },
        chunkIndex: i,
      });
    }

    const ptyPayload = new Uint8Array(expectedPtyBytes);
    for (let i = 0; i < expectedPtyBytes; i += 1) {
      ptyPayload[i] = (i * 31) & 0xff;
    }

    const [rpcResults] = await Promise.all([
      Promise.all(rpcPromises),
      Promise.all(globalEventPromises),
      Promise.all(sessionEventPromises),
      ptyStream.send(ptyPayload),
      allEventsDone,
      allSessionDone,
      ptyEchoDone,
    ]);

    expect(rpcResults).toEqual(
      Array.from({ length: 10 }, (_, idx) => ({ handled: "session.status", n: idx })),
    );
    expect(receivedGlobalEvents).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(receivedSessionEvents).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    expect(receivedEphemerals.length).toBeGreaterThan(0);

    const echoed = new Uint8Array(totalEchoedBytes);
    let offset = 0;
    for (const chunk of receivedPtyChunks) {
      echoed.set(chunk, offset);
      offset += chunk.byteLength;
    }
    expect(echoed).toEqual(ptyPayload);
  });

  it("mounts a custom frame-wrapping security decorator transparently beneath StreamMux on real WebSockets", async () => {
    const clientSpy = {
      outbound: [] as RawFrame[],
      inbound: [] as RawFrame[],
      contexts: [] as SecurityDecoratorContext[],
    };
    const serverSpy = {
      outbound: [] as RawFrame[],
      inbound: [] as RawFrame[],
      contexts: [] as SecurityDecoratorContext[],
    };

    const clientDecorator = composeSecurityDecorators(
      passthroughSecurityDecorator,
      createXorEnvelopeDecorator(0x5a, clientSpy),
    );
    const serverDecorator = createXorEnvelopeDecorator(0x5a, serverSpy);

    const server = new WssServerAdapter({
      auth: { token: "secure-device-token" },
      securityDecorator: serverDecorator,
      handshake: {
        role: "hub",
        epochId: "hub-epoch-sec-1",
        capabilities: ["stream_mux", "pty_binary"],
      },
    });
    const serverConnPromise = new Promise<TransportConnection>((resolve) => {
      server.onConnection(resolve);
    });
    const { url } = await server.listen();
    cleanups.push(() => server.close());

    const adapter = new WssOutboundAdapter({
      url,
      allowInsecureLoopbackWs: true,
      role: "machine",
      deviceId: "machine-secure-1",
      capabilities: ["stream_mux", "pty_binary"],
      token: "secure-device-token",
      securityDecorator: clientDecorator,
    });
    cleanups.push(() => adapter.close());

    const clientConn = await adapter.connect();
    const serverConn = await serverConnPromise;

    expect(clientConn.handshake?.negotiatedCapabilities).toEqual(["stream_mux", "pty_binary"]);
    expect(clientSpy.contexts[0]).toMatchObject({
      adapter: "wss-outbound",
      direction: "outbound",
      role: "machine",
      deviceId: "machine-secure-1",
    });
    expect(serverSpy.contexts[0]).toMatchObject({
      adapter: "wss-outbound",
      direction: "inbound",
      role: "hub",
    });

    const clientMux = clientConn.createStreamMux({ heartbeat: { enabled: false } });
    const serverMux = serverConn.createStreamMux({ heartbeat: { enabled: false } });
    cleanups.push(() => {
      clientMux.close();
      serverMux.close();
    });

    // Control RPC
    serverMux.onRequest((req) => ({ secretRpcOk: req.method }));
    expect(await clientMux.request("hub.register")).toEqual({ secretRpcOk: "hub.register" });

    // Events + Session + Binary PTY all pass transparently through custom frame-wrapping decorator
    const ptyReceived = new Promise<Uint8Array>((resolve) => {
      serverMux.onPtyStream((stream) => {
        stream.onData((chunk) => resolve(chunk));
      });
    });
    const pty = clientMux.openPty("pty-sec");
    const rawTerminalBytes = new Uint8Array([0x00, 0x01, 0x7f, 0x80, 0xfe, 0xff]);
    await pty.send(rawTerminalBytes);
    expect(await ptyReceived).toEqual(rawTerminalBytes);

    // Verify wire frames were genuinely transformed into tagged binary envelopes
    expect(clientSpy.outbound.length).toBeGreaterThanOrEqual(3); // hello + req + pty
    expect(serverSpy.inbound.length).toBeGreaterThanOrEqual(3);
    for (const wireFrame of clientSpy.outbound) {
      expect(wireFrame.kind).toBe("binary");
      if (wireFrame.kind === "binary") {
        expect(wireFrame.data[0]).toBe(ENVELOPE_MAGIC_0);
        expect(wireFrame.data[1]).toBe(ENVELOPE_MAGIC_1);
      }
    }
  });

  it("supports attaching WssServerAdapter to an existing HTTP server, delayed server startup retry, and reconnectNow()", async () => {
    // 1. Reserve a port by starting a server, then closing and restarting on the same port later
    const httpServer = createServer((req, res) => {
      if (req.url === "/healthz") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("ok");
        return;
      }
      res.statusCode = 404;
      res.end();
    });

    const wssAdapter = new WssServerAdapter({
      path: "/ws/machine",
      auth: { token: "shared-http-token" },
      handshake: {
        role: "hub",
        epochId: "hub-epoch-attach",
        capabilities: ["stream_mux"],
      },
    });
    httpServer.on("upgrade", (req, socket, head) => {
      void wssAdapter.handleUpgrade(req, socket, head);
    });

    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", resolve));
    const port = (httpServer.address() as AddressInfo).port;
    cleanups.push(async () => {
      await wssAdapter.close();
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
        httpServer.closeAllConnections?.();
      });
    });

    // Verify /healthz works alongside WS upgrade
    const healthRes = await fetch(`http://127.0.0.1:${port}/healthz`);
    expect(await healthRes.text()).toBe("ok");

    // Verify reconnectNow() immediately wakes a sleeping backoff timer
    const scheduled: ReconnectScheduledEvent[] = [];
    const client = new WssOutboundAdapter({
      url: `ws://127.0.0.1:${port}/ws/machine`,
      allowInsecureLoopbackWs: true,
      role: "machine",
      token: "shared-http-token",
      capabilities: ["stream_mux"],
      backoff: { initialDelayMs: 10_000, maxDelayMs: 30_000, jitterRatio: 0 },
    });
    cleanups.push(() => client.close());

    const serverConns: TransportConnection[] = [];
    wssAdapter.onConnection((c) => serverConns.push(c));

    await client.connect();
    expect(serverConns).toHaveLength(1);

    const scheduledPromise = new Promise<ReconnectScheduledEvent>((resolve) => {
      client.onReconnectScheduled((ev) => {
        scheduled.push(ev);
        resolve(ev);
      });
    });
    const reconnectedPromise = new Promise<TransportConnection>((resolve) => {
      client.onConnect(resolve);
    });

    // Drop active connection -> schedules 10s backoff
    serverConns[0]?.close({ code: 1012, reason: "rolling_restart" });
    const ev = await scheduledPromise;
    expect(ev.delayMs).toBe(10_000);
    expect(client.state).toBe("reconnecting");

    // Wake immediately via reconnectNow() instead of waiting 10s
    const startMs = Date.now();
    client.reconnectNow();
    const reconnected = await reconnectedPromise;
    expect(Date.now() - startMs).toBeLessThan(1_000);
    expect(reconnected.handshake?.epochId).toBe("hub-epoch-attach");
    expect(client.state).toBe("connected");
  });

  it("stops reconnecting if protocol becomes incompatible during a reconnect after initial success", async () => {
    let serverVersion = 1;
    let activeServer = new WssServerAdapter({
      auth: { token: "tok" },
      handshake: {
        role: "hub",
        protocolVersion: serverVersion,
        epochId: "hub-epoch-v1",
        capabilities: ["stream_mux"],
      },
    });
    const { port, url } = await activeServer.listen();
    cleanups.push(() => activeServer.close());

    const client = new WssOutboundAdapter({
      url,
      allowInsecureLoopbackWs: true,
      role: "machine",
      protocolVersion: 1,
      token: "tok",
      capabilities: ["stream_mux"],
      backoff: { initialDelayMs: 30, maxDelayMs: 100, jitterRatio: 0 },
    });
    cleanups.push(() => client.close());

    await client.connect();

    // Restart server on the same port with breaking protocolVersion = 2
    const fatalErrorPromise = new Promise<{ code: string; retryable: boolean }>((resolve) => {
      client.onError((err) => {
        if (err.code === "protocol_incompatible") {
          resolve({ code: err.code, retryable: err.retryable });
        }
      });
    });

    await activeServer.close();
    serverVersion = 2;
    activeServer = new WssServerAdapter({
      port,
      auth: { token: "tok" },
      handshake: {
        role: "hub",
        protocolVersion: serverVersion,
        epochId: "hub-epoch-v2",
        capabilities: ["stream_mux"],
      },
    });
    await activeServer.listen();

    const fatal = await fatalErrorPromise;
    expect(fatal).toEqual({ code: "protocol_incompatible", retryable: false });
    expect(client.state).toBe("closed");

    // Subsequent connect() on a permanently stopped adapter rejects cleanly
    await expect(client.connect()).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.retryable === false,
    );
  });

  it("mounts custom frame-wrapping decorator on LocalLoopbackAdapter as well", async () => {
    const spy = {
      outbound: [] as RawFrame[],
      inbound: [] as RawFrame[],
      contexts: [] as SecurityDecoratorContext[],
    };
    const decorator = createXorEnvelopeDecorator(0x3c, spy);

    const server = new LocalLoopbackServer({
      auth: { token: "loopback-sec" },
      originPolicy: { allowedOrigins: ["koto://client"], allowMissingOrigin: false },
      securityDecorator: decorator,
      handshake: {
        role: "machine",
        epochId: "machine-epoch-sec",
        capabilities: ["stream_mux", "pty_binary"],
        allowedPeerRoles: ["client"],
      },
    });
    const serverConnPromise = new Promise<TransportConnection>((resolve) => {
      server.onConnection(resolve);
    });
    const { url } = await server.listen();
    cleanups.push(() => server.close());

    const adapter = new LocalLoopbackAdapter({
      url,
      token: "loopback-sec",
      origin: "koto://client",
      securityDecorator: decorator,
      handshake: {
        role: "client",
        capabilities: ["stream_mux", "pty_binary"],
      },
    });
    const clientConn = await adapter.connect();
    const serverConn = await serverConnPromise;
    cleanups.push(() => clientConn.close());

    const clientMux = clientConn.createStreamMux({ heartbeat: { enabled: false } });
    const serverMux = serverConn.createStreamMux({ heartbeat: { enabled: false } });
    cleanups.push(() => {
      clientMux.close();
      serverMux.close();
    });

    serverMux.onRequest((req) => ({ ok: true, method: req.method }));
    expect(await clientMux.request("machine.info")).toEqual({ ok: true, method: "machine.info" });
    expect(spy.outbound.every((f) => f.kind === "binary")).toBe(true);
    expect(spy.contexts.map((c) => c.adapter)).toEqual(["local-loopback", "local-loopback"]);
  });

  it("retries initial connect with backoff when Hub starts after WssOutboundAdapter", async () => {
    // Grab a free ephemeral port and immediately release it
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const port = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    const scheduled: ReconnectScheduledEvent[] = [];
    const client = new WssOutboundAdapter({
      url: `ws://127.0.0.1:${port}/ws`,
      allowInsecureLoopbackWs: true,
      role: "machine",
      token: "boot-token",
      capabilities: ["stream_mux"],
      autoReconnect: true,
      backoff: { initialDelayMs: 25, maxDelayMs: 100, multiplier: 2, jitterRatio: 0 },
    });
    cleanups.push(() => client.close());

    const firstRetryScheduled = new Promise<ReconnectScheduledEvent>((resolve) => {
      client.onReconnectScheduled((ev) => {
        scheduled.push(ev);
        if (scheduled.length === 1) {
          resolve(ev);
        }
      });
    });

    const connectPromise = client.connect();

    // Wait until the first ECONNREFUSED triggers backoff scheduling
    const firstRetry = await firstRetryScheduled;
    expect(firstRetry.attempt).toBe(1);
    expect(firstRetry.closeEvent.category).toBe("network_lost");
    expect(firstRetry.closeEvent.retryable).toBe(true);

    // Now start the server on that port -> next backoff attempt connects cleanly
    const server = new WssServerAdapter({
      port,
      auth: { token: "boot-token" },
      handshake: { role: "hub", epochId: "hub-boot-epoch", capabilities: ["stream_mux"] },
    });
    await server.listen();
    cleanups.push(() => server.close());

    const conn = await connectPromise;
    expect(conn.handshake?.epochId).toBe("hub-boot-epoch");
    expect(client.state).toBe("connected");
    expect(client.reconnectAttempts).toBe(0);
  });
});
