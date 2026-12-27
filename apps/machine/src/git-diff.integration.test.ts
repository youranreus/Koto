import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DIFF_CHUNK_BYTES,
  type EventFrame,
  type HarnessId,
  type SessionDiffPatchResult,
  type SessionDiffSummaryResult,
  type SessionGitFileActionResult,
  sessionDiffChunkResultSchema,
  sessionDiffPatchResultSchema,
  sessionDiffSummaryResultSchema,
  sessionDiffUpdatedPayloadSchema,
  sessionGitFileActionResultSchema,
} from "@koto/protocol";
import { LocalLoopbackAdapter, sessionChannel } from "@koto/transport";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MachineDaemon } from "./daemon.ts";
import { MAX_PATCH_BYTES } from "./git-diff-manager.ts";
import type { HarnessAdapter } from "./harness/adapter.ts";

function createStubAdapter(harnessId: HarnessId): HarnessAdapter {
  const loaded = new Set<string>();
  const caps = {
    resumeSession: true,
    loadSession: false,
    listSessions: false,
    cancelTurn: true,
    steerTurn: false,
    requestPermission: true,
    thinkingStream: false,
    planStream: false,
    diffStream: false,
    imageInput: false,
    embeddedContext: false,
    rewindCheckpoint: false,
  };
  return {
    harnessId,
    getDefaultCapabilities: () => caps,
    async createSession(input) {
      loaded.add(input.sessionId);
      return { harnessId, harnessSessionId: `hs-${input.sessionId}`, capabilities: caps };
    },
    async resumeSession(input) {
      loaded.add(input.sessionId);
      return { harnessId, harnessSessionId: input.harnessSessionId, capabilities: caps };
    },
    async prompt() {
      return { stopReason: "end_turn" };
    },
    async cancel() {},
    async unloadSession(sessionId) {
      loaded.delete(sessionId);
    },
    isSessionLoaded: (sessionId) => loaded.has(sessionId),
    async dispose() {
      loaded.clear();
    },
  };
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Koto Test",
      GIT_AUTHOR_EMAIL: "test@koto.local",
      GIT_COMMITTER_NAME: "Koto Test",
      GIT_COMMITTER_EMAIL: "test@koto.local",
      GIT_TERMINAL_PROMPT: "0",
    },
  });
}

function createTempGitRepo(root: string): string {
  const repoDir = join(root, "repo");
  mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, ["init", "-b", "main"]);
  writeFileSync(join(repoDir, "README.md"), "# Koto Repo\nline 2\n", "utf8");
  mkdirSync(join(repoDir, "src"), { recursive: true });
  writeFileSync(join(repoDir, "src/index.ts"), "export const version = 1;\n", "utf8");
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-m", "initial commit"]);
  return repoDir;
}

