import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  EventFrame,
  PtySpawnResult,
  SessionCreateResult,
  SessionDeleteResult,
  SessionPromptResult,
  SessionRenameResult,
  SessionReopenResult,
  SessionSettleResult,
} from "@koto/protocol";
import { EVENTS_CHANNEL, isKotoTransportError, LocalLoopbackAdapter } from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { MachineDaemon, type MachineDaemonOptions } from "./daemon.ts";
import { AntigravityHarnessAdapter } from "./harness/antigravity-adapter.ts";
import { createFakeCursorSdk } from "./harness/fake-cursor-sdk.ts";
import type { PtyBackend, PtyProcess, PtyProcessExitInfo } from "./pty-manager.ts";
import { extractAutoSessionTitle } from "./session-title.ts";

const currentDir = dirname(fileURLToPath(import.meta.url));
const FAKE_ACP_SCRIPT = resolve(currentDir, "harness/fake-acp-server.mjs");

async function waitFor<T>(
  fn: () => T | undefined | false,
  timeoutMs = 5_000,
  intervalMs = 20,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = fn();
    if (val) {
      return val;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

class FakePtyProcess implements PtyProcess {
  readonly pid = 9999;
  killedWith: string | null = null;
  private exited = false;
  private readonly dataListeners = new Set<(chunk: Uint8Array) => void>();
  private readonly exitListeners = new Set<(info: PtyProcessExitInfo) => void>();
  private resolveExit: (() => void) | null = null;
  private readonly exitPromise: Promise<void>;

  constructor() {
    this.exitPromise = new Promise<void>((resolvePromise) => {
      this.resolveExit = resolvePromise;
    });
  }

  write(_data: Uint8Array): void {}
  resize(_cols: number, _rows: number): void {}
  pause(): void {}
  resume(): void {}

  kill(signal = "SIGTERM"): void {
    if (this.exited) {
      return;
    }
    this.killedWith = signal;
    this.exited = true;
    for (const listener of [...this.exitListeners]) {
      listener({ signal });
    }
    this.resolveExit?.();
  }

  onData(listener: (chunk: Uint8Array) => void): () => void {
    this.dataListeners.add(listener);
    return () => {
      this.dataListeners.delete(listener);
    };
  }

  onExit(listener: (info: PtyProcessExitInfo) => void): () => void {
    this.exitListeners.add(listener);
    return () => {
      this.exitListeners.delete(listener);
    };
  }

  async waitForExit(): Promise<void> {
    await this.exitPromise;
  }
}

class FakePtyBackend implements PtyBackend {
  readonly spawned: FakePtyProcess[] = [];

  spawn(): PtyProcess {
    const proc = new FakePtyProcess();
    this.spawned.push(proc);
    return proc;
  }
}

function initGitRepo(dir: string): void {
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@koto.local"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Koto Test"], { cwd: dir, stdio: "ignore" });
  writeFileSync(join(dir, "README.md"), "# Test Repo\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: dir, stdio: "ignore" });
}

describe("Coding Session lifecycle: Settled, Reopen, Delete, Rename & Auto-Title", () => {
  const tempDirs: string[] = [];
  const daemons: MachineDaemon[] = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  async function startDaemon(overrides?: Partial<MachineDaemonOptions>) {
    const baseDir = makeTempDir("koto-lifecycle-daemon-");
    const projectDir = makeTempDir("koto-lifecycle-proj-");
    const ptyBackend = new FakePtyBackend();
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      acpOptions: {
        command: process.execPath,
        args: [FAKE_ACP_SCRIPT],
      },
      ptyBackend,
      shellCapturer: async () => ({}),
      ...overrides,
    });
    daemons.push(daemon);
    const discovery = await daemon.start();
    return { baseDir, projectDir, daemon, discovery, ptyBackend };
  }

  async function connectClient(wsUrl: string, token: string) {
    const adapter = new LocalLoopbackAdapter({ url: wsUrl, token });
    const conn = await adapter.connect();
    const mux = conn.createStreamMux();
    return { conn, mux };
  }

  afterEach(async () => {
    while (daemons.length > 0) {
      const d = daemons.pop();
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

  it.each(["reopen", "restart"])(
    "sends an empty Codex session's first prompt after %s but never replaces lost history",
    async (scenario) => {
      const codexOptions = {
        command: process.execPath,
        args: [resolve(currentDir, "harness/fake-codex-server.mjs"), "--missing-rollout"],
      };
      let { baseDir, projectDir, discovery, daemon } = await startDaemon({ codexOptions });
      let { mux, conn } = await connectClient(discovery.wsUrl, discovery.loopbackToken);
      const { project } = (await mux.request("project.register", { rootPath: projectDir })) as {
        project: { projectId: string };
      };
      const { session } = (await mux.request(
        "session.create",
        { projectId: project.projectId, harnessId: "codex" },
        { clientActionId: "empty" },
      )) as SessionCreateResult;
      const { sessionId } = session;
      if (scenario === "restart") {
        conn.close();
        await daemon.shutdown();
        ({ discovery, daemon } = await startDaemon({ baseDir, codexOptions }));
        ({ mux, conn } = await connectClient(discovery.wsUrl, discovery.loopbackToken));
      } else {
        await mux.request("session.settle", { sessionId }, { clientActionId: "settle" });
        await mux.request("session.reopen", { sessionId }, { clientActionId: "reopen" });
      }
      async function send(prompt: string) {
        const { turn } = (await mux.request(
          "session.prompt",
          { sessionId, prompt, deliveryMode: "queue" },
          { clientActionId: prompt },
        )) as SessionPromptResult;
        return waitFor(() => {
          const current = daemon.getStore().getTurn(turn.turnId);
          return current?.completedAt ? current : undefined;
        });
      }
      const first = send("first");
      const queued = scenario === "restart" ? send("queued") : undefined;
      expect((await first).status).toBe("completed");
      if (queued) expect((await queued).status).toBe("completed");
      await mux.request("session.settle", { sessionId }, { clientActionId: "settle-again" });
      expect(await send("after-settle")).toMatchObject({
        status: "failed",
        errorMessage: expect.stringContaining("no rollout found"),
      });
      conn.close();
    },
  );

  it("confirms a rejected first turn even after losing the startup failure reply", async () => {
    const { projectDir, discovery } = await startDaemon({
      acpOptions: { command: process.execPath, args: ["-e", "process.exit(1)"] },
    });
    const { mux, conn } = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    const { project } = (await mux.request("project.register", { rootPath: projectDir })) as {
      project: { projectId: string };
    };
    const create = () =>
      mux.request(
        "session.create",
        { projectId: project.projectId, harnessId: "antigravity", prompt: "start" },
        { clientActionId: "startup-failure" },
      );
    const failure = await create().catch((e: unknown) => e);
    const { sessions } = (await mux.request("session.list", {})) as {
      sessions: { sessionId: string }[];
    };
    expect(sessions).toHaveLength(1);
    const details = { sessionId: sessions[0]?.sessionId, firstTurnAccepted: false };
    expect(failure).toMatchObject({ kotoError: { details } });
    await expect(create()).rejects.toMatchObject({ kotoError: { details } });
    await expect(
      mux.request("session.creation.get", { clientActionId: "startup-failure" }),
    ).resolves.toMatchObject({
      session: { sessionId: details.sessionId },
      firstTurnAccepted: false,
    });
    await conn.close();
  });

  it.each([true, false])(
    "claims the first question once (prompt on create: %s)",
    async (onCreate) => {
      const adapter = new AntigravityHarnessAdapter({
        command: process.execPath,
        args: [FAKE_ACP_SCRIPT],
      });
      const answer = Promise.withResolvers<string>();
      const prompts: string[] = [];
      adapter.generateTitle = async (prompt) => {
        prompts.push(prompt);
        return answer.promise;
      };
      const { projectDir, daemon, discovery } = await startDaemon({
        harnessAdapters: new Map([["antigravity", adapter]]),
      });
      const { mux, conn } = await connectClient(discovery.wsUrl, discovery.loopbackToken);
      const { project } = (await mux.request("project.register", { rootPath: projectDir })) as {
        project: { projectId: string };
      };
      const question = "检查登录失败\n保留登录状态";
      const create = () =>
        mux.request(
          "session.create",
          {
            projectId: project.projectId,
            harnessId: "antigravity",
            ...(onCreate ? { prompt: question } : {}),
          },
          { clientActionId: "title-create" },
        ) as Promise<SessionCreateResult>;
      const {
        session: { sessionId },
      } = await create();
      await create();
      const send = (prompt: string, clientActionId: string) =>
        mux.request("session.prompt", { sessionId, prompt }, { clientActionId });
      if (!onCreate) {
        await send(question, "first");
        await send(question, "first");
      }
      const current = () => daemon.getStore().getSession(sessionId);
      expect(current()?.title).toBe("检查登录失败");
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain("保留登录状态");
      if (onCreate) {
        answer.resolve(JSON.stringify({ title: "修复登录状态" }));
        await waitFor(() => current()?.title === "修复登录状态");
      } else {
        for (const title of ["自定义", "检查登录失败"]) {
          await mux.request("session.rename", { sessionId, title }, { clientActionId: title });
        }
        answer.resolve(JSON.stringify({ title: "过期标题" }));
      }
      await waitFor(() => current()?.status === "idle");
      await send("后续问题", "second");
      expect(prompts).toHaveLength(1);
      expect(current()?.title).toBe(onCreate ? "修复登录状态" : "检查登录失败");
      await conn.close();
    },
  );

  it("extracts deterministic auto-title by stripping Markdown/whitespace and capping at 40 chars", () => {
    expect(
      extractAutoSessionTitle(
        "\n  ## Fix **sidebar** `Settled` [toggle](https://example.com)   flow\nSecond line details",
      ),
    ).toBe("Fix sidebar Settled toggle flow");

    expect(extractAutoSessionTitle("```ts\nconst x = 1;\n```\nRefactor auth token refresh")).toBe(
      "const x = 1;",
    );

    const longChinese =
      "请帮我重构本地工作台左侧栏会话列表的归档、重命名、永久删除以及工作树自动回收完整链路";
    const truncated = extractAutoSessionTitle(longChinese);
    expect(truncated).toBeDefined();
    expect(Array.from(truncated ?? "").length).toBeLessThanOrEqual(40);
    expect(truncated?.endsWith("…")).toBe(true);

    expect(extractAutoSessionTitle("   \n\t  ")).toBeUndefined();
  });

  it("settling one session closes all its terminals and leaves the other session usable", async () => {
    const { projectDir, discovery, ptyBackend } = await startDaemon();
    const { mux } = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    const reg = (await mux.request("project.register", { rootPath: projectDir, name: "PTY" })) as {
      project: { projectId: string };
    };
    const create = async (clientActionId: string) =>
      (
        (await mux.request(
          "session.create",
          {
            projectId: reg.project.projectId,
            harnessId: "antigravity",
          },
          { clientActionId },
        )) as SessionCreateResult
      ).session.sessionId;
    const a = await create("session-a");
    const b = await create("session-b");
    const spawn = async (sessionId: string) =>
      ((await mux.request("pty.spawn", { sessionId })) as PtySpawnResult).ptyId;
    const first = await spawn(a);
    const second = await spawn(a);
    const other = await spawn(b);
    const secondClient = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    const draining = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const process = ptyBackend.spawned[0];
    if (!process) throw new Error("missing PTY");
    process.waitForExit = async () => {
      draining.resolve();
      await release.promise;
    };
    const settlement = mux.request(
      "session.settle",
      { sessionId: a },
      { clientActionId: "settle-a" },
    );
    let replacement: string | undefined;
    try {
      await draining.promise;
      await expect(
        Promise.race([settlement, new Promise((resolve) => setTimeout(() => resolve(null), 2000))]),
      ).resolves.toMatchObject({ session: { status: "settled" } });
      await expect(secondClient.mux.request("pty.spawn", { sessionId: a })).rejects.toMatchObject({
        kotoError: { code: "forbidden" },
      });
      await secondClient.mux.request(
        "session.reopen",
        { sessionId: a },
        { clientActionId: "reopen-a" },
      );
      replacement = await spawn(a);
    } finally {
      release.resolve();
      await settlement;
      secondClient.conn.close();
    }
    const resize = (ptyId: string) => mux.request("pty.resize", { ptyId, cols: 95, rows: 25 });
    for (const id of [first, second]) {
      await expect(resize(id)).rejects.toMatchObject({ kotoError: { code: "not_found" } });
    }
    if (!replacement) throw Error("missing replacement");
    await expect(resize(replacement)).resolves.toMatchObject({ ptyId: replacement, cols: 95 });
    await mux.request("pty.close", { ptyId: replacement });
    await expect(resize(other)).resolves.toMatchObject({ ptyId: other, cols: 95 });
    await mux.request("pty.close", { ptyId: other });
  });

  it("blocks settle while running or awaiting Runtime Request, then settles idle session, unloads harness & closes PTY, and auto-resumes on new prompt", async () => {
    const { projectDir, daemon, discovery, ptyBackend } = await startDaemon();
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const reg = (await client.mux.request("project.register", {
      rootPath: projectDir,
      name: "LifecycleProj",
    })) as { project: { projectId: string } };

    // Create without explicit title so first prompt triggers deterministic auto-title
    const created = (await client.mux.request(
      "session.create",
      {
        projectId: reg.project.projectId,
        harnessId: "antigravity",
      },
      { clientActionId: "act-life-create-1" },
    )) as SessionCreateResult;
    const sessionId = created.session.sessionId;
    expect(created.session.title).toBe("LifecycleProj (antigravity)");

    // Spawn an associated local PTY terminal for this session
    const ptyRes = (await client.mux.request("pty.spawn", {
      sessionId,
      cols: 80,
      rows: 24,
    })) as PtySpawnResult;
    expect(ptyRes.sessionId).toBe(sessionId);
    expect(daemon.getPtyManager().getActivePtyCount()).toBe(1);

    // 1. Trigger a turn that suspends on a pending Runtime Request (PERMISSION)
    await client.mux.request(
      "session.prompt",
      {
        sessionId,
        prompt: "## PERMISSION **Check** `guard` for settle\nMore details here",
      },
      { clientActionId: "act-life-prompt-1" },
    );

    // First message deterministically auto-titled the session
    const titledSession = daemon.getStore().getSession(sessionId);
    expect(titledSession?.title).toBe("PERMISSION Check guard for settle");

    // Wait for pending Runtime Request to appear
    const pendingReq = await waitFor(
      () => daemon.getStore().listRuntimeRequests({ sessionId, status: "pending" })[0],
    );
    expect(daemon.getStore().getSession(sessionId)?.status).toBe("awaiting_approval");

    expect(await client.mux.request("machine.drain", { action: "preflight" })).toMatchObject({
      pendingApprovals: 1,
    });
    expect(
      await client.mux.request("machine.drain", { action: "begin", lease: crypto.randomUUID() }),
    ).toBe("busy");

    // Settle MUST be rejected while awaiting Runtime Request / running
    await expect(
      client.mux.request(
        "session.settle",
        { sessionId },
        { clientActionId: "act-life-settle-blocked-1" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "conflict",
    );

    // Approve Runtime Request and wait for turn to finish (idle)
    await client.mux.request(
      "session.runtime_request.respond",
      {
        sessionId,
        requestId: pendingReq.requestId,
        decision: "accept",
      },
      { clientActionId: "act-life-approve-1" },
    );
    await waitFor(() => daemon.getStore().getSession(sessionId)?.status === "idle");

    // 2. Also verify running (without pending request) blocks settle
    await client.mux.request(
      "session.prompt",
      {
        sessionId,
        prompt: "SLOW_STREAM wait while checking running settle guard",
      },
      { clientActionId: "act-life-prompt-slow" },
    );
    await waitFor(() => daemon.getStore().getSession(sessionId)?.status === "running");

    await expect(
      client.mux.request(
        "session.settle",
        { sessionId },
        { clientActionId: "act-life-settle-blocked-2" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "conflict",
    );

    // Cancel slow turn and wait for idle
    await client.mux.request(
      "session.cancel",
      { sessionId },
      { clientActionId: "act-life-cancel-slow" },
    );
    await waitFor(() => daemon.getStore().getSession(sessionId)?.status === "idle");

    // 3. Now settle the idle session — unloads harness AND closes associated PTY
    const settleRes = (await client.mux.request(
      "session.settle",
      { sessionId },
      { clientActionId: "act-life-settle-ok" },
    )) as SessionSettleResult;
    expect(settleRes.session.status).toBe("settled");
    expect(settleRes.session.harnessLoaded).toBe(false);
    expect(daemon.getPtyManager().getActivePtyCount()).toBe(0);
    expect(ptyBackend.spawned[0]?.killedWith).not.toBeNull();

    // Idempotent replay with same clientActionId returns cached result
    const settleReplay = (await client.mux.request(
      "session.settle",
      { sessionId },
      { clientActionId: "act-life-settle-ok" },
    )) as SessionSettleResult;
    expect(settleReplay).toEqual(settleRes);

    // 4. Sending a new prompt to a Settled session automatically resumes it to active
    const resumePrompt = (await client.mux.request(
      "session.prompt",
      {
        sessionId,
        prompt: "Continue working after settle",
      },
      { clientActionId: "act-life-prompt-resume" },
    )) as SessionPromptResult;
    expect(resumePrompt.queued).toBe(false);

    await waitFor(() => daemon.getStore().getSession(sessionId)?.status === "idle");
    const resumedSession = daemon.getStore().getSession(sessionId);
    expect(resumedSession?.status).toBe("idle");
    expect(resumedSession?.harnessLoaded).toBe(true);
    // Title should remain the first-message title, NOT overwritten by subsequent prompts
    expect(resumedSession?.title).toBe("PERMISSION Check guard for settle");

    // 5. Settle again, then explicitly reopen via session.reopen + verify idempotency
    await client.mux.request(
      "session.settle",
      { sessionId },
      { clientActionId: "act-life-settle-again" },
    );
    expect(daemon.getStore().getSession(sessionId)?.status).toBe("settled");

    const reopenRes = (await client.mux.request(
      "session.reopen",
      { sessionId },
      { clientActionId: "act-life-reopen-1" },
    )) as SessionReopenResult;
    expect(reopenRes.session.status).toBe("idle");

    const reopenReplay = (await client.mux.request(
      "session.reopen",
      { sessionId },
      { clientActionId: "act-life-reopen-1" },
    )) as SessionReopenResult;
    expect(reopenReplay).toEqual(reopenRes);

    // Legacy "archived" status also reopens cleanly to "idle"
    daemon.getStore().updateSession(sessionId, { status: "archived" });
    const legacyReopen = (await client.mux.request(
      "session.reopen",
      { sessionId },
      { clientActionId: "act-life-reopen-legacy" },
    )) as SessionReopenResult;
    expect(legacyReopen.session.status).toBe("idle");

    // 6. Rename session + verify idempotency
    const renameRes = (await client.mux.request(
      "session.rename",
      { sessionId, title: "  Custom Renamed Title  " },
      { clientActionId: "act-life-rename-1" },
    )) as SessionRenameResult;
    expect(renameRes.session.title).toBe("Custom Renamed Title");

    const renameReplay = (await client.mux.request(
      "session.rename",
      { sessionId, title: "  Custom Renamed Title  " },
      { clientActionId: "act-life-rename-1" },
    )) as SessionRenameResult;
    expect(renameReplay).toEqual(renameRes);

    await client.conn.close();
  });

  it("force-aborts running session on session.delete, cascades SQLite hard delete, broadcasts session.deleted, and respects clientActionId idempotency", async () => {
    const { projectDir, daemon, discovery } = await startDaemon();
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const machineEvents: EventFrame[] = [];
    client.mux.onEvent((ev) => {
      if (ev.channel === EVENTS_CHANNEL) {
        machineEvents.push(ev);
      }
    });
    await client.mux.subscribe({
      id: "sub-events-delete",
      channel: EVENTS_CHANNEL,
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    const reg = (await client.mux.request("project.register", {
      rootPath: projectDir,
      name: "DeleteProj",
    })) as { project: { projectId: string } };

    const created = (await client.mux.request(
      "session.create",
      {
        projectId: reg.project.projectId,
        harnessId: "antigravity",
        prompt: "PERMISSION Trigger pending approval before hard delete",
      },
      { clientActionId: "act-del-create" },
    )) as SessionCreateResult;
    const sessionId = created.session.sessionId;

    // Wait for pending runtime request so session has turns, events, AND runtime_requests
    await waitFor(
      () => daemon.getStore().listRuntimeRequests({ sessionId, status: "pending" }).length > 0,
    );

    // Spawn a PTY bound to this session
    await client.mux.request("pty.spawn", { sessionId, cols: 80, rows: 24 });
    expect(daemon.getPtyManager().getActivePtyCount()).toBe(1);

    const deleteRes = (await client.mux.request(
      "session.delete",
      { sessionId },
      { clientActionId: "act-del-1" },
    )) as SessionDeleteResult;
    expect(deleteRes.deleted).toBe(true);
    expect(deleteRes.sessionId).toBe(sessionId);
    expect(deleteRes.worktreeRemoved).toBe(false);

    await expect(
      client.mux.request("session.creation.get", { clientActionId: "act-del-create" }),
    ).resolves.toEqual({ deleted: true, firstTurnAccepted: true });

    await expect(
      client.mux.request(
        "session.create",
        { projectId: reg.project.projectId, harnessId: "antigravity", prompt: "lost receipt" },
        { clientActionId: "act-del-create" },
      ),
    ).rejects.toMatchObject({ kotoError: { code: "conflict", details: { deleted: true } } });

    // SQLite records are completely purged
    expect(daemon.getStore().getSession(sessionId)).toBeUndefined();
    expect(daemon.getStore().listQueuedTurns(sessionId)).toEqual([]);
    expect(daemon.getStore().listRuntimeRequests({ sessionId })).toEqual([]);
    expect(daemon.getStore().getRecentSessionEvents(sessionId, 50)).toEqual([]);
    expect(daemon.getPtyManager().getActivePtyCount()).toBe(0);

    // `session.deleted` event was broadcast
    const deletedEvent = await waitFor(() =>
      machineEvents.find(
        (ev) => ev.event === "session.deleted" && ev.payload.sessionId === sessionId,
      ),
    );
    expect(deletedEvent.payload.projectId).toBe(reg.project.projectId);

    // Idempotent replay returns cached result even though row is gone
    const deleteReplay = (await client.mux.request(
      "session.delete",
      { sessionId },
      { clientActionId: "act-del-1" },
    )) as SessionDeleteResult;
    expect(deleteReplay).toEqual(deleteRes);

    await client.conn.close();
  });

  it("handles exclusive vs shared managed Git Worktree reclamation and dirty protection on session.delete", async () => {
    const { projectDir, daemon, discovery } = await startDaemon({
      cursorOptions: createFakeCursorSdk(),
    });
    initGitRepo(projectDir);
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const reg = (await client.mux.request("project.register", {
      rootPath: projectDir,
      name: "WorktreeDeleteProj",
    })) as { project: { projectId: string } };

    // Case A: Exclusive dirty worktree -> blocked without force, succeeds with force
    const sDirty = (await client.mux.request(
      "session.create",
      {
        projectId: reg.project.projectId,
        harnessId: "cursor",
        createWorktree: { branch: "feat/dirty-delete", createBranch: true },
      },
      { clientActionId: "act-wt-dirty-create" },
    )) as SessionCreateResult;
    const dirtyWtId = sDirty.session.worktreeId;
    const dirtyWtPath = sDirty.session.worktreePath;
    if (dirtyWtId === undefined || dirtyWtPath === undefined) {
      throw new Error("Expected worktree metadata on created session");
    }
    const side = (await client.mux.request(
      "session.create",
      {
        projectId: reg.project.projectId,
        prompt: "keep this history",
        sideChat: { parentSessionId: sDirty.session.sessionId, draftId: "locked-side" },
      },
      { clientActionId: "act-locked-side" },
    )) as SessionCreateResult;
    execFileSync("git", ["worktree", "lock", dirtyWtPath], { cwd: projectDir });
    await expect(
      client.mux.request(
        "session.delete",
        { sessionId: sDirty.session.sessionId, removeWorktree: true },
        { clientActionId: "act-locked-delete" },
      ),
    ).rejects.toMatchObject({ kotoError: { details: { reason: "worktree_remove_failed" } } });
    execFileSync("git", ["worktree", "unlock", dirtyWtPath], { cwd: projectDir });
    const restored = await client.mux.request("session.snapshot", {
      sessionId: side.session.sessionId,
    });
    expect(JSON.stringify(restored)).toContain("keep this history");
    writeFileSync(join(dirtyWtPath, "uncommitted.txt"), "dirty work\n", "utf8");

    await expect(
      client.mux.request(
        "session.delete",
        { sessionId: sDirty.session.sessionId, removeWorktree: true },
        { clientActionId: "act-wt-dirty-del-fail" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        isKotoTransportError(err) &&
        err.kotoError.code === "conflict" &&
        err.kotoError.details?.reason === "worktree_dirty",
    );
    // Session & worktree must remain intact after dirty rejection
    expect(daemon.getStore().getSession(sDirty.session.sessionId)).toBeDefined();
    expect(existsSync(dirtyWtPath)).toBe(true);

    const forcedDel = (await client.mux.request(
      "session.delete",
      {
        sessionId: sDirty.session.sessionId,
        removeWorktree: true,
        forceRemoveWorktree: true,
      },
      { clientActionId: "act-wt-dirty-del-force" },
    )) as SessionDeleteResult;
    expect(forcedDel.deleted).toBe(true);
    expect(forcedDel.worktreeRemoved).toBe(true);
    expect(forcedDel.removedWorktreeId).toBe(dirtyWtId);
    expect(daemon.getStore().getWorktree(dirtyWtId)).toBeUndefined();
    expect(existsSync(dirtyWtPath)).toBe(false);

    // Case B: Shared worktree (2 sessions) -> deleting 1st session does NOT remove worktree;
    // deleting 2nd (now exclusive) clean session DOES remove worktree!
    const sShared1 = (await client.mux.request(
      "session.create",
      {
        projectId: reg.project.projectId,
        harnessId: "antigravity",
        createWorktree: { branch: "feat/shared-wt", createBranch: true },
      },
      { clientActionId: "act-wt-shared-1" },
    )) as SessionCreateResult;
    const sharedWtId = sShared1.session.worktreeId;
    const sharedWtPath = sShared1.session.worktreePath;
    if (sharedWtId === undefined || sharedWtPath === undefined) {
      throw new Error("Expected shared worktree metadata on created session");
    }

    const sShared2 = (await client.mux.request(
      "session.create",
      {
        projectId: reg.project.projectId,
        harnessId: "antigravity",
        worktreeId: sharedWtId,
      },
      { clientActionId: "act-wt-shared-2" },
    )) as SessionCreateResult;

    const del1 = (await client.mux.request(
      "session.delete",
      { sessionId: sShared1.session.sessionId, removeWorktree: true },
      { clientActionId: "act-wt-shared-del-1" },
    )) as SessionDeleteResult;
    expect(del1.deleted).toBe(true);
    expect(del1.worktreeRemoved).toBe(false);
    expect(daemon.getStore().getWorktree(sharedWtId)).toBeDefined();
    expect(existsSync(sharedWtPath)).toBe(true);

    const del2 = (await client.mux.request(
      "session.delete",
      { sessionId: sShared2.session.sessionId, removeWorktree: true },
      { clientActionId: "act-wt-shared-del-2" },
    )) as SessionDeleteResult;
    expect(del2.deleted).toBe(true);
    expect(del2.worktreeRemoved).toBe(true);
    expect(del2.removedWorktreeId).toBe(sharedWtId);
    expect(daemon.getStore().getWorktree(sharedWtId)).toBeUndefined();
    expect(existsSync(sharedWtPath)).toBe(false);

    await client.conn.close();
  });

  it("manages Grok Build (cursor) session lifecycle: default auto, settle/reopen resume, and permission ceiling enforcement", async () => {
    const fakeCursor = createFakeCursorSdk();
    const { daemon, discovery, projectDir } = await startDaemon({
      cursorOptions: {
        store: fakeCursor.store,
        workerClient: fakeCursor.workerClient,
      },
    });
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const reg = (await client.mux.request(
      "project.register",
      { rootPath: projectDir, name: "Cursor Lifecycle Repo" },
      { clientActionId: "act-cursor-reg" },
    )) as { project: { projectId: string } };

    // 1. Default runtimeMode converges to "auto"
    const created = (await client.mux.request(
      "session.create",
      { projectId: reg.project.projectId, harnessId: "cursor" },
      { clientActionId: "act-cursor-create" },
    )) as SessionCreateResult;
    expect(created.session.harnessId).toBe("cursor");
    expect(created.session.runtimeMode).toBe("auto");
    expect(created.session.harnessLoaded).toBe(true);

    // 2. Settle unloads worker session; reopen + prompt transparently resumes
    const settled = (await client.mux.request(
      "session.settle",
      { sessionId: created.session.sessionId },
      { clientActionId: "act-cursor-settle" },
    )) as SessionSettleResult;
    expect(settled.session.status).toBe("settled");
    expect(settled.session.harnessLoaded).toBe(false);
    expect(fakeCursor.closeSessionCalls.length).toBeGreaterThanOrEqual(1);

    const reopened = (await client.mux.request(
      "session.reopen",
      { sessionId: created.session.sessionId },
      { clientActionId: "act-cursor-reopen" },
    )) as SessionReopenResult;
    expect(reopened.session.status).toBe("idle");

    const promptRes = (await client.mux.request(
      "session.prompt",
      { sessionId: created.session.sessionId, prompt: "Resume after settle" },
      { clientActionId: "act-cursor-prompt-after-reopen" },
    )) as SessionPromptResult;
    expect(promptRes.queued).toBe(false);

    await waitFor(() => {
      const s = daemon.getStore().getSession(created.session.sessionId);
      return s?.status === "idle" && s.activeTurnId === undefined;
    });
    expect(fakeCursor.openCalls.some((c) => c.operation === "resume")).toBe(true);

    // 3. Mid-session runtimeMode change is blocked even on active/reopened cursor session
    await expect(
      client.mux.request(
        "session.strategy.update",
        { sessionId: created.session.sessionId, runtimeMode: "full-access" },
        { clientActionId: "act-cursor-lock-lifecycle" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        isKotoTransportError(err) &&
        err.kotoError.code === "invalid_request" &&
        err.kotoError.message.includes("Grok Build 暂不支持中途切换执行权限"),
    );

    await client.conn.close();
  });
});
