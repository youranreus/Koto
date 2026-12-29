import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  FORBIDDEN_REMOTE_RPC_METHODS,
  isForbiddenRemoteRpcMethod,
  isProxiableMachineRpcMethod,
  MachineProxyRouter,
  PROXIABLE_MACHINE_RPC_METHODS,
} from "./machine-proxy.ts";
import { HubStore } from "./store.ts";

describe("MachineProxyRouter method gating and session.handoff target resolution", () => {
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

  it("separates FORBIDDEN_REMOTE_RPC_METHODS (machine.config.update) from PROXIABLE_MACHINE_RPC_METHODS", () => {
    expect(FORBIDDEN_REMOTE_RPC_METHODS.has("machine.config.update")).toBe(true);
    expect(PROXIABLE_MACHINE_RPC_METHODS.has("machine.config.update")).toBe(false);
    expect(isForbiddenRemoteRpcMethod("machine.config.update")).toBe(true);
    expect(isProxiableMachineRpcMethod("machine.config.update")).toBe(false);
    expect(isProxiableMachineRpcMethod("project.file.read")).toBe(true);
    expect(isProxiableMachineRpcMethod("harness.usage.read")).toBe(true);
    expect(isProxiableMachineRpcMethod("harness.skills.list")).toBe(true);
    expect(isProxiableMachineRpcMethod("harness.auth.start")).toBe(true);
    expect(isProxiableMachineRpcMethod("harness.auth.poll")).toBe(true);
    expect(isProxiableMachineRpcMethod("harness.auth.cancel")).toBe(true);
    expect(isProxiableMachineRpcMethod("harness.auth.logout")).toBe(true);
    expect(isProxiableMachineRpcMethod("project.files.search")).toBe(true);
    expect(isProxiableMachineRpcMethod("project.image.thumbnail")).toBe(true);
    expect(isProxiableMachineRpcMethod("session.compact")).toBe(true);
    expect(isProxiableMachineRpcMethod("session.handoff")).toBe(true);
  });

  it("resolves targetProjectId and sourceSessionId for transparent session.handoff routing", () => {
    const dir = makeTempDir("koto-proxy-handoff-");
    const store = new HubStore({ dbPath: join(dir, "hub.db") });
    const now = "2026-12-11T12:00:00.000Z";
    const defaultCaps = {
      resumeSession: true,
      loadSession: true,
      listSessions: true,
      cancelTurn: true,
      steerTurn: false,
      requestPermission: true,
      thinkingStream: true,
      planStream: true,
      diffStream: true,
      imageInput: true,
      embeddedContext: true,
      rewindCheckpoint: false,
    };

    try {
      store.upsertProject({
        projectId: "proj-a",
        machineId: "machine-a",
        rootPath: "/Users/dev/a",
        name: "ProjA",
        createdAt: now,
        updatedAt: now,
      });
      store.upsertProject({
        projectId: "proj-b",
        machineId: "machine-b",
        rootPath: "/srv/b",
        name: "ProjB",
        createdAt: now,
        updatedAt: now,
      });
      store.upsertSession({
        sessionId: "sess-a",
        projectId: "proj-a",
        machineId: "machine-a",
        harnessId: "antigravity",
        title: "Source Session",
        cwd: "/Users/dev/a",
        status: "idle",
        runtimeMode: "approval-required",
        interactionMode: "default",
        origin: "user",
        capabilities: defaultCaps,
        sessionSeq: 1,
        queuedTurnCount: 0,
        pendingRuntimeRequestCount: 0,
        harnessLoaded: false,
        createdAt: now,
        updatedAt: now,
        lastActivityAt: now,
      });

      const router = new MachineProxyRouter();

      // When targetProjectId is provided (cross-project/cross-machine handoff), route to targetProjectId's machine
      const byTargetProject = router.resolveTargetMachineId(store, {
        sourceSessionId: "sess-a",
        targetProjectId: "proj-b",
        targetHarnessId: "codex",
      });
      expect(byTargetProject.machineId).toBe("machine-b");
      expect(byTargetProject.forwardedParams).toEqual({
        sourceSessionId: "sess-a",
        targetProjectId: "proj-b",
        targetHarnessId: "codex",
      });

      // When targetProjectId is omitted (same-project harness handoff), fall back to sourceSessionId's machine
      const bySourceSession = router.resolveTargetMachineId(store, {
        sourceSessionId: "sess-a",
        targetHarnessId: "claude-code",
      });
      expect(bySourceSession.machineId).toBe("machine-a");
      expect(bySourceSession.forwardedParams).toEqual({
        sourceSessionId: "sess-a",
        targetHarnessId: "claude-code",
      });
    } finally {
      store.close();
    }
  });
});
