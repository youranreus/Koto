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

it("replays the latest speed without advancing the text chunk index", () => {
  const cache = new SessionWindow();
  const speed = { turnId: "t", tps: 10, generationMs: 500, outputTokens: 5, estimated: true };
  const channel = sessionChannel("s");
  const payload = { sessionId: "s", turnId: "t", updatedAt: new Date().toISOString() };
  cache.append({
    type: "ephemeral",
    channel,
    event: "turn.generation_speed",
    payload: { ...payload, generationSpeed: speed },
  });
  cache.append({
    type: "ephemeral",
    channel,
    event: "turn.text_delta",
    payload: { ...payload, chunkIndex: 1, delta: "正文" },
  });
  expect(cache.replay(1, 1)?.draft).toMatchObject({ text: "正文", generationSpeed: speed });
});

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

it("keeps the original upstream while a device ahead of the replay boundary joins", async () => {
  const { relay, upstream, join } = relayFixture();
  const first = join("first", 3);
  await expect.poll(() => first).toEqual(["accepted", "session.caught_up"]);
  const future = join("future", 4);
  expect(upstream.subscribeConfirmed).toHaveBeenCalledOnce();
  expect(future).toEqual(["resync_required"]);
  relay.clear();
});

it("signals a dropped upstream to accepted viewers, retries, and cancels on clear", async () => {
  const { relay, upstream, join } = relayFixture();
  const first = join("first", 3);
  await expect.poll(() => first).toEqual(["accepted", "session.caught_up"]);
  upstream.subscribeConfirmed.mockRejectedValueOnce(new Error("timeout"));
  relay.reconnect("m", upstream as unknown as StreamMux);
  await expect.poll(() => first).toContain("session.resync_required");
  await expect.poll(() => upstream.subscribeConfirmed.mock.calls.length).toBe(3);
  relay.clear();
});
function relayFixture() {
  const relay = new SessionRelay();
  const upstream = {
    state: "open",
    onChannelEvent: () => () => {},
    onChannelEphemeral: () => () => {},
    subscribeConfirmed: vi.fn(async () => ({
      status: "subscribed",
      mode: "up_to_date",
      sessionId: "s",
      sessionSeq: 3,
      epochId: "e",
      hasActiveTurn: false,
    })),
    unsubscribe: async () => {},
  };
  function join(id: string, seq: number) {
    const frames: string[] = [];
    const client = {
      state: "open",
      sendControlFrame: async (f: { ok: boolean; error: { code: string } }) => {
        frames.push(f.ok ? "accepted" : f.error.code);
      },
      sendReliableEphemeral: async (f: EphemeralFrame) => {
        frames.push(f.event);
      },
    };
    relay.subscribe(
      "s",
      "m",
      client as unknown as StreamMux,
      upstream as unknown as StreamMux,
      seq,
      "e",
      id,
      true,
    );
    return frames;
  }
  return { relay, upstream, join };
}

import { readFileSync } from "node:fs";
import { createKotoError, KotoTransportError } from "@koto/transport";

it("retries a pruned upstream cursor from its validated snapshot instead of requesting the same gap forever", async () => {
  const { relay, upstream, join } = relayFixture();
  const frames = join("a", 3);
  await expect.poll(() => frames).toContain("session.caught_up");
  const { snapshot } = JSON.parse(
    readFileSync(
      new URL("../../../packages/protocol/fixtures/golden-vectors.json", import.meta.url),
      "utf8",
    ),
  ).sessionSnapshots[0];
  Object.assign(snapshot.session, { machineId: "m", sessionId: "s" });
  snapshot.epochId = "e";
  upstream.subscribeConfirmed.mockRejectedValueOnce(
    new KotoTransportError(
      createKotoError("resync_required", "reset", true, {
        sessionId: "s",
        expectedEpochId: "e",
        reason: "history_pruned",
        latestSessionSeq: snapshot.sessionSeq,
        snapshot,
      }),
    ),
  );
  relay.reconnect("m", upstream as unknown as StreamMux);
  await expect.poll(() => upstream.subscribeConfirmed.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(upstream.subscribeConfirmed).toHaveBeenNthCalledWith(
    3,
    expect.objectContaining({ afterSeq: snapshot.sessionSeq }),
    expect.anything(),
  );
  relay.clear();
});
