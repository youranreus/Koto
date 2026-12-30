import { z } from "zod";
import { kotoErrorSchema } from "./errors.ts";
import { jsonObjectSchema, jsonValueSchema } from "./json.ts";

export const PROTOCOL_VERSION = 1 as const;

export const PROTOCOL_ROLES = ["client", "machine", "hub"] as const;
export const protocolRoleSchema = z.enum(PROTOCOL_ROLES);
export type ProtocolRole = z.infer<typeof protocolRoleSchema>;

const nonEmptyString = z.string().min(1);
const isoTimestamp = z.iso.datetime();
const nonNegativeInt = z.number().int().nonnegative();
const positiveInt = z.number().int().positive();

export const helloFrameSchema = z.object({
  type: z.literal("hello"),
  protocolVersion: positiveInt,
  role: protocolRoleSchema,
  capabilities: z.array(nonEmptyString),
  deviceId: nonEmptyString.optional(),
  epochId: nonEmptyString.optional(),
});
export type HelloFrame = z.infer<typeof helloFrameSchema>;

export const helloAckFrameSchema = z.object({
  type: z.literal("hello_ack"),
  protocolVersion: positiveInt,
  role: protocolRoleSchema,
  capabilities: z.array(nonEmptyString),
  epochId: nonEmptyString,
  heartbeatIntervalMs: positiveInt.optional(),
  error: kotoErrorSchema.optional(),
});
export type HelloAckFrame = z.infer<typeof helloAckFrameSchema>;

export const reqFrameSchema = z.object({
  type: z.literal("req"),
  id: nonEmptyString,
  method: nonEmptyString,
  params: jsonObjectSchema.optional(),
  clientActionId: nonEmptyString.optional(),
  channel: nonEmptyString.optional(),
});
export type ReqFrame = z.infer<typeof reqFrameSchema>;

export const resFrameSchema = z
  .object({
    type: z.literal("res"),
    id: nonEmptyString,
    ok: z.boolean(),
    hubMs: z.number().nonnegative().optional(),
    machineMs: z.number().nonnegative().optional(),
    targetMachineId: nonEmptyString.optional(),
    result: jsonValueSchema.optional(),
    error: kotoErrorSchema.optional(),
  })
  .superRefine((frame, ctx) => {
    if (frame.ok) {
      if (frame.error !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["error"],
          message: "Response frame with ok=true must not include error",
        });
      }
    } else {
      if (frame.error === undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["error"],
          message: "Response frame with ok=false must include error",
        });
      }
      if (frame.result !== undefined) {
        ctx.addIssue({
          code: "custom",
          path: ["result"],
          message: "Response frame with ok=false must not include result",
        });
      }
    }
  });
export type ResFrame = z.infer<typeof resFrameSchema>;

export const subFrameSchema = z.object({
  type: z.literal("sub"),
  id: nonEmptyString,
  channel: nonEmptyString,
  afterSeq: nonNegativeInt.optional(),
  epochId: nonEmptyString.optional(),
  excludeMachineIds: z.array(nonEmptyString).optional(),
});
export type SubFrame = z.infer<typeof subFrameSchema>;

export const unsubFrameSchema = z.object({
  type: z.literal("unsub"),
  id: nonEmptyString,
  channel: nonEmptyString.optional(),
});
export type UnsubFrame = z.infer<typeof unsubFrameSchema>;

export const eventFrameSchema = z.object({
  type: z.literal("event"),
  subscriptionId: nonEmptyString.optional(),
  channel: nonEmptyString,
  event: nonEmptyString,
  seq: nonNegativeInt,
  epochId: nonEmptyString,
  timestamp: isoTimestamp,
  payload: jsonObjectSchema,
  clientActionId: nonEmptyString.optional(),
});
export type EventFrame = z.infer<typeof eventFrameSchema>;

export const ephemeralFrameSchema = z.object({
  type: z.literal("ephemeral"),
  subscriptionId: nonEmptyString.optional(),
  channel: nonEmptyString,
  event: nonEmptyString,
  payload: jsonObjectSchema,
  chunkIndex: nonNegativeInt.optional(),
  timestamp: isoTimestamp.optional(),
});
export type EphemeralFrame = z.infer<typeof ephemeralFrameSchema>;

export const wireFrameSchema = z.discriminatedUnion("type", [
  helloFrameSchema,
  helloAckFrameSchema,
  reqFrameSchema,
  resFrameSchema,
  subFrameSchema,
  unsubFrameSchema,
  eventFrameSchema,
  ephemeralFrameSchema,
]);
export type WireFrame = z.infer<typeof wireFrameSchema>;
