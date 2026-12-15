import { expect, test } from "vitest";
import { workspaceDiff } from "./workspace-diff.ts";

function fixture(cwd = "/repo", reported = cwd) {
  const source = {
    cwd: reported,
    branch: "main",
    hash: "a",
    denied: false,
    summaries: 0,
    legacy: false,
  };
  const calls: Record<string, unknown>[] = [];
  const generatedAt = "2026-12-15T12:00:00Z";
  const session = { sessionId: "s", cwd };
  const client = workspaceDiff(
    {
      async request(method, params) {
        if (method === "session.diff.summary") {
          source.summaries++;
          if (source.denied) throw Error("denied");
          return {
            ...session,
            cwd: source.cwd,
            isGitRepository: true,
            branch: source.branch,
            workspaceVersion: "a".repeat(64),
            diffHash: "h",
            generatedAt,
            totalAdditions: 1,
            totalDeletions: 1,
            stagedCount: 1,
            unstagedCount: 1,
            files: [
              {
                path: "file",
                status: "modified",
                staged: true,
                unstaged: true,
                untracked: false,
                additions: 1,
                deletions: 1,
                diffHash: source.hash,
                actionVersion: "version",
                stagedHash: "a",
              },
            ],
          };
        }
        calls.push(params);
        return {
          ...params,
          expectedBranch: source.legacy ? undefined : source.branch,
          transferId: "t",
          byteLength: 1,
          data: params.fullContext ? "Yg==" : "YQ==",
          generatedAt,
          isBinary: false,
        };
      },
    },
    session,
    () => {},
  );
  return { client, calls, source };
}
test("expansion downloads just context and reuses only complete patches in the same review", async () => {
  const { client, calls, source } = fixture();
  const review = await client.summary();
  await client.patch(review, "file", "all");
  const expanded = await client.patch(review, "file", "all", { includeContext: true });
  expect(expanded).toMatchObject({ patch: "a", contextPatch: "b" });
  await client.patch(review, "file", "all", { includeContext: true });
  expect(calls.map((c) => c.fullContext)).toEqual([false, true]);
  await client.patch(review, "file", "staged");
  source.branch = "other";
  await client.patch({ ...review, branch: "other" }, "file", "all");
  source.branch = "main";
  await client.patch(
    { ...review, files: review.files.map((f) => ({ ...f, diffHash: "changed" })) },
    "file",
    "all",
  );
  expect(calls).toHaveLength(5);
});
test("uses the exact canonical path returned for a macOS system alias, never a sibling", async () => {
  const { client, calls } = fixture("/tmp/project", "/private/tmp/project");
  const summary = await client.summary();
  await client.patch(summary, "file", "all");
  expect(calls[0]?.cwd).toBe("/private/tmp/project");
  await expect(fixture("/tmp/project", "/private/tmp/project2").client.summary()).rejects.toThrow(
    "wrong_workspace",
  );
});
test("revocation during a cache hit prevents a stale result, and placeholders cannot authorize writes", async () => {
  const { client, calls } = fixture();
  const review = await client.summary();
  await client.patch(review, "file", "all");
  const controller = new AbortController();
  const pending = client.patch(review, "file", "all", { signal: controller.signal });
  controller.abort();
  await expect(pending).rejects.toThrow();
  await expect(
    client.fileAction({ ...review, workspaceVersion: "unavailable" }, "file", "stage"),
  ).rejects.toThrow("missing_version");
  expect(calls).toHaveLength(1);
});
test("legacy workspace hashes allow patch reads but cannot authorize file actions or commits", async () => {
  const { client, calls } = fixture();
  const review = await client.summary();
  expect((await client.patch(review, "file", "all")).patch).toBe("a");
  await expect(
    client.fileAction(review, "file", "discard", { confirmDiscard: true }),
  ).rejects.toThrow("missing_version");
  await expect(
    client.commit(review, { message: "change", stageAll: true, push: true }),
  ).rejects.toThrow("missing_version");
  expect(calls).toHaveLength(1);
});
test("cached context and patch require one live check of the selected version, route and permission", async () => {
  const { client, calls, source } = fixture();
  const review = await client.summary();
  const read = () => client.patch(review, "file", "all", { includeContext: true });
  await read();
  await read();
  expect(source.summaries).toBe(2);
  source.hash = "changed";
  await expect(read()).rejects.toThrow();
  source.hash = "a";
  source.branch = "other";
  await expect(read()).rejects.toThrow();
  source.branch = "main";
  source.cwd = "/other";
  await expect(read()).rejects.toThrow();
  source.cwd = "/repo";
  source.denied = true;
  await expect(read()).rejects.toThrow("denied");
  expect(calls.map((c) => c.fullContext)).toEqual([false, true]);
});
test.each([false, true])(
  "first read rejects identical content on another branch (legacy=%s)",
  async (legacy) => {
    const { client, source } = fixture();
    source.legacy = legacy;
    const review = await client.summary();
    source.branch = "other";
    await expect(client.patch(review, "file", "all")).rejects.toThrow();
    source.branch = "main";
    await client.patch(review, "file", "all");
    if (!legacy) expect(source.summaries).toBe(1);
  },
);
