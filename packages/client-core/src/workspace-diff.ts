import { randomUUID } from "node:crypto";
import {
  type CodingSession,
  DIFF_CHUNK_BYTES,
  type GitFileAction,
  type GitFileScope,
  isGitReviewVersion,
  type SessionDiffPatchResult,
  type SessionDiffSummaryResult,
  type SessionGitCommitPushResult,
  type SessionGitFileActionResult,
  sessionDiffChunkResultSchema,
  sessionDiffSummaryResultSchema,
  sessionGitCommitPushResultSchema,
  sessionGitFileActionResultSchema,
} from "@koto/protocol";
import type { LocalConnection } from "./types.ts";

type Summary = SessionDiffSummaryResult;
export interface WorkspaceDiff {
  summary(options?: { compare?: boolean; baseRef?: string }): Promise<Summary>;
  fileAction(
    summary: Summary,
    path: string,
    action: GitFileAction,
    options?: { confirmDiscard?: boolean },
  ): Promise<SessionGitFileActionResult>;
  commit(
    summary: Summary,
    options: { message: string; stageAll: boolean; push: boolean },
  ): Promise<SessionGitCommitPushResult>;
  validate(review: Summary, path: string, scope: GitFileScope): Promise<void>;
  patch(
    summary: Summary,
    path: string,
    scope: GitFileScope,
    options?: { includeContext?: boolean; signal?: AbortSignal },
  ): Promise<SessionDiffPatchResult>;
}

