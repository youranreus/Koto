import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type EphemeralFrame,
  type HarnessId,
  type MachineMetricsSnapshot,
  machineMetricsSnapshotSchema,
  machineMetricsSubscribeResultSchema,
  machineMetricsUnsubscribeResultSchema,
  projectScriptRunResultSchema,
  projectScriptsUpdateResultSchema,
  sessionGitCheckoutResultSchema,
  sessionGitCommitPushResultSchema,
} from "@koto/protocol";
import { EVENTS_CHANNEL, LocalLoopbackAdapter } from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { MachineDaemon } from "./daemon.ts";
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
    planStream: true,
    diffStream: true,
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

const TEST_GIT_ENV = {
  GIT_AUTHOR_NAME: "Koto Test",
  GIT_AUTHOR_EMAIL: "test@koto.local",
  GIT_COMMITTER_NAME: "Koto Test",
  GIT_COMMITTER_EMAIL: "test@koto.local",
  GIT_TERMINAL_PROMPT: "0",
};

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ...TEST_GIT_ENV },
  });
}

function createRepoWithBareRemote(root: string): {
  readonly repoDir: string;
  readonly bareDir: string;
} {
  const bareDir = join(root, "remote.git");
  const repoDir = join(root, "repo");
  mkdirSync(bareDir, { recursive: true });
  mkdirSync(repoDir, { recursive: true });

  runGit(bareDir, ["init", "--bare", "-b", "main"]);
  runGit(repoDir, ["init", "-b", "main"]);
  runGit(repoDir, ["config", "user.name", "Koto Test"]);
  runGit(repoDir, ["config", "user.email", "test@koto.local"]);
  writeFileSync(join(repoDir, "README.md"), "# Koto Repo\n", "utf8");
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-m", "initial commit"]);
  runGit(repoDir, ["remote", "add", "origin", bareDir]);
  runGit(repoDir, ["push", "-u", "origin", "main"]);

  return { repoDir, bareDir };
}

