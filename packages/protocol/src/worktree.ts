import { z } from "zod";

const nonEmptyString = z.string().min(1);
const isoTimestamp = z.iso.datetime();
const nonNegativeInt = z.number().int().nonnegative();

export const WORKTREE_STATUSES = ["active", "removed"] as const;
export const worktreeStatusSchema = z.enum(WORKTREE_STATUSES);
export type WorktreeStatus = z.infer<typeof worktreeStatusSchema>;

export const gitBranchInfoSchema = z.object({
  name: nonEmptyString,
  isCurrent: z.boolean(),
  isRemote: z.boolean(),
  commitSha: nonEmptyString.optional(),
  upstream: nonEmptyString.optional(),
  worktreePath: nonEmptyString.optional(),
});
export type GitBranchInfo = z.infer<typeof gitBranchInfoSchema>;

export const managedWorktreeSchema = z.object({
  worktreeId: nonEmptyString,
  projectId: nonEmptyString,
  machineId: nonEmptyString,
  slug: nonEmptyString,
  path: nonEmptyString,
  branch: nonEmptyString,
  baseBranch: nonEmptyString.optional(),
  status: worktreeStatusSchema,
  isDirty: z.boolean().optional(),
  setupCommand: nonEmptyString.optional(),
  setupExitCode: z.number().int().optional(),
  setupOutput: z.string().optional(),
  createdAt: isoTimestamp,
  updatedAt: isoTimestamp,
});
export type ManagedWorktree = z.infer<typeof managedWorktreeSchema>;

export const worktreeCreatedPayloadSchema = z.object({
  worktree: managedWorktreeSchema,
});
export type WorktreeCreatedPayload = z.infer<typeof worktreeCreatedPayloadSchema>;

export const worktreeRemovedPayloadSchema = z.object({
  worktreeId: nonEmptyString,
  projectId: nonEmptyString,
  machineId: nonEmptyString,
  path: nonEmptyString,
  branch: nonEmptyString,
});
export type WorktreeRemovedPayload = z.infer<typeof worktreeRemovedPayloadSchema>;

export const projectBranchesListParamsSchema = z.object({
  projectId: nonEmptyString,
});
export type ProjectBranchesListParams = z.infer<typeof projectBranchesListParamsSchema>;

export const projectBranchesListResultSchema = z.object({
  projectId: nonEmptyString,
  isGitRepository: z.boolean(),
  isLinkedWorktree: z.boolean().optional(),
  currentBranch: nonEmptyString.optional(),
  defaultBranch: nonEmptyString.optional(),
  branches: z.array(gitBranchInfoSchema),
});
export type ProjectBranchesListResult = z.infer<typeof projectBranchesListResultSchema>;

export const worktreeListParamsSchema = z.object({
  prepareDraft: z.boolean().optional(),
  draftWorktreeId: nonEmptyString.optional(),
  projectId: nonEmptyString.optional(),
  includeDirtyStatus: z.boolean().optional(),
});
export type WorktreeListParams = z.infer<typeof worktreeListParamsSchema>;

export const worktreeListResultSchema = z.object({
  draftWorkspaceId: z.uuid().optional(),
  worktrees: z.array(managedWorktreeSchema),
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
});
export type WorktreeListResult = z.infer<typeof worktreeListResultSchema>;

export const sessionCreateWorktreeSpecSchema = z.object({
  branch: nonEmptyString.optional(),
  createBranch: z.boolean().optional(),
  baseBranch: nonEmptyString.optional(),
  slug: nonEmptyString.optional(),
  runSetupCommand: z.boolean().optional(),
});
export type SessionCreateWorktreeSpec = z.infer<typeof sessionCreateWorktreeSpecSchema>;

export const worktreeCreateParamsSchema = z
  .object({
    projectId: nonEmptyString,
    branch: nonEmptyString,
  })
  .extend({
    existingPath: nonEmptyString.optional(),
    createBranch: sessionCreateWorktreeSpecSchema.shape.createBranch,
    baseBranch: sessionCreateWorktreeSpecSchema.shape.baseBranch,
    slug: sessionCreateWorktreeSpecSchema.shape.slug,
    runSetupCommand: sessionCreateWorktreeSpecSchema.shape.runSetupCommand,
  });
export type WorktreeCreateParams = z.infer<typeof worktreeCreateParamsSchema>;

export const worktreeCreateResultSchema = z.object({
  worktree: managedWorktreeSchema,
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
});
export type WorktreeCreateResult = z.infer<typeof worktreeCreateResultSchema>;

export const worktreeRemoveParamsSchema = z.object({
  worktreeId: nonEmptyString,
  force: z.boolean().optional(),
  deleteBranch: z.boolean().optional(),
});
export type WorktreeRemoveParams = z.infer<typeof worktreeRemoveParamsSchema>;

export const worktreeRemoveResultSchema = z.object({
  worktreeId: nonEmptyString,
  projectId: nonEmptyString,
  removed: z.boolean(),
  forced: z.boolean(),
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
});
export type WorktreeRemoveResult = z.infer<typeof worktreeRemoveResultSchema>;
