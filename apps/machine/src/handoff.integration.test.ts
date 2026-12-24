import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type EventFrame,
  machineDirectorySnapshotSchema,
  projectRegisterResultSchema,
  sessionAssistantMessagePayloadSchema,
  sessionCreateResultSchema,
  sessionGetResultSchema,
  sessionHandoffReceivedPayloadSchema,
  sessionHandoffResultSchema,
  sessionPromptResultSchema,
  sessionSnapshotSchema,
  sessionUserMessagePayloadSchema,
} from "@koto/protocol";
import {
  isKotoTransportError,
  LocalLoopbackAdapter,
  type StreamMux,
  WORKTREE_RPC_TIMEOUT_MS,
} from "@koto/transport";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MachineDaemon } from "./daemon.ts";
import { createFakeClaudeSdk } from "./harness/fake-claude-sdk.ts";
import { createFakeCursorSdk } from "./harness/fake-cursor-sdk.ts";

const harnessDir = resolve(dirname(fileURLToPath(import.meta.url)), "harness");
const fakeAcpServerPath = join(harnessDir, "fake-acp-server.mjs");
const fakeCodexServerPath = join(harnessDir, "fake-codex-server.mjs");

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
  writeFileSync(join(repoDir, "README.md"), "# Koto Handoff E2E\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: repoDir, stdio: "ignore" });
}

async function waitFor<T>(
  predicate: () => T | undefined | false,
  timeoutMs = 8_000,
  intervalMs = 20,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) {
      return val;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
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
  mux.onEvent((ev) => {
    events.push(ev);
  });
  return {
    mux,
    events,
    close: async () => {
      mux.close();
      conn.close();
      await new Promise((r) => setTimeout(r, 20));
    },
  };
}

function startThreeTrackDaemon(baseDir: string): {
  daemon: MachineDaemon;
  claudeRecorder: ReturnType<typeof createFakeClaudeSdk>;
  cursorRecorder: ReturnType<typeof createFakeCursorSdk>;
} {
  const claudeRecorder = createFakeClaudeSdk();
  const cursorRecorder = createFakeCursorSdk();
  const daemon = new MachineDaemon({
    baseDir,
    port: 0,
    acpOptions: {
      command: process.execPath,
      args: [fakeAcpServerPath],
    },
    codexOptions: {
      command: process.execPath,
      args: [fakeCodexServerPath],
    },
    claudeOptions: {
      queryFn: claudeRecorder.queryFn,
    },
    cursorOptions: {
      store: cursorRecorder.store,
      workerClient: cursorRecorder.workerClient,
    },
  });
  activeDaemons.push(daemon);
  return { daemon, claudeRecorder, cursorRecorder };
}

