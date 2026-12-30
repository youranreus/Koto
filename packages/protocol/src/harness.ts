import { z } from "zod";
import { HARNESS_IDS, type HarnessId, harnessIdSchema, runtimeModeSchema } from "./enums.ts";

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

export const HARNESS_AUTH_SOURCES = ["api_key", "oauth", "cli"] as const;
export const harnessAuthSourceSchema = z.enum(HARNESS_AUTH_SOURCES);
export type HarnessAuthSource = z.infer<typeof harnessAuthSourceSchema>;

export const HARNESS_AUTH_STATUSES = ["pending", "completed", "failed", "cancelled"] as const;
export const harnessAuthStatusSchema = z.enum(HARNESS_AUTH_STATUSES);
export type HarnessAuthStatus = z.infer<typeof harnessAuthStatusSchema>;

export const harnessCapabilitiesSchema = z.object({
  resumeSession: z.boolean(),
  loadSession: z.boolean(),
  listSessions: z.boolean(),
  cancelTurn: z.boolean(),
  steerTurn: z.boolean(),
  compactContext: z.boolean().optional(),
  requestPermission: z.boolean(),
  thinkingStream: z.boolean(),
  planStream: z.boolean(),
  diffStream: z.boolean(),
  imageInput: z.boolean(),
  embeddedContext: z.boolean(),
  rewindCheckpoint: z.boolean(),
  availableModes: z.array(nonEmptyString).optional(),
  supportedRuntimeModes: z.array(runtimeModeSchema).optional(),
  canSwitchRuntimeMode: z.boolean().optional(),
  requiresCliPath: z.boolean().optional(),
  slashCommands: z.array(nonEmptyString).optional(),
  systemPromptAppend: z.boolean().optional(),
});
export type HarnessCapabilities = z.infer<typeof harnessCapabilitiesSchema>;

export const harnessThinkingOptionSchema = z.object({
  value: nonEmptyString,
  label: nonEmptyString,
  description: z.string().optional(),
});
export type HarnessThinkingOption = z.infer<typeof harnessThinkingOptionSchema>;

export const contextCombinationSchema = z.object({
  effort: nonEmptyString.optional(),
  fast: z.boolean().optional(),
});

export const contextWindowOptionSchema = z.object({
  value: nonEmptyString,
  label: nonEmptyString,
  isDefault: z.boolean(),
  combinations: z.array(contextCombinationSchema).optional(),
});
export type ContextWindowOption = z.infer<typeof contextWindowOptionSchema>;

export const harnessModelInfoSchema = z.object({
  id: nonEmptyString,
  name: nonEmptyString,
  description: z.string().optional(),
  isDefault: z.boolean().optional(),
  supportedThinkingLevels: z.array(harnessThinkingOptionSchema),
  defaultThinkingLevel: nonEmptyString.optional(),
  contextWindows: z.array(contextWindowOptionSchema).optional(),
  preferredContextWindow: nonEmptyString.optional(),
  supportsFastMode: z.boolean().optional(),
  supportsAdaptiveThinking: z.boolean().optional(),
});
export type HarnessModelInfo = z.infer<typeof harnessModelInfoSchema>;

export const harnessAccountInfoSchema = z.object({
  email: nonEmptyString.optional(),
  plan: nonEmptyString.optional(),
  authType: nonEmptyString.optional(),
  organization: nonEmptyString.optional(),
});
export type HarnessAccountInfo = z.infer<typeof harnessAccountInfoSchema>;

export const harnessCustomModelSchema = z.object({
  id: nonEmptyString,
  name: nonEmptyString.optional(),
});
export type HarnessCustomModel = z.infer<typeof harnessCustomModelSchema>;

export const harnessConfigRecordSchema = z.object({
  harnessId: harnessIdSchema,
  enabled: z.boolean(),
  displayName: nonEmptyString.optional(),
  cliPath: nonEmptyString.optional(),
  cliArgs: z.array(nonEmptyString).optional(),
  homeDir: nonEmptyString.optional(),
  env: z.record(z.string(), z.string()).optional(),
  defaultModel: nonEmptyString.optional(),
  defaultThinkingLevel: nonEmptyString.optional(),
  hiddenModels: z.array(nonEmptyString).optional(),
  customModels: z.array(harnessCustomModelSchema).optional(),
});
export type HarnessConfigRecord = z.infer<typeof harnessConfigRecordSchema>;

export const harnessConfigPatchSchema = z.object({
  harnessId: harnessIdSchema,
  enabled: z.boolean().optional(),
  displayName: z.string().optional(),
  cliPath: z.string().optional(),
  cliArgs: z.array(nonEmptyString).optional(),
  homeDir: z.string().optional(),
  env: z.record(z.string(), z.string()).optional(),
  defaultModel: z.string().optional(),
  defaultThinkingLevel: z.string().optional(),
  hiddenModels: z.array(nonEmptyString).optional(),
  customModels: z.array(harnessCustomModelSchema).optional(),
});
export type HarnessConfigPatch = z.infer<typeof harnessConfigPatchSchema>;

