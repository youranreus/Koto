import { z } from "zod";
import { htmlSnapshotReferenceSchema } from "./mind.ts";

const id = z.string().min(1);
const index = z.number().int().nonnegative();
export const subagentParamsSchema = z.object({
  sessionId: id,
  threadId: id.optional(),
  epochId: id.optional(),
  after: index.default(0),
});
export const subagentSummarySchema = z.object({
  sessionId: id,
  threadId: id,
  parentThreadId: id.optional(),
  // Legacy summaries omit origin and retain native, read-only behavior.
  origin: z.enum(["native", "koto"]).optional(),
  turnId: id,
  afterSeq: index,
  firstChunk: index,
  title: id,
  status: z.enum(["running", "completed", "failed", "interrupted", "unknown"]),
  startedAt: id,
  endedAt: id.optional(),
  preview: z.string().min(1).optional(),
  stepCount: index.optional(),
  childCount: index.optional(),
});
export const subagentListSchema = z.object({ summaries: z.array(subagentSummarySchema) });
export const subagentItemSchema = z
  .object({
    id,
    kind: z.enum(["text", "thinking", "tool", "diff", "child", "error"]),
    text: z.string(),
    title: id.optional(),
    htmlSnapshot: htmlSnapshotReferenceSchema.optional(),
    threadId: id.optional(),
  })
  .refine((item) => !item.htmlSnapshot || item.kind === "tool");
export const subagentPageSchema = z.object({
  summary: subagentSummarySchema,
  description: z.string().optional(),
  partial: z.boolean(),
  gap: z.boolean().optional(),
  epochId: id,
  after: index,
  cursor: index,
  more: z.boolean(),
  changes: z.array(subagentItemSchema.safeExtend({ append: z.boolean() })),
});
export type SubagentSummary = z.infer<typeof subagentSummarySchema>;
export type SubagentItem = z.infer<typeof subagentItemSchema>;
export type SubagentDetail = Pick<
  z.infer<typeof subagentPageSchema>,
  "summary" | "description" | "partial" | "gap"
> & { items: SubagentItem[] };
