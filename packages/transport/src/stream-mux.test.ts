import type { EphemeralFrame, EventFrame, KotoError, SubFrame } from "@koto/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ptyChannel, sessionChannel } from "./channels.ts";
import { isKotoTransportError } from "./errors.ts";
import { createInMemoryDuplexPair, type FrameChannelCloseEvent } from "./frame-channel.ts";
import {
  DEFAULT_MAX_AUTHORITATIVE_BUFFER_BYTES,
  type PtyStream,
  type PtyStreamCloseEvent,
  StreamMux,
} from "./stream-mux.ts";

function makeEvent(
  channel: "events" | `session:${string}`,
  seq: number,
  payload: Record<string, string | number> = {},
): EventFrame {
  return {
    type: "event",
    channel,
    event: "test.event",
    seq,
    epochId: "epoch-1",
    timestamp: "2026-12-10T12:00:00.000Z",
    payload,
  };
}

function makeEphemeral(
  channel: "events" | `session:${string}`,
  chunkIndex: number,
  delta: string,
): EphemeralFrame {
  return {
    type: "ephemeral",
    channel,
    event: "turn.delta",
    chunkIndex,
    payload: { delta },
  };
}

function concatBytes(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, c) => sum + c.byteLength, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

describe("StreamMux integration", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("multiplexes control, events, session:<id>, and binary pty:<id> concurrently on one connection", async () => {
    const { left, right } = createInMemoryDuplexPair();
    const client = new StreamMux(left, { heartbeat: { enabled: false } });
    const server = new StreamMux(right, { heartbeat: { enabled: false } });

    const serverSubs: SubFrame[] = [];
    server.onSubscribe((sub) => serverSubs.push(sub));
    server.onRequest(async (req) => {
      if (req.method === "session.ping") {
        return { pong: req.params?.value ?? null };
      }
      throw new Error(`unexpected method: ${req.method}`);
    });

    const receivedGlobalEvents: EventFrame[] = [];
    const receivedSessionEvents: EventFrame[] = [];
    const receivedEphemerals: EphemeralFrame[] = [];
    const receivedPtyChunks: Uint8Array[] = [];

    client.onChannelEvent("events", (e) => receivedGlobalEvents.push(e));
    client.onChannelEvent(sessionChannel("sess-1"), (e) => receivedSessionEvents.push(e));
    client.onChannelEphemeral(sessionChannel("sess-1"), (e) => receivedEphemerals.push(e));

    const serverPtyChunks: Uint8Array[] = [];
    server.onPtyStream((stream) => {
      stream.onData((chunk) => {
        serverPtyChunks.push(chunk);
        // Echo back over the same PTY stream
        void stream.send(chunk);
      });
    });

    const clientPty = client.openPty("term-1");
    clientPty.onData((chunk) => {
      receivedPtyChunks.push(chunk);
    });

    await client.subscribe({ id: "sub-1", channel: "events", afterSeq: 0, epochId: "epoch-1" });

    const ptyInput = new TextEncoder().encode("ls -la\r\n");
    const [rpcResult] = await Promise.all([
      client.request("session.ping", { value: "hello" }),
      server.sendEvent(makeEvent("events", 1, { kind: "machine.online" })),
      server.sendEvent(makeEvent(sessionChannel("sess-1"), 1, { text: "turn committed" })),
      clientPty.send(ptyInput),
    ]);
    server.sendEphemeral(makeEphemeral(sessionChannel("sess-1"), 0, "streaming..."));

    // Wait briefly for echo + ephemeral to settle
    await vi.waitFor(() => {
      expect(receivedGlobalEvents).toHaveLength(1);
      expect(receivedSessionEvents).toHaveLength(1);
      expect(receivedEphemerals).toHaveLength(1);
      expect(concatBytes(receivedPtyChunks)).toEqual(ptyInput);
    });

    expect(rpcResult).toEqual({ pong: "hello" });
    expect(serverSubs).toHaveLength(1);
    expect(serverSubs[0]?.channel).toBe("events");
    expect(concatBytes(serverPtyChunks)).toEqual(ptyInput);

    client.close();
    server.close();
  });

  it("prevents head-of-line blocking of control RPCs during heavy ephemeral and PTY floods", async () => {
    const { left, right } = createInMemoryDuplexPair({ frameDelayMs: 2 });
    const client = new StreamMux(left, {
      heartbeat: { enabled: false },
      pty: {
        initialCreditBytes: 512 * 1024,
        maxChunkBytes: 8 * 1024,
        maxBufferedBytesPerStream: 512 * 1024,
      },
    });
    const server = new StreamMux(right, {
      heartbeat: { enabled: false },
      pty: {
        initialCreditBytes: 512 * 1024,
        maxChunkBytes: 8 * 1024,
        maxBufferedBytesPerStream: 512 * 1024,
      },
    });

    server.onRequest(async (req) => ({ seq: req.params?.seq ?? 0 }));

    let ptyBytesReceived = 0;
    server.onPtyStream((stream) => {
      stream.onData((chunk) => {
        ptyBytesReceived += chunk.byteLength;
      });
    });

    const pty = client.openPty("flood-term");
    // Flood 256 KiB of PTY data (32 wire frames @ 8 KiB each = ~64ms wire time)
    const ptyPayload = new Uint8Array(256 * 1024).fill(0x41);
    const ptySendPromise = pty.send(ptyPayload);

    // Flood 200 ephemeral frames simultaneously
    for (let i = 0; i < 200; i += 1) {
      client.sendEphemeral(makeEphemeral(sessionChannel("sess-flood"), i, `tok-${i}-`));
    }

    // Issue control RPCs mid-flood and verify they preempt the PTY & ephemeral backlog
    let ptyBytesAtRpcCompletion = 0;
    const rpcStart = performance.now();
    const rpcResult = await client.request("control.echo", { seq: 7 });
    const rpcLatencyMs = performance.now() - rpcStart;
    ptyBytesAtRpcCompletion = ptyBytesReceived;

    expect(rpcResult).toEqual({ seq: 7 });
    // Control RPC must complete long before the 256 KiB PTY flood finishes draining
    expect(ptyBytesAtRpcCompletion).toBeLessThan(ptyPayload.byteLength);
    // Bounded latency (preempted immediately instead of waiting behind 32 PTY + 200 ephemeral frames)
    expect(rpcLatencyMs).toBeLessThan(80);

    await ptySendPromise;
    await vi.waitFor(() => {
      expect(ptyBytesReceived).toBe(ptyPayload.byteLength);
    });

    client.close();
    server.close();
  });

  it("coalesces or drops intermediate ephemeral chunks on high water without blocking other channels", async () => {
    const { left, right } = createInMemoryDuplexPair({ frameDelayMs: 1 });
    const sender = new StreamMux(left, {
      heartbeat: { enabled: false },
      ephemeral: { maxQueuedFrames: 4, maxQueuedBytes: 1024 },
    });
    const receiver = new StreamMux(right, { heartbeat: { enabled: false } });

    const receivedEphemerals: EphemeralFrame[] = [];
    const receivedEvents: EventFrame[] = [];
    receiver.onEphemeral((f) => receivedEphemerals.push(f));
    receiver.onEvent((e) => receivedEvents.push(e));

    // Pause peer briefly so ephemeral queue hits high water
    right.pauseInbound();
    for (let i = 0; i < 40; i += 1) {
      sender.sendEphemeral(makeEphemeral(sessionChannel("sess-1"), i, `chunk-${i};`));
    }
    const authSend = sender.sendEvent(makeEvent("events", 1, { important: "yes" }));

    const stats = sender.getStats();
    expect(stats.ephemeralDroppedCount + stats.ephemeralCoalescedCount).toBeGreaterThan(0);
    expect(stats.ephemeralQueuedFrames).toBeLessThanOrEqual(4);
    expect(sender.state).toBe("open");

    right.resumeInbound();
    await authSend;
    await vi.waitFor(() => {
      expect(receivedEvents).toHaveLength(1);
    });

    expect(receivedEvents[0]?.seq).toBe(1);
    expect(receivedEphemerals.length).toBeLessThan(40);
    expect(sender.state).toBe("open");

    sender.close();
    receiver.close();
  });

  it("isolates a single stalled pty:<ptyId> via credit window exhaustion without affecting control, events, or other PTYs", async () => {
    const { left, right } = createInMemoryDuplexPair();
    const sender = new StreamMux(left, {
      heartbeat: { enabled: false },
      pty: {
        initialCreditBytes: 16 * 1024,
        maxChunkBytes: 4 * 1024,
        maxBufferedBytesPerStream: 8 * 1024,
        creditReplenishRatio: 0.5,
        creditTimeoutMs: 5_000,
      },
    });
    const receiver = new StreamMux(right, {
      heartbeat: { enabled: false },
      pty: {
        initialCreditBytes: 16 * 1024,
        maxChunkBytes: 4 * 1024,
        maxBufferedBytesPerStream: 8 * 1024,
        creditReplenishRatio: 0.5,
        creditTimeoutMs: 5_000,
      },
    });

    receiver.onRequest(async (req) => ({ alive: req.method }));
    const receivedEvents: EventFrame[] = [];
    receiver.onEvent((e) => receivedEvents.push(e));

    let healthyBytes = 0;
    const receiverPtys = new Map<string, PtyStream>();
    const receiverPtyCloses: PtyStreamCloseEvent[] = [];

    receiver.onPtyStream((stream) => {
      receiverPtys.set(stream.ptyId, stream);
      stream.onClose((ev) => receiverPtyCloses.push(ev));
      if (stream.ptyId === "stalled") {
        // Simulate a frozen terminal consumer: pause immediately and never consume
        stream.pause();
      } else {
        stream.onData((chunk) => {
          healthyBytes += chunk.byteLength;
        });
      }
    });

    const stalledPty = sender.openPty("stalled");
    const healthyPty = sender.openPty("healthy");
    const senderStalledCloses: PtyStreamCloseEvent[] = [];
    stalledPty.onClose((ev) => senderStalledCloses.push(ev));

    // Exhaust the 16 KiB credit window + 8 KiB per-stream buffer on the stalled PTY
    const chunk = new Uint8Array(4 * 1024).fill(0x58);
    const sends: Promise<void>[] = [];
    for (let i = 0; i < 8; i += 1) {
      sends.push(stalledPty.send(chunk));
    }

    const results = await Promise.allSettled(sends);
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");
    expect(rejected.length).toBeGreaterThan(0);
    expect(
      rejected.some((r) => isKotoTransportError(r.reason) && r.reason.code === "slow_consumer"),
    ).toBe(true);

    expect(stalledPty.state).toBe("closed");
    expect(senderStalledCloses).toHaveLength(1);
    expect(senderStalledCloses[0]?.channel).toBe(ptyChannel("stalled"));
    expect(senderStalledCloses[0]?.error?.code).toBe("slow_consumer");

    await vi.waitFor(() => {
      expect(receiverPtyCloses.some((c) => c.ptyId === "stalled")).toBe(true);
    });

    // Connection, control RPC, authoritative events, and healthy PTY must all keep working normally
    expect(sender.state).toBe("open");
    expect(receiver.state).toBe("open");
    expect(healthyPty.state).toBe("open");

    const rpc = await sender.request("health.check");
    expect(rpc).toEqual({ alive: "health.check" });

    await sender.sendEvent(makeEvent("events", 1, { stillWorking: 1 }));
    // Send > initialCreditBytes (64 KiB > 16 KiB) on healthy PTY to verify credit replenishment works
    const largeHealthyPayload = new Uint8Array(64 * 1024).fill(0x42);
    for (let offset = 0; offset < largeHealthyPayload.byteLength; offset += 4 * 1024) {
      await healthyPty.send(largeHealthyPayload.subarray(offset, offset + 4 * 1024));
    }

    await vi.waitFor(() => {
      expect(receivedEvents).toHaveLength(1);
      expect(healthyBytes).toBe(largeHealthyPayload.byteLength);
    });

    sender.close();
    receiver.close();
  });

  it("never drops authoritative events and disconnects with slow_consumer when buffered bytes exceed 8 MiB", async () => {
    expect(DEFAULT_MAX_AUTHORITATIVE_BUFFER_BYTES).toBe(8 * 1024 * 1024);

    // Part 1: Verify zero drops when consumer resumes before 8 MiB
    {
      const { left, right } = createInMemoryDuplexPair();
      const sender = new StreamMux(left, { heartbeat: { enabled: false } });
      const receiver = new StreamMux(right, { heartbeat: { enabled: false } });

      const receivedSeqs: number[] = [];
      receiver.onEvent((ev) => receivedSeqs.push(ev.seq));

      right.pauseInbound();
      const pending: Promise<void>[] = [];
      for (let seq = 1; seq <= 50; seq += 1) {
        pending.push(sender.sendEvent(makeEvent(sessionChannel("s-auth"), seq, { seq })));
      }
      right.resumeInbound();
      await Promise.all(pending);
      await vi.waitFor(() => expect(receivedSeqs).toHaveLength(50));
      expect(receivedSeqs).toEqual(Array.from({ length: 50 }, (_, idx) => idx + 1));

      sender.close();
      receiver.close();
    }

    // Part 2: Verify exceeding default 8 MiB triggers slow_consumer and closes the physical connection
    {
      const { left, right } = createInMemoryDuplexPair();
      const sender = new StreamMux(left, { heartbeat: { enabled: false } });
      const receiver = new StreamMux(right, { heartbeat: { enabled: false } });

      const senderErrors: KotoError[] = [];
      const senderCloses: FrameChannelCloseEvent[] = [];
      const receiverCloses: FrameChannelCloseEvent[] = [];

      sender.onError((err) => senderErrors.push(err));
      sender.onClose((ev) => senderCloses.push(ev));
      receiver.onClose((ev) => receiverCloses.push(ev));

      // Stall consumer completely
      right.pauseInbound();

      // Each frame is ~256 KiB; 33 frames > 8 MiB (8,388,608 bytes)
      const blob = "x".repeat(256 * 1024);
      const sendPromises: Promise<void>[] = [];
      for (let seq = 1; seq <= 34; seq += 1) {
        sendPromises.push(sender.sendEvent(makeEvent("events", seq, { blob })));
      }

      const settled = await Promise.allSettled(sendPromises);
      expect(
        settled.some(
          (r) =>
            r.status === "rejected" &&
            isKotoTransportError(r.reason) &&
            r.reason.code === "slow_consumer",
        ),
      ).toBe(true);

      expect(senderErrors.some((e) => e.code === "slow_consumer")).toBe(true);
      expect(sender.state).toBe("closed");
      expect(left.state).toBe("closed");
      expect(right.state).toBe("closed");
      expect(senderCloses[0]?.error?.code).toBe("slow_consumer");
      expect(receiverCloses).toHaveLength(1);
    }
  });

  it("keeps healthy connections alive via Ping/Pong and triggers timeout callback on dead connections", async () => {
    vi.useFakeTimers();

    const { left, right } = createInMemoryDuplexPair();
    const client = new StreamMux(left, {
      heartbeat: { enabled: true, intervalMs: 1_000, timeoutMs: 500, maxMissed: 1 },
    });
    const server = new StreamMux(right, {
      heartbeat: { enabled: false },
    });

    const timeoutErrors: KotoError[] = [];
    const closeEvents: FrameChannelCloseEvent[] = [];
    client.onHeartbeatTimeout((err) => timeoutErrors.push(err));
    client.onClose((ev) => closeEvents.push(ev));

    // Advance across multiple healthy heartbeat intervals
    await vi.advanceTimersByTimeAsync(3_200);
    expect(client.state).toBe("open");
    expect(timeoutErrors).toHaveLength(0);
    expect(client.getStats().lastPongAt).not.toBeNull();

    // Simulate zombie/blackholed TCP connection (no Pong replies)
    right.setDropInbound(true);

    await vi.advanceTimersByTimeAsync(2_000);

    expect(timeoutErrors).toHaveLength(1);
    expect(timeoutErrors[0]?.code).toBe("timeout");
    expect(timeoutErrors[0]?.retryable).toBe(true);
    expect(client.state).toBe("closed");
    expect(left.state).toBe("closed");
    expect(closeEvents[0]?.error?.code).toBe("timeout");

    server.close();
  });

  it("closes only the starved PTY stream when an async consumer stalls past creditTimeoutMs", async () => {
    vi.useFakeTimers();

    const { left, right } = createInMemoryDuplexPair();
    const sender = new StreamMux(left, {
      heartbeat: { enabled: false },
      pty: {
        initialCreditBytes: 8 * 1024,
        maxChunkBytes: 4 * 1024,
        maxBufferedBytesPerStream: 8 * 1024,
        creditTimeoutMs: 500,
      },
    });
    const receiver = new StreamMux(right, {
      heartbeat: { enabled: false },
      pty: {
        initialCreditBytes: 8 * 1024,
        maxChunkBytes: 4 * 1024,
        maxBufferedBytesPerStream: 8 * 1024,
        creditTimeoutMs: 500,
      },
    });

    receiver.onRequest(async () => ({ ok: true }));
    receiver.onPtyStream((stream) => {
      // Async handler that never resolves, simulating a hung consumer
      stream.onData(() => new Promise<void>(() => {}));
    });

    const pty = sender.openPty("hung-async");
    // 8 KiB fills the initial credit window to 0; next 4 KiB stays buffered within maxBufferedBytesPerStream
    await pty.send(new Uint8Array(8 * 1024).fill(1));
    const starvedSend = pty.send(new Uint8Array(4 * 1024).fill(2));
    const starvedResult = starvedSend.then(
      () => ({ rejected: false as const, error: undefined }),
      (err: unknown) => ({ rejected: true as const, error: err }),
    );

    await vi.advanceTimersByTimeAsync(600);

    const outcome = await starvedResult;
    expect(outcome.rejected).toBe(true);
    expect(isKotoTransportError(outcome.error) && outcome.error.code).toBe("slow_consumer");
    expect(pty.state).toBe("closed");

    // Control plane on the same connection remains healthy
    expect(sender.state).toBe("open");
    await expect(sender.request("ping")).resolves.toEqual({ ok: true });

    sender.close();
    receiver.close();
  });

  it("closes the physical connection with protocol_error on malformed wire frames and propagates RPC errors", async () => {
    // RPC errors: not_found & timeout
    {
      vi.useFakeTimers();
      const { left, right } = createInMemoryDuplexPair();
      const client = new StreamMux(left, { heartbeat: { enabled: false } });
      const server = new StreamMux(right, { heartbeat: { enabled: false } });

      await expect(client.request("missing.method")).rejects.toSatisfy(
        (err: unknown) => isKotoTransportError(err) && err.code === "not_found",
      );

      server.onRequest(() => new Promise<undefined>(() => {}));
      const timedOut = client.request("slow.method", undefined, { timeoutMs: 250 });
      const outcomePromise = timedOut.then(
        () => undefined,
        (err: unknown) => err,
      );
      await vi.advanceTimersByTimeAsync(300);
      const err = await outcomePromise;
      expect(isKotoTransportError(err) && err.code === "timeout").toBe(true);

      client.close();
      server.close();
      vi.useRealTimers();
    }

    // Malformed text frame triggers protocol_error & disconnect
    {
      const { left, right } = createInMemoryDuplexPair();
      const receiver = new StreamMux(right, { heartbeat: { enabled: false } });
      const errors: KotoError[] = [];
      receiver.onError((e) => errors.push(e));

      await left.send({ kind: "text", data: "{not valid json" });
      await vi.waitFor(() => expect(receiver.state).toBe("closed"));
      expect(errors[0]?.code).toBe("protocol_error");
      expect(left.state).toBe("closed");
    }

    // Malformed binary frame triggers protocol_error & disconnect
    {
      const { left, right } = createInMemoryDuplexPair();
      const receiver = new StreamMux(right, { heartbeat: { enabled: false } });
      const errors: KotoError[] = [];
      receiver.onError((e) => errors.push(e));

      await left.send({ kind: "binary", data: new Uint8Array([0xff, 0x00]) });
      await vi.waitFor(() => expect(receiver.state).toBe("closed"));
      expect(errors[0]?.code).toBe("protocol_error");
      expect(left.state).toBe("closed");
    }
  });
});
