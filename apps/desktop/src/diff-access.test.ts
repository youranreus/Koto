import type { WorkspaceDiff } from "@koto/client-core";
import { expect, test, vi } from "vitest";
import { parseDiffRequest } from "./diff-access.ts";
import { ReviewSession } from "./review-session.ts";

const target = { targetKey: "client", scope: "a".repeat(64), sessionId: "session" };
test("only a scoped review handle can request a write; the renderer cannot supply versions or directories", () => {
  const request = { ...target, kind: "file", reviewId: "r", path: "file.txt", action: "stage" };
  expect(parseDiffRequest([request])).toEqual(request);
  for (const invalid of [
    { path: "../other" },
    { scope: "wrong" },
    { cwd: "/" },
    { actionVersion: "now" },
    { action: "reset" },
    { action: "discard" },
    { reviewId: "" },
  ]) {
    expect(() => parseDiffRequest([{ ...request, ...invalid }])).toThrow();
  }
  expect(parseDiffRequest([{ ...request, action: "discard", confirmed: true }])).toMatchObject({
    action: "discard",
  });
});
test("a stale comparison or abandoned read cannot authorize git writes", async () => {
  const review = new ReviewSession();
  const summary = {
    ...target,
    cwd: "/actual",
    isGitRepository: true,
    branch: "main",
    files: [{ path: "file.txt", actionVersion: "v1", unstaged: true }],
    workspaceVersion: `git-review-v2:${"a".repeat(64)}`,
  };
  const client = {
    summary: vi.fn(async () => summary),
    fileAction: vi.fn(async () => ({ summary })),
  } as unknown as WorkspaceDiff;
  const read = async () => {
    const result = await review.request(
      { ...target, kind: "summary" },
      () => client,
      () => true,
    );
    if (result.kind !== "summary") throw Error();
    return result.reviewId;
  };
  const first = await read();
  const check = parseDiffRequest([{ ...target, kind: "check", reviewId: first }]);
  expect(
    await review.request(
      check,
      () => client,
      () => true,
    ),
  ).toEqual({ kind: "validated" });
  vi.mocked(client.summary).mockResolvedValueOnce({
    ...summary,
    diffHash: "changed",
  } as unknown as Awaited<ReturnType<WorkspaceDiff["summary"]>>);
  const changed = await review.request(
    check,
    () => client,
    () => true,
  );
  expect(changed).toMatchObject({ kind: "summary", summary: { diffHash: "changed" } });
  const second = await read();
  const write = {
    ...target,
    kind: "file" as const,
    reviewId: first,
    path: "file.txt",
    action: "stage" as const,
  };
  await expect(
    review.request(
      write,
      () => client,
      () => true,
    ),
  ).rejects.toThrow();
  await expect(
    review.request(
      { ...write, reviewId: second, sessionId: "other" },
      () => client,
      () => true,
    ),
  ).rejects.toThrow();
  expect(client.fileAction).not.toHaveBeenCalled();
  await review.request(
    { ...write, reviewId: second },
    () => client,
    () => true,
  );
  expect(client.fileAction).toHaveBeenCalledWith(summary, "file.txt", "stage", {
    confirmDiscard: false,
  });
  await expect(
    review.request(
      { ...write, reviewId: second },
      () => client,
      () => true,
    ),
  ).rejects.toThrow();
  expect(client.fileAction).toHaveBeenCalledOnce();
});
test("historical inline patches require the event version and preserve the live review", async () => {
  const review = new ReviewSession();
  const client = {
    summary: vi.fn(async () => ({ diffHash: "fresh" })),
    patch: vi.fn(async () => ({ patch: "snapshot" })),
  } as unknown as WorkspaceDiff;
  const read = (diffHash: string) =>
    review.request(
      { ...target, kind: "inline", path: "main.ts", diffHash },
      () => client,
      () => true,
    );
  const snapshot = await review.request(
    { ...target, kind: "summary" },
    () => client,
    () => true,
  );
  if (snapshot.kind !== "summary") throw Error();
  await expect(read("old")).rejects.toThrow();
  expect(client.patch).not.toHaveBeenCalled();
  expect(await read("fresh")).toMatchObject({ kind: "patch", patch: { patch: "snapshot" } });
  expect(
    await review.request(
      { ...target, kind: "close", reviewId: snapshot.reviewId },
      () => client,
      () => true,
    ),
  ).toEqual({ kind: "closed" });
});
test.each([
  { workspaceVersion: "" },
  { workspaceVersion: "a".repeat(64) },
  { workspaceVersion: `git-review-v2:${"Z".repeat(64)}` },
  { workspaceVersion: `git-review-v2:${"a".repeat(63)}` },
  { baseRef: "main" },
  { submodule: true },
  { actionVersion: "unavailable" },
])("blocks unsafe discards %o", async (change) => {
  const review = new ReviewSession();
  const client = {
    summary: async () => ({
      workspaceVersion: `git-review-v2:${"a".repeat(64)}`,
      isGitRepository: true,
      files: [{ path: "file.txt", unstaged: true, actionVersion: "v", ...change }],
      ...change,
    }),
    fileAction: vi.fn(),
  } as unknown as WorkspaceDiff;
  const snapshot = await review.request(
    { ...target, kind: "summary" },
    () => client,
    () => true,
  );
  if (snapshot.kind !== "summary") throw Error();
  await expect(
    review.request(
      {
        ...target,
        kind: "file",
        path: "file.txt",
        action: "discard",
        confirmed: true,
        reviewId: snapshot.reviewId,
      },
      () => client,
      () => true,
    ),
  ).rejects.toThrow();
  expect(client.fileAction).not.toHaveBeenCalled();
});
test("a confirmed whole-file discard also covers staged-only changes", async () => {
  const review = new ReviewSession();
  const client = {
    summary: async () => ({
      workspaceVersion: `git-review-v2:${"a".repeat(64)}`,
      isGitRepository: true,
      files: [{ path: "staged.txt", staged: true, unstaged: false, actionVersion: "v" }],
    }),
    fileAction: vi.fn(),
  } as unknown as WorkspaceDiff;
  const snapshot = await review.request(
    { ...target, kind: "summary" },
    () => client,
    () => true,
  );
  if (snapshot.kind !== "summary") throw Error();
  await review.request(
    {
      ...target,
      kind: "file",
      reviewId: snapshot.reviewId,
      path: "staged.txt",
      action: "discard",
      confirmed: true,
    },
    () => client,
    () => true,
  );
  expect(client.fileAction).toHaveBeenCalledWith(snapshot.summary, "staged.txt", "discard", {
    confirmDiscard: true,
  });
});
test("a cached render can only revalidate the live review and cannot supply its own hash", async () => {
  const review = new ReviewSession();
  const client = {
    summary: async () => ({ files: [] }),
    validate: vi.fn(),
  } as unknown as WorkspaceDiff;
  const open = () => client;
  const current = () => true;
  const snapshot = await review.request({ ...target, kind: "summary" }, open, current);
  if (snapshot.kind !== "summary") throw Error();
  const request = {
    ...target,
    kind: "validate",
    reviewId: snapshot.reviewId,
    path: "main.ts",
    range: "all",
  };
  expect(() => parseDiffRequest([{ ...request, diffHash: "forged" }])).toThrow();
  const validate = () => review.request(parseDiffRequest([request]), open, current);
  expect(await validate()).toEqual({ kind: "validated" });
  expect(client.validate).toHaveBeenCalledWith(snapshot.summary, "main.ts", "all");
  review.close();
  await expect(validate()).rejects.toThrow();
  expect(client.validate).toHaveBeenCalledOnce();
});
