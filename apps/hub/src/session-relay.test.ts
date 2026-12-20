import type { EphemeralFrame } from "@koto/protocol";
import { type StreamMux, sessionChannel } from "@koto/transport";
import { expect, it, vi } from "vitest";
import { SessionRelay } from "./session-relay.ts";

it("keeps a late viewer behind the initial active draft before confirming catch-up", async () => {
  const relay = new SessionRelay();
  const sessionId = "s";
  const channel = sessionChannel(sessionId);
  let push: ((frame: EphemeralFrame) => void) | undefined;
  const upstream = {
    state: "open",
    onChannelEvent: () => () => {},
    onChannelEphemeral: (_: string, fn: typeof push) => {
      push = fn;
      return () => {};
    },
    subscribeConfirmed: vi.fn(async () => ({
      status: "subscribed",
      mode: "up_to_date",
      sessionId,
      sessionSeq: 3,
      epochId: "e",
      hasActiveTurn: true,
    })),
    unsubscribe: async () => {},
  };
  function join(id: string) {
    const frames: string[] = [];
    const client = {
      state: "open",
      sendControlFrame: async () => {
        frames.push("accepted");
      },
      sendReliableEphemeral: async (f: EphemeralFrame) => {
        frames.push(f.event);
      },
    };
    relay.subscribe(
      sessionId,
      "m",
      client as unknown as StreamMux,
      upstream as unknown as StreamMux,
      3,
      "e",
      id,
      true,
    );
    return frames;
  }
  const a = join("a");
  await expect.poll(() => a).toEqual(["accepted"]);
  const b = join("b");
  expect(b).not.toContain("session.caught_up");
  const timestamp = new Date().toISOString();
  push?.({
    type: "ephemeral",
    channel,
    event: "turn_draft_snapshot",
    timestamp,
    chunkIndex: 1,
    payload: {
      sessionId,
      turnId: "t",
      text: "abc",
      thinking: "",
      toolCalls: [],
      chunkIndex: 1,
      updatedAt: timestamp,
    },
  });
  for (const frames of [a, b])
    expect(frames).toEqual(["accepted", "turn_draft_snapshot", "session.caught_up"]);
  expect(upstream.subscribeConfirmed).toHaveBeenCalledOnce();
  relay.clear();
});

import { SessionWindow } from "./session-window.ts";

it("does not rewind a draft on delayed or duplicated chunks and restores a gap from a newer snapshot", () => {
  const cache = new SessionWindow();
  const row = {
    sessionId: "s",
    turnId: "t",
    text: "第一",
    thinking: "",
    toolCalls: [],
    chunkIndex: 1,
    updatedAt: new Date().toISOString(),
  };
  const channel = sessionChannel("s");
  const first: EphemeralFrame = {
    type: "ephemeral",
    channel,
    event: "turn_draft_snapshot",
    payload: row,
    chunkIndex: 1,
  };
  const delta = (index: number): EphemeralFrame => ({
    type: "ephemeral",
    channel,
    event: "turn.text_delta",
    chunkIndex: index,
    payload: { sessionId: "s", turnId: "t", chunkIndex: index, delta: "段" },
  });
  cache.append(first);
  cache.append(delta(2));
  cache.append(delta(2));
  expect(cache.replay(1, 1)?.draft?.text).toBe("第一段");
  cache.append(first);
  expect(cache.replay(1, 1)?.draft?.text).toBe("第一段");
  cache.append(delta(4));
  expect(cache.replay(1, 1)).toBeUndefined();
  cache.repair({ ...row, chunkIndex: 2, text: "第一段" });
  expect(cache.replay(1, 1)).toBeUndefined();
  cache.repair({ ...row, chunkIndex: 4, text: "第一段续写" });
  expect(cache.replay(1, 1)?.draft?.text).toBe("第一段续写");
});
