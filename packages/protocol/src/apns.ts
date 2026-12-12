import { z } from "zod";
import { dispatchProposalSchema } from "./dispatch.ts";
import { kotoErrorCodeSchema } from "./errors.ts";
import { machineStatusSchema } from "./machine.ts";
import { runtimeRequestSchema } from "./session.ts";

const nonEmptyString = z.string().min(1);
const isoTimestamp = z.iso.datetime();
const nonNegativeInt = z.number().int().nonnegative();

export const APNS_ENVIRONMENTS = ["production", "sandbox"] as const;
export const apnsEnvironmentSchema = z.enum(APNS_ENVIRONMENTS);
export type ApnsEnvironment = z.infer<typeof apnsEnvironmentSchema>;

export const APPROVAL_KINDS = ["dispatch_proposal", "runtime_request"] as const;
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
export const APNS_CATEGORY_RUNTIME_REQUEST = "KOTO_APPROVAL_RUNTIME_REQUEST" as const;
export const APNS_COLLAPSE_ID_MAX_BYTES = 64 as const;
export const APNS_JWT_REFRESH_INTERVAL_MS = 50 * 60 * 1000; // 50 minutes (Apple expiry is 60m)

export const apnsDeviceTokenSchema = z
  .string()
  .min(32)
  .max(512)
  .regex(/^[0-9a-fA-F]+$/, "APNs deviceToken must be a hexadecimal string");

export const apnsDeviceRegisterParamsSchema = z.object({
  deviceToken: apnsDeviceTokenSchema,
  environment: apnsEnvironmentSchema.optional(),
  bundleId: nonEmptyString.optional(),
  appVersion: nonEmptyString.optional(),
});
export type ApnsDeviceRegisterParams = z.infer<typeof apnsDeviceRegisterParamsSchema>;

export const apnsDeviceRegistrationSchema = z.object({
  deviceId: nonEmptyString,
  deviceToken: nonEmptyString,
  environment: apnsEnvironmentSchema,
  bundleId: nonEmptyString.optional(),
  appVersion: nonEmptyString.optional(),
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
