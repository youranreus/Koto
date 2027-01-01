import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type EventFrame,
  type HarnessId,
  machineDirectorySnapshotSchema,
  projectBranchesListResultSchema,
  projectFileChunkResultSchema,
  projectFileReadResultSchema,
  projectRegisterResultSchema,
  sessionCreateResultSchema,
  worktreeCreateResultSchema,
  worktreeListResultSchema,
  worktreeRemoveResultSchema,
} from "@koto/protocol";
import {
  isKotoTransportError,
  LocalLoopbackAdapter,
  type StreamMux,
  WORKTREE_RPC_TIMEOUT_MS,
} from "@koto/transport";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MachineDaemon } from "./daemon.ts";
import type {
  HarnessAdapter,
  HarnessCreateSessionInput,
  HarnessResumeSessionInput,
} from "./harness/adapter.ts";

const activeDaemons: MachineDaemon[] = [];
const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function initGitRepo(repoDir: string, initialBranch = "main"): void {
  mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init", "-b", initialBranch], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Koto Test"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@koto.local"], {
    cwd: repoDir,
    stdio: "ignore",
  });
  writeFileSync(join(repoDir, "README.md"), "# Koto Integration Test\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: repoDir, stdio: "ignore" });
}

function createRecordingHarnessAdapter(
  harnessId: HarnessId,
  recordedCreateInputs: HarnessCreateSessionInput[],
): HarnessAdapter {
  const loaded = new Set<string>();
  return {
    harnessId,
    getDefaultCapabilities: () => ({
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
    }),
    async createSession(input: HarnessCreateSessionInput) {
      recordedCreateInputs.push(input);
      loaded.add(input.sessionId);
      return {
        harnessId,
        harnessSessionId: `hs-${harnessId}-${recordedCreateInputs.length}`,
        capabilities: this.getDefaultCapabilities(),
      };
    },
    async resumeSession(input: HarnessResumeSessionInput) {
      loaded.add(input.sessionId);
      return {
        harnessId,
        harnessSessionId: input.harnessSessionId,
        capabilities: this.getDefaultCapabilities(),
      };
    },
    async prompt(_input, callbacks) {
      callbacks.onTextDelta("ok");
      return { stopReason: "end_turn" };
    },
    async cancel() {},
    async unloadSession(sessionId: string) {
      loaded.delete(sessionId);
    },
    isSessionLoaded(sessionId: string) {
      return loaded.has(sessionId);
    },
    async dispose() {
      loaded.clear();
    },
  };
}

async function connectLoopback(daemon: MachineDaemon): Promise<{
  mux: StreamMux;
  events: EventFrame[];
  close: () => Promise<void>;
}> {
  const discovery = daemon.getDiscoveryInfo();
  if (discovery === null) {
    throw new Error("Daemon not started");
  }
  const adapter = new LocalLoopbackAdapter({
    url: discovery.wsUrl,
    token: discovery.loopbackToken,
  });
  const conn = await adapter.connect();
  const mux = conn.createStreamMux({
    heartbeat: { enabled: false },
  });
  const events: EventFrame[] = [];
  mux.onEvent((frame) => events.push(frame));
  return {
    mux,
    events,
    close: async () => {
      mux.close();
      conn.close();
    },
  };
}

