import type { EphemeralFrame, EventFrame, KotoError, SubFrame } from "@koto/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { encodePtyDataFrame, MAX_BINARY_FRAME_BYTES } from "./binary-frame.ts";
import { EVENTS_CHANNEL, ptyChannel, sessionChannel } from "./channels.ts";
import { isKotoTransportError } from "./errors.ts";
import { createInMemoryDuplexPair, type FrameChannelCloseEvent } from "./frame-channel.ts";
import {
  type ControlWireFrame,
  DEFAULT_MAX_AUTHORITATIVE_BUFFER_BYTES,
  DEFAULT_RPC_TIMEOUT_MS,
  MAX_TEXT_FRAME_BYTES,
  type PtyStream,
  type PtyStreamCloseEvent,
  StreamMux,
  WORKTREE_RPC_TIMEOUT_MS,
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
    const hub = new StreamMux(right, { heartbeat: { enabled: false } });

    const hubSubs: SubFrame[] = [];
    hub.onSubscribe((sub) => hubSubs.push(sub));
    hub.onRequest(async (req) => {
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

    const hubPtyChunks: Uint8Array[] = [];
    hub.onPtyStream((stream) => {
      stream.onData((chunk) => {
        hubPtyChunks.push(chunk);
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
      hub.sendEvent(makeEvent("events", 1, { kind: "machine.online" })),
      hub.sendEvent(makeEvent(sessionChannel("sess-1"), 1, { text: "turn committed" })),
      clientPty.send(ptyInput),
    ]);
    hub.sendEphemeral(makeEphemeral(sessionChannel("sess-1"), 0, "streaming..."));

    await vi.waitFor(() => {
      expect(receivedGlobalEvents).toHaveLength(1);
      expect(receivedSessionEvents).toHaveLength(1);
      expect(receivedEphemerals).toHaveLength(1);
      expect(concatBytes(receivedPtyChunks)).toEqual(ptyInput);
    });

    expect(rpcResult).toEqual({ pong: "hello" });
    expect(hubSubs).toHaveLength(1);
    expect(hubSubs[0]?.channel).toBe("events");
    expect(concatBytes(hubPtyChunks)).toEqual(ptyInput);

    client.close();
    hub.close();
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
    const hub = new StreamMux(right, {
      heartbeat: { enabled: false },
      pty: {
        initialCreditBytes: 512 * 1024,
        maxChunkBytes: 8 * 1024,
        maxBufferedBytesPerStream: 512 * 1024,
      },
    });

    hub.onRequest(async (req) => ({ seq: req.params?.seq ?? 0 }));

    let ptyBytesReceived = 0;
    hub.onPtyStream((stream) => {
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

    // Issue control RPC mid-flood and verify it preempts the PTY & ephemeral backlog
    const rpcStart = performance.now();
    const rpcResult = await client.request("control.echo", { seq: 7 });
    const rpcLatencyMs = performance.now() - rpcStart;
    const ptyBytesAtRpcCompletion = ptyBytesReceived;

    expect(rpcResult).toEqual({ seq: 7 });
    expect(ptyBytesAtRpcCompletion).toBeLessThan(ptyPayload.byteLength);
    expect(rpcLatencyMs).toBeLessThan(80);

    await ptySendPromise;
    await vi.waitFor(() => {
      expect(ptyBytesReceived).toBe(ptyPayload.byteLength);
    });

    client.close();
    hub.close();
  });

  it("coalesces or evicts intermediate ephemeral chunks on high water without blocking other channels", async () => {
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
    const statuses = new Set<string>();
    for (let i = 0; i < 40; i += 1) {
      statuses.add(
        sender.sendEphemeral(makeEphemeral(sessionChannel("sess-1"), i, `chunk-${i};`)).status,
      );
    }
    const authSend = sender.sendEvent(makeEvent("events", 1, { important: "yes" }));

    const stats = sender.getStats();
    expect(stats.ephemeralDroppedCount + stats.ephemeralCoalescedCount).toBeGreaterThan(0);
    expect(stats.ephemeralQueuedFrames).toBeLessThanOrEqual(4);
    expect(statuses.has("coalesced") || statuses.has("evicted_older")).toBe(true);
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
        // Simulate a frozen PTY consumer: pause immediately and never consume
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

  it("does not resurrect a closed PTY stream if late in-flight DATA frames arrive", async () => {
    const { left, right } = createInMemoryDuplexPair();
    const receiver = new StreamMux(right, { heartbeat: { enabled: false } });

    const openedIds: string[] = [];
    receiver.onPtyStream((stream) => {
      openedIds.push(stream.ptyId);
      stream.close();
    });

    await left.send({
      kind: "binary",
      data: encodePtyDataFrame("pty:ghost", new Uint8Array([1, 2])),
    });
    await left.send({
      kind: "binary",
      data: encodePtyDataFrame("pty:ghost", new Uint8Array([3, 4])),
    });

    await vi.waitFor(() => expect(openedIds).toEqual(["ghost"]));
    expect(receiver.getPty("ghost")).toBeUndefined();
    // A delayed spawn or attach response must not reclaim a dead channel.
    expect(() => receiver.claimPty("ghost")).toThrow();
    const owned = receiver.claimPty("live");
    expect(() => receiver.claimPty("live")).toThrow();
    owned.close();
    expect(receiver.getStats().activePtyStreams).toBe(0);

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

  it("keeps healthy connections alive via Ping/Pong, ignores late internal pongs, and triggers timeout callback on dead connections", async () => {
    vi.useFakeTimers();

    const { left, right } = createInMemoryDuplexPair();
    const client = new StreamMux(left, {
      heartbeat: { enabled: true, intervalMs: 1_000, timeoutMs: 500, maxMissed: 2 },
    });
    const hub = new StreamMux(right, {
      heartbeat: { enabled: false },
    });

    const leakedControlFrames: ControlWireFrame[] = [];
    client.onControlFrame((frame) => leakedControlFrames.push(frame));

    const timeoutErrors: KotoError[] = [];
    const closeEvents: FrameChannelCloseEvent[] = [];
    client.onHeartbeatTimeout((err) => timeoutErrors.push(err));
    client.onClose((ev) => closeEvents.push(ev));

    // Advance across multiple healthy heartbeat intervals
    await vi.advanceTimersByTimeAsync(3_200);
    expect(client.state).toBe("open");
    expect(timeoutErrors).toHaveLength(0);
    expect(client.getStats().lastPongAt).not.toBeNull();
    expect(client.diagnostics().samples).toHaveLength(3);
    expect(leakedControlFrames).toHaveLength(0);

    // Inject a late internal pong and confirm it is swallowed rather than leaked to controlListeners
    await right.send({
      kind: "text",
      data: JSON.stringify({ type: "res", id: "$ping:999", ok: true, result: { late: true } }),
    });
    expect(leakedControlFrames).toHaveLength(0);

    // Simulate zombie/blackholed TCP connection (no Pong replies)
    right.setDropInbound(true);

    await vi.advanceTimersByTimeAsync(2_500);

    expect(timeoutErrors).toHaveLength(1);
    expect(timeoutErrors[0]?.code).toBe("timeout");
    expect(timeoutErrors[0]?.retryable).toBe(true);
    expect(client.state).toBe("closed");
    expect(left.state).toBe("closed");
    expect(closeEvents[0]?.error?.code).toBe("timeout");

    hub.close();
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
      // Async handler that never resolves, simulating a hung PTY consumer
      stream.onData(() => new Promise<void>(() => {}));
    });

    const pty = sender.openPty("hung-async");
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

  it("enforces 4 MiB text frame cap, validates inbound channels, validates options, and propagates RPC errors", async () => {
    // Constructor option bounds validation
    {
      const { left } = createInMemoryDuplexPair();
      expect(() => new StreamMux(left, { pty: { creditReplenishRatio: 1.5 } })).toThrow();
      expect(
        () => new StreamMux(left, { pty: { maxChunkBytes: MAX_BINARY_FRAME_BYTES } }),
      ).toThrow();
      left.close();
    }

    // RPC errors: not_found & timeout
    {
      vi.useFakeTimers();
      const { left, right } = createInMemoryDuplexPair();
      const client = new StreamMux(left, { heartbeat: { enabled: false } });
      const hub = new StreamMux(right, { heartbeat: { enabled: false } });

      await expect(client.request("missing.method")).rejects.toSatisfy(
        (err: unknown) => isKotoTransportError(err) && err.code === "not_found",
      );

      hub.onRequest(() => new Promise<undefined>(() => {}));
      const timedOut = client.request("slow.method", undefined, { timeoutMs: 250 });
      const outcomePromise = timedOut.then(
        () => undefined,
        (err: unknown) => err,
      );
      await vi.advanceTimersByTimeAsync(300);
      const err = await outcomePromise;
      expect(isKotoTransportError(err) && err.code === "timeout").toBe(true);

      client.close();
      hub.close();
      vi.useRealTimers();
    }

    // Outbound & inbound 4 MiB JSON text frame cap
    {
      const { left, right } = createInMemoryDuplexPair();
      const sender = new StreamMux(left, { heartbeat: { enabled: false } });
      const receiver = new StreamMux(right, { heartbeat: { enabled: false } });
      const receiverErrors: KotoError[] = [];
      receiver.onError((e) => receiverErrors.push(e));

      const oversizedPayload = "a".repeat(MAX_TEXT_FRAME_BYTES);
      await expect(
        sender.sendEvent(makeEvent("events", 1, { oversizedPayload })),
      ).rejects.toSatisfy(
        (err: unknown) => isKotoTransportError(err) && err.code === "protocol_error",
      );

      // Inbound > 4 MiB text frame closes connection with protocol_error
      await left.send({ kind: "text", data: `${oversizedPayload}x` });
      await vi.waitFor(() => expect(receiver.state).toBe("closed"));
      expect(receiverErrors[0]?.code).toBe("protocol_error");
      sender.close();
    }

    // Inbound invalid channel on sub frame triggers protocol_error & disconnect
    {
      const { left, right } = createInMemoryDuplexPair();
      const receiver = new StreamMux(right, { heartbeat: { enabled: false } });
      const errors: KotoError[] = [];
      receiver.onError((e) => errors.push(e));

      await left.send({
        kind: "text",
        data: JSON.stringify({ type: "sub", id: "bad-sub", channel: "invalid:chan" }),
      });
      await vi.waitFor(() => expect(receiver.state).toBe("closed"));
      expect(errors[0]?.code).toBe("protocol_error");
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

  it("auto-applies 60s timeout for worktree.create and session.create with createWorktree", async () => {
    vi.useFakeTimers();
    const { left, right } = createInMemoryDuplexPair();
    const client = new StreamMux(left, { heartbeat: { enabled: false } });
    const hub = new StreamMux(right, { heartbeat: { enabled: false } });

    // Never resolve requests on hub so we observe client-side RPC timeouts directly
    hub.onRequest(() => new Promise(() => {}));

    const regularSessionReq = client.request("session.create", {
      projectId: "proj-1",
      harnessId: "codex",
    });
    const nullWorktreeSessionReq = client.request("session.create", {
      projectId: "proj-1",
      harnessId: "codex",
      createWorktree: null,
    });
    const worktreeCreateReq = client.request("worktree.create", {
      projectId: "proj-1",
      branch: "feat/slow-setup",
    });
    const sessionWithWorktreeReq = client.request("session.create", {
      projectId: "proj-1",
      harnessId: "codex",
      createWorktree: { branch: "feat/session-wt" },
    });
    const explicitOverrideReq = client.request(
      "worktree.create",
      { projectId: "proj-1", branch: "feat/custom-timeout" },
      { timeoutMs: 2_000 },
    );

    // Attach catch handlers immediately to avoid unhandled rejection warnings while advancing fake timers
    const settled = {
      regular: null as unknown,
      nullWorktree: null as unknown,
      worktreeCreate: null as unknown,
      sessionWithWorktree: null as unknown,
      explicitOverride: null as unknown,
    };
    void regularSessionReq.catch((err) => {
      settled.regular = err;
    });
    void nullWorktreeSessionReq.catch((err) => {
      settled.nullWorktree = err;
    });
    void worktreeCreateReq.catch((err) => {
      settled.worktreeCreate = err;
    });
    void sessionWithWorktreeReq.catch((err) => {
      settled.sessionWithWorktree = err;
    });
    void explicitOverrideReq.catch((err) => {
      settled.explicitOverride = err;
    });

    // At 2,000ms only explicit override times out
    await vi.advanceTimersByTimeAsync(2_000);
    expect(isKotoTransportError(settled.explicitOverride)).toBe(true);
    if (isKotoTransportError(settled.explicitOverride)) {
      expect(settled.explicitOverride.code).toBe("timeout");
      expect(settled.explicitOverride.kotoError.details?.timeoutMs).toBe(2_000);
    }
    expect(settled.regular).toBeNull();
    expect(settled.worktreeCreate).toBeNull();
    expect(settled.sessionWithWorktree).toBeNull();

    // At 15,000ms regular session.create and null-createWorktree time out, but worktree RPCs stay alive
    await vi.advanceTimersByTimeAsync(DEFAULT_RPC_TIMEOUT_MS - 2_000);
    expect(isKotoTransportError(settled.regular)).toBe(true);
    expect(isKotoTransportError(settled.nullWorktree)).toBe(true);
    if (isKotoTransportError(settled.regular)) {
      expect(settled.regular.code).toBe("timeout");
      expect(settled.regular.kotoError.details?.timeoutMs).toBe(DEFAULT_RPC_TIMEOUT_MS);
    }
    expect(settled.worktreeCreate).toBeNull();
    expect(settled.sessionWithWorktree).toBeNull();

    // At 60,000ms both worktree RPCs time out with WORKTREE_RPC_TIMEOUT_MS
    await vi.advanceTimersByTimeAsync(WORKTREE_RPC_TIMEOUT_MS - DEFAULT_RPC_TIMEOUT_MS);
    expect(isKotoTransportError(settled.worktreeCreate)).toBe(true);
    expect(isKotoTransportError(settled.sessionWithWorktree)).toBe(true);
    if (isKotoTransportError(settled.worktreeCreate)) {
      expect(settled.worktreeCreate.code).toBe("timeout");
      expect(settled.worktreeCreate.kotoError.details?.timeoutMs).toBe(WORKTREE_RPC_TIMEOUT_MS);
    }
    if (isKotoTransportError(settled.sessionWithWorktree)) {
      expect(settled.sessionWithWorktree.code).toBe("timeout");
      expect(settled.sessionWithWorktree.kotoError.details?.timeoutMs).toBe(
        WORKTREE_RPC_TIMEOUT_MS,
      );
    }

    client.close();
    hub.close();
  });
});

it("waits for the matching subscription response and preserves a rejected cursor", async () => {
  const { left, right } = createInMemoryDuplexPair();
  const client = new StreamMux(left, { heartbeat: { enabled: false } });
  const hub = new StreamMux(right, { heartbeat: { enabled: false } });
  const received: string[] = [];
  hub.onSubscribe(({ id }) => received.push(id));
  const first = client.subscribeConfirmed({ id: "a", channel: "events" });
  const second = client.subscribeConfirmed({ id: "b", channel: "session:s" });
  await vi.waitFor(() => expect(received).toEqual(["a", "b"]));
  await hub.sendControlFrame({ type: "res", id: "b", ok: true, result: { throughSeq: 8 } });
  await expect(second).resolves.toEqual({ throughSeq: 8 });
  const rejected = expect(first).rejects.toMatchObject({
    kotoError: { code: "resync_required", details: { expectedEpochId: "next" } },
  });
  await hub.sendControlFrame({
    type: "res",
    id: "a",
    ok: false,
    error: {
      code: "resync_required",
      message: "stale",
      retryable: true,
      details: { expectedEpochId: "next" },
    },
  });
  await rejected;
  client.close();
});

it("releases pending subscriptions on abort, timeout and disconnect", async () => {
  const { left, right } = createInMemoryDuplexPair();
  const client = new StreamMux(left, { heartbeat: { enabled: false } });
  const hub = new StreamMux(right, { heartbeat: { enabled: false } });
  const seen: string[] = [];
  hub.onSubscribe(({ id }) => seen.push(id));
  const controller = new AbortController();
  await expect(
    client.subscribeConfirmed({ id: "before", channel: "events" }, { signal: AbortSignal.abort() }),
  ).rejects.toMatchObject({ name: "AbortError" });
  const pending = client.subscribeConfirmed(
    { id: "cancel", channel: "events" },
    { signal: controller.signal, timeoutMs: 100 },
  );
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await expect(
    client.subscribeConfirmed({ id: "late", channel: "events" }, { timeoutMs: 10 }),
  ).rejects.toMatchObject({ kotoError: { code: "timeout" } });
  expect(seen).toEqual(["cancel", "late"]);
  const disconnected = client.subscribeConfirmed({ id: "closed", channel: "events" });
  const failure = expect(disconnected).rejects.toMatchObject({
    kotoError: { code: "machine_disconnected" },
  });
  hub.close();
  await failure;
});

it("preserves draft, reliable catch-up and live order despite ephemeral byte pressure", async () => {
  const { left, right } = createInMemoryDuplexPair();
  const hub = new StreamMux(left, {
    heartbeat: { enabled: false },
    ephemeral: { maxQueuedBytes: 512 },
  });
  const client = new StreamMux(right, { heartbeat: { enabled: false } });
  const order: string[] = [];
  client.onEvent(({ seq }) => order.push(String(seq)));
  client.onEphemeral(({ event }) => order.push(event));
  const channel = sessionChannel("s");
  const replay = hub.sendEvent(makeEvent(channel, 1));
  hub.sendEphemeral(makeEphemeral(channel, 1, "a"));
  const snapshot = hub.sendReliableEphemeral({
    ...makeEphemeral(channel, 2, "b".repeat(1024)),
    event: "turn_draft_snapshot",
  });
  const marker = hub.sendReliableEphemeral({
    type: "ephemeral",
    channel,
    event: "session.caught_up",
    payload: {},
  });
  const live = hub.sendEvent(makeEvent(channel, 2));
  await Promise.all([replay, snapshot, marker, live]);
  await vi.waitFor(() =>
    expect(order).toEqual(["1", "turn.delta", "turn_draft_snapshot", "session.caught_up", "2"]),
  );
  client.close();
});

it("prioritizes stop and live output over file reads, history and backup without starving backfill", async () => {
  const { left, right } = createInMemoryDuplexPair();
  const client = new StreamMux(left, { heartbeat: { enabled: false } });
  const hub = new StreamMux(right, { heartbeat: { enabled: false } });
  const received: string[] = [];
  hub.onRequest(({ method }) => {
    received.push(method);
    return null;
  });
  hub.onEphemeral(() => received.push("delta"));
  const queued = [
    client.request("first"),
    client.request("hub.machine.sync.part"),
    client.request("hub.session.transcript"),
    client.request("project.file.read"),
  ];
  client.sendEphemeral(makeEphemeral(sessionChannel("s"), 1, "a"));
  queued.push(client.request("session.stop"));
  await Promise.all(queued);
  expect(received).toEqual([
    "first",
    "session.stop",
    "delta",
    "project.file.read",
    "hub.session.transcript",
    "hub.machine.sync.part",
  ]);
  const busy = client.request("session.stop");
  const backup = client.request("hub.machine.sync.part");
  await Promise.all([
    busy,
    backup,
    ...Array.from({ length: 200 }, () => client.request("session.stop")),
  ]);
  expect(received.lastIndexOf("hub.machine.sync.part")).toBeLessThan(received.length - 1);
  client.close();
});

it.each(["turn", "subscription"])("never coalesces text across a %s boundary", async (boundary) => {
  const { left, right } = createInMemoryDuplexPair();
  const sender = new StreamMux(left, {
    heartbeat: { enabled: false },
    ephemeral: { maxQueuedFrames: 1 },
  });
  const receiver = new StreamMux(right, { heartbeat: { enabled: false } });
  const seen: EphemeralFrame[] = [];
  receiver.onEphemeral((frame) => seen.push(frame));
  const busy = sender.sendEvent(makeEvent("events", 1));
  for (const delta of ["old", "new"]) {
    sender.sendEphemeral({
      ...makeEphemeral(sessionChannel("s"), 1, delta),
      subscriptionId: boundary === "subscription" ? delta : "same",
      payload: { turnId: boundary === "turn" ? delta : "same", delta },
    });
  }
  await busy;
  await vi.waitFor(() => expect(seen).toHaveLength(1));
  expect(seen[0]?.payload).toEqual({ turnId: boundary === "turn" ? "new" : "same", delta: "new" });
  sender.close();
});

it("counts an interruption once across retries and a restart, and ages events out", async () => {
  vi.useFakeTimers();
  const { ConnectionHistory } = await import("./diagnostics.ts");
  const history = new ConnectionHistory();
  const pair = createInMemoryDuplexPair();
  const client = new StreamMux(pair.left, {
    heartbeat: { intervalMs: 100, timeoutMs: 100, maxMissed: 1 },
  });
  history.attach(client);
  await vi.advanceTimersByTimeAsync(200);
  expect(history.snapshot().events.at(-1)?.reason).toBe("heartbeat_timeout");
  for (let i = 0; i < 3; i++) history.record("retry");
  const restored = new ConnectionHistory(history.snapshot().events);
  await vi.advanceTimersByTimeAsync(500);
  const next = new StreamMux(createInMemoryDuplexPair().left, { heartbeat: { enabled: false } });
  restored.attach(next);
  expect(restored.snapshot()).toMatchObject({ disconnects24h: 1, reconnects1h: 1 });
  expect(restored.snapshot().events.at(-1)).toMatchObject({ kind: "recovered", durationMs: 500 });
  next.close();
  await vi.advanceTimersByTimeAsync(86_400_000);
  expect(restored.snapshot().events).toEqual([]);
});

it("keeps a responsive session through one delayed heartbeat but bounds a silent connection", async () => {
  vi.useFakeTimers();
  const { left, right } = createInMemoryDuplexPair();
  const client = new StreamMux(left, { heartbeat: { intervalMs: 100, timeoutMs: 100 } });
  const hub = new StreamMux(right, { heartbeat: { enabled: false } });
  right.setDropInbound(true);
  await vi.advanceTimersByTimeAsync(205);
  right.setDropInbound(false);
  hub.onRequest(() => ({ online: true }));
  expect(await client.request("hub.status")).toEqual({ online: true });
  await vi.advanceTimersByTimeAsync(60);
  expect(client.state).toBe("open");
  expect(client.diagnostics()).toMatchObject({ timeouts: 1, disconnects24h: 0 });
  right.setDropInbound(true);
  const blocked = client.request("hub.status", {}, { timeoutMs: 40 });
  const failed = expect(blocked).rejects.toMatchObject({ kotoError: { code: "timeout" } });
  await vi.advanceTimersByTimeAsync(50);
  await failed;
  expect(client.state).toBe("open");
  await vi.advanceTimersByTimeAsync(400);
  expect(client.state).toBe("closed");
  expect(hub.diagnostics().events.at(-1)?.reason).toBe("unknown");
});

it("probes only while idle and skips pings while inbound traffic keeps arriving", async () => {
  vi.useFakeTimers();
  const { left, right } = createInMemoryDuplexPair();
  const outboundFrames: string[] = [];
  right.onFrame((raw) => {
    if (raw.kind === "text") outboundFrames.push(raw.data);
  });
  const client = new StreamMux(left);
  const hub = new StreamMux(right, { heartbeat: { enabled: false } });

  for (let i = 1; i <= 4; i++) {
    await vi.advanceTimersByTimeAsync(10_000);
    await hub.sendEvent(makeEvent(EVENTS_CHANNEL, i, { tick: i }));
  }

  expect(client.state).toBe("open");
  expect(outboundFrames.filter((text) => text.includes("$koto.ping"))).toHaveLength(0);
  expect(client.diagnostics().samples).toHaveLength(0);
  hub.close();
});

it("requires 15 seconds of continuous silence after the idle probe and resets on any inbound frame", async () => {
  vi.useFakeTimers();
  const { left, right } = createInMemoryDuplexPair();
  const client = new StreamMux(left);

  // Silent for 15s idle + 14s probe window (2 missed 5s probes): still open.
  await vi.advanceTimersByTimeAsync(29_000);
  expect(client.state).toBe("open");
  expect(client.getStats().missedHeartbeats).toBe(2);

  // Any valid inbound frame resets missed count and silence timer back to full idle window.
  await right.send({
    kind: "text",
    data: JSON.stringify({
      type: "event",
      channel: EVENTS_CHANNEL,
      event: "hub.status_changed",
      seq: 1,
      epochId: "epoch-1",
      timestamp: new Date().toISOString(),
      payload: { alive: true },
    }),
  });
  expect(client.getStats().missedHeartbeats).toBe(0);

  // Must tolerate another 15s idle + 14.999s silence without disconnecting.
  await vi.advanceTimersByTimeAsync(29_999);
  expect(client.state).toBe("open");

  // At 15s continuous silence after the idle probe, heartbeat_timeout closes the connection.
  await vi.advanceTimersByTimeAsync(1);
  expect(client.state).toBe("closed");
  expect(client.diagnostics()).toMatchObject({
    samples: [],
    disconnects24h: 1,
  });
  expect(client.diagnostics().events.at(-1)?.reason).toBe("heartbeat_timeout");
});

it("checks a changed network immediately without treating suspend or adapter shutdown as an outage", async () => {
  vi.useFakeTimers();
  const { ConnectionHistory } = await import("./diagnostics.ts");
  const { left, right } = createInMemoryDuplexPair();
  const client = new StreamMux(left);
  const hub = new StreamMux(right);
  const history = new ConnectionHistory();
  history.attach(client);
  history.record("suspended");
  await vi.advanceTimersByTimeAsync(10);
  expect(history.snapshot().samples).toEqual([]);
  history.record("network");
  await vi.advanceTimersByTimeAsync(10);
  expect(history.snapshot().samples).toHaveLength(1);
  left.close({ code: 1000, reason: "private detail" });
  expect(history.snapshot()).toMatchObject({ disconnects24h: 0 });
  expect(history.snapshot().events.at(-1)).toMatchObject({ kind: "closed", reason: "manual" });
  expect(hub.diagnostics().events.at(-1)?.reason).toBe("unknown");
  expect(JSON.stringify(history.snapshot())).not.toContain("private detail");
});

it("wraps pre-wire request schema and channel validation failures as protocol_error with preWire=true", async () => {
  const { left, right } = createInMemoryDuplexPair();
  const outbound: string[] = [];
  right.onFrame((raw) => {
    if (raw.kind === "text") outbound.push(raw.data);
  });
  const client = new StreamMux(left, { heartbeat: { enabled: false } });

  // Empty method fails reqFrameSchema.parse before touching the wire.
  let schemaErr: unknown;
  try {
    await client.request("", { hello: "world" });
  } catch (err) {
    schemaErr = err;
  }
  if (!isKotoTransportError(schemaErr)) {
    throw new Error("Expected KotoTransportError for invalid request frame");
  }
  expect(schemaErr.code).toBe("protocol_error");
  expect(schemaErr.details?.preWire).toBe(true);

  // Invalid logical channel fails parseLogicalChannel before touching the wire.
  let channelErr: unknown;
  try {
    await client.request("ping", {}, { channel: "bad:chan" as "control" });
  } catch (err) {
    channelErr = err;
  }
  if (!isKotoTransportError(channelErr)) {
    throw new Error("Expected KotoTransportError for invalid channel");
  }
  expect(channelErr.code).toBe("protocol_error");
  expect(channelErr.details?.preWire).toBe(true);

  expect(outbound).toEqual([]);
  client.close();
});
