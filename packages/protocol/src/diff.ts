import { z } from "zod";
import { diffFileStatusSchema } from "./session.ts";

const nonEmptyString = z.string().min(1);
const isoTimestamp = z.iso.datetime();
const nonNegativeInt = z.number().int().nonnegative();

export const GIT_FILE_SCOPES = ["unstaged", "staged", "all"] as const;
export const gitFileScopeSchema = z.enum(GIT_FILE_SCOPES);
export type GitFileScope = z.infer<typeof gitFileScopeSchema>;

export const GIT_FILE_ACTIONS = ["stage", "unstage", "discard"] as const;
export const gitFileActionSchema = z.enum(GIT_FILE_ACTIONS);
export type GitFileAction = z.infer<typeof gitFileActionSchema>;

export const DIFF_VIEW_MODES = ["split", "unified"] as const;
export const diffViewModeSchema = z.enum(DIFF_VIEW_MODES);
export type DiffViewMode = z.infer<typeof diffViewModeSchema>;

export const gitDiffFileSummarySchema = z.object({
  path: nonEmptyString,
  previousPath: nonEmptyString.optional(),
  status: diffFileStatusSchema,
  staged: z.boolean(),
  unstaged: z.boolean(),
  untracked: z.boolean(),
  binary: z.boolean().optional(),
  submodule: z.boolean().optional(),
  additions: nonNegativeInt,
  deletions: nonNegativeInt,
  diffHash: nonEmptyString,
  actionVersion: nonEmptyString.optional(),
  stagedHash: nonEmptyString.optional(),
  unstagedHash: nonEmptyString.optional(),
});
export type GitDiffFileSummary = z.infer<typeof gitDiffFileSummarySchema>;

export const sessionDiffSummaryParamsSchema = z.object({
  compare: z.boolean().optional(),
  baseRef: nonEmptyString.optional(),
  sessionId: nonEmptyString,
});
export type SessionDiffSummaryParams = z.infer<typeof sessionDiffSummaryParamsSchema>;

// Older Machines can still supply a readable summary. Only v2 binds writes
// to the current Git branch, directory and full workspace snapshot.
export function isGitReviewVersion(value: string | undefined): value is string {
  return typeof value === "string" && /^git-review-v2:[0-9a-f]{64}$/.test(value);
}

export const sessionDiffSummaryResultSchema = z.object({
  baseRef: nonEmptyString.optional(),
  branchRefs: z.array(nonEmptyString).optional(),
  sessionId: nonEmptyString,
  cwd: nonEmptyString,
  branch: nonEmptyString.optional(),
  isGitRepository: z.boolean(),
  workspaceVersion: nonEmptyString.optional(),
  diffHash: nonEmptyString,
  files: z.array(gitDiffFileSummarySchema),
  totalAdditions: nonNegativeInt,
  totalDeletions: nonNegativeInt,
  stagedCount: nonNegativeInt,
  unstagedCount: nonNegativeInt,
  stagedHash: nonEmptyString.optional(),
  unstagedHash: nonEmptyString.optional(),
  generatedAt: isoTimestamp,
});
export type SessionDiffSummaryResult = z.infer<typeof sessionDiffSummaryResultSchema>;

export const sessionDiffPatchParamsSchema = z.object({
  includeContext: z.boolean().optional(),
  baseRef: nonEmptyString.optional(),
  sessionId: nonEmptyString,
  diffHash: nonEmptyString.optional(),
  path: nonEmptyString.optional(),
  scope: gitFileScopeSchema.optional(),
});
export type SessionDiffPatchParams = z.infer<typeof sessionDiffPatchParamsSchema>;

export const sessionDiffPatchResultSchema = z.object({
  sessionId: nonEmptyString,
  diffHash: nonEmptyString,
  path: nonEmptyString.optional(),
  scope: gitFileScopeSchema,
  patch: z.string(),
  contextPatch: z.string().optional(),
  isBinary: z.boolean(),
  truncated: z.boolean(),
  byteLength: nonNegativeInt,
  generatedAt: isoTimestamp,
});
export type SessionDiffPatchResult = z.infer<typeof sessionDiffPatchResultSchema>;

