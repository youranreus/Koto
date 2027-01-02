import { expect, it } from "vitest";
import { subagentItemSchema, subagentListSchema } from "./subagents.ts";

it("preserves validated snapshot references only on child tool records", () => {
  const htmlSnapshot = { snapshotId: "b".repeat(64), title: "Chart", height: 240 };
  const item = { kind: "tool", text: "", id: "tool:1", htmlSnapshot };
  expect(subagentItemSchema.parse(item)).toEqual(item);
  expect(subagentItemSchema.safeParse({ ...item, kind: "text" }).success).toBe(false);
  expect(
    subagentItemSchema.safeParse({ ...item, htmlSnapshot: { ...htmlSnapshot, snapshotId: "x" } })
      .success,
  ).toBe(false);
});

it("preserves execution origin independently of nesting and accepts legacy summaries", () => {
  const legacy = {
    sessionId: "session",
    threadId: "root",
    turnId: "turn",
    afterSeq: 1,
    firstChunk: 0,
    title: "Review",
    status: "running",
    startedAt: "2027-01-01T00:00:00Z",
  };
  const summaries = [
    legacy,
    { ...legacy, threadId: "one", parentThreadId: "root", origin: "native" },
    { ...legacy, threadId: "two", parentThreadId: "root", origin: "koto" },
  ];
  expect(subagentListSchema.parse({ summaries }).summaries).toStrictEqual(summaries);
});