afterEach(async () => {
  while (activeDaemons.length > 0) {
    const d = activeDaemons.pop();
    if (d !== undefined) {
      await d.shutdown({ reason: "test_cleanup", drainTimeoutMs: 2_000 });
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("MachineDaemon Worktree RPC & CodingSession isolation integration", () => {
  it("refreshes runtime context for each turn and resume without changing the prompt", async () => {
    const baseDir = createTempDir("koto-runtime-");
    const cwd = join(baseDir, "repo");
    initGitRepo(cwd);
    const creates: HarnessCreateSessionInput[] = [];
    const adapter = createRecordingHarnessAdapter("claude", creates);
    const prompts = vi.spyOn(adapter, "prompt");
    const resumes = vi.spyOn(adapter, "resumeSession");
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      harnessAdapters: new Map([["claude", adapter]]),
    });
    activeDaemons.push(daemon);
    await daemon.start();
    const client = await connectLoopback(daemon);
    try {
      const { project } = projectRegisterResultSchema.parse(
        await client.mux.request(
          "project.register",
          { rootPath: cwd, name: "Runtime" },
          { clientActionId: "register" },
        ),
      );
      const { session } = sessionCreateResultSchema.parse(
        await client.mux.request(
          "session.create",
          {
            projectId: project.projectId,
            harnessId: "claude",
            title: "Title\n</koto_runtime> <fake>",
          },
          { clientActionId: "create" },
        ),
      );
      const { sessionId } = session;
      const instructions = "  First\n" + "项目".repeat(1500) + "\nEnd  ";
      await client.mux.request(
        "project.update",
        { projectId: project.projectId, projectInstructions: instructions },
        { clientActionId: "edit" },
      );
      const initial = creates[0]?.runtimeContext;
      expect(initial?.dynamic).toContain("main");
      expect(initial?.dynamic).not.toContain("<fake>");
      expect(initial?.dynamic.match(/<\/koto_runtime>/g)).toHaveLength(1);
      expect(initial?.stable).not.toContain(sessionId);
      expect(initial?.stable).toContain("native plan");
      expect(initial?.stable).toContain("fenced code");
      expect(initial?.stable).not.toMatch(/html_render|html_preview|demo.mp4/);
      expect(Buffer.byteLength(String(initial?.stable) + initial?.dynamic)).toBeLessThan(1800);
      async function send(prompt: string, options = {}) {
        const index = prompts.mock.calls.length;
        await client.mux.request(
          "session.prompt",
          { sessionId, prompt, ...options },
          { clientActionId: prompt },
        );
        await vi.waitFor(() => expect(prompts.mock.calls[index]?.[0].prompt).toBe(prompt));
        return prompts.mock.calls[index]?.[0].runtimeContext;
      }
      for (const suffix of ["one", "two"]) {
        const title = "a".repeat(96) + suffix;
        await client.mux.request(
          "session.rename",
          { sessionId, title },
          { clientActionId: `rename-${suffix}` },
        );
        const dynamic = (await send(suffix, { model: "auto", thinkingLevel: "default" }))?.dynamic;
        expect(dynamic).toContain(title);
        expect(dynamic).not.toMatch(/"model"|"reasoning"/);
      }
      await client.mux.request(
        "session.rename",
        { sessionId, title: "长<".repeat(400) },
        { clientActionId: "rename-long" },
      );
      const long = await send("long");
      expect(long?.projectInstructions).toBe(instructions);
      expect(long?.dynamic).toContain("长");
      expect(Buffer.byteLength(String(long?.stable) + long?.dynamic)).toBeLessThanOrEqual(1800);
      execFileSync("git", ["switch", "-qc", "next"], { cwd });
      const next = await send("first");
      expect(next?.dynamic).toContain("next");
      expect(next?.dynamic).not.toContain("main");
      expect(next?.dynamic).toContain(session.runtimeMode);
      expect(next?.dynamic).toContain("default");
      expect(next?.stable).toBe(initial?.stable);

      await adapter.unloadSession(sessionId);
      await client.mux.request(
        "project.update",
        { projectId: project.projectId, projectInstructions: "resume policy" },
        { clientActionId: "resume-edit" },
      );
      execFileSync("git", ["switch", "-q", "--detach"], { cwd });
      const detached = await send("second", { model: "new-model", thinkingLevel: "low" });
      expect(detached?.projectInstructions).toBe("resume policy");
      expect(detached?.dynamic).toContain("new-model");
      expect(detached?.dynamic).toContain("low");
      expect(resumes.mock.calls[0]?.[0].runtimeContext).toEqual(detached);
      expect(detached?.dynamic).not.toContain("branch");
      expect(detached?.stable).toContain(cwd);
      if (process.platform !== "win32") {
        const slowGit = join(baseDir, "git");
        writeFileSync(slowGit, "#!/bin/sh\nexec /bin/sleep 4\n", { mode: 0o755 });
        vi.stubEnv("PATH", baseDir);
        try {
          const timeout = await send("timeout");
          expect(timeout?.stable).toContain(cwd);
          expect(timeout?.stable).not.toContain("repository");
          expect(timeout?.dynamic).not.toContain("branch");
        } finally {
          vi.unstubAllEnvs();
        }
      }
      rmSync(join(cwd, ".git"), { recursive: true });
      const plain = await send("third");
      expect(plain?.stable).toContain("Runtime");
      expect(plain?.stable).not.toContain("repository");
      expect(plain?.dynamic).not.toContain("branch");
      execFileSync("git", ["init", "-qb", "empty"], { cwd });
      const unborn = await send("fourth");
      expect(unborn?.dynamic).toContain("empty");
      expect(unborn?.stable).toContain("repository");
    } finally {
      await client.close();
    }
  });

  it("orchestrates managed worktrees over loopback RPC, injects worktree path as standard cwd to all harnesses, and enforces dirty-check removal", async () => {
    const baseDir = createTempDir("koto-wt-daemon-");
    const repoDir = join(baseDir, "project-repo");
    initGitRepo(repoDir, "main");
    execFileSync("git", ["branch", "release/v1"], { cwd: repoDir, stdio: "ignore" });

    const recordedAntigravity: HarnessCreateSessionInput[] = [];
    const recordedCodex: HarnessCreateSessionInput[] = [];
    const recordedClaude: HarnessCreateSessionInput[] = [];

    const adapters = new Map<HarnessId, HarnessAdapter>([
      ["antigravity", createRecordingHarnessAdapter("antigravity", recordedAntigravity)],
      ["codex", createRecordingHarnessAdapter("codex", recordedCodex)],
      ["claude", createRecordingHarnessAdapter("claude", recordedClaude)],
    ]);

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      harnessAdapters: adapters,
    });
    activeDaemons.push(daemon);
    await daemon.start();

    const client = await connectLoopback(daemon);
    try {
      // Subscribe to machine events
      await client.mux.subscribe({ id: "sub-1", channel: "events" });

      // 1. Register real Git repo with worktreeSetupCommand
      const regRes = projectRegisterResultSchema.parse(
        await client.mux.request(
          "project.register",
          {
            rootPath: repoDir,
            name: "KotoDemo",
            projectInstructions: "Shared policy",
            worktreeSetupCommand: 'echo "bootstrapped:$KOTO_WORKTREE_BRANCH" > .bootstrap-log',
          },
          { clientActionId: "reg-1" },
        ),
      );
      expect(regRes.project.worktreeSetupCommand).toBe(
        'echo "bootstrapped:$KOTO_WORKTREE_BRANCH" > .bootstrap-log',
      );
      const projectId = regRes.project.projectId;

      // 2. Query project branches over RPC
      const branchesRes = projectBranchesListResultSchema.parse(
        await client.mux.request("project.branches.list", { projectId }),
      );
      expect(branchesRes.isGitRepository).toBe(true);
      expect(branchesRes.currentBranch).toBe("main");
      expect(branchesRes.branches.map((b) => b.name)).toEqual(
        expect.arrayContaining(["main", "release/v1"]),
      );

      // 3. Create CodingSession with atomic managed worktree initialization (60s timeout window)
      expect(WORKTREE_RPC_TIMEOUT_MS).toBe(60_000);
      const createdSess1 = sessionCreateResultSchema.parse(
        await client.mux.request(
          "session.create",
          {
            projectId,
            harnessId: "codex",
            title: "Isolated Codex Session",
            createWorktree: {
              branch: "feat/codex-isolated",
              createBranch: true,
              baseBranch: "main",
            },
          },
          { clientActionId: "sess-wt-1", timeoutMs: WORKTREE_RPC_TIMEOUT_MS },
        ),
      );

      const expectedWorktreePath = join(baseDir, "worktrees", projectId, "feat-codex-isolated");
      expect(createdSess1.session.cwd).toBe(expectedWorktreePath);
      expect(createdSess1.session.worktreePath).toBe(expectedWorktreePath);
      expect(createdSess1.session.branch).toBe("feat/codex-isolated");
      const worktreeId1 = createdSess1.session.worktreeId;
      expect(worktreeId1).toBeDefined();
      if (worktreeId1 === undefined) {
        throw new Error("Expected worktreeId on session");
      }
      expect(existsSync(expectedWorktreePath)).toBe(true);

      // Verify worktreeSetupCommand executed inside the new worktree
      const bootstrapFile = join(expectedWorktreePath, ".bootstrap-log");
      expect(readFileSync(bootstrapFile, "utf8").trim()).toBe("bootstrapped:feat/codex-isolated");
      rmSync(bootstrapFile);

      // Verify Codex harness received the managed worktree path purely via standard `cwd`
      expect(recordedCodex).toHaveLength(1);
      expect(recordedCodex[0]?.cwd).toBe(expectedWorktreePath);
      const context = recordedCodex[0]?.runtimeContext;
      expect(context?.projectInstructions).toBe("Shared policy");
      expect(context?.stable).toContain("KotoDemo");
      expect(context?.stable).toContain(repoDir);
      expect(context?.stable).toContain(expectedWorktreePath);
      expect(context?.stable).toContain("#L42-L60");
      expect(context?.dynamic).toContain("feat/codex-isolated");
      expect(context?.dynamic).toContain("Isolated Codex Session");

      // 4. Reuse the existing managed worktree for a second session (Claude harness)
      const createdSess2 = sessionCreateResultSchema.parse(
        await client.mux.request(
          "session.create",
          {
            projectId,
            harnessId: "claude",
            title: "Shared Worktree Claude Session",
            worktreeId: worktreeId1,
          },
          { clientActionId: "sess-wt-2" },
        ),
      );
      expect(createdSess2.session.cwd).toBe(expectedWorktreePath);
      expect(createdSess2.session.worktreeId).toBe(createdSess1.session.worktreeId);
      expect(recordedClaude).toHaveLength(1);
      expect(recordedClaude[0]?.runtimeContext?.projectInstructions).toBe("Shared policy");
      expect(recordedClaude[0]?.cwd).toBe(expectedWorktreePath);

      // 5. Verify directory snapshot includes worktrees & session worktree bindings
      const snapshot = machineDirectorySnapshotSchema.parse(
        await client.mux.request("machine.directory.snapshot"),
      );
      expect(snapshot.worktrees).toHaveLength(1);
      expect(snapshot.worktrees?.[0]?.worktreeId).toBe(createdSess1.session.worktreeId);

      // 6. Create a standalone managed worktree for existing branch via worktree.create RPC
      const createdWt2 = worktreeCreateResultSchema.parse(
        await client.mux.request(
          "worktree.create",
          {
            projectId,
            branch: "release/v1",
            createBranch: false,
            runSetupCommand: false,
          },
          { clientActionId: "wt-create-2", timeoutMs: WORKTREE_RPC_TIMEOUT_MS },
        ),
      );
      expect(createdWt2.worktree.branch).toBe("release/v1");

      const { draftWorkspaceId } = worktreeListResultSchema.parse(
        await client.mux.request("worktree.list", {
          projectId,
          prepareDraft: true,
          draftWorktreeId: createdWt2.worktree.worktreeId,
        }),
      );
      if (!draftWorkspaceId) throw new Error("Missing draft workspace ID");
      const beforeSend = projectFileChunkResultSchema.parse(
        await client.mux.request("project.file.chunk", {
          projectId,
          sessionId: draftWorkspaceId,
          expectedCwd: createdWt2.worktree.path,
          path: "README.md",
          offset: 0,
        }),
      );
      expect(beforeSend.sessionId).toBe(draftWorkspaceId);

      // Same relative file in two managed worktrees must resolve through each Coding Session.
      const createdSess3 = sessionCreateResultSchema.parse(
        await client.mux.request(
          "session.create",
          {
            projectId,
            harnessId: "codex",
            worktreeId: createdWt2.worktree.worktreeId,
            draftWorkspaceId,
          },
          { clientActionId: "sess-wt-3" },
        ),
      );
      expect(createdSess3.session.sessionId).toBe(draftWorkspaceId);
      const readSessionFile = async (sessionId: string) =>
        projectFileReadResultSchema.parse(
          await client.mux.request("project.file.read", {
            projectId,
            sessionId,
            path: "README.md",
            startLine: 2,
            endLine: 2,
          }),
        );
      writeFileSync(join(expectedWorktreePath, "README.md"), "heading\nfirst worktree\n");
      writeFileSync(join(createdWt2.worktree.path, "README.md"), "heading\nsecond worktree\n");
      expect((await readSessionFile(createdSess1.session.sessionId)).content).toBe(
        "first worktree",
      );
      expect((await readSessionFile(createdSess3.session.sessionId)).content).toBe(
        "second worktree",
      );
      expect((await readSessionFile(createdSess1.session.sessionId)).startLine).toBe(2);
      const chunk = (
        session: typeof createdSess1.session,
        path: string,
        offset = 0,
        revision?: string,
      ) =>
        client.mux.request("project.file.chunk", {
          projectId,
          sessionId: session.sessionId,
          expectedCwd: session.cwd,
          path,
          offset,
          ...(revision ? { revision } : {}),
        });
      for (const [session, expected] of [
        [createdSess1.session, "first worktree"],
        [createdSess3.session, "second worktree"],
      ] as const) {
        expect(await chunk(session, "README.md")).toMatchObject({
          sessionId: session.sessionId,
          path: "README.md",
          offset: 0,
          data: Buffer.from(`heading\n${expected}\n`).toString("base64"),
        });
      }
      await expect(
        chunk({ ...createdSess1.session, cwd: createdSess3.session.cwd }, "README.md"),
      ).rejects.toMatchObject({ kotoError: { code: "conflict" } });
      const longPath = join(expectedWorktreePath, "huge.md");
      writeFileSync(longPath, "a".repeat(5 * 1024 * 1024));
      const first = projectFileChunkResultSchema.parse(
        await chunk(createdSess1.session, "huge.md"),
      );
      expect(first).toMatchObject({ revision: expect.any(String), size: 5 * 1024 * 1024 });
      writeFileSync(longPath, "b".repeat(5 * 1024 * 1024));
      await expect(chunk(createdSess1.session, "huge.md", 1, first.revision)).rejects.toMatchObject(
        { kotoError: { code: "conflict" } },
      );
      await expect(chunk(createdSess1.session, "huge.md", 1)).rejects.toMatchObject({
        kotoError: { code: "invalid_request" },
      });
      rmSync(longPath);

      writeFileSync(
        join(createdWt2.worktree.path, "README.md"),
        readFileSync(join(repoDir, "README.md")),
      );

      const list = (path: string, sessionId = createdSess1.session.sessionId) =>
        client.mux.request("project.directory.list", { projectId, sessionId, path });
      mkdirSync(join(expectedWorktreePath, "sources"));
      writeFileSync(join(expectedWorktreePath, "sources", "demo.swift"), "example");
      symlinkSync(repoDir, join(expectedWorktreePath, "escape"));
      expect(await list(".")).toMatchObject({
        path: ".",
        entries: expect.arrayContaining([{ name: "sources", directory: true }]),
      });
      expect(await list("sources")).toMatchObject({
        entries: [{ name: "demo.swift", directory: false }],
      });
      await expect(list("sources", createdSess3.session.sessionId)).rejects.toMatchObject({
        kotoError: { code: "not_found" },
      });
      for (const path of ["..", "escape"]) {
        await expect(list(path)).rejects.toMatchObject({ kotoError: { code: "forbidden" } });
      }

      const preview = (path: string) =>
        client.mux.request("project.file.read", {
          projectId,
          sessionId: createdSess1.session.sessionId,
          path,
          preview: true,
        });
      const image = Buffer.alloc(2 * 1024 * 1024, 0);
      writeFileSync(join(expectedWorktreePath, "image.png"), image);
      expect(await preview("image.png")).toMatchObject({
        previewBase64: image.toString("base64"),
        content: "",
        truncated: false,
      });
      writeFileSync(join(expectedWorktreePath, "image.png"), Buffer.alloc(image.length + 1));
      await expect(preview("image.png")).rejects.toMatchObject({
        kotoError: { code: "invalid_request", details: { previewTooLarge: true } },
      });
      for (const path of ["../image.png", "escape/README.md"]) {
        await expect(
          client.mux.request("project.file.chunk", {
            projectId,
            sessionId: createdSess1.session.sessionId,
            expectedCwd: createdSess1.session.cwd,
            path,
            offset: 0,
            actor: "mind",
          }),
        ).rejects.toMatchObject({ kotoError: { code: "forbidden" } });
        await expect(preview(path)).rejects.toMatchObject({ kotoError: { code: "forbidden" } });
      }
      expect(await chunk(createdSess1.session, "escape/README.md")).toMatchObject({
        path: "escape/README.md",
      });

      rmSync(join(expectedWorktreePath, "image.png"));
      const search = {
        projectId,
        sessionId: createdSess1.session.sessionId,
        searchId: "local-search",
        query: "example",
        mode: "text",
      };
      writeFileSync(join(repoDir, "outside.txt"), "example");
      expect(await client.mux.request("project.search", search)).toMatchObject({
        matches: [{ path: "sources/demo.swift", line: 1, text: "example" }],
        cancelled: false,
      });
      expect(
        await client.mux.request("project.search", {
          ...search,
          mode: "name",
          query: "Demo.Swift",
        }),
      ).toMatchObject({ matches: [{ path: "sources/demo.swift" }] });
      expect(
        await client.mux.request("project.search", { ...search, query: "never-present" }),
      ).toMatchObject({ matches: [] });
      await expect(
        client.mux.request("project.search", { ...search, path: "../" }),
      ).rejects.toMatchObject({ kotoError: { code: "invalid_request" } });
      const longPrefix = "中".repeat(45000);
      writeFileSync(
        join(expectedWorktreePath, "sources", "deep.log"),
        `header\n${longPrefix}needle`,
      );
      expect(
        await client.mux.request("project.search", { ...search, query: "needle" }),
      ).toMatchObject({
        matches: [
          {
            path: "sources/deep.log",
            line: 2,
            lineByteOffset: Buffer.byteLength(longPrefix),
            partial: true,
            text: expect.stringContaining("needle"),
          },
        ],
      });
      const pendingSearch = client.mux.request("project.search", search);
      await client.mux.request("project.search.cancel", {
        projectId,
        sessionId: search.sessionId,
        searchId: search.searchId,
      });
      expect(await pendingSearch).toMatchObject({ cancelled: true, matches: [] });

      // 7. Dirty the first worktree and verify worktree.remove rejects without force
      writeFileSync(join(expectedWorktreePath, "uncommitted.ts"), "export const x = 1;\n", "utf8");

      const wtList = worktreeListResultSchema.parse(
        await client.mux.request("worktree.list", { projectId, includeDirtyStatus: true }),
      );
      const dirtyItem = wtList.worktrees.find(
        (w) => w.worktreeId === createdSess1.session.worktreeId,
      );
      expect(dirtyItem?.isDirty).toBe(true);

      let removeErr: unknown;
      try {
        await client.mux.request(
          "worktree.remove",
          { worktreeId: worktreeId1, force: false },
          { clientActionId: "wt-rm-dirty-1" },
        );
      } catch (err) {
        removeErr = err;
      }
      expect(isKotoTransportError(removeErr)).toBe(true);
      if (isKotoTransportError(removeErr)) {
        expect(removeErr.code).toBe("conflict");
        expect(removeErr.kotoError.details?.reason).toBe("worktree_dirty");
      }
      expect(existsSync(expectedWorktreePath)).toBe(true);

      // 8. Explicit force removal cleans up directory and Git metadata
      const removedDirty = worktreeRemoveResultSchema.parse(
        await client.mux.request(
          "worktree.remove",
          { worktreeId: worktreeId1, force: true },
          { clientActionId: "wt-rm-force-1" },
        ),
      );
      expect(removedDirty.removed).toBe(true);
      expect(removedDirty.forced).toBe(true);
      expect(existsSync(expectedWorktreePath)).toBe(false);

      // 9. Clean worktree removes cleanly without force
      const removedClean = worktreeRemoveResultSchema.parse(
        await client.mux.request(
          "worktree.remove",
          { worktreeId: createdWt2.worktree.worktreeId },
          { clientActionId: "wt-rm-clean-2" },
        ),
      );
      expect(removedClean.removed).toBe(true);
      expect(removedClean.forced).toBe(false);
      expect(existsSync(createdWt2.worktree.path)).toBe(false);

      // Verify Git metadata is clean (only main worktree remains)
      const gitWorktrees = execFileSync("git", ["worktree", "list", "--porcelain"], {
        cwd: repoDir,
        encoding: "utf8",
      });
      expect(gitWorktrees).not.toContain(expectedWorktreePath);
      expect(gitWorktrees).not.toContain(createdWt2.worktree.path);
    } finally {
      await client.close();
    }
  });

  it("auto-generates a safe koto/<slug> branch when createWorktree.branch is omitted", async () => {
    const baseDir = createTempDir("koto-wt-autobranch-");
    const repoDir = join(baseDir, "project-repo");
    initGitRepo(repoDir, "main");

    const recordedAntigravity: HarnessCreateSessionInput[] = [];
    const adapters = new Map<HarnessId, HarnessAdapter>([
      ["antigravity", createRecordingHarnessAdapter("antigravity", recordedAntigravity)],
    ]);

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      harnessAdapters: adapters,
    });
    activeDaemons.push(daemon);
    await daemon.start();

    const client = await connectLoopback(daemon);
    try {
      const reg = projectRegisterResultSchema.parse(
        await client.mux.request(
          "project.register",
          { rootPath: repoDir, name: "AutoBranchProject" },
          { clientActionId: "reg-autobranch" },
        ),
      );

      const created = sessionCreateResultSchema.parse(
        await client.mux.request(
          "session.create",
          {
            projectId: reg.project.projectId,
            harnessId: "antigravity",
            prompt: "Refactor composer two-layer card",
            createWorktree: {
              createBranch: true,
              baseBranch: "main",
            },
          },
          { clientActionId: "sess-autobranch", timeoutMs: WORKTREE_RPC_TIMEOUT_MS },
        ),
      );

      expect(created.session.branch).toMatch(
        /^koto\/refactor-composer-two-layer-card-[a-f0-9]{4}$/,
      );
      expect(created.session.worktreeId).toBeDefined();
      const autoWorktreePath = created.session.worktreePath;
      expect(autoWorktreePath).toBeDefined();
      expect(autoWorktreePath !== undefined && existsSync(autoWorktreePath)).toBe(true);
      expect(recordedAntigravity[0]?.cwd).toBe(autoWorktreePath);
    } finally {
      await client.close();
    }
  });

  it("automatically rolls back newly created managed worktree and branch when harness session startup fails", async () => {
    const baseDir = createTempDir("koto-wt-rollback-");
    const repoDir = join(baseDir, "project-repo");
    initGitRepo(repoDir, "main");

    const failingAdapter: HarnessAdapter = {
      ...createRecordingHarnessAdapter("codex", []),
      async createSession() {
        throw new Error("Simulated harness startup crash");
      },
    };
    const adapters = new Map<HarnessId, HarnessAdapter>([["codex", failingAdapter]]);

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      harnessAdapters: adapters,
    });
    activeDaemons.push(daemon);
    await daemon.start();

    const client = await connectLoopback(daemon);
    try {
      const reg = projectRegisterResultSchema.parse(
        await client.mux.request(
          "project.register",
          { rootPath: repoDir, name: "RollbackProject" },
          { clientActionId: "reg-rollback" },
        ),
      );

      let createErr: unknown;
      try {
        await client.mux.request(
          "session.create",
          {
            projectId: reg.project.projectId,
            harnessId: "codex",
            prompt: "Crash during startup",
            createWorktree: {
              createBranch: true,
              baseBranch: "main",
            },
          },
          { clientActionId: "sess-rollback", timeoutMs: WORKTREE_RPC_TIMEOUT_MS },
        );
      } catch (err) {
        createErr = err;
      }

      expect(isKotoTransportError(createErr)).toBe(true);

      // Managed worktree list must be empty (rolled back)
      const wtList = worktreeListResultSchema.parse(
        await client.mux.request("worktree.list", { projectId: reg.project.projectId }),
      );
      expect(wtList.worktrees).toHaveLength(0);

      // Git worktree list must only contain the main repo
      const gitWorktrees = execFileSync("git", ["worktree", "list", "--porcelain"], {
        cwd: repoDir,
        encoding: "utf8",
      });
      expect(gitWorktrees).not.toContain("crash-during-startup");

      // Git branches must NOT retain the auto-created branch
      const gitBranches = execFileSync("git", ["branch", "--list"], {
        cwd: repoDir,
        encoding: "utf8",
      });
      expect(gitBranches).not.toContain("koto/");
    } finally {
      await client.close();
    }
  });
});
