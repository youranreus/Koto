import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CodexHarnessAdapter } from "./harness/codex-adapter.ts";
import { deriveGitProjectMetadata, normalizeGitRemoteUrl } from "./repo-identity.ts";
import { MachineStore } from "./store.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("repoIdentity derivation", () => {
  it("normalizes SSH, SCP, and HTTPS git remotes into canonical repoIdentity", () => {
    expect(normalizeGitRemoteUrl("git@github.com:youranreus/Koto.git")).toBe(
      "github.com/youranreus/Koto",
    );
    expect(normalizeGitRemoteUrl("https://github.com/youranreus/Koto.git")).toBe(
      "github.com/youranreus/Koto",
    );
    expect(normalizeGitRemoteUrl("https://token@GitHub.com/youranreus/Koto/")).toBe(
      "github.com/youranreus/Koto",
    );
    expect(normalizeGitRemoteUrl("ssh://git@gitlab.corp.internal:2222/team/app.git")).toBe(
      "gitlab.corp.internal/team/app",
    );
    expect(normalizeGitRemoteUrl("/local/bare/repo.git")).toBeUndefined();
    expect(normalizeGitRemoteUrl("file:///tmp/repo.git")).toBeUndefined();
  });

  it("derives repoIdentity from a real git repository and handles non-git directories cleanly", () => {
    const repoDir = makeTempDir("koto-git-repo-");
    execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["remote", "add", "origin", "git@github.com:youranreus/Koto.git"], {
      cwd: repoDir,
      stdio: "ignore",
    });

    const gitMeta = deriveGitProjectMetadata(repoDir);
    expect(gitMeta.repoIdentity).toBe("github.com/youranreus/Koto");
    expect(gitMeta.defaultBranch).toBe("main");

    const plainDir = makeTempDir("koto-plain-dir-");
    mkdirSync(join(plainDir, "sub"), { recursive: true });
    const plainMeta = deriveGitProjectMetadata(plainDir);
    expect(plainMeta.repoIdentity).toBeUndefined();
  });
});

describe("MachineStore (machine.db persistence, epochId, machineSeq, retention)", () => {
  it("persists epochId, monotonic machineSeq, projects, and 24h clientActionId idempotency", () => {
    const dir = makeTempDir("koto-store-");
    const dbPath = join(dir, "machine.db");

    const store = new MachineStore({ dbPath, machineId: "machine-1" });
    const initialEpochId = store.getEpochId();
    expect(initialEpochId.length).toBeGreaterThan(0);
    expect(store.getLatestSeq()).toBe(0);

    const reg = store.registerProject({
      rootPath: "/tmp/repo-a",
      name: "Repo A",
      repoIdentity: "github.com/youranreus/repo-a",
      clientActionId: "action-reg-1",
    });
    expect(reg.deduplicated).toBe(false);
    expect(reg.machineSeq).toBe(1);
    expect(reg.project.machineId).toBe("machine-1");
    expect(reg.event?.event).toBe("project.registered");

    // Duplicate clientActionId returns cached outcome without advancing seq
    const regRetry = store.registerProject({
      rootPath: "/tmp/repo-a",
      name: "Repo A",
      clientActionId: "action-reg-1",
    });
    expect(regRetry.deduplicated).toBe(true);
    expect(regRetry.project.projectId).toBe(reg.project.projectId);
    expect(store.getLatestSeq()).toBe(1);

    // Different clientActionId on same rootPath fails with conflict
    expect(() =>
      store.registerProject({
        rootPath: "/tmp/repo-a",
        clientActionId: "action-reg-2",
      }),
    ).toThrow(/already registered/);

    const listed = store.listProjects();
    expect(listed).toHaveLength(1);
    expect(listed[0]?.projectId).toBe(reg.project.projectId);

    // Remove project advances machineSeq
    const rem = store.removeProject({
      projectId: reg.project.projectId,
      clientActionId: "action-rem-1",
    });
    expect(rem.deduplicated).toBe(false);
    expect(rem.machineSeq).toBe(2);
    expect(store.listProjects()).toHaveLength(0);

    const events = store.getEventsAfter(0);
    expect(events.map((e) => [e.seq, e.event])).toEqual([
      [1, "project.registered"],
      [2, "project.removed"],
    ]);

    store.close();

    // Reopen verifies persistence across restarts
    const reopened = new MachineStore({ dbPath, machineId: "machine-1" });
    expect(reopened.getEpochId()).toBe(initialEpochId);
    expect(reopened.getLatestSeq()).toBe(2);
    expect(reopened.getEventsAfter(1).map((e) => e.seq)).toEqual([2]);
    reopened.close();
  });

  it("enforces max count and max age retention policies and supports epoch rotation", () => {
    const dir = makeTempDir("koto-store-prune-");
    const dbPath = join(dir, "machine.db");
    const store = new MachineStore({
      dbPath,
      machineId: "machine-1",
      retentionMaxCount: 5,
      retentionMaxAgeMs: 1_000,
    });

    const baseTime = 1_700_000_000_000;
    for (let i = 1; i <= 8; i += 1) {
      store.appendEvent("project.registered", { n: i }, { nowMs: baseTime + i * 10 });
    }
    expect(store.getLatestSeq()).toBe(8);
    expect(store.getOldestRetainedSeq()).toBe(4);
    expect(store.getEventsAfter(0).map((e) => e.seq)).toEqual([4, 5, 6, 7, 8]);

    // Age-based pruning
    store.pruneEvents(baseTime + 2_000);
    expect(store.getOldestRetainedSeq()).toBeUndefined();
    expect(store.getEventsAfter(0)).toEqual([]);
    // latestSeq never regresses after pruning
    expect(store.getLatestSeq()).toBe(8);

    // Epoch rotation resets seq and epochId
    const oldEpoch = store.getEpochId();
    const newEpoch = store.rotateEpoch();
    expect(newEpoch).not.toBe(oldEpoch);
    expect(store.getLatestSeq()).toBe(0);
    store.close();
  });
});

