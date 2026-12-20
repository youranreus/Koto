import { channel } from "node:diagnostics_channel";
import { expect, it, vi } from "vitest";
import { createInMemoryDuplexPair } from "../packages/transport/src/frame-channel.ts";
import { StreamMux } from "../packages/transport/src/stream-mux.ts";

it("reports only actual outbound lane and pre-send queue time while subscribed", async ({
  onTestFinished,
}) => {
  const diagnostics = channel("koto.stream-mux.queue");
  const samples: unknown[] = [];
  const listener = (sample: unknown) => {
    samples.push(sample);
  };
  const { left } = createInMemoryDuplexPair();
  const mux = new StreamMux(left, { heartbeat: { enabled: false } });
  let now = 10;
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  onTestFinished(() => {
    clock.mockRestore();
    diagnostics.unsubscribe(listener);
    mux.close();
  });
  const frame = {
    type: "event",
    channel: "session:private",
    event: "session.test",
    epochId: "private",
    timestamp: "2026-12-10T12:00:00.000Z",
    payload: { text: "private" },
  } as const;
  const unmeasured = mux.sendEvent({ ...frame, channel: "events", seq: 1 });
  diagnostics.subscribe(listener);
  mux.sendEphemeral({
    type: "ephemeral",
    channel: "session:private",
    event: "turn.delta",
    chunkIndex: 1,
    payload: { delta: "private" },
  });
  now = 14;
  const event = mux.sendEvent({ ...frame, seq: 1 });
  now = 18;
  await Promise.all([event, unmeasured]);
  expect(samples).toEqual([
    { lane: "delta", waitMs: 8 },
    { lane: "session", waitMs: 4 },
  ]);
});

it("uses the file, history, backup and terminal lanes for their own work", async ({
  onTestFinished,
}) => {
  const diagnostics = channel("koto.stream-mux.queue");
  const lanes: string[] = [];
  const listener = (sample: unknown) => {
    lanes.push((sample as { lane: string }).lane);
  };
  const { left, right } = createInMemoryDuplexPair();
  const client = new StreamMux(left, { heartbeat: { enabled: false } });
  const hub = new StreamMux(right, { heartbeat: { enabled: false } });
  hub.onRequest(async () => ({}));
  onTestFinished(() => {
    diagnostics.unsubscribe(listener);
    client.close();
    hub.close();
  });
  diagnostics.subscribe(listener);
  await Promise.all([
    client.request("hub.machine.proxy", { method: "project.file.chunk" }),
    client.request("hub.session.transcript"),
    client.request("hub.machine.sync.part"),
    client.openPty("private").send(new Uint8Array([1])),
  ]);
  for (const lane of ["files", "history", "backup"])
    expect(lanes.filter((l) => l === lane)).toHaveLength(2);
  expect(lanes.filter((l) => l === "pty")).toHaveLength(1);
});
