import { z } from "zod";

export const AUTHORIZATION_LEVELS = [
  "context-only",
  "read-only",
  "approve-required",
  "auto-dispatch",
] as const;
export const authorizationLevelSchema = z.enum(AUTHORIZATION_LEVELS);
export type AuthorizationLevel = z.infer<typeof authorizationLevelSchema>;

export function authorizationLevelRank(level: AuthorizationLevel): number {
  return AUTHORIZATION_LEVELS.indexOf(level);
}

export function isAuthorizationLevelAtMost(
  level: AuthorizationLevel,
  ceiling: AuthorizationLevel,
): boolean {
  return authorizationLevelRank(level) <= authorizationLevelRank(ceiling);
}

export function minAuthorizationLevel(
  ...levels: ReadonlyArray<AuthorizationLevel | undefined>
): AuthorizationLevel {
  let lowest: AuthorizationLevel = "auto-dispatch";
  for (const level of levels) {
    if (level !== undefined && authorizationLevelRank(level) < authorizationLevelRank(lowest)) {
      lowest = level;
    }
  }
  return lowest;
}

export const RUNTIME_MODES = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
] as const;
export const runtimeModeSchema = z.enum(RUNTIME_MODES);
export type RuntimeMode = z.infer<typeof runtimeModeSchema>;

export function runtimeModeRank(mode: RuntimeMode): number {
  return RUNTIME_MODES.indexOf(mode);
}

export function isRuntimeModeAtMost(mode: RuntimeMode, ceiling: RuntimeMode): boolean {
  return runtimeModeRank(mode) <= runtimeModeRank(ceiling);
}

export function minRuntimeMode(...modes: ReadonlyArray<RuntimeMode | undefined>): RuntimeMode {
  let lowest: RuntimeMode = "full-access";
  for (const mode of modes) {
    if (mode !== undefined && runtimeModeRank(mode) < runtimeModeRank(lowest)) {
      lowest = mode;
    }
  }
  return lowest;
}

export const RPC_ACTOR_KINDS = ["user", "mind"] as const;
export const rpcActorKindSchema = z.enum(RPC_ACTOR_KINDS);
export type RpcActorKind = z.infer<typeof rpcActorKindSchema>;

export const DISPATCH_AUTHORIZATION_MODES = ["approved_proposal", "auto_dispatch"] as const;
export const dispatchAuthorizationModeSchema = z.enum(DISPATCH_AUTHORIZATION_MODES);
export type DispatchAuthorizationMode = z.infer<typeof dispatchAuthorizationModeSchema>;

export const mindDispatchMetadataSchema = z.object({
  actor: z.literal("mind"),
  mode: dispatchAuthorizationModeSchema,
  sourceMindSessionId: z.string().min(1),
  sourceMindTurnId: z.string().min(1).optional(),
  sourceDispatchProposalId: z.string().min(1).optional(),
  approvedByDeviceId: z.string().min(1).optional(),
  approvedAt: z.iso.datetime().optional(),
});
export type MindDispatchMetadata = z.infer<typeof mindDispatchMetadataSchema>;

export const INTERACTION_MODES = ["default", "plan"] as const;
export const interactionModeSchema = z.enum(INTERACTION_MODES);
export type InteractionMode = z.infer<typeof interactionModeSchema>;

export const RESYNC_REASONS = [
  "initial_sync",
  "epoch_mismatch",
  "lag_exceeded",
  "cursor_ahead",
  "history_pruned",
] as const;
export const resyncReasonSchema = z.enum(RESYNC_REASONS);
export type ResyncReason = z.infer<typeof resyncReasonSchema>;

export const MACHINE_SUBSCRIBE_MODES = ["up_to_date", "incremental"] as const;
export const machineSubscribeModeSchema = z.enum(MACHINE_SUBSCRIBE_MODES);
export type MachineSubscribeMode = z.infer<typeof machineSubscribeModeSchema>;

export const HARNESS_IDS = ["antigravity", "codex", "claude", "cursor", "acp"] as const;
export const harnessIdSchema = z.enum(HARNESS_IDS);
export type HarnessId = z.infer<typeof harnessIdSchema>;
