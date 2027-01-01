import { z } from "zod";
import { authorizationLevelSchema, runtimeModeSchema } from "./enums.ts";
import { jsonObjectSchema } from "./json.ts";
import { kanbanBoardSnapshotSchema } from "./kanban.ts";
import { mindQuestionGroupSchema, mindQuestionResponseSchema } from "./mind.ts";
import {
  mindApprovalDecisionSchema,
  mindApprovalDetailSchema,
  mindApprovalStatusSchema,
  mindCommandSchema,
  mindSkillSchema,
} from "./mind-chat.ts";

const id = z.string().trim().min(1).max(128);
const avatarPrefix = "data:image/jpeg;base64,";
const avatarLimit = 64 * 1024;
const avatarLength = avatarPrefix.length + 4 * Math.ceil(avatarLimit / 3);
const avatar = z
  .string()
  .max(avatarLength)
  .startsWith(avatarPrefix)
  .refine((value) => {
    if (value.length > avatarLength) return false;
    const encoded = value.slice(avatarPrefix.length);
    try {
      const bytes = atob(encoded);
      return (
        bytes.length <= avatarLimit &&
        bytes.startsWith("\xff\xd8\xff") &&
        bytes.includes("\xff\xda") &&
        bytes.endsWith("\xff\xd9") &&
        btoa(bytes) === encoded
      );
    } catch {
      return false;
    }
  });
export const mindAvatarDesignSchema = z.strictObject({
  shape: z.enum(
    "circle triangle diamond squircle capsule hexagon pebble cloud droplet ghost spark pentagon octopus flower".split(
      " ",
    ),
  ),
  material: z.enum(["flat", "plush", "sticker", "matrix"]),
  expression: z.enum("natural focus curious unsure smile surprise concern firm drowsy".split(" ")),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/),
});
export const mindAvatarUploadSchema = z.strictObject({
  rows: z
    .number()
    .int()
    .refine((v): v is 1 | 9 | 11 => v === 1 || v === 9 || v === 11),
  image: z
    .string()
    .max(3500000)
    .regex(/^data:image\/(?:webp|jpeg|png);base64,[A-Za-z0-9+/]+=*$/),
});
export const mindAvatarSchema = z
  .strictObject({
    mode: z.enum(["robot", "create", "upload"]),
    shell: z.enum(["cream", "neutral", "blue", "purple", "green", "orange", "pink", "yellow"]),
    design: mindAvatarDesignSchema,
    upload: mindAvatarUploadSchema.optional(),
  })
  .refine((v) => v.mode !== "upload" || !!v.upload);
export type MindAvatar = z.infer<typeof mindAvatarSchema>;
const capability = z.enum([
  "streaming",
  "interrupt",
  "questions",
  "kanban",
  "context",
  "dispatch",
  "approvals",
  "segments",
  "steer",
  "commands",
  "skills",
]);
export type MindCapability = z.infer<typeof capability>;
const capabilities = z
  .array(capability)
  .max(capability.options.length)
  .refine((items) => new Set(items).size === items.length);
export const mindGrantSchema = z.object({
  machineId: z.string(),
  projectId: z.string().optional(),
  name: z.string(),
  authorizationLevel: authorizationLevelSchema,
  mindMaxRuntimeMode: runtimeModeSchema,
  enabled: z.boolean(),
});
export const mindBindingStatusSchema = z.object({
  status: z.enum(["unpaired", "online", "offline"]),
  displayName: id,
  avatar: avatar.optional(),
  avatarRevision: id.optional(),
  lastViewedReply: id.optional(),
  bindingId: id.optional(),
  sessionId: id.optional(),
  adapter: id.optional(),
  capabilities,
  trustedChannels: z.boolean().optional(),
  grants: z.array(mindGrantSchema).optional(),
  lastConnectedAt: z.iso.datetime().optional(),
});
export type MindBindingStatus = z.infer<typeof mindBindingStatusSchema>;
export const mindBindingPairResultSchema = z.object({ code: id, expiresAt: z.iso.datetime() });
export type MindBindingPairResult = z.infer<typeof mindBindingPairResultSchema>;
export const mindBindingUpdateParamsSchema = z
  .strictObject({
    displayName: id.optional(),
    avatar: avatar.nullish(),
    appearance: mindAvatarSchema.optional(),
    lastViewedReply: id.optional(),
    bindingId: id.optional(),
    trustedChannels: z.boolean().optional(),
    machineId: id.optional(),
    enabled: z.boolean().optional(),
  })
  .refine((p) =>
    p.appearance !== undefined
      ? !!p.bindingId && p.avatar !== undefined && Object.keys(p).length === 3
      : p.lastViewedReply !== undefined
        ? !!p.bindingId && Object.keys(p).length === 2
        : p.displayName !== undefined
          ? Object.keys(p).length === 1
          : !!p.bindingId &&
            (p.trustedChannels !== undefined || p.avatar !== undefined
              ? Object.keys(p).length === 2
              : !!p.machineId && p.enabled !== undefined),
  );
