import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  AuthorizationLevel,
  CodingSession,
  MachineState,
  Project,
  RuntimeMode,
} from "@koto/protocol";
import { isKotoTransportError } from "@koto/transport";
import { describe, expect, it } from "vitest";
import { HubAppendOnlyAuditLogger } from "../audit-logger.ts";
import type { CrossMachineHandoffOrchestrator } from "../handoff.ts";
import { MachineProxyRouter } from "../machine-proxy.ts";
import { HubStore } from "../store.ts";
import { DispatchEngine } from "./dispatch-engine.ts";

const NOW = "2026-12-24T12:00:00.000Z";
const NOW_MS = Date.parse(NOW);

function createFixture(options?: {
  authorizationLevel?: AuthorizationLevel;
  maxRuntimeMode?: RuntimeMode;
  mindMaxRuntimeMode?: RuntimeMode;
  projectMindMaxRuntimeMode?: RuntimeMode;
  sourceSessionRuntimeMode?: RuntimeMode;
  sourceSessionHarnessId?: "codex" | "cursor";
}) {
  const dir = mkdtempSync(join(tmpdir(), "koto-cursor-dispatch-"));
  const store = new HubStore({ dbPath: join(dir, "hub.sqlite") });
  const audit = new HubAppendOnlyAuditLogger({
    auditDir: join(dir, "audit"),
    side: "hub",
    now: () => NOW_MS,
  });

  const authLevel = options?.authorizationLevel ?? "approve-required";
  const maxRuntimeMode = options?.maxRuntimeMode ?? "full-access";
  const mindMaxRuntimeMode = options?.mindMaxRuntimeMode ?? "auto";

  const machine: MachineState = {
    machineId: "m-1",
    name: "Studio Mac",
    status: "online",
    platform: "darwin",
    arch: "arm64",
    epochId: "epoch-1",
    machineSeq: 1,
    startedAt: NOW,
    localCeiling: authLevel,
    effectiveAuthorizationLevel: authLevel,
    maxRuntimeMode,
    mindMaxRuntimeMode,
    effectiveMindMaxRuntimeMode: mindMaxRuntimeMode,
    allowRemoteTerminal: false,
  };
  const project: Project = {
    machineId: "m-1",
    projectId: "proj-1",
    name: "Koto",
    rootPath: "/repo/koto",
    createdAt: NOW,
    updatedAt: NOW,
    allowMainWorkspaceDispatch: true,
    ...(options?.projectMindMaxRuntimeMode !== undefined
      ? { mindMaxRuntimeMode: options.projectMindMaxRuntimeMode }
      : {}),
  };
  const sourceSession: CodingSession = {
    sessionId: "sess-1",
    machineId: "m-1",
    projectId: "proj-1",
    harnessId: options?.sourceSessionHarnessId ?? "codex",
    title: "Source session",
    cwd: "/repo/koto",
    status: "idle",
    origin: "user",
    sessionSeq: 1,
    queuedTurnCount: 0,
    harnessLoaded: false,
    runtimeMode: options?.sourceSessionRuntimeMode ?? "approval-required",
    interactionMode: "default",
    capabilities: {
      resumeSession: true,
      loadSession: true,
      listSessions: false,
      cancelTurn: true,
      steerTurn: true,
      requestPermission: false,
      thinkingStream: true,
      planStream: true,
      diffStream: false,
      imageInput: true,
      embeddedContext: true,
      rewindCheckpoint: false,
    },
    createdAt: NOW,
    updatedAt: NOW,
    lastActivityAt: NOW,
    pendingRuntimeRequestCount: 0,
  };
  store.upsertMachine(machine, NOW_MS);
  store.upsertProject(project, NOW_MS);
  store.upsertSession(sourceSession, NOW_MS);

  const forwarded: Array<{ method: string; params: unknown }> = [];
  const proxyRouter = new MachineProxyRouter();
  proxyRouter.registerMachine({
    machineId: "m-1",
    connectedAt: NOW,
    status: "online",
    allowRemoteTerminal: false,
    connection: { id: "conn-1", isOpen: () => true } as never,
    mux: {
      state: "open",
      request: async (method: string, params: unknown) => {
        forwarded.push({ method, params });
        if (method === "project.git.status") {
          return {
            epochId: "epoch-1",
            machineSeq: 1,
            isGitRepository: true,
            branch: "main",
            dirty: false,
            changedFilesCount: 0,
            hasUncommittedChanges: false,
            hasUnpushedCommits: false,
          };
        }
        if (method === "session.create") {
          const p = params as { runtimeMode?: RuntimeMode; harnessId?: "cursor" | "codex" };
          const runtimeMode = p.runtimeMode ?? "auto";
          return {
            epochId: "epoch-1",
            machineSeq: 2,
            sessionSeq: 1,
            session: {
              ...sourceSession,
              sessionId: "sess-created",
              harnessId: p.harnessId ?? "cursor",
              runtimeMode,
            },
            turn: {
              turnId: "turn-1",
              sessionId: "sess-created",
              prompt: "go",
              status: "running",
              runtimeMode,
              interactionMode: "default",
              createdAt: NOW,
              updatedAt: NOW,
            },
          };
        }
        throw new Error(`Unexpected RPC ${method}`);
      },
    } as never,
  });

  const handoffCalls: unknown[] = [];
  const handoffOrchestrator = {
    executeHandoff: async (input: unknown) => {
      handoffCalls.push(input);
      return {
        targetSession: {
          ...sourceSession,
          sessionId: "sess-handed",
          harnessId: "cursor",
          runtimeMode: "auto",
        },
        brief: {
          briefId: "b-1",
          sourceMachineId: "m-1",
          sourceSessionId: "sess-1",
          sourceTitle: "Source session",
          sourceHarnessId: "codex",
          sourceCwd: "/repo/koto",
          targetHarnessId: "cursor",
          renderedPrompt: "handoff",
          workspace: { isDirty: false, changedFilesCount: 0 },
          createdAt: NOW,
        },
        lineage: {
          parentMachineId: "m-1",
          parentProjectId: "proj-1",
          parentSessionId: "sess-1",
          childMachineId: "m-1",
          childProjectId: "proj-1",
          childSessionId: "sess-handed",
          createdAt: NOW,
        },
      };
    },
  } as unknown as CrossMachineHandoffOrchestrator;

  const engine = new DispatchEngine({
    store,
    proxyRouter,
    handoffOrchestrator,
    audit,
    now: () => NOW_MS,
    onBroadcastEvent: () => {},
  });

  return {
    dir,
    store,
    engine,
    forwarded,
    handoffCalls,
    cleanup: () => {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

describe("Hub Mind Dispatch for Grok Build (cursor)", () => {
  it("defaults omitted runtimeMode to auto when effective Mind ceiling permits auto", async () => {
    const fx = createFixture({
      authorizationLevel: "approve-required",
      mindMaxRuntimeMode: "full-access",
    });
    try {
      const res = await fx.engine.requestCreateCodingSession({
        projectId: "proj-1",
        harnessId: "cursor",
        prompt: "Build feature",
        useMainWorkspace: true,
        sourceMindSessionId: "mind-1",
      });
      expect(res.status).toBe("pending_approval");
      expect(res.proposal?.requestedRuntimeMode).toBe("auto");
      expect(res.proposal?.targetHarnessId).toBe("cursor");
    } finally {
      fx.cleanup();
    }
  });

  it("auto-dispatches cursor with default runtimeMode=auto when ceiling is auto", async () => {
    const fx = createFixture({
      authorizationLevel: "auto-dispatch",
      mindMaxRuntimeMode: "auto",
    });
    try {
      const res = await fx.engine.requestCreateCodingSession({
        projectId: "proj-1",
        harnessId: "cursor",
        prompt: "Build feature",
        useMainWorkspace: true,
        sourceMindSessionId: "mind-1",
        sourceMindTurnId: "mind-turn-1",
      });
      expect(res.status).toBe("dispatched");
      const createCall = fx.forwarded.find((c) => c.method === "session.create");
      expect((createCall?.params as { runtimeMode?: string })?.runtimeMode).toBe("auto");
    } finally {
      fx.cleanup();
    }
  });

  it("rejects cursor create with clear Chinese error when effective Mind ceiling is below auto", async () => {
    const fx = createFixture({
      authorizationLevel: "approve-required",
      mindMaxRuntimeMode: "auto-accept-edits",
    });
    try {
      let caught: unknown;
      try {
        await fx.engine.requestCreateCodingSession({
          projectId: "proj-1",
          harnessId: "cursor",
          prompt: "Build feature",
          useMainWorkspace: true,
          sourceMindSessionId: "mind-1",
        });
      } catch (err) {
        caught = err;
      }
      expect(isKotoTransportError(caught)).toBe(true);
      expect((caught as Error).message).toContain(
        "当前设备或项目的权限上限低于自动执行，无法使用 Grok Build",
      );
    } finally {
      fx.cleanup();
    }
  });

  it("defaults omitted runtimeMode to auto on handoff to cursor and rejects when ceiling is below auto", async () => {
    const fxAllowed = createFixture({
      authorizationLevel: "approve-required",
      mindMaxRuntimeMode: "auto",
    });
    try {
      const res = await fxAllowed.engine.requestHandoffCodingSession({
        sourceSessionId: "sess-1",
        targetProjectId: "proj-1",
        targetHarnessId: "cursor",
        useMainWorkspace: true,
        sourceMindSessionId: "mind-1",
      });
      expect(res.status).toBe("pending_approval");
      expect(res.proposal?.requestedRuntimeMode).toBe("auto");
    } finally {
      fxAllowed.cleanup();
    }

    const fxBlocked = createFixture({
      authorizationLevel: "approve-required",
      mindMaxRuntimeMode: "approval-required",
    });
    try {
      await expect(
        fxBlocked.engine.requestHandoffCodingSession({
          sourceSessionId: "sess-1",
          targetProjectId: "proj-1",
          targetHarnessId: "cursor",
          useMainWorkspace: true,
          sourceMindSessionId: "mind-1",
        }),
      ).rejects.toThrow("当前设备或项目的权限上限低于自动执行，无法使用 Grok Build");
    } finally {
      fxBlocked.cleanup();
    }
  });

  it("rejects approving a cursor proposal if selected runtimeMode is unsupported or ceiling tightened below auto", async () => {
    const fx = createFixture({
      authorizationLevel: "approve-required",
      mindMaxRuntimeMode: "auto",
    });
    try {
      const created = await fx.engine.requestCreateCodingSession({
        projectId: "proj-1",
        harnessId: "cursor",
        prompt: "Build feature",
        useMainWorkspace: true,
        sourceMindSessionId: "mind-1",
      });
      const proposalId = created.proposalId;
      expect(proposalId).toBeDefined();
      if (!proposalId) throw new Error("expected proposalId");

      // Explicit unsupported runtimeMode on approval must fail
      await expect(
        fx.engine.respondProposal(
          { proposalId, decision: "approve", runtimeMode: "approval-required" },
          "dev-1",
          "act-1",
        ),
      ).rejects.toThrow("Grok Build");

      // Tightening machine ceiling below auto must block approval instead of clamping to approval-required
      const existingMachine = fx.store.getMachine("m-1");
      if (!existingMachine) throw new Error("expected machine");
      fx.store.upsertMachine(
        {
          ...existingMachine,
          mindMaxRuntimeMode: "approval-required",
          effectiveMindMaxRuntimeMode: "approval-required",
        },
        NOW_MS + 1000,
      );
      await expect(
        fx.engine.respondProposal({ proposalId, decision: "approve" }, "dev-1", "act-2"),
      ).rejects.toThrow("当前设备或项目的权限上限低于自动执行，无法使用 Grok Build");
    } finally {
      fx.cleanup();
    }
  });
});