it("keeps queued context windows independent of session edits and remembers completed windows", () => {
  const store = new MachineStore({ machineId: "local", dbPath: ":memory:" });
  try {
    const project = store.registerProject({ name: "test", rootPath: process.cwd() }).project;
    const settings = {
      runtimeMode: "approval-required",
      interactionMode: "default",
      model: "astra",
      contextWindow: "872000",
    } as const;
    const { sessionId } = store.createSession({
      ...settings,
      projectId: project.projectId,
      cwd: project.rootPath,
      title: "Window",
      harnessId: "codex",
      origin: "user",
      capabilities: new CodexHarnessAdapter().getDefaultCapabilities(),
    }).session;
    const { turn } = store.enqueueSessionTurn({
      ...settings,
      sessionId,
      prompt: "queued",
      queued: true,
    });
    store.updateSession(sessionId, { contextWindow: "default" });
    expect(store.getSession(sessionId)?.contextWindow).toBe("default");
    expect(store.getTurn(turn.turnId)?.contextWindow).toBe("872000");
    expect(store.lastCompletedWindow(sessionId, "astra")).toBe("default");
    store.updateTurn(turn.turnId, { status: "completed", completedAt: new Date().toISOString() });
    expect(store.lastCompletedWindow(sessionId, "astra")).toBe("872000");
  } finally {
    store.close();
  }
});

it("counts the last usage per earlier turn and ignores restore snapshots", () => {
  const store = new MachineStore({ machineId: "local", dbPath: ":memory:" });
  try {
    const project = store.registerProject({ name: "test", rootPath: process.cwd() }).project;
    const { sessionId } = store.createSession({
      projectId: project.projectId,
      cwd: project.rootPath,
      title: "Usage",
      harnessId: "codex",
      runtimeMode: "approval-required",
      interactionMode: "default",
      origin: "user",
      capabilities: new CodexHarnessAdapter().getDefaultCapabilities(),
    }).session;
    const record = (turnId: string, totalTokens: number, scope = "turn") =>
      store.appendSessionEvent(sessionId, "session.telemetry.updated", {
        turnId,
        tokenUsage: { totalTokens, scope },
      });
    record("one", 10);
    record("one", 30);
    record("one", 30);
    record("two", 40);
    record("restore", 900, "context");
    record("three", 50);
    expect(store.previousUsageTotal(sessionId, "three", false)).toBe(70);
    expect(store.previousUsageTotal(sessionId, "three", true)).toBe(40);
  } finally {
    store.close();
  }
});
