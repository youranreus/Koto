import { randomUUID } from "node:crypto";
import type { WorkspaceDiff } from "@koto/client-core";
import { isGitReviewVersion } from "@koto/protocol";
import type { DiffRequest, DiffResult, ReviewSummary } from "./diff-access.ts";
import type { FileTarget } from "./file-access.ts";

// Only Main keeps the route-bound client and the authoritative versions.
// A refreshed summary revokes all previous writes, even for identical paths.
export class ReviewSession {
  private pending: AbortController | undefined;
  private active:
    | { summary: ReviewSummary; reviewId: string; client: WorkspaceDiff; target: FileTarget }
    | undefined;
  private writing = false;
  close() {
    this.pending?.abort();
    this.pending = undefined;
    this.active = undefined;
  }
  async request(
    input: DiffRequest,
    open: () => WorkspaceDiff,
    current: () => boolean,
  ): Promise<DiffResult> {
    if (!current() || this.writing) throw Error("变更审阅暂不可用");
    if (input.kind === "inline") {
      const client = open();
      const summary = await client.summary();
      if (!current() || summary.diffHash !== input.diffHash) throw Error("变更版本已过期");
      const patch = await client.patch(summary, input.path, "all");
      if (!current()) throw Error("会话已变更");
      return { kind: "patch", patch };
    }
    if (input.kind === "summary") {
      this.close();
      const controller = new AbortController();
      this.pending = controller;
      const client = open();
      const summary = await client.summary(
        input.baseRef ? { compare: true, baseRef: input.baseRef } : {},
      );
      if (!current() || controller.signal.aborted) throw Error("会话已变更");
      const reviewId = randomUUID();
      this.active = { target: input, reviewId, client, summary };
      return { kind: "summary", reviewId, summary };
    }
    const active = this.active;
    if (
      !active ||
      active.reviewId !== input.reviewId ||
      active.target.targetKey !== input.targetKey ||
      active.target.scope !== input.scope ||
      active.target.sessionId !== input.sessionId
    )
      throw Error("请刷新变更审阅");
    if (input.kind === "close") {
      this.close();
      return { kind: "closed" };
    }
    const { summary, client } = active;
    if (input.kind === "check") {
      const next = await client.summary(
        summary.baseRef ? { compare: true, baseRef: summary.baseRef } : {},
      );
      if (!current() || this.writing || active !== this.active) throw Error("会话已变更");
      if (
        next.workspaceVersion === summary.workspaceVersion &&
        next.diffHash === summary.diffHash &&
        next.branch === summary.branch &&
        next.stagedHash === summary.stagedHash &&
        next.unstagedHash === summary.unstagedHash &&
        next.isGitRepository === summary.isGitRepository
      )
        return { kind: "validated" };
      const reviewId = randomUUID();
      this.pending?.abort();
      this.pending = new AbortController();
      this.active = { ...active, reviewId, summary: next };
      return { kind: "summary", reviewId, summary: next };
    }
    if (input.kind === "validate") {
      await client.validate(summary, input.path, input.range);
      if (!current() || active !== this.active) throw Error("会话已变更");
      return { kind: "validated" };
    }
    if (input.kind === "patch") {
      const signal = this.pending?.signal;
      const patch = await client.patch(summary, input.path, input.range, {
        includeContext: input.context,
        ...(signal && { signal }),
      });
      if (!current() || active !== this.active) throw Error("会话已变更");
      return { kind: "patch", patch };
    }
    if (
      summary.baseRef ||
      !isGitReviewVersion(summary.workspaceVersion) ||
      !summary.isGitRepository
    )
      throw Error("此视图仅供阅读");
    if (
      input.kind === "commit" &&
      (!summary.branch ||
        !summary.files.length ||
        summary.files.some((f) => !f.actionVersion || f.actionVersion === "unavailable") ||
        (!input.stageAll && !summary.stagedCount))
    )
      throw Error("无法确认提交版本");
    if (input.kind === "file") {
      const file = summary.files.find((f) => f.path === input.path);
      if (
        !file?.actionVersion ||
        file.actionVersion === "unavailable" ||
        (input.action === "unstage" && !file.staged) ||
        (input.action === "stage" && !file.unstaged) ||
        (input.action === "discard" &&
          (!input.confirmed || file.submodule || (!file.staged && !file.unstaged)))
      )
        throw Error("无法操作此文件");
    }
    // Consume before the first await. Never retry a lost write receipt.
    this.close();
    this.writing = true;
    try {
      if (input.kind === "file")
        await client.fileAction(summary, input.path, input.action, {
          confirmDiscard: input.action === "discard",
        });
      else
        await client.commit(summary, {
          message: input.message,
          stageAll: input.stageAll,
          push: input.push,
        });
    } catch {
      return {
        kind: "error",
        message:
          input.kind === "commit" && input.push
            ? "未确认推送成功。提交可能已完成，请核对分支和远程仓库。"
            : "操作未确认，请刷新并核对工作目录、分支和文件版本。",
      };
    } finally {
      this.writing = false;
    }
    return { kind: "closed" };
  }
}
