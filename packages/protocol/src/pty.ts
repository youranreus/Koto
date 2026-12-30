import { z } from "zod";

const nonEmptyString = z.string().min(1);
const isoTimestamp = z.iso.datetime();
const positiveInt = z.number().int().positive();

export const PTY_EVENT_TYPES = ["pty.exited"] as const;
export const ptyEventTypeSchema = z.enum(PTY_EVENT_TYPES);
export type PtyEventType = z.infer<typeof ptyEventTypeSchema>;

export const PTY_CLOSE_REASONS = [
  "exited",
  "closed",
  "disconnected",
  "slow_consumer",
  "error",
] as const;
export const ptyCloseReasonSchema = z.enum(PTY_CLOSE_REASONS);
export type PtyCloseReason = z.infer<typeof ptyCloseReasonSchema>;

// The client persists this random instance identity across connections.
// Legacy clients without an instance identity retain disconnect cleanup.
export const ptySpawnParamsSchema = z.object({
  instanceId: z.uuid().optional(),
  restore: z.literal(true).optional(),
  // Only an explicit run action supplies a command. Attachment never replays it.
  runCommand: nonEmptyString.max(32768).optional(),
  sessionId: nonEmptyString.optional(),
  projectId: nonEmptyString.optional(),
  cwd: nonEmptyString.optional(),
  cols: z.number().int().min(2).max(1000).optional(),
  rows: z.number().int().min(1).max(500).optional(),
  shell: nonEmptyString.optional(),
  term: nonEmptyString.optional(),
});
export type PtySpawnParams = z.infer<typeof ptySpawnParamsSchema>;

// Only the authenticated Hub may reserve a stream before the first shell output.
// An older Hub may omit the reservation.
export const hubPtySpawnParamsSchema = ptySpawnParamsSchema.extend({
  hubDeviceId: nonEmptyString.optional(),
  hubPtyId: z
    .string()
    .regex(/^pty_[0-9a-f]{32}$/)
    .optional(),
});
export type HubPtySpawnParams = z.infer<typeof hubPtySpawnParamsSchema>;

export const ptyAttachParamsSchema = z.object({
  sessionId: nonEmptyString,
  instanceId: z.uuid(),
});
export type PtyAttachParams = z.infer<typeof ptyAttachParamsSchema>;
export const hubPtyAttachParamsSchema = ptyAttachParamsSchema.extend({
  hubDeviceId: nonEmptyString,
  hubPtyId: hubPtySpawnParamsSchema.shape.hubPtyId.unwrap(),
});
export type HubPtyAttachParams = z.infer<typeof hubPtyAttachParamsSchema>;

export const ptySpawnResultSchema = z.object({
  history: z.literal(true).optional(),
  runStarted: z.boolean().optional(),
  ptyId: nonEmptyString,
  channel: nonEmptyString,
  sessionId: nonEmptyString.optional(),
  projectId: nonEmptyString.optional(),
  cwd: nonEmptyString,
  shell: nonEmptyString,
  cols: positiveInt,
  rows: positiveInt,
  pid: positiveInt,
  startedAt: isoTimestamp,
});
export type PtySpawnResult = z.infer<typeof ptySpawnResultSchema>;

export const ptyResizeParamsSchema = z.object({
  ptyId: nonEmptyString,
  cols: z.number().int().min(2).max(1000),
  rows: z.number().int().min(1).max(500),
});
export type PtyResizeParams = z.infer<typeof ptyResizeParamsSchema>;

export const ptyResizeResultSchema = z.object({
  ptyId: nonEmptyString,
  cols: positiveInt,
  rows: positiveInt,
});
export type PtyResizeResult = z.infer<typeof ptyResizeResultSchema>;

export const ptyCloseParamsSchema = z.object({
  ptyId: nonEmptyString,
  signal: nonEmptyString.optional(),
});
export type PtyCloseParams = z.infer<typeof ptyCloseParamsSchema>;

export const ptyCloseResultSchema = z.object({
  ptyId: nonEmptyString,
  closed: z.boolean(),
});
export type PtyCloseResult = z.infer<typeof ptyCloseResultSchema>;

export const ptyExitedPayloadSchema = z.object({
  ptyId: nonEmptyString,
  sessionId: nonEmptyString.optional(),
  exitCode: z.number().int().optional(),
  signal: nonEmptyString.optional(),
  reason: ptyCloseReasonSchema,
  exitedAt: isoTimestamp,
});
export type PtyExitedPayload = z.infer<typeof ptyExitedPayloadSchema>;

// History pages stay below the transport frame budget even for control-heavy text.
export const ptyHistoryParamsSchema = ptyAttachParamsSchema.extend({
  hubDeviceId: nonEmptyString.optional(),
  ptyId: nonEmptyString.optional(),
  cursor: z.uuid().optional(),
  remove: z.literal(true).optional(),
});
export const ptyHistoryResultSchema = z.object({
  data: z.string().max(512 * 1024),
  offset: z.int().nonnegative(),
  cols: positiveInt.max(1000),
  rows: positiveInt.max(500),
  cursor: z.uuid().optional(),
});
