import { channel } from "node:diagnostics_channel";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import { workspaceFiles } from "../packages/client-core/src/workspace-files.ts";
import {
  hubSessionTranscriptResultSchema,
  ptySpawnResultSchema,
  sessionSnapshotSchema,
} from "../packages/protocol/src/index.ts";
import { createInMemoryDuplexPair } from "../packages/transport/src/frame-channel.ts";
import { StreamMux } from "../packages/transport/src/stream-mux.ts";
import { cleanup, fixture } from "./session-sync-fixture.ts";
import { captureQueues } from "./session-sync-queues.ts";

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

const probe = process.env.KOTO_SYNC_QUEUE_PROBE;
it.skipIf(!probe)(
  "real supplemental file, history, PTY and large transfer queues",
  { timeout: 30000 },
  async () => {
    if (!probe) return;
    const { b, auth, remote, streamId, streams, done } = await fixture();
    const session = sessionSnapshotSchema.parse(
      await b.local.request("session.snapshot", { sessionId: streamId }),
    ).session;
    const file = workspaceFiles(remote, session, () => {});
    const source = "x".repeat(600000);
    writeFileSync(join(b.project, "sample.txt"), source);
    const pty = ptySpawnResultSchema.parse(
      await b.local.request(
        "pty.spawn",
        { projectId: session.projectId, cols: 80, rows: 24, shell: "/bin/sh" },
        crypto.randomUUID(),
      ),
    );
    const stream = b.local.openPty?.(pty.ptyId);
    if (!stream) throw Error("No terminal");
    cleanup.push(() => stream.close());
    let text = "";
    stream.onData((chunk) => {
      text = (text + new TextDecoder().decode(chunk)).slice(-1024);
    });
    await b.local.request(
      "session.prompt",
      { sessionId: streamId, prompt: "test" },
      crypto.randomUUID(),
    );
    await expect.poll(() => streams.has("test")).toBe(true);
    const history = async () =>
      hubSessionTranscriptResultSchema.parse(
        await auth.services?.request("hub.session.transcript", { sessionId: streamId, limit: 2 }),
      );
    await expect.poll(async () => (await history()).entries.length).toBe(2);
    const queues = captureQueues();
    cleanup.push(queues.stop);
    for (let i = 0; i < 10; i++) {
      const tag = `test-${i}`;
      const [read, transcript] = await Promise.all([
        file.read("sample.txt"),
        history(),
        stream.send(new TextEncoder().encode(`printf 'test-%s\\n' ${i}\n`)),
      ]);
      expect("text" in read && read.text === source).toBe(true);
      expect(transcript.entries).toHaveLength(2);
      await expect.poll(() => text.includes(tag)).toBe(true);
    }
    const delta = streams.get("test");
    if (!delta) throw Error("Missing test stream");
    for (let i = 0; i < 64; i++) delta("a".repeat(32768));
    done.resolve();
    await expect
      .poll(async () => (await history()).totalCount, { timeout: 10000 })
      .toBeGreaterThanOrEqual(4);
    const report = queues.write(probe);
    for (const lane of ["files", "history", "pty", "backup"])
      expect(report[lane]?.n, lane).toBeGreaterThan(0);
  },
);