afterEach(async () => {
  while (activeDaemons.length > 0) {
    const d = activeDaemons.pop();
    if (d) {
      await d.shutdown({ drainTimeoutMs: 2_000 });
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Same-machine cross-Harness structured Handoff E2E (#32)", () => {
  it("hands off Antigravity -> Codex and Antigravity -> Claude Code (with managed Worktree), injecting structured brief, persisting lineage, and enforcing clientActionId idempotency", async () => {
    const baseDir = createTempDir("koto-handoff-base-");
    const repoDir = createTempDir("koto-handoff-repo-");
    initGitRepo(repoDir, "main");

    // Pre-configure machine ceiling to allow auto-accept-edits
    const { daemon, claudeRecorder } = startThreeTrackDaemon(baseDir);
    await daemon.start();

    // Update machine config ceiling so we can test both allowed & rejected modes
    const store = daemon.getStore();
    expect(store).toBeDefined();

    const client = await connectLoopback(daemon);
    try {
      // 1. Register project
      const regRes = projectRegisterResultSchema.parse(
        await client.mux.request(
          "project.register",
          { rootPath: repoDir, name: "HandoffRepo" },
          { clientActionId: "act-reg-1" },
        ),
      );
      const projectId = regRes.project.projectId;

      // 2. Create source Antigravity session & run a real turn via Fake ACP
      const srcCreated = sessionCreateResultSchema.parse(
        await client.mux.request(
          "session.create",
          {
            projectId,
            harnessId: "antigravity",
            title: "Antigravity Auth Refactor",
            runtimeMode: "approval-required",
            interactionMode: "default",
          },
          { clientActionId: "act-src-create-1" },
        ),
      );
      const srcSessionId = srcCreated.session.sessionId;
      expect(srcCreated.session.harnessId).toBe("antigravity");

      const epochId = store.getEpochId();
      await client.mux.subscribe({
        id: "sub-src",
        channel: `session:${srcSessionId}`,
        epochId,
        afterSeq: 0,
      });

      const srcPromptRes = sessionPromptResultSchema.parse(
        await client.mux.request(
          "session.prompt",
          {
            sessionId: srcSessionId,
            prompt: "Inspect auth token refresh and prepare backoff plan.",
          },
          { clientActionId: "act-src-prompt-1" },
        ),
      );
      expect(srcPromptRes.turn.turnId).toBeTruthy();

      // Wait for Antigravity turn to complete
      await waitFor(() =>
        client.events.find(
          (e) => e.channel === `session:${srcSessionId}` && e.event === "session.turn.completed",
        ),
      );

      // 3. Create uncommitted dirty changes in repoDir so handoff brief captures them
      writeFileSync(
        join(repoDir, "README.md"),
        "# Koto Handoff E2E\n\nUpdated auth plan.\n",
        "utf8",
      );
      writeFileSync(join(repoDir, "backoff.ts"), "export const backoffMs = 500;\n", "utf8");

      // 4. Handoff Antigravity -> Codex (main workspace, with supplementary note)
      const handoffCodexRes = sessionHandoffResultSchema.parse(
        await client.mux.request(
          "session.handoff",
          {
            sourceSessionId: srcSessionId,
            targetHarnessId: "codex",
            note: "Finish implementing exponential backoff and add tests.",
          },
          { clientActionId: "act-handoff-codex-1" },
        ),
      );

      const codexSession = handoffCodexRes.session;
      expect(codexSession.harnessId).toBe("codex");
      expect(codexSession.origin).toBe("handoff");
      expect(codexSession.handoffFromSessionId).toBe(srcSessionId);
      expect(codexSession.handoffSource).toMatchObject({
        sessionId: srcSessionId,
        harnessId: "antigravity",
        title: "Antigravity Auth Refactor",
        projectId,
        branch: "main",
      });

      // Verify structured brief content
      expect(handoffCodexRes.brief.sourceSessionId).toBe(srcSessionId);
      expect(handoffCodexRes.brief.sourceHarnessId).toBe("antigravity");
      expect(handoffCodexRes.brief.workspace.isGitRepository).toBe(true);
      expect(handoffCodexRes.brief.workspace.branch).toBe("main");
      expect(handoffCodexRes.brief.workspace.isDirty).toBe(true);
      expect(handoffCodexRes.brief.workspace.changedFilesCount).toBe(2);
      expect(handoffCodexRes.brief.workspace.dirtySummary).toContain("backoff.ts");
      expect(handoffCodexRes.brief.recentTranscript.length).toBeGreaterThanOrEqual(2);
      expect(handoffCodexRes.brief.note).toBe(
        "Finish implementing exponential backoff and add tests.",
      );
      expect(handoffCodexRes.brief.renderedPrompt).toContain("Antigravity Auth Refactor");
      expect(handoffCodexRes.brief.renderedPrompt).toContain("backoff.ts");
      expect(handoffCodexRes.brief.renderedPrompt).toContain(
        "Finish implementing exponential backoff and add tests.",
      );
      expect(handoffCodexRes.turn).toBeDefined();

      // Subscribe to Codex session and wait for its initial handoff turn to complete
      await client.mux.subscribe({
        id: "sub-codex",
        channel: `session:${codexSession.sessionId}`,
        epochId,
        afterSeq: 0,
      });

      await waitFor(() =>
        client.events.find(
          (e) =>
            e.channel === `session:${codexSession.sessionId}` &&
            e.event === "session.turn.completed",
        ),
      );

      // Fetch Codex session snapshot and verify session.handoff.received + injected prompt + assistant reply
      const codexSnapshot = sessionSnapshotSchema.parse(
        await client.mux.request("session.snapshot", { sessionId: codexSession.sessionId }),
      );
      const handoffReceivedEvent = codexSnapshot.recentEvents.find(
        (e) => e.event === "session.handoff.received",
      );
      expect(handoffReceivedEvent).toBeDefined();
      expect(handoffReceivedEvent?.seq).toBe(1);
      const receivedPayload = sessionHandoffReceivedPayloadSchema.parse(
        handoffReceivedEvent?.payload,
      );
      expect(receivedPayload.brief.sourceSessionId).toBe(srcSessionId);

      const injectedUserMsg = codexSnapshot.recentEvents.find(
        (e) => e.event === "session.user_message",
      );
      expect(injectedUserMsg).toBeDefined();
      const userPayload = sessionUserMessagePayloadSchema.parse(injectedUserMsg?.payload);
      expect(userPayload.text).toContain("# Structured Handoff Brief");
      expect(userPayload.text).toContain("## Prior Session Transcript");
      expect(userPayload.text).not.toContain("Prior Conversation Transcript");
      expect(userPayload.text).toContain("Inspect auth token refresh and prepare backoff plan.");

      const codexAssistantMsg = codexSnapshot.recentEvents.find(
        (e) => e.event === "session.assistant_message",
      );
      expect(codexAssistantMsg).toBeDefined();
      const assistantPayload = sessionAssistantMessagePayloadSchema.parse(
        codexAssistantMsg?.payload,
      );
      expect(assistantPayload.text.length).toBeGreaterThan(0);

      // 5. Verify clientActionId 24h idempotency on session.handoff
      const replayedCodex = sessionHandoffResultSchema.parse(
        await client.mux.request(
          "session.handoff",
          {
            sourceSessionId: srcSessionId,
            targetHarnessId: "codex",
            note: "Finish implementing exponential backoff and add tests.",
          },
          { clientActionId: "act-handoff-codex-1" },
        ),
      );
      expect(replayedCodex.session.sessionId).toBe(codexSession.sessionId);
      expect(replayedCodex.turn?.turnId).toBe(handoffCodexRes.turn?.turnId);

      // 6. Handoff Antigravity -> Claude Code inside a newly created managed Git Worktree
      await client.mux.request(
        "project.update",
        { projectId, projectInstructions: "latest handoff instructions" },
        { clientActionId: "edit-instructions" },
      );
      const handoffClaudeRes = sessionHandoffResultSchema.parse(
        await client.mux.request(
          "session.handoff",
          {
            sourceSessionId: srcSessionId,
            targetHarnessId: "claude",
            createWorktree: {
              branch: "feat/claude-backoff",
              createBranch: true,
              baseBranch: "main",
            },
            note: "Implement in isolated worktree via Claude Code.",
          },
          { clientActionId: "act-handoff-claude-1", timeoutMs: WORKTREE_RPC_TIMEOUT_MS },
        ),
      );

      const claudeSession = handoffClaudeRes.session;
      expect(claudeSession.harnessId).toBe("claude");
      expect(claudeSession.origin).toBe("handoff");
      expect(claudeSession.handoffFromSessionId).toBe(srcSessionId);
      expect(claudeSession.handoffSource?.harnessId).toBe("antigravity");
      expect(claudeSession.worktreeId).toBeTruthy();
      expect(claudeSession.worktreePath).toBeTruthy();
      expect(claudeSession.branch).toBe("feat/claude-backoff");
      expect(existsSync(claudeSession.cwd)).toBe(true);
      expect(claudeRecorder.capturedOptions.some((opt) => opt.cwd === claudeSession.cwd)).toBe(
        true,
      );

      // Wait for Claude turn to complete
      await client.mux.subscribe({
        id: "sub-claude",
        channel: `session:${claudeSession.sessionId}`,
        epochId,
        afterSeq: 0,
      });
      await waitFor(() =>
        client.events.find(
          (e) =>
            e.channel === `session:${claudeSession.sessionId}` &&
            e.event === "session.turn.completed",
        ),
      );

      expect(claudeRecorder.receivedPrompts[0]).toContain("latest handoff instructions");
      const history = await client.mux.request("session.snapshot", {
        sessionId: claudeSession.sessionId,
      });
      expect(JSON.stringify(history)).not.toContain("latest handoff instructions");
      // Verify directory snapshot lists source + both derived handoff sessions with intact lineage
      const dirSnapshot = machineDirectorySnapshotSchema.parse(
        await client.mux.request("machine.directory.snapshot"),
      );
      const sessions = dirSnapshot.sessions ?? [];
      expect(sessions).toHaveLength(3);
      const derived = sessions.filter((s) => s.handoffFromSessionId === srcSessionId);
      expect(derived.map((s) => s.harnessId).sort()).toEqual(["claude", "codex"]);

      // Verify session.get returns persisted lineage fields
      const fetchedClaude = sessionGetResultSchema.parse(
        await client.mux.request("session.get", { sessionId: claudeSession.sessionId }),
      );
      expect(fetchedClaude.session.handoffFromSessionId).toBe(srcSessionId);
      expect(fetchedClaude.session.handoffSource?.title).toBe("Antigravity Auth Refactor");
    } finally {
      await client.close();
    }
  }, 15_000);

  it("enforces maxRuntimeMode hard ceiling and rejects invalid handoff requests", async () => {
    const baseDir = createTempDir("koto-handoff-ceiling-base-");
    const repoDir = createTempDir("koto-handoff-ceiling-repo-");
    initGitRepo(repoDir, "main");

    const { daemon } = startThreeTrackDaemon(baseDir);
    await daemon.start();

    const client = await connectLoopback(daemon);
    try {
      await client.mux.request("machine.config.update", { maxRuntimeMode: "approval-required" });
      const regRes = projectRegisterResultSchema.parse(
        await client.mux.request(
          "project.register",
          { rootPath: repoDir, name: "CeilingRepo" },
          { clientActionId: "act-ceil-reg-1" },
        ),
      );

      const srcRes = sessionCreateResultSchema.parse(
        await client.mux.request(
          "session.create",
          {
            projectId: regRes.project.projectId,
            harnessId: "antigravity",
            runtimeMode: "approval-required",
          },
          { clientActionId: "act-ceil-src-1" },
        ),
      );

      // Attempt to escalate runtimeMode beyond machine ceiling -> forbidden
      let forbiddenErr: unknown;
      try {
        await client.mux.request(
          "session.handoff",
          {
            sourceSessionId: srcRes.session.sessionId,
            targetHarnessId: "codex",
            runtimeMode: "full-access",
          },
          { clientActionId: "act-ceil-escalate-1" },
        );
      } catch (err) {
        forbiddenErr = err;
      }
      expect(isKotoTransportError(forbiddenErr)).toBe(true);
      if (isKotoTransportError(forbiddenErr)) {
        expect(forbiddenErr.kotoError.code).toBe("forbidden");
      }

      // Missing source session -> not_found
      let notFoundErr: unknown;
      try {
        await client.mux.request(
          "session.handoff",
          {
            sourceSessionId: "non-existent-session",
            targetHarnessId: "codex",
          },
          { clientActionId: "act-ceil-notfound-1" },
        );
      } catch (err) {
        notFoundErr = err;
      }
      expect(isKotoTransportError(notFoundErr)).toBe(true);
      if (isKotoTransportError(notFoundErr)) {
        expect(notFoundErr.kotoError.code).toBe("not_found");
      }

      // Mutually exclusive useMainWorkspace + createWorktree -> invalid_request
      let invalidErr: unknown;
      try {
        await client.mux.request(
          "session.handoff",
          {
            sourceSessionId: srcRes.session.sessionId,
            targetHarnessId: "codex",
            useMainWorkspace: true,
            createWorktree: { branch: "feat/invalid", createBranch: true },
          },
          { clientActionId: "act-ceil-invalid-1" },
        );
      } catch (err) {
        invalidErr = err;
      }
      expect(isKotoTransportError(invalidErr)).toBe(true);
      if (isKotoTransportError(invalidErr)) {
        expect(invalidErr.kotoError.code).toBe("invalid_request");
      }
    } finally {
      await client.close();
    }
  }, 15_000);

  it("preserves clientActionId idempotency without duplicating session or worktree when initial handoff turn fails", async () => {
    const baseDir = createTempDir("koto-handoff-partial-fail-base-");
    const repoDir = createTempDir("koto-handoff-partial-fail-repo-");
    initGitRepo(repoDir, "main");

    const { daemon } = startThreeTrackDaemon(baseDir);
    await daemon.start();

    const store = daemon.getStore();
    const sessionManager = daemon.getSessionManager();
    const client = await connectLoopback(daemon);
    try {
      const regRes = projectRegisterResultSchema.parse(
        await client.mux.request(
          "project.register",
          { rootPath: repoDir, name: "PartialFailRepo" },
          { clientActionId: "act-pf-reg-1" },
        ),
      );
      const projectId = regRes.project.projectId;

      const srcRes = sessionCreateResultSchema.parse(
        await client.mux.request(
          "session.create",
          {
            projectId,
            harnessId: "antigravity",
            title: "Source Before Partial Failure",
            runtimeMode: "approval-required",
          },
          { clientActionId: "act-pf-src-1" },
        ),
      );

      // Simulate a failure in promptSession after session + worktree + session.handoff.received commit
      const promptSpy = vi
        .spyOn(sessionManager, "promptSession")
        .mockRejectedValueOnce(new Error("simulated initial turn dispatch failure"));

      const handoffParams = {
        sourceSessionId: srcRes.session.sessionId,
        targetHarnessId: "claude" as const,
        createWorktree: {
          branch: "feat/idempotent-partial-fail",
          createBranch: true,
          baseBranch: "main",
        },
        note: "Retry should not duplicate session or worktree.",
      };
      const actionId = "act-pf-handoff-1";

      let firstErr: unknown;
      try {
        await client.mux.request("session.handoff", handoffParams, {
          clientActionId: actionId,
          timeoutMs: WORKTREE_RPC_TIMEOUT_MS,
        });
      } catch (err) {
        firstErr = err;
      }
      expect(firstErr).toBeDefined();
      expect(promptSpy).toHaveBeenCalledTimes(1);

      const sessionsAfterFailure = store.listSessions(projectId);
      const worktreesAfterFailure = store.listWorktrees(projectId);
      expect(sessionsAfterFailure).toHaveLength(2);
      expect(worktreesAfterFailure).toHaveLength(1);

      const committedTarget = sessionsAfterFailure.find(
        (s) => s.handoffFromSessionId === srcRes.session.sessionId,
      );
      expect(committedTarget).toBeDefined();

      // Retry with the same clientActionId: must replay committed session without creating duplicates
      const retryRes = sessionHandoffResultSchema.parse(
        await client.mux.request("session.handoff", handoffParams, {
          clientActionId: actionId,
          timeoutMs: WORKTREE_RPC_TIMEOUT_MS,
        }),
      );

      expect(retryRes.session.sessionId).toBe(committedTarget?.sessionId);
      expect(retryRes.session.worktreeId).toBe(worktreesAfterFailure[0]?.worktreeId);
      expect(retryRes.turn).toBeUndefined();
      expect(retryRes.brief.renderedPrompt).toContain("## Prior Session Transcript");
      expect(store.listSessions(projectId)).toHaveLength(2);
      expect(store.listWorktrees(projectId)).toHaveLength(1);
      expect(promptSpy).toHaveBeenCalledTimes(1);

      promptSpy.mockRestore();
    } finally {
      await client.close();
    }
  }, 15_000);

  it("previews local same-machine handoff brief without mutating sessions or worktrees", async () => {
    const baseDir = createTempDir("koto-handoff-preview-base-");
    const repoDir = createTempDir("koto-handoff-preview-repo-");
    initGitRepo(repoDir, "main");

    const { daemon } = startThreeTrackDaemon(baseDir);
    await daemon.start();

    const store = daemon.getStore();
    const client = await connectLoopback(daemon);
    try {
      const regRes = projectRegisterResultSchema.parse(
        await client.mux.request(
          "project.register",
          { rootPath: repoDir, name: "PreviewRepo" },
          { clientActionId: "act-prev-reg-1" },
        ),
      );
      const projectId = regRes.project.projectId;

      const srcRes = sessionCreateResultSchema.parse(
        await client.mux.request(
          "session.create",
          {
            projectId,
            harnessId: "codex",
            title: "Codex Preview Source",
            runtimeMode: "approval-required",
            prompt: "Summarize project layout",
          },
          { clientActionId: "act-prev-src-1" },
        ),
      );

      await waitFor(
        () => store.getSession(srcRes.session.sessionId)?.activeTurnId === undefined,
        5_000,
      );

      writeFileSync(join(repoDir, "dirty.txt"), "uncommitted change\n", "utf8");

      const previewRes = (await client.mux.request("session.handoff.preview", {
        sourceSessionId: srcRes.session.sessionId,
        targetHarnessId: "claude",
        createWorktree: {
          branch: "feat/preview-branch",
          createBranch: true,
          baseBranch: "main",
        },
        note: "Please review dirty.txt next",
      })) as {
        epochId: string;
        brief: {
          sourceSessionId: string;
          sourceTitle: string;
          renderedPrompt: string;
          workspace: { isDirty: boolean; changedFilesCount: number };
        };
      };

      expect(previewRes.epochId).toBeTruthy();
      expect(previewRes.brief.sourceSessionId).toBe(srcRes.session.sessionId);
      expect(previewRes.brief.sourceTitle).toBe("Codex Preview Source");
      expect(previewRes.brief.workspace.isDirty).toBe(true);
      expect(previewRes.brief.workspace.changedFilesCount).toBeGreaterThanOrEqual(1);
      expect(previewRes.brief.renderedPrompt).toContain("Please review dirty.txt next");
      expect(previewRes.brief.renderedPrompt).toContain("feat/preview-branch");

      // Read-only preview must not create sessions or worktrees
      expect(store.listSessions(projectId)).toHaveLength(1);
      expect(store.listWorktrees(projectId)).toHaveLength(0);
    } finally {
      await client.close();
    }
  }, 15_000);

  it("hands off Claude -> Grok Build (cursor) with auto permission convergence, Runtime Context injection, and clean raw timeline", async () => {
    const baseDir = createTempDir("koto-handoff-cursor-base-");
    const repoDir = createTempDir("koto-handoff-cursor-repo-");
    initGitRepo(repoDir, "main");

    const { daemon, cursorRecorder } = startThreeTrackDaemon(baseDir);
    await daemon.start();

    const store = daemon.getStore();
    const client = await connectLoopback(daemon);
    try {
      const regRes = projectRegisterResultSchema.parse(
        await client.mux.request(
          "project.register",
          { rootPath: repoDir, name: "CursorHandoffRepo" },
          { clientActionId: "act-cur-ho-reg" },
        ),
      );
      const projectId = regRes.project.projectId;
      await client.mux.request(
        "machine.config.update",
        { maxRuntimeMode: "full-access" },
        { clientActionId: "act-cur-ho-cfg" },
      );

      const srcRes = sessionCreateResultSchema.parse(
        await client.mux.request(
          "session.create",
          {
            projectId,
            harnessId: "claude",
            title: "Claude Source",
            runtimeMode: "approval-required",
            prompt: "Prepare auth middleware refactor",
          },
          { clientActionId: "act-cur-ho-src" },
        ),
      );
      await waitFor(
        () => store.getSession(srcRes.session.sessionId)?.activeTurnId === undefined,
        5_000,
      );

      const handoffRes = sessionHandoffResultSchema.parse(
        await client.mux.request(
          "session.handoff",
          {
            sourceSessionId: srcRes.session.sessionId,
            targetHarnessId: "cursor",
            note: "Continue implementation in Grok Build.",
          },
          { clientActionId: "act-cur-ho-run" },
        ),
      );
      expect(handoffRes.session.harnessId).toBe("cursor");
      expect(handoffRes.session.runtimeMode).toBe("auto");

      const targetSessionId = handoffRes.session.sessionId;
      await waitFor(() => store.getSession(targetSessionId)?.activeTurnId === undefined, 5_000);

      // SDK received prepended <koto_context> + <koto_runtime> + structured handoff brief
      const sdkPrompt = String(cursorRecorder.sendCalls[0]?.message);
      expect(sdkPrompt).toContain("<koto_context>");
      expect(sdkPrompt).toContain("<koto_runtime>");
      expect(sdkPrompt).toContain("# Structured Handoff Brief");
      expect(sdkPrompt).toContain("Continue implementation in Grok Build.");

      // Koto SessionTimeline stores ONLY the clean brief (never <koto_context>)
      const snap = sessionSnapshotSchema.parse(
        await client.mux.request("session.snapshot", { sessionId: targetSessionId }),
      );
      const userEv = snap.recentEvents.find((e) => e.event === "session.user_message");
      const storedText = sessionUserMessagePayloadSchema.parse(userEv?.payload).text;
      expect(storedText).toContain("# Structured Handoff Brief");
      expect(storedText).not.toContain("<koto_context>");
      expect(storedText).not.toContain("<koto_runtime>");
    } finally {
      await client.close();
    }
  }, 15_000);
});