export type MindBindingUpdateParams = z.infer<typeof mindBindingUpdateParamsSchema>;
export const mindBindingDisconnectParamsSchema = z.strictObject({ bindingId: id });

const turn = { sessionId: id, turnId: id };
const event = { ...turn, eventId: id };
const deliveryTarget = {
  bindingId: z.uuid(),
  sessionId: z.uuid(),
  key: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/),
};
export const mindDeliverySchema = z.strictObject({
  type: z.literal("deliver"),
  ...deliveryTarget,
  token: z.string().regex(/^[a-f0-9]{64}$/),
  text: z
    .string()
    .max(16000)
    .refine((text) => !!text.trim() && !text.includes("\0")),
});
export type MindDelivery = z.infer<typeof mindDeliverySchema>;
export const mindDeliveryReceiptSchema = z.union([
  z.strictObject({
    ...deliveryTarget,
    status: z.enum(["accepted", "duplicate"]),
    messageId: z.uuid(),
    turnId: id,
  }),
  z.strictObject({ ...deliveryTarget, status: z.enum(["busy", "conflict"]) }),
]);
export type MindDeliveryReceipt = z.infer<typeof mindDeliveryReceiptSchema>;

export const mindMediaRequestSchema = z.strictObject({
  sessionId: id,
  path: z.string().min(1).max(4096),
  offset: z.int().nonnegative(),
  revision: id.optional(),
});
export const mindMediaChunkSchema = z.strictObject({
  size: z.int().positive(),
  revision: id,
  data: z.string().max(350000),
  offset: z.int().nonnegative(),
});

export const mindConnectorFrameSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("mediaResult"),
    requestId: id,
    chunk: mindMediaChunkSchema.optional(),
  }),
  mindDeliverySchema,
  z.strictObject({ type: z.literal("segment"), ...event, text: z.string().min(1) }),
  z.strictObject({
    type: z.literal("skills"),
    sessionId: id,
    requestId: id,
    skills: z.array(mindSkillSchema),
  }),
  z.strictObject({ type: z.literal("steered"), ...event, inputId: id, accepted: z.boolean() }),
  mindApprovalDetailSchema.extend({ type: z.literal("approval"), ...event }),
  z
    .strictObject({
      type: z.literal("approvalClosed"),
      ...event,
      requestId: id,
      status: mindApprovalStatusSchema.exclude(["pending"]),
      decision: mindApprovalDecisionSchema.optional(),
    })
    .refine(
      ({ status, decision }) =>
        !decision || (decision === "deny" ? status === "denied" : status === "approved"),
    ),
  z.strictObject({ type: z.literal("approvals"), ...event, requestIds: z.array(id) }),
  z.strictObject({
    type: z.literal("tool"),
    requestId: id,
    source: z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("koto"), sessionId: id, turnId: id }),
      z.strictObject({
        kind: z.literal("trusted"),
        channel: id,
        senderId: id,
        turnId: id.optional(),
      }),
    ]),
    name: id,
    arguments: jsonObjectSchema,
  }),
  z.strictObject({ type: z.literal("prepare"), code: id, adapter: id, capabilities }),
  z.strictObject({ type: z.literal("confirm"), token: id }),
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
  mindMediaRequestSchema.extend({ type: z.literal("mediaChunk"), requestId: id }),
  z.strictObject({ type: z.literal("skills"), sessionId: id, requestId: id }),
  z.strictObject({ type: z.literal("steer"), ...turn, inputId: id, text: z.string().min(1) }),
  z.strictObject({
    type: z.literal("approvalDecision"),
    ...turn,
    requestId: id,
    decision: mindApprovalDecisionSchema,
  }),
  z.strictObject({ type: z.literal("toolResult"), requestId: id, result: jsonObjectSchema }),
  z.strictObject({ type: z.literal("prepared"), bindingId: id, sessionId: id, token: id }),
  z.strictObject({ type: z.literal("ready"), bindingId: id, sessionId: id, token: id.optional() }),
  z.strictObject({
    type: z.literal("prompt"),
    command: mindCommandSchema.optional(),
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
