import { z } from "zod";
import { resyncReasonSchema } from "./enums.ts";
import { machineStateSchema, projectSchema } from "./machine.ts";
import { codingSessionSchema } from "./session.ts";
import { enrollRoleSchema } from "./uri.ts";

const nonEmptyString = z.string().min(1);
const isoTimestamp = z.iso.datetime();
const nonNegativeInt = z.number().int().nonnegative();
const positiveInt = z.number().int().positive();

export const HUB_ENROLL_CODE_TTL_SECONDS = 600 as const;
export const HUB_ENROLL_CODE_MAX_TTL_SECONDS = 600 as const;
export const HUB_DRAIN_TIMEOUT_MS = 60_000 as const;

export const HUB_STATUSES = ["ok", "draining", "degraded", "offline"] as const;
export const hubStatusSchema = z.enum(HUB_STATUSES);
export type HubStatus = z.infer<typeof hubStatusSchema>;

export const HUB_HEALTH_STATUSES = ["ok", "degraded"] as const;
export const hubHealthStatusSchema = z.enum(HUB_HEALTH_STATUSES);
export type HubHealthStatus = z.infer<typeof hubHealthStatusSchema>;

export const HUB_SUBSCRIBE_MODES = ["up_to_date", "incremental"] as const;
export const hubSubscribeModeSchema = z.enum(HUB_SUBSCRIBE_MODES);
export type HubSubscribeMode = z.infer<typeof hubSubscribeModeSchema>;

export const DEVICE_STATUSES = ["active", "revoked"] as const;
export const deviceStatusSchema = z.enum(DEVICE_STATUSES);
export type DeviceStatus = z.infer<typeof deviceStatusSchema>;

export const HUB_EVENT_TYPES = [
  "hub.status_changed",
  "device.enrolled",
  "device.revoked",
  "machine.connected",
  "machine.disconnected",
  "machine.status_changed",
  "project.registered",
  "project.updated",
  "project.removed",
  "session.created",
  "session.updated",
  "session.deleted",
  "sync.resync_required",
] as const;
export const hubEventTypeSchema = z.enum(HUB_EVENT_TYPES);
export type HubEventType = z.infer<typeof hubEventTypeSchema>;

export const hubStateSchema = z.object({
  hubId: nonEmptyString,
  status: hubStatusSchema,
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
  protocolVersion: positiveInt,
  connectedMachineCount: nonNegativeInt,
  connectedClientCount: nonNegativeInt,
  startedAt: isoTimestamp,
  version: nonEmptyString.optional(),
});
export type HubState = z.infer<typeof hubStateSchema>;

export const hubStatusResultSchema = z.object({
  hub: hubStateSchema,
});
export type HubStatusResult = z.infer<typeof hubStatusResultSchema>;

export const hubStatusChangedPayloadSchema = z.object({
  hub: hubStateSchema,
});
export type HubStatusChangedPayload = z.infer<typeof hubStatusChangedPayloadSchema>;

export const hubDeviceSummarySchema = z.object({
  deviceId: nonEmptyString,
  role: enrollRoleSchema,
  name: nonEmptyString,
  platform: nonEmptyString.optional(),
  arch: nonEmptyString.optional(),
  status: deviceStatusSchema,
  createdAt: isoTimestamp,
  lastSeenAt: isoTimestamp.optional(),
  revokedAt: isoTimestamp.optional(),
});
export type HubDeviceSummary = z.infer<typeof hubDeviceSummarySchema>;

export const hubDeviceEnrolledPayloadSchema = z.object({
  device: hubDeviceSummarySchema,
});
export type HubDeviceEnrolledPayload = z.infer<typeof hubDeviceEnrolledPayloadSchema>;

export const hubDirectorySnapshotSchema = z.object({
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
  hub: hubStateSchema,
  machines: z.array(machineStateSchema),
  projects: z.array(projectSchema),
  sessions: z.array(codingSessionSchema).optional(),
  excludedMachineIds: z.array(nonEmptyString).optional(),
  generatedAt: isoTimestamp,
});
export type HubDirectorySnapshot = z.infer<typeof hubDirectorySnapshotSchema>;

export const hubEventsSubscribeParamsSchema = z.object({
  afterSeq: nonNegativeInt.optional(),
  epochId: nonEmptyString.optional(),
  excludeMachineIds: z.array(nonEmptyString).optional(),
});
export type HubEventsSubscribeParams = z.infer<typeof hubEventsSubscribeParamsSchema>;

export const hubSubscribeAckResultSchema = z.object({
  status: z.literal("subscribed"),
  mode: hubSubscribeModeSchema,
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
  replayCount: nonNegativeInt.optional(),
  excludedMachineIds: z.array(nonEmptyString).optional(),
});
export type HubSubscribeAckResult = z.infer<typeof hubSubscribeAckResultSchema>;

export const hubResyncRequiredPayloadSchema = z.object({
  reason: resyncReasonSchema,
  expectedEpochId: nonEmptyString,
  requestedEpochId: nonEmptyString.optional(),
  latestHubSeq: nonNegativeInt,
  snapshot: hubDirectorySnapshotSchema,
});
export type HubResyncRequiredPayload = z.infer<typeof hubResyncRequiredPayloadSchema>;

export const hubEnrollRequestSchema = z.object({
  code: nonEmptyString,
  role: enrollRoleSchema,
  deviceName: nonEmptyString,
  deviceId: nonEmptyString.optional(),
  platform: nonEmptyString.optional(),
  arch: nonEmptyString.optional(),
});
export type HubEnrollRequest = z.infer<typeof hubEnrollRequestSchema>;

export const hubEnrollResponseSchema = z.object({
  deviceId: nonEmptyString,
  role: enrollRoleSchema,
  credential: nonEmptyString,
  hubId: nonEmptyString,
  epochId: nonEmptyString,
  hubUrl: nonEmptyString,
  wsUrl: nonEmptyString,
  enrolledAt: isoTimestamp,
});
export type HubEnrollResponse = z.infer<typeof hubEnrollResponseSchema>;

export const hubEnrollIssueMachineParamsSchema = z.object({
  role: enrollRoleSchema.optional(),
  label: nonEmptyString.optional(),
  ttlSeconds: positiveInt.optional(),
});
export type HubEnrollIssueMachineParams = z.infer<typeof hubEnrollIssueMachineParamsSchema>;

export const hubEnrollIssueMachineResultSchema = z.object({
  code: nonEmptyString,
  role: enrollRoleSchema,
  enrollUri: nonEmptyString,
  hubUrl: nonEmptyString,
  expiresAt: isoTimestamp,
  ttlSeconds: positiveInt,
  label: nonEmptyString.optional(),
});
export type HubEnrollIssueMachineResult = z.infer<typeof hubEnrollIssueMachineResultSchema>;