export function workspaceDiff(
  connection: Pick<LocalConnection, "request">,
  session: Pick<CodingSession, "sessionId" | "cwd">,
  assertCurrent: () => void,
): WorkspaceDiff {
  const { sessionId, cwd } = session;
  // One cache per route-bound review. Only publish complete, validated transfers.
  type Patch = Pick<SessionDiffPatchResult, "patch" | "isBinary" | "byteLength" | "generatedAt">;
  const cache = new Map<string, Patch>();
  let cachedBytes = 0;
  // A remote Machine resolves macOS system aliases on its own filesystem.
  const canonical = cwd.replace(/^\/(tmp|var|etc)(?=\/|$)/, "/private/$1");
  function verify(review: Summary) {
    assertCurrent();
    if (review.sessionId !== sessionId || (review.cwd !== cwd && review.cwd !== canonical))
      throw Error("wrong_workspace");
    return review;
  }
  function writable(review: Summary) {
    verify(review);
    if (review.baseRef || !review.isGitRepository || !isGitReviewVersion(review.workspaceVersion))
      throw Error("missing_version");
    return review.workspaceVersion;
  }
  async function summary(options: { compare?: boolean; baseRef?: string } = {}) {
    assertCurrent();
    const result = verify(
      sessionDiffSummaryResultSchema.parse(
        await connection.request("session.diff.summary", { ...options, sessionId }),
      ),
    );
    if (
      (options.baseRef && result.baseRef !== options.baseRef) ||
      (result.isGitRepository && !!result.baseRef !== !!(options.compare || options.baseRef))
    )
      throw Error("wrong_comparison");
    return result;
  }
  function version(snapshot: Summary, path: string, scope: GitFileScope) {
    const file = snapshot.files.find((f) => f.path === path);
    return scope === "all"
      ? file?.diffHash
      : scope === "staged"
        ? file?.stagedHash
        : file?.unstagedHash;
  }

  async function validate(review: Summary, path: string, scope: GitFileScope) {
    const { cwd, baseRef } = verify(review);
    const hash = version(review, path, scope);
    if (!hash || hash === "unavailable" || (baseRef && scope !== "all"))
      throw Error("missing_version");
    const current = await summary(baseRef ? { compare: true, baseRef } : {});
    if (
      !current.isGitRepository ||
      current.cwd !== cwd ||
      current.branch !== review.branch ||
      version(current, path, scope) !== hash
    )
      throw Error("stale_patch");
  }
  return {
    validate,
    async fileAction(review, path, action, options = {}) {
      const expectedWorkspaceVersion = writable(review);
      const file = review.files.find((f) => f.path === path);
      if (
        !file?.actionVersion ||
        file.actionVersion === "unavailable" ||
        (action === "discard" && (!options.confirmDiscard || file.submodule))
      )
        throw Error("invalid_file_action");
      const result = sessionGitFileActionResultSchema.parse(
        await connection.request(
          "session.git.file_action",
          {
            sessionId,
            path,
            action,
            expectedWorkspaceVersion,
            expectedVersion: file.actionVersion,
            confirmDiscard: action === "discard",
          },
          randomUUID(),
        ),
      );
      verify(result.summary);
      if (result.sessionId !== sessionId || result.path !== path || result.action !== action)
        throw Error("wrong_workspace");
      return result;
    },
    async commit(review, { message, stageAll, push }) {
      const expectedWorkspaceVersion = writable(review);
      if (
        !message.trim() ||
        typeof stageAll !== "boolean" ||
        typeof push !== "boolean" ||
        review.files.some((file) => !file.actionVersion || file.actionVersion === "unavailable")
      )
        throw Error("invalid_commit");
      const result = sessionGitCommitPushResultSchema.parse(
        await connection.request(
          "session.git.commit_push",
          { sessionId, message, stageAll, push, expectedWorkspaceVersion },
          randomUUID(),
        ),
      );
      verify(result.summary);
      if (
        result.sessionId !== sessionId ||
        result.branch !== review.branch ||
        result.pushed !== push
      )
        throw Error("wrong_workspace");
      return result;
    },
    summary,
    async patch(review, path, scope, options = {}) {
      const { cwd, baseRef } = verify(review);
      const diffHash = version(review, path, scope);
      if (!diffHash || diffHash === "unavailable" || (baseRef && scope !== "all"))
        throw Error("missing_version");
      const selected = {
        sessionId,
        cwd,
        path,
        scope,
        diffHash,
        expectedBranch: review.branch ?? "",
        ...(baseRef ? { baseRef } : {}),
      };
      // A cached patch is a snapshot, not evidence of continued access. Both
      // variants in this request share one fresh, route-checked summary.
      let checked = false;
      async function read(fullContext: boolean) {
        assertCurrent();
        options.signal?.throwIfAborted();
        const key = JSON.stringify([selected, fullContext]);
        const hit = cache.get(key);
        if (hit) {
          if (!checked) {
            await validate(review, path, scope);
            options.signal?.throwIfAborted();
            checked = true;
          }
          return hit;
        }
        const patch = await transfer(fullContext);
        if (!cache.has(key)) {
          cache.set(key, patch);
          cachedBytes += patch.byteLength;
          while (cachedBytes > 32 * 1024 * 1024 || cache.size > 64) {
            const oldest = cache.entries().next().value;
            if (!oldest) break;
            cache.delete(oldest[0]);
            cachedBytes -= oldest[1].byteLength;
          }
        }
        return patch;
      }
      async function transfer(fullContext: boolean) {
        const bytes: Buffer[] = [];
        let transferId: string | undefined;
        let size: number | undefined;
        let offset = 0;
        for (;;) {
          assertCurrent();
          options.signal?.throwIfAborted();
          const chunk = sessionDiffChunkResultSchema.parse(
            await connection.request("session.diff.chunk", {
              ...selected,
              fullContext,
              offset,
              ...(transferId ? { transferId } : {}),
            }),
          );
          assertCurrent();
          options.signal?.throwIfAborted();
          transferId ??= chunk.transferId;
          size ??= chunk.byteLength;
          if (
            chunk.sessionId !== sessionId ||
            chunk.cwd !== cwd ||
            chunk.scope !== scope ||
            chunk.path !== path ||
            chunk.baseRef !== baseRef ||
            (chunk.expectedBranch !== undefined &&
              chunk.expectedBranch !== selected.expectedBranch) ||
            chunk.diffHash !== diffHash ||
            chunk.transferId !== transferId ||
            chunk.fullContext !== fullContext ||
            chunk.byteLength !== size ||
            chunk.offset !== offset
          )
            throw Error("wrong_patch");
          const block = Buffer.from(chunk.data, "base64");
          if (
            block.length !== Math.min(DIFF_CHUNK_BYTES, size - offset) ||
            chunk.data !== block.toString("base64")
          )
            throw Error("invalid_chunk");
          bytes.push(block);
          offset += block.length;
          if (offset === size) {
            // Older Machines strip the optional branch assertion. Confirm the
            // review before publishing or caching a transfer from those peers.
            if (chunk.expectedBranch === undefined) await validate(review, path, scope);
            return {
              patch: Buffer.concat(bytes, size).toString("utf8"),
              byteLength: size,
              isBinary: chunk.isBinary,
              generatedAt: chunk.generatedAt,
            };
          }
        }
      }
      const result = await read(false);
      const context = options.includeContext && !result.isBinary ? await read(true) : undefined;
      assertCurrent();
      options.signal?.throwIfAborted();
      return {
        sessionId,
        path,
        scope,
        diffHash,
        ...result,
        truncated: false,
        ...(context ? { contextPatch: context.patch } : {}),
      };
    },
  };
}
