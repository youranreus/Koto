import { z } from "zod";

import { jsonObjectSchema } from "./json.ts";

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
  trustedChannels: z.boolean().optional(),
  lastConnectedAt: z.iso.datetime().optional(),
});
export type MindBindingStatus = z.infer<typeof mindBindingStatusSchema>;
export const mindBindingPairResultSchema = z.object({ code: id, expiresAt: z.iso.datetime() });
export type MindBindingPairResult = z.infer<typeof mindBindingPairResultSchema>;
export const mindBindingUpdateParamsSchema = z.union([
  z.strictObject({ displayName: id }),
  z.strictObject({ bindingId: id, trustedChannels: z.boolean() }),
]);
export const mindBindingDisconnectParamsSchema = z.strictObject({ bindingId: id });

export const mindConnectorFrameSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("tool"),
    requestId: id,
    source: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("koto"), sessionId: id, turnId: id }),
      z.strictObject({ kind: z.literal("trusted"), channel: id, senderId: id, turnId: id }),
    ]),
    name: id,
    arguments: jsonObjectSchema,
  }),
  z.strictObject({ type: z.literal("pair"), code: id, adapter: id, capabilities }),
  z.strictObject({ type: z.literal("resume"), token: id, capabilities }),
  z.strictObject({ type: z.literal("disconnect") }),
  z.strictObject({
    type: z.literal("result"),
    sessionId: id,
    turnId: id,
    eventId: id,
    status: z.enum(["complete", "error", "interrupted"]),
    text: z.string(),
  }),
]);
export type MindConnectorFrame = z.infer<typeof mindConnectorFrameSchema>;
export const mindHubFrameSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("toolResult"), requestId: id, result: jsonObjectSchema }),
  z.strictObject({ type: z.literal("ready"), bindingId: id, sessionId: id, token: id.optional() }),
  z.strictObject({ type: z.literal("prompt"), sessionId: id, turnId: id, text: z.string().min(1) }),
]);
export type MindHubFrame = z.infer<typeof mindHubFrameSchema>;
