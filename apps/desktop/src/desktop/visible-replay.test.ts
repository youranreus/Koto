import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { replaySegments } from "./visible-replay.ts";

test("resumes the shared reply samples by grapheme without replaying corrections", () => {
  const vectors = JSON.parse(
    readFileSync(
      new URL("../../../../packages/protocol/fixtures/visible-replay.json", import.meta.url),
      "utf8",
    ),
  );
  for (const entry of vectors.cases)
    expect(replaySegments(entry.visible, entry.authoritative), entry.name).toEqual(entry.graphemes);
});

import { VisibleReplay } from "./visible-replay.ts";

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