describe("koto-machine git diff & file-level actions integration", () => {
  const tempDirs: string[] = [];
  const daemons: MachineDaemon[] = [];

  afterEach(async () => {
    while (daemons.length > 0) {
      const daemon = daemons.pop();
      if (daemon !== undefined) {
        await daemon.shutdown({ drainTimeoutMs: 2_000 });
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  async function startDaemonAndConnect(baseDir: string) {
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({}),
      harnessAdapters: new Map<HarnessId, HarnessAdapter>([
        ["antigravity", createStubAdapter("antigravity")],
      ]),
    });
    daemons.push(daemon);
    const discovery = await daemon.start();
    const adapter = new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
    });
    const conn = await adapter.connect();
    const mux = conn.createStreamMux({
      heartbeat: { enabled: false },
    });
    return {
      daemon,
      mux,
      close: async () => {
        mux.close();
        conn.close();
      },
    };
  }

  async function createReviewSession(
    mux: Awaited<ReturnType<typeof startDaemonAndConnect>>["mux"],
    repo: string,
    checkout?: string,
  ) {
    const { project } = (await mux.request(
      "project.register",
      { rootPath: repo, name: "review" },
      { clientActionId: randomUUID() },
    )) as { project: { projectId: string } };
    if (checkout) runGit(repo, ["checkout", "-qb", checkout]);
    const { session } = (await mux.request(
      "session.create",
      { projectId: project.projectId, harnessId: "antigravity", title: "Feature" },
      { clientActionId: randomUUID() },
    )) as { session: { sessionId: string } };
    return session.sessionId;
  }

  it("rejects replaced directories for cached patches, chunks and Git mutations", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-replaced-"));
    tempDirs.push(root);
    const repo = createTempGitRepo(root);
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, repo);
      const path = "README.md";
      const content = "a".repeat(DIFF_CHUNK_BYTES * 3);
      writeFileSync(join(repo, path), content);
      const review = sessionDiffSummaryResultSchema.parse(
        await mux.request("session.diff.summary", { sessionId }),
      );
      const patch = { sessionId, path, diffHash: review.files[0]?.diffHash ?? "" };
      await mux.request("session.diff.patch", patch);
      const chunk = { ...patch, cwd: review.cwd, scope: "all", fullContext: false, offset: 0 };
      const { transferId } = sessionDiffChunkResultSchema.parse(
        await mux.request("session.diff.chunk", chunk),
      );
      const saved = join(root, "saved");
      renameSync(repo, saved);
      createTempGitRepo(root);
      writeFileSync(join(repo, path), content);
      const conflict = { kotoError: { code: "conflict" } };
      await expect(mux.request("session.diff.summary", { sessionId })).rejects.toMatchObject(
        conflict,
      );
      await expect(mux.request("session.diff.patch", patch)).rejects.toMatchObject(conflict);
      await expect(
        mux.request("session.diff.chunk", { ...chunk, transferId, offset: DIFF_CHUNK_BYTES }),
      ).rejects.toMatchObject(conflict);
      await expect(
        mux.request(
          "session.git.file_action",
          { sessionId, path, action: "stage" },
          { clientActionId: randomUUID() },
        ),
      ).rejects.toMatchObject(conflict);
      await expect(
        mux.request(
          "session.git.commit_push",
          { sessionId, message: "denied", push: false },
          { clientActionId: randomUUID() },
        ),
      ).rejects.toMatchObject(conflict);
      await expect(
        mux.request(
          "session.git.checkout",
          { sessionId, branch: "denied", createBranch: true },
          { clientActionId: randomUUID() },
        ),
      ).rejects.toMatchObject(conflict);
      expect(runGit(repo, ["status", "--porcelain", "-b"])).toBe("## main\n M README.md\n");
      renameSync(repo, join(root, "other"));
      symlinkSync(saved, repo);
      await expect(mux.request("session.diff.summary", { sessionId })).rejects.toMatchObject(
        conflict,
      );
    } finally {
      await close();
    }
  });

  it("does not discover or stage files in a parent repository", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-parent-"));
    tempDirs.push(root);
    const repo = createTempGitRepo(root);
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, join(repo, "src"));
      writeFileSync(join(repo, "README.md"), "private");
      await expect(mux.request("session.diff.summary", { sessionId })).resolves.toMatchObject({
        isGitRepository: false,
        files: [],
      });
      await expect(
        mux.request(
          "session.git.file_action",
          { sessionId, path: "README.md", action: "stage" },
          { clientActionId: randomUUID() },
        ),
      ).rejects.toThrow();
      expect(runGit(repo, ["diff", "--cached", "--name-only"])).toBe("");
    } finally {
      await close();
    }
  });

  it("invalidates unfinished review transfers on branch changes, edits and offset mismatches", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-transfer-"));
    tempDirs.push(root);
    const repo = createTempGitRepo(root);
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, repo);
      const path = "README.md";
      writeFileSync(join(repo, path), "a".repeat(DIFF_CHUNK_BYTES + 1));
      const review = sessionDiffSummaryResultSchema.parse(
        await mux.request("session.diff.summary", { sessionId }),
      );
      const params = {
        sessionId,
        cwd: review.cwd,
        path,
        scope: "all",
        fullContext: false,
        diffHash: review.files[0]?.diffHash ?? "",
        offset: 0,
      };
      const start = async () =>
        sessionDiffChunkResultSchema.parse(await mux.request("session.diff.chunk", params));
      const next = (transferId: string, offset = DIFF_CHUNK_BYTES) =>
        mux.request("session.diff.chunk", { ...params, transferId, offset });
      const first = await start();
      await expect(next(first.transferId, 1)).rejects.toThrow();
      runGit(repo, ["checkout", "-qb", "other"]);
      await expect(next(first.transferId)).rejects.toThrow();
      const second = await start();
      writeFileSync(join(repo, path), "changed");
      await expect(next(second.transferId)).rejects.toThrow();
      await expect(start()).rejects.toThrow();
    } finally {
      await close();
    }
  });

  it("counts both patches for a partially staged file on an unborn branch", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-unborn-"));
    tempDirs.push(root);
    const repo = join(root, "repo");
    runGit(root, ["init", "-b", "main", repo]);
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, repo);
      writeFileSync(join(repo, "a"), "first\n");
      runGit(repo, ["add", "a"]);
      writeFileSync(join(repo, "a"), "second\nthird\n");
      const summary = sessionDiffSummaryResultSchema.parse(
        await mux.request("session.diff.summary", { sessionId }),
      );
      expect(summary.files[0]).toMatchObject({ additions: 3, deletions: 1 });
      expect(summary).toMatchObject({ totalAdditions: 3, totalDeletions: 1 });
    } finally {
      await close();
    }
  });

  it("versions gitlink changes in file and session patches and refuses discard", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-gitlink-"));
    tempDirs.push(root);
    const repo = createTempGitRepo(root);
    const child = createTempGitRepo(join(root, "child"));
    runGit(repo, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", child, "lib"]);
    runGit(repo, ["commit", "-qm", "add lib"]);
    const lib = join(repo, "lib");
    runGit(repo, ["config", "diff.submodule", "diff"]);
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, repo);
      const summary = async () =>
        sessionDiffSummaryResultSchema
          .parse(await mux.request("session.diff.summary", { sessionId }))
          .files.find((file) => file.path === "lib");
      writeFileSync(join(repo, "README.md"), "parent edit");
      writeFileSync(join(lib, "README.md"), "child edit");
      const dirty = await summary();
      const patch = async (path?: string) =>
        sessionDiffPatchResultSchema.parse(
          await mux.request("session.diff.patch", {
            sessionId,
            ...(path ? { path } : {}),
            scope: "all",
          }),
        );
      expect((await patch("lib")).patch).toContain("-dirty");
      runGit(lib, ["commit", "-qam", "move"]);
      const moved = await summary();
      expect(moved?.diffHash).not.toBe(dirty?.diffHash);
      const head = runGit(lib, ["rev-parse", "HEAD"]).trim();
      expect((await patch("lib")).patch).toContain(head);
      const all = await patch();
      expect(all.patch).toContain(head);
      expect(all.patch).toContain("parent edit");
      expect(all.truncated).toBe(false);
      if (!moved?.actionVersion) throw new Error("Missing gitlink action version");
      await expect(
        mux.request(
          "session.git.file_action",
          {
            sessionId,
            path: "lib",
            action: "discard",
            confirmDiscard: true,
            expectedVersion: moved.actionVersion,
          },
          { clientActionId: randomUUID() },
        ),
      ).rejects.toThrow();
      expect(runGit(lib, ["rev-parse", "HEAD"]).trim()).toBe(head);
    } finally {
      await close();
    }
  });

  it("isolates unsupported nested repositories without including their contents", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-nested-"));
    tempDirs.push(root);
    const repo = createTempGitRepo(root);
    const nested = createTempGitRepo(repo);
    writeFileSync(join(nested, "README.md"), "private child data");
    writeFileSync(join(repo, "README.md"), "parent change");
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, repo);
      const all = sessionDiffPatchResultSchema.parse(
        await mux.request("session.diff.patch", { sessionId, scope: "all" }),
      );
      expect(all.patch).toContain("parent change");
      expect(all.patch).not.toContain("private child data");
      expect(all.truncated).toBe(true);
    } finally {
      await close();
    }
  });

  it.each(["tracked", "untracked", "index"])(
    "refuses stale %s discard after confirmation",
    async (kind) => {
      const root = mkdtempSync(join(tmpdir(), "koto-confirm-"));
      tempDirs.push(root);
      const repo = createTempGitRepo(root);
      const { mux, close } = await startDaemonAndConnect(join(root, "home"));
      try {
        const sessionId = await createReviewSession(mux, repo);
        const path = kind === "untracked" ? "x" : "README.md";
        const file = join(repo, path);
        if (kind === "index") {
          writeFileSync(file, "old index");
          runGit(repo, ["add", path]);
        }
        writeFileSync(file, "before");
        const review = sessionDiffSummaryResultSchema.parse(
          await mux.request("session.diff.summary", { sessionId }),
        );
        const expectedVersion = review.files[0]?.actionVersion;
        if (!expectedVersion) throw new Error("Missing reviewed file version");
        if (kind === "index") {
          writeFileSync(file, "new index");
          runGit(repo, ["add", path]);
          writeFileSync(file, "before");
        } else writeFileSync(file, "edited");
        await expect(
          mux.request(
            "session.git.file_action",
            {
              sessionId,
              path,
              action: "discard",
              confirmDiscard: true,
              expectedVersion,
            },
            { clientActionId: randomUUID() },
          ),
        ).rejects.toThrow(/version/i);
        expect(readFileSync(file, "utf8")).toBe(kind === "index" ? "before" : "edited");
        if (kind === "index") expect(runGit(repo, ["show", `:${path}`])).toBe("new index");
      } finally {
        await close();
      }
    },
  );

  it("lists many changes without generating patches and reuses the reviewed compact patch", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-lazy-"));
    tempDirs.push(root);
    const repo = createTempGitRepo(root);
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, repo);
      for (let i = 0; i < 24; i++) writeFileSync(join(repo, `${i}.txt`), "added");
      writeFileSync(join(repo, "README.md"), "first");
      runGit(repo, ["add", "README.md"]);
      writeFileSync(join(repo, "README.md"), "later");
      const trace = join(root, "git.log");
      vi.stubEnv("GIT_TRACE", trace);
      const review = sessionDiffSummaryResultSchema.parse(
        await mux.request("session.diff.summary", { sessionId }),
      );
      expect(review.files).toHaveLength(25);
      const diffs = () =>
        readFileSync(trace, "utf8")
          .split("\n")
          .filter((line) => line.includes("git diff ") && !line.includes("--numstat"));
      expect(diffs()).toHaveLength(0);
      const params = {
        sessionId,
        path: "0.txt",
        diffHash: review.files[0]?.diffHash ?? "missing",
        includeContext: true,
      };
      const first = await mux.request("session.diff.patch", params);
      expect(diffs()).toHaveLength(1);
      expect(await mux.request("session.diff.patch", params)).toEqual(first);
      expect(diffs()).toHaveLength(1);
      writeFileSync(join(repo, "0.txt"), "other");
      const changed = sessionDiffPatchResultSchema.parse(
        await mux.request("session.diff.patch", params),
      );
      expect(changed.diffHash).not.toBe(params.diffHash);
      expect(changed.contextPatch).toBeUndefined();
      expect(changed.patch).toContain("+other");
    } finally {
      vi.unstubAllEnvs();
      await close();
    }
  });

  it("keeps other files readable when one tracked patch exceeds Git's output limit", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-isolated-diff-"));
    tempDirs.push(root);
    const repo = createTempGitRepo(root);
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, repo);
      writeFileSync(join(repo, "README.md"), "x".repeat(MAX_PATCH_BYTES * 5));
      writeFileSync(join(repo, "src/index.ts"), "export const visible = true;\n");
      const summary = sessionDiffSummaryResultSchema.parse(
        await mux.request("session.diff.summary", { sessionId }),
      );
      expect(summary.files.map((f) => f.path)).toEqual(["README.md", "src/index.ts"]);
      const patch = sessionDiffPatchResultSchema.parse(
        await mux.request("session.diff.patch", {
          sessionId,
          path: "src/index.ts",
          includeContext: true,
        }),
      );
      expect(patch.patch).toContain("+export const visible");
    } finally {
      await close();
    }
  });

  it("expands omitted context from the selected Git versions, even with a dirty working tree", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-context-"));
    tempDirs.push(root);
    const repo = createTempGitRepo(root);
    const path = "README.md";
    const save = (first: string, last: string) =>
      writeFileSync(
        join(repo, path),
        [first, ...Array.from({ length: 30 }, (_, i) => String(i)), last, ""].join("\n"),
      );
    save("base", "original");
    runGit(repo, ["commit", "-am", "base"]);
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, repo, "topic");
      save("branch", "original");
      runGit(repo, ["commit", "-am", "branch"]);
      save("index", "original");
      runGit(repo, ["add", path]);
      save("index", "dirty");
      const workspace = sessionDiffSummaryResultSchema.parse(
        await mux.request("session.diff.summary", { sessionId }),
      );
      expect(workspace.branchRefs).toContain("refs/heads/main");
      expect(workspace.branchRefs).toContain("refs/heads/topic");
      for (const [scope, baseRef, expected] of [
        ["all", "refs/heads/main", "-base"],
        ["staged", undefined, "-branch"],
        ["unstaged", undefined, " index"],
        ["all", undefined, "+dirty"],
      ] as const) {
        const params = { sessionId, path, scope, ...(baseRef ? { baseRef } : {}) };
        const compact = sessionDiffPatchResultSchema.parse(
          await mux.request("session.diff.patch", params),
        );
        const expanded = sessionDiffPatchResultSchema.parse(
          await mux.request("session.diff.patch", {
            ...params,
            diffHash: compact.diffHash,
            includeContext: true,
          }),
        );
        expect(expanded.patch).toBe(compact.patch);
        expect(expanded.diffHash).toBe(compact.diffHash);
        expect(expanded.contextPatch).toContain("\n 15\n");
        expect(expanded.contextPatch).toContain(expected);
        if (baseRef || scope === "staged") expect(expanded.contextPatch).not.toContain("dirty");
      }
    } finally {
      await close();
    }
  });

  it.each(["feature", "main"])(
    "resolves configured main when registration happened on %s",
    async (branch) => {
      const root = mkdtempSync(join(tmpdir(), "koto-registered-head-"));
      tempDirs.push(root);
      const repo = createTempGitRepo(root);
      runGit(repo, ["config", "init.defaultBranch", "main"]);
      runGit(repo, ["checkout", "-qb", "feature"]);
      writeFileSync(join(repo, "README.md"), "feature change\n");
      runGit(repo, ["commit", "-am", "work"]);
      if (branch === "main") runGit(repo, ["checkout", "-q", "main"]);
      const { mux, close } = await startDaemonAndConnect(join(root, "home"));
      try {
        const sessionId = await createReviewSession(mux, repo);
        const review = sessionDiffSummaryResultSchema.parse(
          await mux.request("session.diff.summary", { sessionId, compare: true }),
        );
        expect(review.baseRef).toBe("refs/heads/main");
        expect(review.files.map((f) => f.path)).toEqual(branch === "main" ? [] : ["README.md"]);
      } finally {
        await close();
      }
    },
  );

  it("binds whole staged and unstaged patches to their own versions while the working tree stays fixed", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-index-change-"));
    tempDirs.push(root);
    const repo = createTempGitRepo(root);
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, repo);
      const readSummary = async () =>
        sessionDiffSummaryResultSchema.parse(
          await mux.request("session.diff.summary", { sessionId }),
        );
      const patch = async (scope: string) =>
        sessionDiffPatchResultSchema.parse(
          await mux.request("session.diff.patch", { sessionId, scope }),
        );
      const stage = (content: string) => {
        writeFileSync(join(repo, "README.md"), content);
        runGit(repo, ["add", "README.md"]);
        writeFileSync(join(repo, "README.md"), "C\n");
      };
      writeFileSync(join(repo, "other.txt"), "untracked\n");
      stage("A\n");
      const original = await readSummary();
      expect(original.stagedHash).toBe((await patch("staged")).diffHash);
      expect(original.unstagedHash).toBe((await patch("unstaged")).diffHash);
      stage("B\n");
      const staged = await patch("staged");
      const unstaged = await patch("unstaged");
      const changed = await readSummary();
      expect(staged.patch).toContain("+B");
      expect(changed.diffHash).toBe(original.diffHash);
      expect(changed.stagedHash).toBe(staged.diffHash);
      expect(changed.unstagedHash).toBe(unstaged.diffHash);
      expect(staged.diffHash).not.toBe(original.stagedHash);
      expect(unstaged.diffHash).not.toBe(original.unstagedHash);
    } finally {
      await close();
    }
  });

  it("prefers the registered trunk over main without a remote HEAD", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-trunk-"));
    tempDirs.push(root);
    const repo = createTempGitRepo(root);
    runGit(repo, ["checkout", "-qb", "trunk"]);
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, repo, "feature");
      const review = sessionDiffSummaryResultSchema.parse(
        await mux.request("session.diff.summary", { sessionId, compare: true }),
      );
      expect(review.baseRef).toBe("refs/heads/trunk");
      expect(review.branch).toBe("feature");
    } finally {
      await close();
    }
  });

  it.each(["pre-commit", "post-commit", "post-index-change", "none", "reject", "switch"])(
    "only pushes the reviewed tree and branch through %s",
    async (hook) => {
      const root = mkdtempSync(join(tmpdir(), "koto-commit-"));
      tempDirs.push(root);
      const repo = createTempGitRepo(root);
      const remote = join(root, "bare.git");
      runGit(root, ["init", "--bare", "-b", "main", remote]);
      runGit(repo, ["remote", "add", "origin", remote]);
      runGit(repo, ["config", "user.name", "Koto"]);
      runGit(repo, ["config", "user.email", "test@koto.local"]);
      const { mux, close } = await startDaemonAndConnect(join(root, "home"));
      try {
        const sessionId = await createReviewSession(mux, repo);
        const before = runGit(repo, ["rev-parse", "HEAD"]);
        writeFileSync(join(repo, "README.md"), "reviewed");
        const review = sessionDiffSummaryResultSchema.parse(
          await mux.request("session.diff.summary", { sessionId }),
        );
        if (!review.workspaceVersion) throw Error("No version");
        const hooks = join(root, "custom hooks");
        mkdirSync(hooks);
        runGit(repo, ["config", "core.hooksPath", hooks]);
        writeFileSync(
          join(hooks, "reference-transaction"),
          `#!/bin/sh
echo "$1" >> "${root}/transactions"
cat >> "${root}/transactions"
${hook === "reject" ? 'test "$1" != prepared' : "exit 0"}
`,
          { mode: 0o755 },
        );
        if (hook !== "none" && hook !== "reject") {
          runGit(repo, ["branch", "other"]);

          const script =
            hook === "post-commit" || hook === "switch"
              ? "git symbolic-ref HEAD refs/heads/other"
              : hook === "post-index-change"
                ? 'test "$(git show :README.md)" != reviewed || git symbolic-ref HEAD refs/heads/other'
                : "echo changed > README.md && git add README.md";
          writeFileSync(
            join(hooks, hook === "switch" ? "pre-commit" : hook),
            `#!/bin/sh\n${script}\n`,
            {
              mode: 0o755,
            },
          );
        }
        const result = mux.request(
          "session.git.commit_push",
          {
            sessionId,
            message: "review",
            stageAll: true,
            push: true,
            expectedWorkspaceVersion: review.workspaceVersion,
          },
          { clientActionId: randomUUID() },
        );
        if (hook === "none") {
          await expect(result).resolves.toMatchObject({ pushed: true });
          expect(runGit(remote, ["show", "main:README.md"])).toBe("reviewed");
          const transactions = readFileSync(join(root, "transactions"), "utf8");
          expect(transactions).toContain("prepared");
          expect(transactions).toContain("refs/heads/main");
          expect(transactions).toContain("committed");
          expect(runGit(repo, ["rev-parse", "@{upstream}"])).toBe(
            runGit(repo, ["rev-parse", "main"]),
          );
        } else if (hook === "reject") {
          await expect(result).rejects.toThrow();
          expect(runGit(repo, ["rev-parse", "main"])).toBe(before);
          expect(runGit(remote, ["branch"])).toBe("");
        } else {
          await expect(result).rejects.toMatchObject({
            kotoError: { details: { staleVersion: true } },
          });
          expect(runGit(remote, ["branch"])).toBe("");
          expect(runGit(repo, ["rev-parse", "other"])).toBe(before);
          if (hook !== "post-commit") expect(runGit(repo, ["rev-parse", "main"])).toBe(before);
        }
      } finally {
        await close();
      }
    },
    15_000,
  );

  it("only discards the confirmed file including staged, unstaged, new and deleted content", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-discard-"));
    tempDirs.push(root);
    const repo = createTempGitRepo(root);
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, repo);
      const discard = async (path: string, confirmDiscard = true) => {
        const review = sessionDiffSummaryResultSchema.parse(
          await mux.request("session.diff.summary", { sessionId }),
        );
        return mux.request(
          "session.git.file_action",
          {
            sessionId,
            path,
            action: "discard",
            confirmDiscard,
            expectedVersion:
              review.files.find((file) => file.path === path)?.actionVersion ?? "missing",
            expectedWorkspaceVersion: review.workspaceVersion ?? "missing",
          },
          { clientActionId: randomUUID() },
        );
      };
      writeFileSync(join(repo, "README.md"), "staged");
      writeFileSync(join(repo, "new"), "new");
      runGit(repo, ["add", "."]);
      writeFileSync(join(repo, "README.md"), "working");
      runGit(repo, ["rm", "src/index.ts"]);
      writeFileSync(join(repo, "untracked"), "untracked");
      await expect(discard("untracked", false)).rejects.toThrow();
      expect(readFileSync(join(repo, "untracked"), "utf8")).toBe("untracked");
      await discard("untracked");
      expect(runGit(repo, ["show", ":README.md"])).toBe("staged");
      await discard("README.md");
      expect(readFileSync(join(repo, "README.md"), "utf8")).toBe("# Koto Repo\nline 2\n");
      expect(runGit(repo, ["show", ":new"])).toBe("new");
      await discard("new");
      await discard("src/index.ts");
      expect(runGit(repo, ["status", "--porcelain"])).toBe("");
    } finally {
      await close();
    }
  });

  it("unstages a partially staged file before the initial commit and can discard it", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-unborn-"));
    tempDirs.push(root);
    const repo = join(root, "repo");
    runGit(root, ["init", "-b", "main", repo]);
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, repo);
      const path = "new";
      writeFileSync(join(repo, path), "staged");
      runGit(repo, ["add", path]);
      writeFileSync(join(repo, path), "working");
      for (const action of ["unstage", "discard"] as const) {
        const review = sessionDiffSummaryResultSchema.parse(
          await mux.request("session.diff.summary", { sessionId }),
        );
        await mux.request(
          "session.git.file_action",
          {
            sessionId,
            path,
            action,
            confirmDiscard: action === "discard",
            expectedVersion: review.files[0]?.actionVersion ?? "missing",
            expectedWorkspaceVersion: review.workspaceVersion ?? "missing",
          },
          { clientActionId: randomUUID() },
        );
        expect(runGit(repo, ["ls-files"])).toBe("");
        if (action === "unstage") expect(readFileSync(join(repo, path), "utf8")).toBe("working");
      }
      expect(existsSync(join(repo, path))).toBe(false);
    } finally {
      await close();
    }
  });

  it("commits only the reviewed index on an unborn branch and preserves custom hooks", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-unborn-"));
    tempDirs.push(root);
    const repo = join(root, "repo");
    runGit(root, ["init", "-b", "main", repo]);
    runGit(repo, ["config", "user.name", "Koto"]);
    runGit(repo, ["config", "user.email", "test@koto.local"]);
    runGit(repo, ["config", "core.hooksPath", ".git/hooks"]);
    writeFileSync(join(repo, ".git/hooks/pre-commit"), "#!/bin/sh\nexit 1\n", { mode: 0o644 });
    writeFileSync(join(repo, ".git/hooks/commit-msg"), '#!/bin/sh\necho checked >> "$1"\n', {
      mode: 0o755,
    });
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, repo);
      writeFileSync(join(repo, "new"), "staged");
      runGit(repo, ["add", "new"]);
      writeFileSync(join(repo, "new"), "worktree");
      const review = sessionDiffSummaryResultSchema.parse(
        await mux.request("session.diff.summary", { sessionId }),
      );
      await mux.request(
        "session.git.commit_push",
        {
          sessionId,
          message: "first",
          stageAll: false,
          push: false,
          expectedWorkspaceVersion: review.workspaceVersion ?? "missing",
        },
        { clientActionId: randomUUID() },
      );
      expect(runGit(repo, ["show", "HEAD:new"])).toBe("staged");
      expect(runGit(repo, ["log", "-1", "--format=%B"])).toContain("checked");
      expect(runGit(repo, ["config", "core.hooksPath"]).trim()).toBe(".git/hooks");
      expect(readFileSync(join(repo, "new"), "utf8")).toBe("worktree");
    } finally {
      await close();
    }
  });

  it.each(["discard", "unstage"] as const)(
    "%s handles both halves of a reviewed rename without overwriting a replacement",
    async (action) => {
      const root = mkdtempSync(join(tmpdir(), "koto-rename-"));
      tempDirs.push(root);
      const repo = createTempGitRepo(root);
      const { mux, close } = await startDaemonAndConnect(join(root, "home"));
      try {
        const sessionId = await createReviewSession(mux, repo);
        const path = "new.md";
        const original = join(repo, "README.md");
        runGit(repo, ["mv", "README.md", path]);
        writeFileSync(join(repo, path), "unstaged");
        const apply = async () => {
          const summary = sessionDiffSummaryResultSchema.parse(
            await mux.request("session.diff.summary", { sessionId }),
          );
          return mux.request(
            "session.git.file_action",
            {
              sessionId,
              path,
              action,
              confirmDiscard: action === "discard",
              expectedVersion:
                summary.files.find((file) => file.path === path)?.actionVersion ?? "missing",
              expectedWorkspaceVersion: summary.workspaceVersion ?? "missing",
            },
            { clientActionId: randomUUID() },
          );
        };
        writeFileSync(original, "replacement");
        await expect(apply()).rejects.toThrow();
        expect(readFileSync(original, "utf8")).toBe("replacement");
        expect(readFileSync(join(repo, path), "utf8")).toBe("unstaged");
        rmSync(original);
        await apply();
        expect(runGit(repo, ["diff", "--cached", "--name-only"])).toBe("");
        if (action === "unstage") {
          expect(readFileSync(join(repo, path), "utf8")).toBe("unstaged");
          expect(existsSync(original)).toBe(false);
          return;
        }
        expect(runGit(repo, ["status", "--porcelain"])).toBe("");
        expect(readFileSync(original, "utf8")).toBe("# Koto Repo\nline 2\n");
        expect(existsSync(join(repo, path))).toBe(false);
      } finally {
        await close();
      }
    },
  );

  it.each(["diff.mnemonicPrefix", "diff.noPrefix"])("pins patch paths despite %s", async (key) => {
    const root = mkdtempSync(join(tmpdir(), "koto-prefix-"));
    tempDirs.push(root);
    const repo = createTempGitRepo(root);
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, repo);
      runGit(repo, ["config", key, "true"]);
      writeFileSync(join(repo, "README.md"), "new");
      writeFileSync(join(repo, "new.md"), "untracked");
      for (const path of ["README.md", "new.md"]) {
        const patch = sessionDiffPatchResultSchema.parse(
          await mux.request("session.diff.patch", { sessionId, path, scope: "unstaged" }),
        );
        if (path === "README.md") expect(patch.patch).toContain("--- a/README.md");
        expect(patch.patch).toContain(`+++ b/${path}`);
      }
      const summary = sessionDiffSummaryResultSchema.parse(
        await mux.request("session.diff.summary", { sessionId }),
      );
      expect(summary.workspaceVersion).toMatch(/^git-review-v2:[a-f0-9]{64}$/);
    } finally {
      await close();
    }
  });

  it("refuses a Git installation that ignores transaction hooks before changing the index or branch", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-unsupported-"));
    tempDirs.push(root);
    const repo = createTempGitRepo(root);
    runGit(repo, ["config", "user.name", "Koto"]);
    runGit(repo, ["config", "user.email", "test@koto.local"]);
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, repo);
      writeFileSync(join(repo, "README.md"), "staged");
      runGit(repo, ["add", "README.md"]);
      writeFileSync(join(repo, "README.md"), "working");
      const before = runGit(repo, ["rev-parse", "HEAD"]);
      const review = sessionDiffSummaryResultSchema.parse(
        await mux.request("session.diff.summary", { sessionId }),
      );
      // Emulate Git without reference-transaction support for this process only.
      writeFileSync(
        join(root, "git"),
        `#!/bin/sh
export PATH="$ORIGINAL_PATH"
if [ "$1" = -c ]; then
  case "$2" in core.hooksPath=*) shift 2 ;; esac
fi
exec git -c core.hooksPath=/dev/null "$@"
`,
        { mode: 0o755 },
      );
      vi.stubEnv("ORIGINAL_PATH", process.env.PATH);
      vi.stubEnv("PATH", `${root}:${process.env.PATH}`);
      await expect(
        mux.request(
          "session.git.commit_push",
          {
            sessionId,
            message: "review",
            stageAll: true,
            push: false,
            expectedWorkspaceVersion: review.workspaceVersion ?? "missing",
          },
          { clientActionId: randomUUID() },
        ),
      ).rejects.toThrow(/Git 环境/);
      expect(runGit(repo, ["rev-parse", "HEAD"])).toBe(before);
      expect(runGit(repo, ["show", ":README.md"])).toBe("staged");
      expect(readFileSync(join(repo, "README.md"), "utf8")).toBe("working");
    } finally {
      vi.unstubAllEnvs();
      await close();
    }
  });

  it("reviews a staged deletion and a replacement at the same path as one file with two versions", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-replaced-"));
    tempDirs.push(root);
    const repo = createTempGitRepo(root);
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, repo);
      const path = "README.md";
      runGit(repo, ["rm", path]);
      writeFileSync(join(repo, path), "replacement\n");
      const summary = async () =>
        sessionDiffSummaryResultSchema.parse(
          await mux.request("session.diff.summary", { sessionId }),
        );
      const patch = async (scope: string) =>
        sessionDiffPatchResultSchema.parse(
          await mux.request("session.diff.patch", { sessionId, path, scope }),
        );
      const initial = await summary();
      expect(initial.files).toHaveLength(1);
      expect(initial.files[0]).toMatchObject({ path, staged: true, unstaged: true });
      const staged = await patch("staged");
      const unstaged = await patch("unstaged");
      const all = await patch("all");
      expect(staged.patch).toContain("-# Koto Repo");
      expect(staged.patch).not.toContain("+replacement");
      expect(unstaged.patch).toContain("+replacement");
      expect(unstaged.patch).not.toContain("-# Koto Repo");
      expect(all.patch).toContain("-# Koto Repo");
      expect(all.patch).toContain("+replacement");
      expect(initial.files[0]).toMatchObject({
        diffHash: all.diffHash,
        stagedHash: staged.diffHash,
        unstagedHash: unstaged.diffHash,
      });
      writeFileSync(join(repo, path), "changed again\n");
      const updated = (await summary()).files[0];
      expect(updated?.stagedHash).toBe(staged.diffHash);
      expect(updated?.unstagedHash).not.toBe(unstaged.diffHash);
      expect(updated?.diffHash).not.toBe(all.diffHash);
      const restored = sessionGitFileActionResultSchema.parse(
        await mux.request(
          "session.git.file_action",
          {
            sessionId,
            path,
            action: "discard",
            confirmDiscard: true,
            expectedVersion: updated?.actionVersion ?? "missing",
          },
          { clientActionId: randomUUID() },
        ),
      );
      expect(restored.summary.files).toEqual([]);
      expect(readFileSync(join(repo, path), "utf8")).toBe("# Koto Repo\nline 2\n");
    } finally {
      await close();
    }
  });

  it("compares committed changes with the remote default or a selected baseline without touching the index", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-branch-review-"));
    tempDirs.push(root);
    const repo = createTempGitRepo(root);
    runGit(repo, ["update-ref", "refs/remotes/origin/trunk", "HEAD"]);
    runGit(repo, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk"]);
    runGit(repo, ["checkout", "-qb", "topic"]);
    writeFileSync(join(repo, "README.md"), "committed\n");
    runGit(repo, ["commit", "-am", "topic"]);
    runGit(repo, ["branch", "other"]);
    writeFileSync(join(repo, "README.md"), "staged\n");
    runGit(repo, ["add", "."]);
    writeFileSync(join(repo, "README.md"), "local\n");
    const { mux, close } = await startDaemonAndConnect(join(root, "home"));
    try {
      const sessionId = await createReviewSession(mux, repo);
      const summary = async (compare = false, baseRef?: string) =>
        sessionDiffSummaryResultSchema.parse(
          await mux.request("session.diff.summary", {
            sessionId,
            compare,
            ...(baseRef ? { baseRef } : {}),
          }),
        );
      const review = await summary(true);
      expect(review.baseRef).toBe("refs/remotes/origin/trunk");
      expect(review.branchRefs).toContain("refs/heads/other");
      expect(review.files.map((f) => f.path)).toEqual(["README.md"]);
      const patch = sessionDiffPatchResultSchema.parse(
        await mux.request("session.diff.patch", {
          sessionId,
          baseRef: "refs/remotes/origin/trunk",
          path: "README.md",
        }),
      );
      expect(patch.patch).toContain("+committed");
      expect(patch.patch).not.toContain("local");
      expect(patch.diffHash).toBe(review.files[0]?.diffHash);
      expect((await summary(true, "refs/heads/other")).files).toEqual([]);
      await expect(summary(true, "HEAD~1")).rejects.toThrow();
      const original = (await summary()).files[0];
      expect(original).toMatchObject({ staged: true, unstaged: true });
      expect(original?.stagedHash).toBeTruthy();
      expect(original?.unstagedHash).toBeTruthy();
      writeFileSync(join(repo, "README.md"), "changed again\n");
      const changed = (await summary()).files[0];
      expect(changed?.stagedHash).toBe(original?.stagedHash);
      expect(changed?.unstagedHash).not.toBe(original?.unstagedHash);
      writeFileSync(join(repo, "README.md"), "local\n");
      expect(runGit(repo, ["show", ":README.md"])).toBe("staged\n");
      expect(readFileSync(join(repo, "README.md"), "utf8")).toBe("local\n");
    } finally {
      await close();
    }
  });

  it("computes diff summary, serves on-demand patch by diffHash, and executes stage/unstage/discard on a real Git repo", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-git-diff-test-"));
    tempDirs.push(root);
    const repoDir = createTempGitRepo(root);
    const baseDir = join(root, "koto-home");

    const { mux, close } = await startDaemonAndConnect(baseDir);

    try {
      const regRes = (await mux.request(
        "project.register",
        { rootPath: repoDir, name: "DiffTestRepo" },
        { clientActionId: randomUUID() },
      )) as { project: { projectId: string } };
      const projectId = regRes.project.projectId;

      const sessionRes = (await mux.request(
        "session.create",
        { projectId, harnessId: "antigravity", title: "Diff Review Session" },
        { clientActionId: randomUUID() },
      )) as { session: { sessionId: string } };
      const sessionId = sessionRes.session.sessionId;

      // Subscribe to session channel to verify session.diff.updated events
      const sessionEvents: EventFrame[] = [];
      mux.onEvent((frame) => {
        if (frame.channel === sessionChannel(sessionId)) {
          sessionEvents.push(frame);
        }
      });
      await mux.subscribe({ id: randomUUID(), channel: sessionChannel(sessionId) });

      // 1. Clean repo summary
      const cleanSummary = sessionDiffSummaryResultSchema.parse(
        await mux.request("session.diff.summary", { sessionId }),
      );
      expect(cleanSummary.isGitRepository).toBe(true);
      expect(cleanSummary.branch).toBe("main");
      expect(cleanSummary.files).toEqual([]);
      expect(cleanSummary.totalAdditions).toBe(0);
      expect(cleanSummary.totalDeletions).toBe(0);

      // 2. Modify tracked file + create untracked file
      writeFileSync(
        join(repoDir, "src/index.ts"),
        "export const version = 2;\nexport const name = 'koto';\n",
        "utf8",
      );
      writeFileSync(join(repoDir, "notes.txt"), "hello world\nsecond line\n", "utf8");

      const dirtySummary: SessionDiffSummaryResult = sessionDiffSummaryResultSchema.parse(
        await mux.request("session.diff.summary", { sessionId }),
      );
      expect(dirtySummary.files).toHaveLength(2);
      expect(dirtySummary.stagedCount).toBe(0);
      expect(dirtySummary.unstagedCount).toBe(2);
      expect(dirtySummary.diffHash).not.toBe(cleanSummary.diffHash);

      const indexSummary = dirtySummary.files.find((f) => f.path === "src/index.ts");
      const notesSummary = dirtySummary.files.find((f) => f.path === "notes.txt");
      expect(indexSummary).toBeDefined();
      expect(notesSummary).toBeDefined();
      if (indexSummary === undefined || notesSummary === undefined) {
        throw new Error("Expected both src/index.ts and notes.txt summaries");
      }
      expect(indexSummary.status).toBe("modified");
      expect(indexSummary.staged).toBe(false);
      expect(indexSummary.unstaged).toBe(true);
      expect(indexSummary.untracked).toBe(false);
      expect(indexSummary.additions).toBe(2);
      expect(indexSummary.deletions).toBe(1);

      expect(notesSummary.status).toBe("added");
      expect(notesSummary.untracked).toBe(true);
      expect(notesSummary.additions).toBe(2);

      // 3. On-demand patch by diffHash for a single file and untracked file
      const indexPatch: SessionDiffPatchResult = sessionDiffPatchResultSchema.parse(
        await mux.request("session.diff.patch", {
          sessionId,
          path: "src/index.ts",
          diffHash: indexSummary.diffHash,
          scope: "all",
        }),
      );
      expect(indexPatch.diffHash).toBe(indexSummary.diffHash);
      expect(indexPatch.patch).toContain("export const version = 2;");
      expect(indexPatch.patch).toContain("-export const version = 1;");
      expect(indexPatch.truncated).toBe(false);

      const notesPatch = sessionDiffPatchResultSchema.parse(
        await mux.request("session.diff.patch", {
          sessionId,
          path: "notes.txt",
          diffHash: notesSummary.diffHash,
          scope: "all",
        }),
      );
      expect(notesPatch.patch).toContain("+hello world");

      // 4. Stage src/index.ts with clientActionId
      const stageActionId = randomUUID();
      const stageRes: SessionGitFileActionResult = sessionGitFileActionResultSchema.parse(
        await mux.request(
          "session.git.file_action",
          { sessionId, path: "src/index.ts", action: "stage" },
          { clientActionId: stageActionId },
        ),
      );
      expect(stageRes.action).toBe("stage");
      const stagedIndex = stageRes.summary.files.find((f) => f.path === "src/index.ts");
      expect(stagedIndex?.staged).toBe(true);
      expect(stagedIndex?.unstaged).toBe(false);
      expect(stageRes.summary.stagedCount).toBe(1);

      // Idempotent replay with same clientActionId returns identical result
      const stageReplay = sessionGitFileActionResultSchema.parse(
        await mux.request(
          "session.git.file_action",
          { sessionId, path: "src/index.ts", action: "stage" },
          { clientActionId: stageActionId },
        ),
      );
      expect(stageReplay.sessionSeq).toBe(stageRes.sessionSeq);
      expect(stageReplay.summary.diffHash).toBe(stageRes.summary.diffHash);

      // Verify staged scope patch vs unstaged scope patch
      const stagedOnlyPatch = sessionDiffPatchResultSchema.parse(
        await mux.request("session.diff.patch", {
          sessionId,
          path: "src/index.ts",
          scope: "staged",
        }),
      );
      expect(stagedOnlyPatch.patch).toContain("export const version = 2;");

      const unstagedOnlyPatch = sessionDiffPatchResultSchema.parse(
        await mux.request("session.diff.patch", {
          sessionId,
          path: "src/index.ts",
          scope: "unstaged",
        }),
      );
      expect(unstagedOnlyPatch.patch).toBe("");

      // 5. Unstage src/index.ts
      const unstageRes = sessionGitFileActionResultSchema.parse(
        await mux.request(
          "session.git.file_action",
          { sessionId, path: "src/index.ts", action: "unstage" },
          { clientActionId: randomUUID() },
        ),
      );
      const unstagedIndex = unstageRes.summary.files.find((f) => f.path === "src/index.ts");
      expect(unstagedIndex?.staged).toBe(false);
      expect(unstagedIndex?.unstaged).toBe(true);

      // 6. Discard without confirmDiscard must be rejected
      await expect(
        mux.request(
          "session.git.file_action",
          { sessionId, path: "src/index.ts", action: "discard" },
          { clientActionId: randomUUID() },
        ),
      ).rejects.toThrow(/confirmDiscard/i);

      await expect(
        mux.request(
          "session.git.file_action",
          { sessionId, path: "src/index.ts", action: "discard", confirmDiscard: true },
          { clientActionId: randomUUID() },
        ),
      ).rejects.toThrow(/version/i);

      // 7. Discard tracked file with confirmDiscard: true restores HEAD content
      const discardTracked = sessionGitFileActionResultSchema.parse(
        await mux.request(
          "session.git.file_action",
          {
            sessionId,
            path: "src/index.ts",
            action: "discard",
            confirmDiscard: true,
            expectedVersion: indexSummary.actionVersion ?? "missing",
          },
          { clientActionId: randomUUID() },
        ),
      );
      expect(readFileSync(join(repoDir, "src/index.ts"), "utf8")).toBe(
        "export const version = 1;\n",
      );
      expect(discardTracked.summary.files.map((f) => f.path)).toEqual(["notes.txt"]);

      // 8. Discard untracked file with confirmDiscard: true deletes it
      const discardUntracked = sessionGitFileActionResultSchema.parse(
        await mux.request(
          "session.git.file_action",
          {
            sessionId,
            path: "notes.txt",
            action: "discard",
            confirmDiscard: true,
            expectedVersion: notesSummary.actionVersion ?? "missing",
          },
          { clientActionId: randomUUID() },
        ),
      );
      expect(existsSync(join(repoDir, "notes.txt"))).toBe(false);
      expect(discardUntracked.summary.files).toEqual([]);

      // 9. Path traversal must be rejected
      await expect(
        mux.request(
          "session.git.file_action",
          { sessionId, path: "../outside.txt", action: "stage" },
          { clientActionId: randomUUID() },
        ),
      ).rejects.toThrow(/escapes repository root|Invalid file path/i);

      // A long line must not become a selectable partial line, including in the combined cache.
      writeFileSync(
        join(repoDir, "long.txt"),
        "complete\npartial".concat("x".repeat(MAX_PATCH_BYTES)),
      );
      const large = sessionDiffSummaryResultSchema.parse(
        await mux.request("session.diff.summary", { sessionId }),
      );
      const fileHash = large.files[0]?.diffHash;
      if (!fileHash) throw new Error("Missing long.txt diff hash");
      for (const target of [
        { path: "long.txt", diffHash: fileHash },
        { diffHash: large.diffHash },
        { scope: "unstaged" },
      ]) {
        const result = sessionDiffPatchResultSchema.parse(
          await mux.request("session.diff.patch", { sessionId, ...target }),
        );
        expect(result.truncated).toBe(true);
        expect(result.byteLength).toBeGreaterThan(MAX_PATCH_BYTES);
        expect(result.patch.endsWith("+complete\n")).toBe(true);
      }

      // 10. Event stream invariant: session.diff.updated never contains raw patch text
      const diffEvents = sessionEvents.filter((e) => e.event === "session.diff.updated");
      expect(diffEvents.length).toBeGreaterThanOrEqual(4);
      for (const ev of diffEvents) {
        const parsed = sessionDiffUpdatedPayloadSchema.parse(ev.payload);
        expect(parsed.diffHash.length).toBe(64);
        expect(JSON.stringify(ev.payload)).not.toContain("diff --git");
      }
    } finally {
      await close();
    }
  });

  it("operates on a session-bound managed Worktree without leaking into the main workspace", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-wt-diff-test-"));
    tempDirs.push(root);
    const repoDir = createTempGitRepo(root);
    const baseDir = join(root, "koto-home");

    const { mux, close } = await startDaemonAndConnect(baseDir);

    try {
      const regRes = (await mux.request(
        "project.register",
        { rootPath: repoDir, name: "WorktreeDiffRepo" },
        { clientActionId: randomUUID() },
      )) as { project: { projectId: string } };
      const projectId = regRes.project.projectId;

      const sessionRes = (await mux.request(
        "session.create",
        {
          projectId,
          harnessId: "antigravity",
          title: "WT Diff Session",
          createWorktree: { branch: "feat/diff-island", createBranch: true },
        },
        { clientActionId: randomUUID() },
      )) as { session: { sessionId: string; worktreePath?: string } };
      const sessionId = sessionRes.session.sessionId;
      const worktreePath = sessionRes.session.worktreePath;
      expect(worktreePath).toBeDefined();

      // Modify a file inside the managed worktree only
      writeFileSync(join(worktreePath ?? "", "README.md"), "# Updated in Worktree\n", "utf8");

      const wtSummary = sessionDiffSummaryResultSchema.parse(
        await mux.request("session.diff.summary", { sessionId }),
      );
      expect(wtSummary.branch).toBe("feat/diff-island");
      expect(wtSummary.files).toHaveLength(1);
      expect(wtSummary.files[0]?.path).toBe("README.md");

      // Main workspace README.md remains untouched
      expect(readFileSync(join(repoDir, "README.md"), "utf8")).toBe("# Koto Repo\nline 2\n");

      // Stage & discard inside worktree
      const staged = sessionGitFileActionResultSchema.parse(
        await mux.request(
          "session.git.file_action",
          { sessionId, path: "README.md", action: "stage" },
          { clientActionId: randomUUID() },
        ),
      );
      const afterDiscard = sessionGitFileActionResultSchema.parse(
        await mux.request(
          "session.git.file_action",
          {
            sessionId,
            path: "README.md",
            action: "discard",
            confirmDiscard: true,
            expectedVersion: staged.summary.files[0]?.actionVersion ?? "missing",
          },
          { clientActionId: randomUUID() },
        ),
      );
      expect(afterDiscard.summary.files).toEqual([]);
      expect(readFileSync(join(worktreePath ?? "", "README.md"), "utf8")).toBe(
        "# Koto Repo\nline 2\n",
      );
      if (!worktreePath) throw new Error("Missing worktree");
      renameSync(worktreePath, `${worktreePath}-old`);
      mkdirSync(worktreePath);
      await expect(mux.request("session.diff.summary", { sessionId })).rejects.toMatchObject({
        kotoError: { code: "conflict" },
      });
    } finally {
      await close();
    }
  });

  it("returns consistent whole-session diffHash matching summary.diffHash on a cold GitDiffManager cache miss", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-cold-diffhash-test-"));
    tempDirs.push(root);
    const repoDir = createTempGitRepo(root);
    const baseDir = join(root, "koto-home");

    let sessionId: string;
    let summaryDiffHash: string;

    // 1. Compute summary on first daemon instance
    {
      const { daemon, mux, close } = await startDaemonAndConnect(baseDir);
      try {
        const regRes = (await mux.request(
          "project.register",
          { rootPath: repoDir, name: "ColdCacheRepo" },
          { clientActionId: randomUUID() },
        )) as { project: { projectId: string } };
        const sessionRes = (await mux.request(
          "session.create",
          { projectId: regRes.project.projectId, harnessId: "antigravity", title: "Cold Cache" },
          { clientActionId: randomUUID() },
        )) as { session: { sessionId: string } };
        sessionId = sessionRes.session.sessionId;

        writeFileSync(join(repoDir, "src/index.ts"), "export const version = 99;\n", "utf8");
        writeFileSync(join(repoDir, "extra.txt"), "untracked line\n", "utf8");

        const summary = sessionDiffSummaryResultSchema.parse(
          await mux.request("session.diff.summary", { sessionId }),
        );
        summaryDiffHash = summary.diffHash;
        expect(summary.files).toHaveLength(2);
      } finally {
        await close();
        await daemon.shutdown({ drainTimeoutMs: 2_000 });
        const idx = daemons.indexOf(daemon);
        if (idx >= 0) {
          daemons.splice(idx, 1);
        }
      }
    }

    // 2. Restart daemon (fresh GitDiffManager with empty LRU cache) and fetch whole-session patch
    {
      const { mux, close } = await startDaemonAndConnect(baseDir);
      try {
        const coldPatch = sessionDiffPatchResultSchema.parse(
          await mux.request("session.diff.patch", {
            sessionId,
            diffHash: summaryDiffHash,
            scope: "all",
          }),
        );
        expect(coldPatch.diffHash).toBe(summaryDiffHash);
        expect(coldPatch.patch).toContain("export const version = 99;");
        expect(coldPatch.patch).toContain("+untracked line");
      } finally {
        await close();
      }
    }
  });
});
