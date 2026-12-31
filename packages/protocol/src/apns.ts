import { z } from "zod";
import { dispatchProposalSchema } from "./dispatch.ts";
import { kotoErrorCodeSchema } from "./errors.ts";
import { machineStatusSchema } from "./machine.ts";
import { mindMessageSchema } from "./mind.ts";
import { runtimeRequestSchema } from "./session.ts";

const nonEmptyString = z.string().min(1);
const isoTimestamp = z.iso.datetime();
const nonNegativeInt = z.number().int().nonnegative();

export const APNS_ENVIRONMENTS = ["production", "sandbox"] as const;
export const apnsEnvironmentSchema = z.enum(APNS_ENVIRONMENTS);
export type ApnsEnvironment = z.infer<typeof apnsEnvironmentSchema>;

export const APPROVAL_KINDS = [
  "dispatch_proposal",
  "runtime_request",
  "mind_approval",
  "mind_question",
] as const;
export const approvalKindSchema = z.enum(APPROVAL_KINDS);
export type ApprovalKind = z.infer<typeof approvalKindSchema>;

export const APNS_PUSH_ACTIONS = ["notify", "withdraw"] as const;
export const apnsPushActionSchema = z.enum(APNS_PUSH_ACTIONS);
export type ApnsPushAction = z.infer<typeof apnsPushActionSchema>;

export const APPROVAL_QUICK_DECLINE_OUTCOMES = ["declined", "already_resolved"] as const;
export const approvalQuickDeclineOutcomeSchema = z.enum(APPROVAL_QUICK_DECLINE_OUTCOMES);
export type ApprovalQuickDeclineOutcome = z.infer<typeof approvalQuickDeclineOutcomeSchema>;

export const APPROVAL_SNAPSHOT_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "resolved",
  "expired",
  "cancelled",
] as const;
export const approvalSnapshotStatusSchema = z.enum(APPROVAL_SNAPSHOT_STATUSES);
export type ApprovalSnapshotStatus = z.infer<typeof approvalSnapshotStatusSchema>;

export const APNS_CATEGORY_DISPATCH_PROPOSAL = "KOTO_APPROVAL_DISPATCH_PROPOSAL" as const;
export const APNS_CATEGORY_MIND_APPROVAL = "KOTO_APPROVAL_MIND_APPROVAL" as const;
export const APNS_CATEGORY_MIND_QUESTION = "KOTO_APPROVAL_MIND_QUESTION" as const;
export const APNS_CATEGORY_RUNTIME_REQUEST = "KOTO_APPROVAL_RUNTIME_REQUEST" as const;
export const APNS_CATEGORY_TURN_NOTIFICATION = "KOTO_TURN_NOTIFICATION" as const;
export const APNS_COLLAPSE_ID_MAX_BYTES = 64 as const;
export const APNS_JWT_REFRESH_INTERVAL_MS = 50 * 60 * 1000; // 50 minutes (Apple expiry is 60m)
export const APNS_LIVE_ACTIVITY_MAX_ROWS = 5 as const;
export const APNS_TERMINAL_NOTIFICATION_FRESHNESS_MS = 2 * 60 * 1000; // 2 minutes

export const APNS_ACTIVITY_PHASES = [
  "starting",
  "running",
  "waiting_for_approval",
  "waiting_for_input",
  "completed",
  "failed",
  "stale",
] as const;
export const apnsActivityPhaseSchema = z.enum(APNS_ACTIVITY_PHASES);
export type ApnsActivityPhase = z.infer<typeof apnsActivityPhaseSchema>;

export const APNS_ACTIVITY_ROW_KINDS = ["coding_session", "dispatch_proposal"] as const;
export const apnsActivityRowKindSchema = z.enum(APNS_ACTIVITY_ROW_KINDS);
export type ApnsActivityRowKind = z.infer<typeof apnsActivityRowKindSchema>;

export const APNS_TURN_NOTIFICATION_EVENT_KINDS = ["turn_completed", "turn_failed"] as const;
export const apnsTurnNotificationEventKindSchema = z.enum(APNS_TURN_NOTIFICATION_EVENT_KINDS);
export type ApnsTurnNotificationEventKind = z.infer<typeof apnsTurnNotificationEventKindSchema>;

export const APNS_TURN_NOTIFICATION_SESSION_KINDS = ["coding", "mind"] as const;
export const apnsTurnNotificationSessionKindSchema = z.enum(APNS_TURN_NOTIFICATION_SESSION_KINDS);
export type ApnsTurnNotificationSessionKind = z.infer<typeof apnsTurnNotificationSessionKindSchema>;

