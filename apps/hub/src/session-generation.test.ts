import type { EphemeralFrame } from "@koto/protocol";
import type { StreamMux } from "@koto/transport";
import { expect, it } from "vitest";
import { SessionRelay } from "./session-relay.ts";

it("rejects delayed upstream drafts before rewriting IDs for current and legacy viewers", async () => {
  const relay = new SessionRelay();
  const ids: string[] = [];
  let emit: ((frame: EphemeralFrame) => void) | undefined;
  const upstream = {
    state: "open",
    onChannelEvent: () => () => {},
    onChannelEphemeral: (_: string, handler: typeof emit) => {
      emit = handler;
      return () => {};
    },
    subscribeConfirmed: async ({ id }: { id: string }) => {
      ids.push(id);
      return {
        status: "subscribed",
        mode: "up_to_date",
        epochId: "e",
        sessionId: "s",
        sessionSeq: 1,
        hasActiveTurn: true,
      };
    },
    unsubscribe: async () => {},
  } as unknown as StreamMux;
  relay.reconnect("m", upstream, true);
  function join(id: string, tagged = true) {
    const frames: EphemeralFrame[] = [];
    const client = {
      state: "open",
      sendControlFrame: async () => {},
      sendReliableEphemeral: async (frame: EphemeralFrame) => {
        frames.push(frame);
      },
    } as unknown as StreamMux;
    relay.subscribe("s", "m", client, upstream, 1, "e", id, tagged);
    return { frames, client };
  }
  const old = join("old");
  relay.unsubscribe(old.client, "s");
  const first = join("first");
  const legacy = join("legacy", false);
  expect(ids).toHaveLength(2);
  expect(ids[0]).not.toBe(ids[1]);
  for (const subscriptionId of ids)
    emit?.({
      type: "ephemeral",
      channel: "session:s",
      event: "turn_draft_snapshot",
      subscriptionId,
      chunkIndex: 1,
      payload: {
        sessionId: "s",
        turnId: "turn",
        text: subscriptionId,
        chunkIndex: 1,
        updatedAt: new Date().toISOString(),
        thinking: "",
        toolCalls: [],
      },
    });
  await expect.poll(() => first.frames.map((f) => f.subscriptionId)).toEqual(["first", "first"]);
  expect(first.frames[0]?.payload.text).toBe(ids[1]);
  expect(legacy.frames.map((f) => f.subscriptionId)).toEqual([undefined]);
  expect(legacy.frames[0]?.payload.text).toBe(ids[1]);
  const late = join("late");
  expect(late.frames.map((f) => f.subscriptionId)).toEqual(["late", "late"]);
  expect(late.frames[0]?.payload.text).toBe(ids[1]);
  relay.clear();
});
