import { describe, expect, it } from "vitest";
import { MindTimeline } from "./mind-timeline.ts";

describe("MindTimeline", () => {
  it("records a terminal assistant row when a tool-only turn fails or is interrupted", () => {
    const errored = new MindTimeline("mind-1", "turn-1");
    errored.tool("2026-12-23T01:00:00.000Z", "call-1", "web_search", "web_search", false);
    const errorRows = errored.finish({
      messageId: "msg-err",
      sessionId: "mind-1",
      turnId: "turn-1",
      role: "assistant",
      text: "",
      status: "error",
      createdAt: "2026-12-23T01:00:05.000Z",
    });

    expect(errorRows).toMatchObject([
      { messageId: "turn-1:tool:call-1", role: "tool", status: "error" },
      { messageId: "turn-1:text:0", role: "assistant", text: "", status: "error" },
    ]);

    const interrupted = new MindTimeline("mind-1", "turn-2");
    interrupted.interim("2026-12-23T01:01:00.000Z", "我先查一下资料", 0);
    interrupted.tool("2026-12-23T01:01:02.000Z", "call-2", "web_search", "web_search", false);
    const interruptedRows = interrupted.finish({
      messageId: "msg-stop",
      sessionId: "mind-1",
      turnId: "turn-2",
      role: "assistant",
      text: "",
      status: "interrupted",
      createdAt: "2026-12-23T01:01:06.000Z",
    });

    expect(interruptedRows).toMatchObject([
      { messageId: "turn-2:text:0", role: "assistant", text: "我先查一下资料", status: "complete" },
      { messageId: "turn-2:tool:call-2", role: "tool", status: "interrupted" },
      { messageId: "turn-2:text:1", role: "assistant", text: "", status: "interrupted" },
    ]);
  });

  it("does not append an empty complete row when an interim reply already completed the turn", () => {
    const timeline = new MindTimeline("mind-1", "turn-3");
    timeline.interim("2026-12-23T01:02:00.000Z", "已处理完成", 0);
    timeline.tool("2026-12-23T01:02:01.000Z", "call-3", "web_search", "web_search", true);
    const rows = timeline.finish({
      messageId: "msg-done",
      sessionId: "mind-1",
      turnId: "turn-3",
      role: "assistant",
      text: "",
      status: "complete",
      createdAt: "2026-12-23T01:02:02.000Z",
    });

    expect(rows.map((row) => ({ role: row.role, text: row.text, status: row.status }))).toEqual([
      { role: "assistant", text: "已处理完成", status: "complete" },
      { role: "tool", text: "web_search", status: "complete" },
    ]);
  });
});