export const apnsDeviceTokenSchema = z
  .string()
  .min(32)
  .max(512)
  .regex(/^[0-9a-fA-F]+$/, "APNs deviceToken must be a hexadecimal string");

export const apnsNotificationPreferencesSchema = z.object({
  notificationsEnabled: z.boolean(),
  onlyWhenNeeded: z.boolean(),
  liveActivitiesEnabled: z.boolean(),
});
export type ApnsNotificationPreferences = z.infer<typeof apnsNotificationPreferencesSchema>;

export const DEFAULT_APNS_NOTIFICATION_PREFERENCES: ApnsNotificationPreferences = {
  notificationsEnabled: true,
  onlyWhenNeeded: false,
  liveActivitiesEnabled: true,
};

export const apnsDeviceRegisterParamsSchema = z.object({
  deviceToken: apnsDeviceTokenSchema.optional(),
  environment: apnsEnvironmentSchema.optional(),
  bundleId: nonEmptyString.optional(),
  appVersion: nonEmptyString.optional(),
  pushToStartToken: apnsDeviceTokenSchema.optional(),
  preferences: apnsNotificationPreferencesSchema.optional(),
});
export type ApnsDeviceRegisterParams = z.infer<typeof apnsDeviceRegisterParamsSchema>;

export const apnsDeviceRegistrationSchema = z.object({
  deviceId: nonEmptyString,
  deviceToken: nonEmptyString.optional(),
  environment: apnsEnvironmentSchema,
  bundleId: nonEmptyString.optional(),
  appVersion: nonEmptyString.optional(),
  pushToStartToken: nonEmptyString.optional(),
  preferences: apnsNotificationPreferencesSchema.optional(),
  registeredAt: isoTimestamp,
  updatedAt: isoTimestamp,
});
export type ApnsDeviceRegistration = z.infer<typeof apnsDeviceRegistrationSchema>;

export const apnsDeviceRegisterResultSchema = z.object({
  registered: z.boolean(),
  apnsEnabled: z.boolean(),
  registration: apnsDeviceRegistrationSchema,
});
export type ApnsDeviceRegisterResult = z.infer<typeof apnsDeviceRegisterResultSchema>;

export const apnsDeviceUnregisterParamsSchema = z.object({
  deviceToken: nonEmptyString.optional(),
});
export type ApnsDeviceUnregisterParams = z.infer<typeof apnsDeviceUnregisterParamsSchema>;

export const apnsDeviceUnregisterResultSchema = z.object({
  unregistered: z.boolean(),
  removedCount: nonNegativeInt,
});
export type ApnsDeviceUnregisterResult = z.infer<typeof apnsDeviceUnregisterResultSchema>;

export const apnsLiveActivityRegisterParamsSchema = z.object({
  activityPushToken: apnsDeviceTokenSchema,
  activityId: nonEmptyString.optional(),
  environment: apnsEnvironmentSchema.optional(),
  bundleId: nonEmptyString.optional(),
});
export type ApnsLiveActivityRegisterParams = z.infer<typeof apnsLiveActivityRegisterParamsSchema>;

export const apnsLiveActivityRegisterResultSchema = z.object({
  registered: z.boolean(),
  apnsEnabled: z.boolean(),
  deviceId: nonEmptyString,
  activityPushToken: nonEmptyString,
  activityId: nonEmptyString.optional(),
  environment: apnsEnvironmentSchema,
  bundleId: nonEmptyString.optional(),
  updatedAt: isoTimestamp,
});
export type ApnsLiveActivityRegisterResult = z.infer<typeof apnsLiveActivityRegisterResultSchema>;

export const apnsLiveActivityUnregisterParamsSchema = z.object({
  activityPushToken: nonEmptyString.optional(),
  activityId: nonEmptyString.optional(),
});
export type ApnsLiveActivityUnregisterParams = z.infer<
  typeof apnsLiveActivityUnregisterParamsSchema
>;

export const apnsLiveActivityUnregisterResultSchema = z.object({
  unregistered: z.boolean(),
  removedCount: nonNegativeInt,
});
export type ApnsLiveActivityUnregisterResult = z.infer<
  typeof apnsLiveActivityUnregisterResultSchema
>;

export const apnsActivityRowSchema = z.object({
  rowKey: nonEmptyString,
  kind: apnsActivityRowKindSchema,
  machineId: nonEmptyString,
  machineName: nonEmptyString.optional(),
  projectId: nonEmptyString.optional(),
  projectName: nonEmptyString.optional(),
  sessionId: nonEmptyString.optional(),
  approvalId: nonEmptyString.optional(),
  title: nonEmptyString,
  subtitle: nonEmptyString.optional(),
  phase: apnsActivityPhaseSchema,
  statusLabel: nonEmptyString,
  updatedAt: isoTimestamp,
  deepLink: nonEmptyString,
});
export type ApnsActivityRow = z.infer<typeof apnsActivityRowSchema>;

