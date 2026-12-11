import { z } from "zod";
import { HARNESS_IDS, type HarnessId, harnessIdSchema } from "./enums.ts";

export { HARNESS_IDS, type HarnessId, harnessIdSchema };

const nonEmptyString = z.string().min(1);
const isoTimestamp = z.iso.datetime();
const nonNegativeInt = z.number().int().nonnegative();

export const HARNESS_PROBE_STATUSES = [
  "ready",
  "not_installed",
  "not_authenticated",
  "error",
] as const;
export const harnessProbeStatusSchema = z.enum(HARNESS_PROBE_STATUSES);
export type HarnessProbeStatus = z.infer<typeof harnessProbeStatusSchema>;

export const harnessCapabilitiesSchema = z.object({
  resumeSession: z.boolean(),
  loadSession: z.boolean(),
  listSessions: z.boolean(),
  cancelTurn: z.boolean(),
  steerTurn: z.boolean(),
  requestPermission: z.boolean(),
  thinkingStream: z.boolean(),
  planStream: z.boolean(),
  diffStream: z.boolean(),
  imageInput: z.boolean(),
  embeddedContext: z.boolean(),
  rewindCheckpoint: z.boolean(),
});
export type HarnessCapabilities = z.infer<typeof harnessCapabilitiesSchema>;

export const harnessThinkingOptionSchema = z.object({
  value: nonEmptyString,
  label: nonEmptyString,
  description: z.string().optional(),
});
export type HarnessThinkingOption = z.infer<typeof harnessThinkingOptionSchema>;

export const harnessModelInfoSchema = z.object({
  id: nonEmptyString,
  name: nonEmptyString,
  description: z.string().optional(),
  isDefault: z.boolean().optional(),
  supportedThinkingLevels: z.array(harnessThinkingOptionSchema),
  defaultThinkingLevel: nonEmptyString.optional(),
  supportsAdaptiveThinking: z.boolean().optional(),
});
export type HarnessModelInfo = z.infer<typeof harnessModelInfoSchema>;

export const harnessConfigRecordSchema = z.object({
  harnessId: harnessIdSchema,
  enabled: z.boolean(),
  cliPath: nonEmptyString.optional(),
  cliArgs: z.array(nonEmptyString).optional(),
  defaultModel: nonEmptyString.optional(),
  defaultThinkingLevel: nonEmptyString.optional(),
});
export type HarnessConfigRecord = z.infer<typeof harnessConfigRecordSchema>;

export const harnessConfigPatchSchema = z.object({
  harnessId: harnessIdSchema,
  enabled: z.boolean().optional(),
  cliPath: z.string().optional(),
  cliArgs: z.array(nonEmptyString).optional(),
  defaultModel: z.string().optional(),
  defaultThinkingLevel: z.string().optional(),
});
export type HarnessConfigPatch = z.infer<typeof harnessConfigPatchSchema>;

export const harnessCatalogEntrySchema = z.object({
  harnessId: harnessIdSchema,
  displayName: nonEmptyString,
  enabled: z.boolean(),
  status: harnessProbeStatusSchema,
  statusMessage: z.string().optional(),
  installHint: nonEmptyString.optional(),
  cliPath: nonEmptyString.optional(),
  cliArgs: z.array(nonEmptyString).optional(),
  resolvedCliPath: nonEmptyString.optional(),
  version: nonEmptyString.optional(),
  defaultModel: nonEmptyString.optional(),
  defaultThinkingLevel: nonEmptyString.optional(),
  detectedDefaultModel: nonEmptyString.optional(),
  detectedDefaultThinkingLevel: nonEmptyString.optional(),
  models: z.array(harnessModelInfoSchema),
  capabilities: harnessCapabilitiesSchema,
  probedAt: isoTimestamp.optional(),
  fromCache: z.boolean().optional(),
});
export type HarnessCatalogEntry = z.infer<typeof harnessCatalogEntrySchema>;

export const harnessCatalogSnapshotSchema = z.object({
  harnesses: z.array(harnessCatalogEntrySchema),
  updatedAt: isoTimestamp,
  fromCache: z.boolean().optional(),
});
export type HarnessCatalogSnapshot = z.infer<typeof harnessCatalogSnapshotSchema>;

export const harnessCatalogUpdatedPayloadSchema = z.object({
  catalog: harnessCatalogSnapshotSchema,
});
export type HarnessCatalogUpdatedPayload = z.infer<typeof harnessCatalogUpdatedPayloadSchema>;

export const harnessCatalogGetParamsSchema = z.object({
  harnessIds: z.array(harnessIdSchema).optional(),
});
export type HarnessCatalogGetParams = z.infer<typeof harnessCatalogGetParamsSchema>;

export const harnessCatalogGetResultSchema = z.object({
  catalog: harnessCatalogSnapshotSchema,
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
});
export type HarnessCatalogGetResult = z.infer<typeof harnessCatalogGetResultSchema>;

export const harnessCatalogRefreshParamsSchema = z.object({
  harnessIds: z.array(harnessIdSchema).optional(),
});
export type HarnessCatalogRefreshParams = z.infer<typeof harnessCatalogRefreshParamsSchema>;

export const harnessCatalogRefreshResultSchema = z.object({
  catalog: harnessCatalogSnapshotSchema,
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
});
export type HarnessCatalogRefreshResult = z.infer<typeof harnessCatalogRefreshResultSchema>;
