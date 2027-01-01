import { expect, it } from "vitest";
import { subagentItemSchema } from "./subagents.ts";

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