async function waitFor(predicate: () => boolean, timeoutMs = 3_000, stepMs = 20): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((r) => setTimeout(r, stepMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

describe("koto-machine popover actions, quick scripts & on-demand metrics integration", () => {
  const tempDirs: string[] = [];
  const daemons: MachineDaemon[] = [];

  afterEach(async () => {
    while (daemons.length > 0) {
      const daemon = daemons.pop();
      if (daemon !== undefined) {
        await daemon.shutdown({ drainTimeoutMs: 500 });
      }
    }
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop();
      if (dir !== undefined) {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });

  it("commits and pushes to a bare remote, handles nothing-to-commit, push rejection, and merge conflict", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-commit-push-"));
    tempDirs.push(root);
    const baseDir = join(root, ".koto");
    const { repoDir, bareDir } = createRepoWithBareRemote(root);

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        ...TEST_GIT_ENV,
      }),
      harnessAdapters: new Map([["antigravity", createStubAdapter("antigravity")]]),
    });
    daemons.push(daemon);
    const discovery = await daemon.start();

    const adapter = new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
    });
    const conn = await adapter.connect();
    const mux = conn.createStreamMux({ heartbeat: { enabled: false } });

    try {
      const regRes = (await mux.request(
        "project.register",
        { rootPath: repoDir, name: "demo-repo" },
        { clientActionId: randomUUID() },
      )) as { project: { projectId: string } };
      const projectId = regRes.project.projectId;

      const sessRes = (await mux.request(
        "session.create",
        { projectId, harnessId: "antigravity", title: "Git Actions Session" },
        { clientActionId: randomUUID() },
      )) as { session: { sessionId: string } };
      const sessionId = sessRes.session.sessionId;

      // 1. Clean working tree -> nothing_to_commit conflict
      await expect(
        mux.request(
          "session.git.commit_push",
          { sessionId, message: "empty commit" },
          { clientActionId: randomUUID() },
        ),
      ).rejects.toMatchObject({
        kotoError: {
          code: "conflict",
          details: { reason: "nothing_to_commit" },
        },
      });

      // 2. Make real changes -> one-click Commit & Push to bare remote
      writeFileSync(join(repoDir, "feature.txt"), "hello popover\n", "utf8");
      const commitPushRaw = await mux.request(
        "session.git.commit_push",
        { sessionId, message: "feat: add feature.txt", stageAll: true, push: true },
        { clientActionId: randomUUID() },
      );
      const commitPush = sessionGitCommitPushResultSchema.parse(commitPushRaw);
      expect(commitPush.pushed).toBe(true);
      expect(commitPush.branch).toBe("main");
      expect(commitPush.remote).toBe("origin");
      expect(commitPush.stagedFilesCount).toBe(1);
      expect(commitPush.summary.files).toHaveLength(0);

      // Verify bare remote HEAD matches the pushed commit SHA
      const bareHead = runGit(bareDir, ["rev-parse", "refs/heads/main"]).trim();
      expect(bareHead).toBe(commitPush.commitSha);

      // 3. Simulate diverged remote (another clone pushes first) -> push_rejected
      const otherClone = join(root, "other-clone");
      runGit(root, ["clone", bareDir, otherClone]);
      runGit(otherClone, ["config", "user.name", "Other User"]);
      runGit(otherClone, ["config", "user.email", "other@koto.local"]);
      writeFileSync(join(otherClone, "README.md"), "# Diverged on remote\n", "utf8");
      runGit(otherClone, ["add", "README.md"]);
      runGit(otherClone, ["commit", "-m", "remote advance"]);
      runGit(otherClone, ["push", "origin", "main"]);

      writeFileSync(join(repoDir, "README.md"), "# Local conflicting change\n", "utf8");
      await expect(
        mux.request(
          "session.git.commit_push",
          { sessionId, message: "local commit before fetch", stageAll: true, push: true },
          { clientActionId: randomUUID() },
        ),
      ).rejects.toMatchObject({
        kotoError: {
          code: "conflict",
          details: { reason: "push_rejected" },
        },
      });

      // 4. Trigger real merge conflict -> merge_conflict error
      runGit(repoDir, ["fetch", "origin"]);
      try {
        runGit(repoDir, ["merge", "origin/main"]);
      } catch {
        // Expected merge conflict on README.md
      }
      await expect(
        mux.request(
          "session.git.commit_push",
          { sessionId, message: "should fail due to conflict" },
          { clientActionId: randomUUID() },
        ),
      ).rejects.toMatchObject({
        kotoError: {
          code: "conflict",
          details: { reason: "merge_conflict" },
        },
      });

      // Abort merge and test session.git.checkout creating a new branch
      runGit(repoDir, ["merge", "--abort"]);
      const checkoutRaw = await mux.request(
        "session.git.checkout",
        { sessionId, branch: "feat/popover-checkout", createBranch: true },
        { clientActionId: randomUUID() },
      );
      const checkout = sessionGitCheckoutResultSchema.parse(checkoutRaw);
      expect(checkout.previousBranch).toBe("main");
      expect(checkout.branch).toBe("feat/popover-checkout");
      expect(runGit(repoDir, ["symbolic-ref", "--short", "HEAD"]).trim()).toBe(
        "feat/popover-checkout",
      );
    } finally {
      await conn.close();
    }
  });

  it("configures and safely executes project custom quick scripts with path and timeout guards", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-quick-scripts-"));
    tempDirs.push(root);
    const baseDir = join(root, ".koto");
    const repoDir = join(root, "project");
    mkdirSync(join(repoDir, "subdir"), { recursive: true });
    writeFileSync(join(repoDir, "subdir/hello.txt"), "from-subdir", "utf8");

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      harnessAdapters: new Map([["antigravity", createStubAdapter("antigravity")]]),
    });
    daemons.push(daemon);
    const discovery = await daemon.start();

    const adapter = new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
    });
    const conn = await adapter.connect();
    const mux = conn.createStreamMux({ heartbeat: { enabled: false } });

    try {
      const regRes = (await mux.request(
        "project.register",
        { rootPath: repoDir, name: "scripts-demo" },
        { clientActionId: randomUUID() },
      )) as { project: { projectId: string } };
      const projectId = regRes.project.projectId;

      const updatedRaw = await mux.request(
        "project.scripts.update",
        {
          projectId,
          scripts: [
            {
              scriptId: "echo-subdir",
              name: "Read Subdir",
              command: "cat hello.txt",
              workingDirectory: "subdir",
            },
            {
              scriptId: "escape-attempt",
              name: "Escape",
              command: "pwd",
              workingDirectory: "../../etc",
            },
            {
              scriptId: "slow-script",
              name: "Slow",
              command: "sleep 5",
              timeoutMs: 200,
            },
            {
              scriptId: "counter-script",
              name: "Counter",
              command: "echo tick >> counter.log && wc -l < counter.log",
            },
          ],
        },
        { clientActionId: randomUUID() },
      );
      const updated = projectScriptsUpdateResultSchema.parse(updatedRaw);
      expect(updated.project.quickScripts).toHaveLength(4);

      // Reject missing clientActionId (ADR-0008 write RPC idempotency contract)
      await expect(
        mux.request("project.scripts.run", {
          projectId,
          scriptId: "echo-subdir",
        }),
      ).rejects.toMatchObject({ kotoError: { code: "invalid_request" } });

      // Run valid configured script
      const runRaw = await mux.request(
        "project.scripts.run",
        {
          projectId,
          scriptId: "echo-subdir",
        },
        { clientActionId: randomUUID() },
      );
      const runRes = projectScriptRunResultSchema.parse(runRaw);
      expect(runRes.exitCode).toBe(0);
      expect(runRes.stdout.trim()).toBe("from-subdir");
      expect(runRes.timedOut).toBe(false);

      // Deduplicate retries with the same clientActionId without re-executing the script
      const idempotentActionId = randomUUID();
      const firstCounterRes = projectScriptRunResultSchema.parse(
        await mux.request(
          "project.scripts.run",
          {
            projectId,
            scriptId: "counter-script",
          },
          { clientActionId: idempotentActionId },
        ),
      );
      expect(firstCounterRes.exitCode).toBe(0);
      expect(firstCounterRes.stdout.trim()).toBe("1");

      const retryCounterRes = projectScriptRunResultSchema.parse(
        await mux.request(
          "project.scripts.run",
          {
            projectId,
            scriptId: "counter-script",
          },
          { clientActionId: idempotentActionId },
        ),
      );
      expect(retryCounterRes).toEqual(firstCounterRes);

      // Reject unknown scriptId
      await expect(
        mux.request(
          "project.scripts.run",
          {
            projectId,
            scriptId: "non-existent",
          },
          { clientActionId: randomUUID() },
        ),
      ).rejects.toMatchObject({ kotoError: { code: "not_found" } });

      // Reject path traversal workingDirectory
      await expect(
        mux.request(
          "project.scripts.run",
          {
            projectId,
            scriptId: "escape-attempt",
          },
          { clientActionId: randomUUID() },
        ),
      ).rejects.toMatchObject({ kotoError: { code: "invalid_request" } });

      // Enforce timeout and terminate cleanly
      const slowRaw = await mux.request(
        "project.scripts.run",
        {
          projectId,
          scriptId: "slow-script",
        },
        { clientActionId: randomUUID() },
      );
      const slowRes = projectScriptRunResultSchema.parse(slowRaw);
      expect(slowRes.timedOut).toBe(true);
    } finally {
      await conn.close();
    }
  });

  it("samples machine metrics on-demand when subscribed and stops immediately on unsubscribe or disconnect", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-metrics-"));
    tempDirs.push(root);
    const baseDir = join(root, ".koto");

    let sampleCount = 0;
    const fakeSampler = (): MachineMetricsSnapshot => {
      sampleCount += 1;
      return machineMetricsSnapshotSchema.parse({
        machineId: "machine-test",
        cpuUsagePercent: Math.min(100, 10 + sampleCount * 2),
        cpuCoreCount: 8,
        loadAverage1m: 1.25,
        memoryUsedBytes: 4 * 1024 * 1024 * 1024,
        memoryTotalBytes: 16 * 1024 * 1024 * 1024,
        memoryUsagePercent: 25,
        diskUsedBytes: 100 * 1024 * 1024 * 1024,
        diskTotalBytes: 500 * 1024 * 1024 * 1024,
        diskUsagePercent: 20,
        diskMountPath: "/",
        sampledAt: new Date().toISOString(),
      });
    };

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      metricsIntervalMs: 40,
      metricsAllowUnclampedInterval: true,
      metricsSampler: fakeSampler,
    });
    daemons.push(daemon);
    const discovery = await daemon.start();

    const monitor = daemon.getMetricsMonitor();
    // Zero sampling overhead before any subscriber connects
    await new Promise((r) => setTimeout(r, 120));
    expect(sampleCount).toBe(0);
    expect(monitor.isSampling).toBe(false);
    expect(monitor.subscriberCount).toBe(0);

    const conn1 = await new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
    }).connect();
    const mux1 = conn1.createStreamMux({ heartbeat: { enabled: false } });
    const received1: EphemeralFrame[] = [];
    mux1.onEphemeral((frame) => {
      if (frame.channel === EVENTS_CHANNEL && frame.event === "machine.metrics.updated") {
        received1.push(frame);
      }
    });

    const conn2 = await new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
    }).connect();
    const mux2 = conn2.createStreamMux({ heartbeat: { enabled: false } });
    const received2: EphemeralFrame[] = [];
    mux2.onEphemeral((frame) => {
      if (frame.channel === EVENTS_CHANNEL && frame.event === "machine.metrics.updated") {
        received2.push(frame);
      }
    });

    try {
      // Subscribe client 1 -> starts sampling and returns initialSnapshot
      const sub1 = machineMetricsSubscribeResultSchema.parse(
        await mux1.request("machine.metrics.subscribe", {}),
      );
      expect(sub1.subscribed).toBe(true);
      expect(sub1.activeSubscribers).toBe(1);
      expect(sub1.initialSnapshot).toBeDefined();
      expect(monitor.isSampling).toBe(true);

      await waitFor(() => received1.length >= 2);
      const parsedPayload = machineMetricsSnapshotSchema.parse(received1[0]?.payload);
      expect(parsedPayload.cpuCoreCount).toBe(8);

      // Subscribe client 2 -> activeSubscribers becomes 2
      const sub2 = machineMetricsSubscribeResultSchema.parse(
        await mux2.request("machine.metrics.subscribe", {}),
      );
      expect(sub2.activeSubscribers).toBe(2);
      await waitFor(() => received2.length >= 1);

      // Unsubscribe client 1 -> client 2 still active so timer keeps running
      const unsub1 = machineMetricsUnsubscribeResultSchema.parse(
        await mux1.request("machine.metrics.unsubscribe", {}),
      );
      expect(unsub1.subscribed).toBe(false);
      expect(unsub1.activeSubscribers).toBe(1);
      expect(monitor.isSampling).toBe(true);

      // Disconnect client 2 -> last subscriber gone, timer stops immediately!
      await conn2.close();
      await waitFor(() => monitor.subscriberCount === 0);
      expect(monitor.isSampling).toBe(false);

      const countAfterStop = sampleCount;
      await new Promise((r) => setTimeout(r, 150));
      expect(sampleCount).toBe(countAfterStop);
    } finally {
      await conn1.close();
      await conn2.close();
    }
  });
});