export const sessionGitFileActionParamsSchema = z.object({
  expectedWorkspaceVersion: nonEmptyString.optional(),
  sessionId: nonEmptyString,
  path: nonEmptyString,
  action: gitFileActionSchema,
  expectedVersion: nonEmptyString.optional(),
  confirmDiscard: z.boolean().optional(),
});
export type SessionGitFileActionParams = z.infer<typeof sessionGitFileActionParamsSchema>;

export const sessionGitFileActionResultSchema = z.object({
  sessionId: nonEmptyString,
  path: nonEmptyString,
  action: gitFileActionSchema,
  summary: sessionDiffSummaryResultSchema,
  epochId: nonEmptyString,
  sessionSeq: nonNegativeInt,
});
export type SessionGitFileActionResult = z.infer<typeof sessionGitFileActionResultSchema>;

export const sessionGitCommitPushParamsSchema = z.object({
  expectedWorkspaceVersion: nonEmptyString.optional(),
  sessionId: nonEmptyString,
  message: nonEmptyString,
  stageAll: z.boolean().optional(),
  push: z.boolean().optional(),
  remote: nonEmptyString.optional(),
  branch: nonEmptyString.optional(),
});
export type SessionGitCommitPushParams = z.infer<typeof sessionGitCommitPushParamsSchema>;

export const sessionGitCommitPushResultSchema = z.object({
  sessionId: nonEmptyString,
  branch: nonEmptyString,
  commitSha: nonEmptyString,
  commitMessage: nonEmptyString,
  stagedFilesCount: nonNegativeInt,
  pushed: z.boolean(),
  remote: nonEmptyString.optional(),
  upstream: nonEmptyString.optional(),
  pushOutput: z.string().optional(),
  summary: sessionDiffSummaryResultSchema,
  epochId: nonEmptyString,
  sessionSeq: nonNegativeInt,
});
export type SessionGitCommitPushResult = z.infer<typeof sessionGitCommitPushResultSchema>;

export const sessionGitCheckoutParamsSchema = z.object({
  sessionId: nonEmptyString,
  branch: nonEmptyString,
  createBranch: z.boolean().optional(),
});
export type SessionGitCheckoutParams = z.infer<typeof sessionGitCheckoutParamsSchema>;

export const sessionGitCheckoutResultSchema = z.object({
  sessionId: nonEmptyString,
  cwd: nonEmptyString,
  previousBranch: nonEmptyString.optional(),
  branch: nonEmptyString,
  summary: sessionDiffSummaryResultSchema,
  epochId: nonEmptyString,
  machineSeq: nonNegativeInt,
  sessionSeq: nonNegativeInt,
});
export type SessionGitCheckoutResult = z.infer<typeof sessionGitCheckoutResultSchema>;

// The existing patch RPC remains the bounded iOS preview. Only a selected file
// can start a desktop transfer; subsequent offsets name an immutable snapshot.
export const DIFF_CHUNK_BYTES = 256 * 1024;
export const sessionDiffChunkParamsSchema = z.object({
  sessionId: nonEmptyString,
  cwd: nonEmptyString,
  path: nonEmptyString,
  diffHash: nonEmptyString,
  scope: gitFileScopeSchema,
  baseRef: nonEmptyString.optional(),
  // An empty string denotes detached HEAD, omission preserves older desktop clients.
  expectedBranch: z.string().optional(),
  fullContext: z.boolean(),
  offset: nonNegativeInt,
  transferId: nonEmptyString.optional(),
});
export type SessionDiffChunkParams = z.infer<typeof sessionDiffChunkParamsSchema>;
export const sessionDiffChunkResultSchema = sessionDiffChunkParamsSchema.extend({
  transferId: nonEmptyString,
  byteLength: nonNegativeInt,
  isBinary: z.boolean(),
  data: z.string(),
  generatedAt: isoTimestamp,
});
export type SessionDiffChunkResult = z.infer<typeof sessionDiffChunkResultSchema>;
