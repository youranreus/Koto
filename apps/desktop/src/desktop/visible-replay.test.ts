import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { replaySegments, VisibleReplay } from "./visible-replay.ts";

const vectors = JSON.parse(
  readFileSync(
    new URL("../../../../packages/protocol/fixtures/visible-replay.json", import.meta.url),
    "utf8",
  ),
);

test("resumes the shared reply samples by grapheme without replaying corrections", () => {
  for (const entry of vectors.cases)
    expect(replaySegments(entry.visible, entry.authoritative), entry.name).toEqual(entry.graphemes);
});

test("a terminal reply replaces the draft without jumping to the end on reconnect", () => {
  const playback = new VisibleReplay();
  const frame = (revision: number, connected: boolean, text: string, id = "t:reply:0") =>
    playback.project({
      revision,
      connected,
      machineId: "m",
      sessionId: "s",
      detail: "ready",
      rows: [{ kind: "assistant", text, id }],
    });
  expect(frame(1, true, "甲").rows[0]?.text).toBe("甲");
  frame(2, false, "甲");
  expect(frame(3, true, "甲乙丙丁", "t:reply").rows[0]?.text).toBe("甲乙");
  expect(frame(3, true, "甲乙丙丁", "t:reply").rows[0]?.text).toBe("甲乙丙");
  expect(frame(3, true, "甲乙丙丁", "t:reply").rows[0]?.text).toBe("甲乙丙丁");
});

test("correction to the last visible prefix cancels an obsolete replay", () => {
  const playback = new VisibleReplay();
  const show = (revision: number, connected: boolean, text: string) =>
    playback.project({
      revision,
      connected,
      machineId: "m",
      sessionId: "s",
      detail: "ready",
      rows: [{ kind: "assistant", text, id: "t:reply" }],
    });
  show(1, true, "甲");
  show(2, false, "甲");
  show(3, true, "甲乙丙丁戊");
  expect(show(4, true, "甲乙").playing).toBe(false);
});

test("a split emoji completes in place and replay never exposes an incomplete queued emoji", () => {
  const playback = new VisibleReplay();
  const show = (revision: number, connected: boolean, text: string) =>
    playback.project({
      revision,
      connected,
      machineId: "m",
      sessionId: "s",
      detail: "ready",
      rows: [{ kind: "assistant", text, id: "t:reply" }],
    }).rows[0]?.text;
  show(1, true, "👩");
  show(2, false, "👩");
  expect(show(3, true, "👩🏽‍💻甲乙👍")).toBe("👩🏽‍💻甲");
  expect(show(4, true, "👩🏽‍💻甲乙👍🏼丙")).toBe("👩🏽‍💻甲乙");
  expect(show(4, true, "👩🏽‍💻甲乙👍🏼丙")).toBe("👩🏽‍💻甲乙👍🏼");
  expect(show(4, true, "👩🏽‍💻甲乙👍🏼丙")).toBe("👩🏽‍💻甲乙👍🏼丙");
});

test("later tool and user rows wait until the preceding answer is visible", () => {
  const { ordered } = vectors;
  const replay = new VisibleReplay();
  const base = { machineId: "m", sessionId: "s", detail: "ready" as const };
  const rows = [{ kind: "assistant" as const, id: "t:reply:0", text: ordered.prior }];
  replay.project({ ...base, revision: 1, connected: true, rows });
  replay.project({ ...base, revision: 2, connected: false, rows });
  for (const frame of ordered.frames) {
    const projected = replay.project({
      ...base,
      revision: 3,
      connected: true,
      rows: [
        { kind: "assistant", id: "t:reply", text: ordered.answer },
        { kind: "step", id: "tool", text: ordered.tool },
        { kind: "user", id: "u", text: ordered.question },
        { kind: "assistant", id: "next:reply:0", text: ordered.reply },
      ],
    });
    expect(projected.rows.map((row) => row.text)).toEqual(frame);
  }
});

test("interleaved draft tool appears at its text boundary while local echo remains visible", () => {
  const replay = new VisibleReplay();
  const base = { machineId: "m", sessionId: "s", detail: "ready" as const };
  const rows = [{ kind: "assistant" as const, id: "t:reply:0", text: "甲" }];
  replay.project({ ...base, revision: 1, connected: true, rows });
  replay.project({ ...base, revision: 2, connected: false, rows });
  const frame = () =>
    replay
      .project({
        ...base,
        revision: 3,
        connected: true,
        rows: [
          { kind: "assistant", id: "t:reply:0", text: "甲乙丙" },
          { kind: "step", id: "call", text: "read_file" },
          { kind: "assistant", id: "t:reply:2", text: "丁" },
          { kind: "user", id: "pending", text: "发送中" },
        ],
      })
      .rows.map((row) => row.text);
  expect(frame()).toEqual(["甲乙", "发送中"]);
  expect(frame()).toEqual(["甲乙丙", "read_file", "发送中"]);
  expect(frame()).toEqual(["甲乙丙", "read_file", "丁", "发送中"]);
});