export const harnessCatalogEntrySchema = z.object({
  harnessId: harnessIdSchema,
  displayName: nonEmptyString,
  customDisplayName: nonEmptyString.optional(),
  enabled: z.boolean(),
  status: harnessProbeStatusSchema,
  statusMessage: z.string().optional(),
  installHint: nonEmptyString.optional(),
  cliPath: nonEmptyString.optional(),
  cliArgs: z.array(nonEmptyString).optional(),
  resolvedCliPath: nonEmptyString.optional(),
  homeDir: nonEmptyString.optional(),
  detectedHomeDir: nonEmptyString.optional(),
  version: nonEmptyString.optional(),
  authSource: harnessAuthSourceSchema.optional(),
  account: harnessAccountInfoSchema.optional(),
  defaultModel: nonEmptyString.optional(),
  defaultThinkingLevel: nonEmptyString.optional(),
  detectedDefaultModel: nonEmptyString.optional(),
  detectedDefaultThinkingLevel: nonEmptyString.optional(),
  hiddenModels: z.array(nonEmptyString).optional(),
  customModels: z.array(harnessCustomModelSchema).optional(),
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

export const HARNESS_SKILL_SCOPES = ["project", "user"] as const;
export const harnessSkillScopeSchema = z.enum(HARNESS_SKILL_SCOPES);
export type HarnessSkillScope = z.infer<typeof harnessSkillScopeSchema>;

export const harnessSkillEntrySchema = z.object({
  displayName: nonEmptyString.optional(),
  name: nonEmptyString,
  description: z.string(),
  scope: harnessSkillScopeSchema,
  path: nonEmptyString,
  userInvocationOnly: z.boolean(),
});
export type HarnessSkillEntry = z.infer<typeof harnessSkillEntrySchema>;

export const harnessSkillsListParamsSchema = z.object({
  harnessId: harnessIdSchema,
  cwd: nonEmptyString,
  forceRefresh: z.boolean().optional(),
});
export type HarnessSkillsListParams = z.infer<typeof harnessSkillsListParamsSchema>;

export const harnessSkillsListResultSchema = z.object({
  harnessId: harnessIdSchema,
  cwd: nonEmptyString,
  skills: z.array(harnessSkillEntrySchema),
  refreshedAt: nonEmptyString,
});
export type HarnessSkillsListResult = z.infer<typeof harnessSkillsListResultSchema>;

export const subscriptionUsageParamsSchema = z.object({
  cacheOnly: z.boolean().optional(),
  harnessId: harnessIdSchema,
  force: z.boolean().optional(),
});
export const subscriptionWindowSchema = z.object({
  modelFamilies: z.array(nonEmptyString).optional(),
  id: nonEmptyString,
  group: nonEmptyString.optional(),
  windowDurationMins: nonNegativeInt.optional(),
  usedPercent: z.number().min(0).max(100),
  resetsAt: isoTimestamp.optional(),
});
export type SubscriptionWindow = z.infer<typeof subscriptionWindowSchema>;
export const subscriptionUsageSchema = z.object({
  status: z.enum(["ready", "hidden", "failed"]),
  windows: z.array(subscriptionWindowSchema),
  updatedAt: nonNegativeInt.optional(),
});
export type SubscriptionUsage = z.infer<typeof subscriptionUsageSchema>;

export const harnessAuthStartParamsSchema = z.object({
  harnessId: harnessIdSchema,
});
export type HarnessAuthStartParams = z.infer<typeof harnessAuthStartParamsSchema>;

export const harnessAuthStartResultSchema = z.object({
  loginId: nonEmptyString,
  status: harnessAuthStatusSchema,
  authorizationUrl: nonEmptyString.optional(),
  error: z.string().optional(),
});
export type HarnessAuthStartResult = z.infer<typeof harnessAuthStartResultSchema>;

export const harnessAuthPollParamsSchema = z.object({
  harnessId: harnessIdSchema,
  loginId: nonEmptyString,
});
export type HarnessAuthPollParams = z.infer<typeof harnessAuthPollParamsSchema>;

export const harnessAuthPollResultSchema = z.object({
  loginId: nonEmptyString,
  status: harnessAuthStatusSchema,
  authorizationUrl: nonEmptyString.optional(),
  account: harnessAccountInfoSchema.optional(),
  error: z.string().optional(),
});
export type HarnessAuthPollResult = z.infer<typeof harnessAuthPollResultSchema>;

export const harnessAuthCancelParamsSchema = z.object({
  harnessId: harnessIdSchema,
  loginId: nonEmptyString.optional(),
});
export type HarnessAuthCancelParams = z.infer<typeof harnessAuthCancelParamsSchema>;

export const harnessAuthCancelResultSchema = z.object({
  cancelled: z.boolean(),
});
export type HarnessAuthCancelResult = z.infer<typeof harnessAuthCancelResultSchema>;

export const harnessAuthLogoutParamsSchema = z.object({
  harnessId: harnessIdSchema,
});
export type HarnessAuthLogoutParams = z.infer<typeof harnessAuthLogoutParamsSchema>;

export const harnessAuthLogoutResultSchema = z.object({
  loggedOut: z.boolean(),
});
export type HarnessAuthLogoutResult = z.infer<typeof harnessAuthLogoutResultSchema>;
