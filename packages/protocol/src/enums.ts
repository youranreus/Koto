import { z } from "zod";

export const AUTHORIZATION_LEVELS = [
  "context-only",
  "read-only",
  "approve-required",
  "auto-dispatch",
] as const;
export const authorizationLevelSchema = z.enum(AUTHORIZATION_LEVELS);
export type AuthorizationLevel = z.infer<typeof authorizationLevelSchema>;

export const RUNTIME_MODES = [
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
] as const;
export const runtimeModeSchema = z.enum(RUNTIME_MODES);
export type RuntimeMode = z.infer<typeof runtimeModeSchema>;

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

export const HARNESS_IDS = ["antigravity", "codex", "claude", "acp"] as const;
export const harnessIdSchema = z.enum(HARNESS_IDS);
export type HarnessId = z.infer<typeof harnessIdSchema>;
