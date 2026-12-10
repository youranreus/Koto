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
  additions: nonNegativeInt,
  deletions: nonNegativeInt,
  diffHash: nonEmptyString,
});
export type GitDiffFileSummary = z.infer<typeof gitDiffFileSummarySchema>;

export const sessionDiffSummaryParamsSchema = z.object({
  sessionId: nonEmptyString,
});
export type SessionDiffSummaryParams = z.infer<typeof sessionDiffSummaryParamsSchema>;

export const sessionDiffSummaryResultSchema = z.object({
  sessionId: nonEmptyString,
  cwd: nonEmptyString,
  branch: nonEmptyString.optional(),
  isGitRepository: z.boolean(),
  diffHash: nonEmptyString,
  files: z.array(gitDiffFileSummarySchema),
  totalAdditions: nonNegativeInt,
  totalDeletions: nonNegativeInt,
  stagedCount: nonNegativeInt,
  unstagedCount: nonNegativeInt,
  generatedAt: isoTimestamp,
});
export type SessionDiffSummaryResult = z.infer<typeof sessionDiffSummaryResultSchema>;

export const sessionDiffPatchParamsSchema = z.object({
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
  isBinary: z.boolean(),
  truncated: z.boolean(),
  byteLength: nonNegativeInt,
  generatedAt: isoTimestamp,
});
export type SessionDiffPatchResult = z.infer<typeof sessionDiffPatchResultSchema>;

export const sessionGitFileActionParamsSchema = z.object({
  sessionId: nonEmptyString,
  path: nonEmptyString,
  action: gitFileActionSchema,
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
