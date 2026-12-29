import { z } from "zod";
import { kanbanBoardSnapshotSchema } from "./kanban.ts";
import { mindQuestionGroupSchema, mindQuestionResponseSchema } from "./mind.ts";

const id = z.string().trim().min(1).max(128);
const capability = z.enum(["streaming", "interrupt", "questions", "kanban", "context", "dispatch"]);
export type MindCapability = z.infer<typeof capability>;
const capabilities = z
  .array(capability)
  .max(6)
  .refine((items) => new Set(items).size === items.length);
export const mindBindingStatusSchema = z.object({
  status: z.enum(["unpaired", "online", "offline"]),
  displayName: id,
  bindingId: id.optional(),
  sessionId: id.optional(),
  adapter: id.optional(),
  capabilities,
  lastConnectedAt: z.iso.datetime().optional(),
});
export type MindBindingStatus = z.infer<typeof mindBindingStatusSchema>;
export const mindBindingPairResultSchema = z.object({ code: id, expiresAt: z.iso.datetime() });
export type MindBindingPairResult = z.infer<typeof mindBindingPairResultSchema>;
export const mindBindingUpdateParamsSchema = z.strictObject({ displayName: id });
export const mindBindingDisconnectParamsSchema = z.strictObject({ bindingId: id });

const turn = { sessionId: id, turnId: id };
const event = { ...turn, eventId: id };
export const mindConnectorFrameSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("pair"), code: id, adapter: id, capabilities }),
  z.strictObject({ type: z.literal("resume"), token: id, capabilities }),
  z.strictObject({ type: z.literal("disconnect") }),
  z.strictObject({ type: z.literal("delta"), ...event, text: z.string() }),
  z.strictObject({
    type: z.literal("question"),
    ...event,
    requestId: id,
    mode: z.enum(["sync", "async"]),
    group: mindQuestionGroupSchema,
  }),
  z.strictObject({ type: z.literal("board"), board: kanbanBoardSnapshotSchema }),
  z.strictObject({
    type: z.literal("result"),
    sessionId: id,
    turnId: id,
    eventId: id,
    status: z.enum(["complete", "error", "interrupted", "unknown"]),
    text: z.string(),
  }),
]);
export type MindConnectorFrame = z.infer<typeof mindConnectorFrameSchema>;
export const mindHubFrameSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("ready"), bindingId: id, sessionId: id, token: id.optional() }),
  z.strictObject({
    type: z.literal("prompt"),
    ...turn,
    text: z.string().min(1),
    questionResponse: mindQuestionResponseSchema.optional(),
    linkedTaskId: id.optional(),
    attachments: z
      .array(z.strictObject({ fileName: z.string(), mimeType: z.string(), base64: z.string() }))
      .optional(),
  }),
  z.strictObject({
    type: z.literal("answer"),
    ...turn,
    questionResponse: mindQuestionResponseSchema,
    text: z.string(),
  }),
  z.strictObject({ type: z.literal("interrupt"), ...turn }),
  z.strictObject({ type: z.literal("recover"), ...turn }),
]);
export type MindHubFrame = z.infer<typeof mindHubFrameSchema>;
