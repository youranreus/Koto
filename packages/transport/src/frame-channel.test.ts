import { describe, expect, it } from "vitest";
import { createKotoError, isKotoTransportError } from "./errors.ts";
import {
  createInMemoryDuplexPair,
  type FrameChannelCloseEvent,
  type RawFrame,
} from "./frame-channel.ts";

describe("InMemoryDuplexChannel", () => {
  it("delivers text and binary frames in both directions without sharing binary buffers", async () => {
    const { left, right } = createInMemoryDuplexPair();
    const rightReceived: RawFrame[] = [];
    const leftReceived: RawFrame[] = [];

    right.onFrame((f) => rightReceived.push(f));
    left.onFrame((f) => leftReceived.push(f));

    const bytes = new Uint8Array([1, 2, 3, 4]);
    await left.send({ kind: "text", data: '{"hello":true}' });
    await left.send({ kind: "binary", data: bytes });
    bytes[0] = 99; // mutate after send

    await right.send({ kind: "text", data: '{"ack":true}' });

    expect(rightReceived).toEqual([
      { kind: "text", data: '{"hello":true}' },
      { kind: "binary", data: new Uint8Array([1, 2, 3, 4]) },
    ]);
    expect(leftReceived).toEqual([{ kind: "text", data: '{"ack":true}' }]);
  });

  it("applies backpressure when peer inbound is paused and resumes cleanly", async () => {
    const { left, right } = createInMemoryDuplexPair();
    const received: RawFrame[] = [];
    right.onFrame((f) => received.push(f));

    right.pauseInbound();

    let sendResolved = false;
    const pendingSend = left.send({ kind: "text", data: "blocked-frame" }).then(() => {
      sendResolved = true;
    });

    await Promise.resolve();
    expect(sendResolved).toBe(false);
    expect(received).toHaveLength(0);
    expect(left.bufferedBytes).toBeGreaterThan(0);

    right.resumeInbound();
    await pendingSend;

    expect(sendResolved).toBe(true);
    expect(left.bufferedBytes).toBe(0);
    expect(received).toEqual([{ kind: "text", data: "blocked-frame" }]);
  });

  it("propagates close to both endpoints and rejects pending/subsequent sends", async () => {
    const { left, right } = createInMemoryDuplexPair();
    const leftCloses: FrameChannelCloseEvent[] = [];
    const rightCloses: FrameChannelCloseEvent[] = [];

    left.onClose((e) => leftCloses.push(e));
    right.onClose((e) => rightCloses.push(e));

    right.pauseInbound();
    const inFlight = left.send({ kind: "text", data: "in-flight" });

    const err = createKotoError("slow_consumer", "buffer exceeded", true);
    await left.close({ code: 4008, reason: "slow_consumer", error: err });

    await expect(inFlight).rejects.toSatisfy(
      (e: unknown) => isKotoTransportError(e) && e.code === "slow_consumer",
    );
    await expect(right.send({ kind: "text", data: "after-close" })).rejects.toThrow();

    expect(left.state).toBe("closed");
    expect(right.state).toBe("closed");
    expect(leftCloses).toHaveLength(1);
    expect(leftCloses[0]?.initiatedBy).toBe("local");
    expect(leftCloses[0]?.error?.code).toBe("slow_consumer");
    expect(rightCloses).toHaveLength(1);
    expect(rightCloses[0]?.initiatedBy).toBe("remote");
  });
});