export const apnsActivityAggregateStateSchema = z.object({
  activeCount: nonNegativeInt,
  updatedAt: isoTimestamp,
  activities: z.array(apnsActivityRowSchema),
});
export type ApnsActivityAggregateState = z.infer<typeof apnsActivityAggregateStateSchema>;

export const apnsActivitySnapshotResultSchema = z.object({
  apnsEnabled: z.boolean(),
  aggregate: apnsActivityAggregateStateSchema,
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
  fetchedAt: isoTimestamp,
});
export type ApnsActivitySnapshotResult = z.infer<typeof apnsActivitySnapshotResultSchema>;

export const apnsTurnNotificationPayloadSchema = z.object({
  action: z.literal("notify"),
  eventKind: apnsTurnNotificationEventKindSchema,
  sessionKind: apnsTurnNotificationSessionKindSchema,
  machineId: nonEmptyString.optional(),
  machineName: nonEmptyString.optional(),
  projectId: nonEmptyString.optional(),
  projectName: nonEmptyString.optional(),
  sessionId: nonEmptyString,
  turnId: nonEmptyString.optional(),
  title: nonEmptyString,
  body: nonEmptyString,
  deepLink: nonEmptyString,
  updatedAt: isoTimestamp,
  timestamp: isoTimestamp,
});
export type ApnsTurnNotificationPayload = z.infer<typeof apnsTurnNotificationPayloadSchema>;

export const apnsApprovalNotificationPayloadSchema = z.object({
  action: apnsPushActionSchema,
  kind: approvalKindSchema,
  approvalId: nonEmptyString,
  collapseId: nonEmptyString,
  machineId: nonEmptyString,
  machineName: nonEmptyString.optional(),
  projectId: nonEmptyString.optional(),
  projectName: nonEmptyString.optional(),
  sessionId: nonEmptyString.optional(),
  turnId: nonEmptyString.optional(),
  category: nonEmptyString,
  status: approvalSnapshotStatusSchema,
  summary: z.string().optional(),
  expiresAt: isoTimestamp.optional(),
  timestamp: isoTimestamp,
});
export type ApnsApprovalNotificationPayload = z.infer<typeof apnsApprovalNotificationPayloadSchema>;

export const approvalQuickDeclineRequestSchema = z.object({
  kind: approvalKindSchema,
  approvalId: nonEmptyString,
  clientActionId: nonEmptyString,
  sessionId: nonEmptyString.optional(),
  machineId: nonEmptyString.optional(),
  reason: nonEmptyString.optional(),
});
export type ApprovalQuickDeclineRequest = z.infer<typeof approvalQuickDeclineRequestSchema>;

export const approvalQuickDeclineResponseSchema = z.object({
  outcome: approvalQuickDeclineOutcomeSchema,
  code: kotoErrorCodeSchema.optional(),
  kind: approvalKindSchema,
  approvalId: nonEmptyString,
  status: approvalSnapshotStatusSchema,
  collapseId: nonEmptyString,
  resolvedAt: isoTimestamp.optional(),
  resolvedByClientActionId: nonEmptyString.optional(),
  dispatchProposal: dispatchProposalSchema.optional(),
  runtimeRequest: runtimeRequestSchema.optional(),
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
});
export type ApprovalQuickDeclineResponse = z.infer<typeof approvalQuickDeclineResponseSchema>;

export const approvalSnapshotResponseSchema = z.object({
  mindMessage: mindMessageSchema.optional(),
  kind: approvalKindSchema,
  approvalId: nonEmptyString,
  status: approvalSnapshotStatusSchema,
  collapseId: nonEmptyString,
  remainingTtlMs: nonNegativeInt.optional(),
  expiresAt: isoTimestamp.optional(),
  machineId: nonEmptyString,
  machineName: nonEmptyString.optional(),
  machineStatus: machineStatusSchema,
  machineOnline: z.boolean(),
  projectId: nonEmptyString.optional(),
  projectName: nonEmptyString.optional(),
  sessionId: nonEmptyString.optional(),
  sessionTitle: nonEmptyString.optional(),
  dispatchProposal: dispatchProposalSchema.optional(),
  runtimeRequest: runtimeRequestSchema.optional(),
  epochId: nonEmptyString,
  hubSeq: nonNegativeInt,
  fetchedAt: isoTimestamp,
});
export type ApprovalSnapshotResponse = z.infer<typeof approvalSnapshotResponseSchema>;
