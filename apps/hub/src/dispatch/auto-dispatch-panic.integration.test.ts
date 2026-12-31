import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AuditLogEntry,
  type AuthorizationLevel,
  auditLogEntrySchema,
  type EventFrame,
  type HarnessId,
  panicClearResultSchema,
  panicStatusResultSchema,
  panicTriggerResultSchema,
  projectPolicyUpdateResultSchema,
  projectRegisterResultSchema,
  sessionCancelResultSchema,
  sessionCreateResultSchema,
} from "@koto/protocol";
import { LocalLoopbackAdapter, type StreamMux, WssOutboundAdapter } from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { runMachineCli } from "../../../machine/src/cli.ts";
import { MachineDaemon } from "../../../machine/src/daemon.ts";
import type {
  HarnessAdapter,
  HarnessCreateSessionInput,
  HarnessPromptCallbacks,
  HarnessResumeSessionInput,
} from "../../../machine/src/harness/adapter.ts";
import { enrollMachineWithHub } from "../../../machine/src/hub-credentials.ts";
import { verifyAuditLogFile } from "../audit-logger.ts";
import { startTestMcp } from "../context/test-helpers/mcp-http.ts";
import { HubDaemon } from "../daemon.ts";

function initTempGitRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "koto@example.com"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Koto Test"], { cwd: dir, stdio: "ignore" });
  writeFileSync(join(dir, "README.md"), "# Koto Auto-Dispatch & Panic E2E\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: dir, stdio: "ignore" });
}

interface ControlledRun {
  readonly sessionId: string;
  readonly resolve: (stopReason?: string) => void;
}

function createControllableStubAdapter(harnessId: HarnessId): {
  readonly adapter: HarnessAdapter;
  readonly activeRuns: Map<string, ControlledRun>;
  readonly cancelledSessionIds: string[];
} {
  const loaded = new Set<string>();
  const activeRuns = new Map<string, ControlledRun>();
  const cancelledSessionIds: string[] = [];

  const adapter: HarnessAdapter = {
    harnessId,
    getDefaultCapabilities: () => ({
      resumeSession: true,
      loadSession: false,
      listSessions: false,
      cancelTurn: true,
      steerTurn: false,
      requestPermission: false,
      thinkingStream: false,
      planStream: false,
      diffStream: false,
      imageInput: false,
      embeddedContext: false,
      rewindCheckpoint: false,
    }),
    async createSession(input: HarnessCreateSessionInput) {
      loaded.add(input.sessionId);
      return {
        harnessId,
        harnessSessionId: `hs-${harnessId}-${input.sessionId}`,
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
    async prompt(input, callbacks: HarnessPromptCallbacks) {
      if (input.prompt.includes("[HOLD]")) {
        callbacks.onTextDelta("running...");
        return await new Promise<{ stopReason: string }>((resolvePromise) => {
          activeRuns.set(input.sessionId, {
            sessionId: input.sessionId,
            resolve: (stopReason = "end_turn") => {
              activeRuns.delete(input.sessionId);
              resolvePromise({ stopReason });
            },
          });
        });
      }
      callbacks.onTextDelta(`completed:${input.prompt}`);
      return { stopReason: "end_turn" };
    },
    async cancel(sessionId: string) {
      cancelledSessionIds.push(sessionId);
      const running = activeRuns.get(sessionId);
      if (running !== undefined) {
        running.resolve("cancelled");
      }
    },
    async unloadSession(sessionId: string) {
      loaded.delete(sessionId);
    },
    isSessionLoaded(sessionId: string) {
      return loaded.has(sessionId);
    },
    async dispose() {
      for (const running of activeRuns.values()) {
        running.resolve("cancelled");
      }
      activeRuns.clear();
      loaded.clear();
    },
  };

  return { adapter, activeRuns, cancelledSessionIds };
}

async function waitFor<T>(
  predicate: () => T | null | undefined | false,
  timeoutMs = 6_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) {
      return val;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error("Timed out waiting for condition");
}

function readAllAuditEntries(auditDir: string): AuditLogEntry[] {
  if (!existsSync(auditDir)) {
    return [];
  }
  const files = readdirSync(auditDir)
    .filter((f) => f.endsWith(".jsonl"))
    .sort();
  const entries: AuditLogEntry[] = [];
  for (const file of files) {
    const fullPath = join(auditDir, file);
    const verified = verifyAuditLogFile(fullPath);
    expect(verified.valid, `Audit hash chain invalid in ${file}: ${verified.error ?? ""}`).toBe(
      true,
    );
    for (const rawLine of readFileSync(fullPath, "utf8").split("\n")) {
      const trimmed = rawLine.trim();
      if (trimmed.length === 0) {
        continue;
      }
      entries.push(auditLogEntrySchema.parse(JSON.parse(trimmed)));
    }
  }
  return entries;
}

interface McpCallResponse {
  readonly result?: {
    readonly isError?: boolean;
    readonly structuredContent?: Record<string, unknown>;
  };
}

function getStructured<T>(res: McpCallResponse): T {
  return res.result?.structuredContent as T;
}

function createBufferIo() {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdout: {
        write(chunk: string) {
          stdout += chunk;
          return true;
        },
      },
      stderr: {
        write(chunk: string) {
          stderr += chunk;
          return true;
        },
      },
      env: {},
    },
    getStdout: () => stdout,
    getStderr: () => stderr,
  };
}

describe("End-to-end auto-dispatch 4 forced guardrails, non-recursive completion, two-level Panic Stop, and offline CLI convergence (#53)", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn !== undefined) {
        await fn();
      }
    }
  });

  async function spawnEnrolledMachine(options: {
    readonly hub: HubDaemon;
    readonly root: string;
    readonly label: string;
    readonly localCeiling: AuthorizationLevel;
    readonly allowMainWorkspaceDispatch?: boolean;
  }) {
    const machineBaseDir = join(options.root, `machine-${options.label}`);
    const repoDir = join(options.root, `repo-${options.label}`);
    initTempGitRepo(repoDir);

    mkdirSync(join(machineBaseDir, "userdata"), { recursive: true, mode: 0o700 });
    writeFileSync(
      join(machineBaseDir, "userdata", "config.json"),
      JSON.stringify(
        {
          name: `Machine ${options.label}`,
          localCeiling: options.localCeiling,
          maxRuntimeMode: "full-access",
          mindMaxRuntimeMode: "auto-accept-edits",
          allowRemoteTerminal: false,
          loopbackPort: 0,
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );

    const issued = options.hub.issueLocalEnrollCode({ role: "machine", label: options.label });
    const enrolled = await enrollMachineWithHub({
      enrollUri: issued.enrollUri,
      baseDir: machineBaseDir,
      deviceName: `Machine ${options.label}`,
    });

    const codex = createControllableStubAdapter("codex");
    const claude = createControllableStubAdapter("claude");
    const startDaemon = async () => {
      const daemon = new MachineDaemon({
        baseDir: machineBaseDir,
        port: 0,
        autoConnectHub: true,
        autoProbeHarnessesOnStart: false,
        harnessAdapters: new Map<HarnessId, HarnessAdapter>([
          ["codex", codex.adapter],
          ["claude", claude.adapter],
        ]),
        hubBackoff: {
          initialDelayMs: 30,
          maxDelayMs: 120,
          multiplier: 1.5,
          jitterRatio: 0,
        },
      });
      const discovery = await daemon.start();
      return { daemon, discovery };
    };

    const { daemon, discovery } = await startDaemon();
    let activeDaemon: MachineDaemon | null = daemon;
    cleanups.push(async () => {
      if (activeDaemon !== null) {
        await activeDaemon.shutdown({ drainTimeoutMs: 1_500 });
        activeDaemon = null;
      }
    });
    await daemon.getHubSyncClient()?.waitForSynced(5_000);

    // Register Project over local loopback
    const localAdapter = new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
      handshake: { role: "client", capabilities: ["stream-mux"] },
    });
    const localConn = await localAdapter.connect();
    const localMux = localConn.createStreamMux({ heartbeat: { enabled: false } });
    await localMux.request(
      "machine.policy.update",
      { authorizationLevel: options.localCeiling, mindMaxRuntimeMode: "auto-accept-edits" },
      { clientActionId: "initial-machine-grant" },
    );
    const reg = projectRegisterResultSchema.parse(
      await localMux.request(
        "project.register",
        {
          rootPath: repoDir,
          name: `Project ${options.label}`,
          ...(options.allowMainWorkspaceDispatch !== undefined
            ? { allowMainWorkspaceDispatch: options.allowMainWorkspaceDispatch }
            : {}),
        },
        { clientActionId: `act-reg-${options.label}` },
      ),
    );
    localMux.close();
    localConn.close();

    await waitFor(() => options.hub.getStore().getProject(reg.project.projectId));

    return {
      machineId: enrolled.machineId,
      machineBaseDir,
      repoDir,
      projectId: reg.project.projectId,
      codex,
      claude,
      getDaemon: () => activeDaemon,
      stopDaemon: async () => {
        if (activeDaemon !== null) {
          await activeDaemon.shutdown({ drainTimeoutMs: 1_500 });
          activeDaemon = null;
        }
      },
      restartDaemon: async () => {
        if (activeDaemon !== null) {
          await activeDaemon.shutdown({ drainTimeoutMs: 1_500 });
          activeDaemon = null;
        }
        const next = await startDaemon();
        activeDaemon = next.daemon;
        return next;
      },
    };
  }

  async function startHub(
    root: string,
    port = 0,
    extraOptions?: {
      readonly resolveActiveMindTurnId?: (mindSessionId: string) => string | undefined;
    },
  ) {
    const hubDataDir = join(root, "hub-data");
    const hub = new HubDaemon({
      dataDir: hubDataDir,
      host: "127.0.0.1",
      port,
      dispatchProposalTtlMs: 900_000,
      ...(extraOptions?.resolveActiveMindTurnId !== undefined
        ? { resolveActiveMindTurnId: extraOptions.resolveActiveMindTurnId }
        : {}),
    });
    const info = await hub.start();
    let stopped = false;
    cleanups.push(async () => {
      if (!stopped) {
        await hub.shutdown({ drainTimeoutMs: 1_500 });
        stopped = true;
      }
    });

    const loopback = await startTestMcp(hub);
    expect(loopback).not.toBeNull();
    if (loopback === null) {
      throw new Error("Missing Hub internal loopback info");
    }

    const mcpCall = async (
      method: string,
      params?: Record<string, unknown>,
    ): Promise<McpCallResponse> => {
      const res = await fetch(loopback.mcpUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${loopback.authToken}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: Math.floor(Math.random() * 1_000_000),
          method,
          ...(params !== undefined ? { params } : {}),
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as McpCallResponse;
    };

    const getSituation = async () => {
      const res = await fetch(loopback.contextUrl, {
        headers: { authorization: `Bearer ${loopback.authToken}` },
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        panic: { globalActive: boolean; globalReason?: string; lockedMachineIds: string[] };
        dispatchProposals: { pendingCount: number };
      };
    };

    const connectClient = async (name: string) => {
      const issued = hub.issueLocalEnrollCode({ role: "client", label: name });
      const enrollRes = await fetch(`${info.httpUrl}/api/v1/enroll`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: issued.code,
          role: "client",
          deviceName: name,
          platform: "darwin",
          arch: "arm64",
        }),
      });
      expect(enrollRes.status).toBe(200);
      const enrolled = (await enrollRes.json()) as {
        deviceId: string;
        credential: string;
        wsUrl: string;
      };

      const adapter = new WssOutboundAdapter({
        url: enrolled.wsUrl,
        allowInsecureLoopbackWs: true,
        role: "client",
        deviceId: enrolled.deviceId,
        token: enrolled.credential,
        capabilities: ["stream-mux", "hub-events"],
        autoReconnect: false,
      });
      const events: EventFrame[] = [];
      let muxRef: StreamMux | null = null;
      const connected = new Promise<StreamMux>((resolveConnect, rejectConnect) => {
        adapter.onConnect((conn) => {
          const mux = conn.createStreamMux({ heartbeat: { enabled: false } });
          muxRef = mux;
          mux.onEvent((frame) => {
            events.push(frame);
          });
          resolveConnect(mux);
        });
        adapter.onStateChange((state, err) => {
          if (state === "closed" && muxRef === null) {
            rejectConnect(err ?? new Error("Client failed to connect"));
          }
        });
      });
      adapter.start();
      const mux = await connected;
      await mux.subscribe({
        id: `sub-events-${name}`,
        channel: "events",
        epochId: hub.getStore().getEpochId(),
        afterSeq: hub.getStore().getLatestSeq(),
      });
      cleanups.push(async () => {
        mux.close();
        await adapter.close();
      });
      return { deviceId: enrolled.deviceId, mux, events };
    };

    return {
      hub,
      info,
      hubDataDir,
      mcpCall,
      getSituation,
      connectClient,
      stop: async () => {
        if (!stopped) {
          await hub.shutdown({ drainTimeoutMs: 1_500 });
          stopped = true;
        }
      },
    };
  }

  it("inherits device grants only on replacement and cancels stale approvals without interrupting work", async () => {
    const root = mkdtempSync(join(tmpdir(), "mind-grant-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const { hub, info, connectClient } = await startHub(root);
    const a = await spawnEnrolledMachine({
      root,
      hub,
      label: "A",
      localCeiling: "auto-dispatch",
      allowMainWorkspaceDispatch: true,
    });
    const b = await spawnEnrolledMachine({ root, hub, label: "B", localCeiling: "context-only" });
    const { mux } = await connectClient("owner");
    async function pair() {
      const ws = new WebSocket(`${info.httpUrl.replace(/^http/, "ws")}/mind`);
      cleanups.push(() => ws.close());
      await new Promise((resolve) => (ws.onopen = resolve));
      async function next() {
        return new Promise<Record<string, string>>(
          (resolve) => (ws.onmessage = (e) => resolve(JSON.parse(e.data))),
        );
      }
      const { code } = (await mux.request("mind.binding.pair", {})) as { code: string };
      const ready = next();
      ws.send(
        JSON.stringify({
          type: "pair",
          code,
          adapter: "demo",
          capabilities: ["context", "dispatch"],
        }),
      );
      const { sessionId, bindingId } = await ready;
      if (!sessionId || !bindingId) throw Error("No binding");
      const prompt = next();
      await mux.request(
        "mind.session.send",
        { sessionId, text: "test" },
        { clientActionId: crypto.randomUUID() },
      );
      const { turnId } = await prompt;
      async function call(
        projectId: string,
        requestId: string = crypto.randomUUID(),
        name = "create_coding_session",
        args: Record<string, unknown> = {},
        trusted: boolean | "missing" = false,
      ) {
        const response = next();
        ws.send(
          JSON.stringify({
            type: "tool",
            requestId,
            name,
            arguments: {
              projectId,
              prompt: "[HOLD]",
              useMainWorkspace: true,
              harnessId: "codex",
              ...args,
            },
            source: trusted
              ? {
                  kind: "trusted",
                  senderId: "owner",
                  channel: "chat",
                  turnId: trusted === "missing" ? undefined : "external",
                }
              : { kind: "koto", sessionId, turnId },
          }),
        );
        return (await response) as McpCallResponse;
      }
      return { bindingId, call };
    }
    const old = await pair();
    const run = await old.call(a.projectId, "job");
    expect(run.result?.structuredContent).toMatchObject({ status: "dispatched" });
    expect(await old.call(a.projectId, "job")).toEqual(run);
    await waitFor(() => a.codex.activeRuns.size === 1 || undefined);
    const {
      session: { sessionId },
    } = getStructured<{ session: { sessionId: string } }>(run);
    for (const name of [
      "koto_list_machines",
      "koto_list_projects",
      "koto_search_sessions",
      "koto_get_session_transcript",
      "koto_get_session_diff_summary",
      "koto_read_project_file",
      "koto_get_project_git_status",
    ]) {
      const res = await old.call(a.projectId, name, name, { sessionId, path: "README.md" });
      expect(res.result?.isError, JSON.stringify(res)).toBe(false);
    }
    const current = await pair();
    expect((await current.call(a.projectId)).result?.structuredContent).toMatchObject({
      status: "dispatched",
    });
    await waitFor(() => a.codex.activeRuns.size === 2 || undefined);
    await mux.request("mind.binding.update", {
      bindingId: current.bindingId,
      trustedChannels: true,
    });
    for (let index = 0; index < 4; index++) {
      const response = await current.call(
        a.projectId,
        undefined,
        undefined,
        { sourceMindTurnId: crypto.randomUUID() },
        true,
      );
      expect(response.result?.structuredContent).toMatchObject({
        status: index === 3 ? "pending_approval" : "dispatched",
      });
    }
    const unknownTurn = await current.call(a.projectId, undefined, undefined, {}, "missing");
    expect(unknownTurn.result?.structuredContent).toMatchObject({ status: "pending_approval" });
    await waitFor(() => a.codex.activeRuns.size === 5 || undefined);
    expect((await current.call(b.projectId)).result?.isError).toBe(true);
    expect(
      (await current.call(b.projectId, "git", "koto_get_project_git_status")).result?.isError,
    ).toBe(true);
    await mux.request(
      "project.policy.update",
      { machineId: a.machineId, projectId: a.projectId, authorizationLevel: "approve-required" },
      { clientActionId: "tighten" },
    );
    const trust = await mux.request("mind.binding.update", {
      bindingId: current.bindingId,
      trustedChannels: true,
    });
    expect(trust).toMatchObject({
      grants: expect.arrayContaining([
        expect.objectContaining({ projectId: a.projectId, authorizationLevel: "approve-required" }),
      ]),
    });
    for (const name of [
      "continue_coding_session",
      "handoff_coding_session",
      "interrupt_coding_session",
    ]) {
      const res = await current.call(
        a.projectId,
        name,
        name,
        {
          sessionId,
          sourceSessionId: sessionId,
          targetProjectId: a.projectId,
          targetHarnessId: "claude",
        },
        true,
      );
      expect(res.result?.structuredContent, JSON.stringify(res)).toMatchObject({
        status: "pending_approval",
      });
    }
    const pending = await current.call(a.projectId);
    expect(pending.result?.structuredContent).toMatchObject({ status: "pending_approval" });
    const proposalId = String(pending.result?.structuredContent?.proposalId);
    await mux.request("mind.binding.disconnect", { bindingId: current.bindingId });
    const fresh = await pair();
    expect((await fresh.call(a.projectId)).result?.isError).toBe(true);
    expect(await mux.request("dispatch.proposal.get", { proposalId })).toMatchObject({
      proposal: { status: "cancelled" },
    });
    await expect(
      mux.request(
        "dispatch.proposal.respond",
        { proposalId, decision: "approve" },
        { clientActionId: "late" },
      ),
    ).rejects.toThrow();
    await mux.request("mind.binding.update", {
      bindingId: fresh.bindingId,
      machineId: a.machineId,
      enabled: true,
    });
    expect((await fresh.call(a.projectId)).result?.structuredContent).toMatchObject({
      status: "pending_approval",
    });
    expect(a.codex.activeRuns.size).toBe(5);
    expect(b.codex.activeRuns.size).toBe(0);
  });
  it("enforces all 4 auto-dispatch forced guardrails end-to-end: Worktree preferred, no human session auto-interrupt, per-turn <= 3 cap, non-recursive remote completion, and offline immediate rejection", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-auto-dispatch-4guardrails-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));

    const hubCtx = await startHub(root);
    const machine = await spawnEnrolledMachine({
      hub: hubCtx.hub,
      root,
      label: "alpha",
      localCeiling: "auto-dispatch",
      allowMainWorkspaceDispatch: false,
    });
    const client = await hubCtx.connectClient("KotoMac");

    // ---- Guardrail #1: Managed Worktree preferred (main workspace downgrades to Dispatch Proposal) ----
    const mainCreateRes = await hubCtx.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: machine.projectId,
        harnessId: "codex",
        prompt: "Write directly to main without permission",
        sourceMindSessionId: "mind-g1",
        sourceMindTurnId: "mind-turn-g1",
      },
    });
    expect(mainCreateRes.result?.isError).toBe(false);
    const mainCreateBody = getStructured<{
      status: string;
      proposalId: string;
      proposal: { status: string; reason: string };
    }>(mainCreateRes);
    expect(mainCreateBody.status).toBe("pending_approval");
    expect(mainCreateBody.proposal.status).toBe("pending");
    expect(mainCreateBody.proposal.reason).toBe("guardrail_main_workspace_requires_approval");

    // Auto-dispatch create_coding_session WITH managed Git Worktree SUCCEEDS directly without approval!
    const wtCreateRes = await hubCtx.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: machine.projectId,
        harnessId: "codex",
        title: "Auto Worktree Fix",
        prompt: "Implement feature inside managed worktree",
        createWorktree: { branch: "koto/auto-wt-1" },
        sourceMindSessionId: "mind-g1",
        sourceMindTurnId: "mind-turn-g1",
      },
    });
    expect(wtCreateRes.result?.isError).toBe(false);
    const wtCreateBody = getStructured<{
      status: string;
      session: { sessionId: string; worktreeId?: string; origin: string };
      turn?: { turnId: string };
    }>(wtCreateRes);
    expect(wtCreateBody.status).toBe("dispatched");
    expect(wtCreateBody.session.origin).toBe("mind");
    expect(wtCreateBody.session.worktreeId).toBeDefined();
    const mindSessionId = wtCreateBody.session.sessionId;

    // Wait for remote Coding Session turn to complete & sync back to Hub — verify NON-RECURSIVE completion!
    await waitFor(() => {
      const t = hubCtx.hub.getStore().getSessionTranscript({ sessionId: mindSessionId, limit: 20 });
      return t.entries.some((e) =>
        e.text?.includes("completed:Implement feature inside managed worktree"),
      );
    });
    const sessionCountBeforeWait = hubCtx.hub.getStore().listSessions({}).sessions.length;
    const proposalsBeforeWait = hubCtx.hub.getStore().listDispatchProposals({}).totalCount;
    await new Promise((r) => setTimeout(r, 150));
    // Remote completion MUST only index context events — zero recursive Mind turns, zero new sessions/proposals!
    expect(hubCtx.hub.getStore().listSessions({}).sessions.length).toBe(sessionCountBeforeWait);
    expect(hubCtx.hub.getStore().listDispatchProposals({}).totalCount).toBe(proposalsBeforeWait);

    // Guardrail #1 on Handoff: explicit useMainWorkspace=true without allowMainWorkspaceDispatch -> downgrades to Proposal!
    const mainHandoffRes = await hubCtx.mcpCall("tools/call", {
      name: "handoff_coding_session",
      arguments: {
        sourceSessionId: mindSessionId,
        targetProjectId: machine.projectId,
        targetHarnessId: "claude",
        useMainWorkspace: true,
        note: "Handoff into main workspace",
        sourceMindSessionId: "mind-g1",
        sourceMindTurnId: "mind-turn-g1",
      },
    });
    expect(mainHandoffRes.result?.isError).toBe(false);
    const mainHandoffBody = getStructured<{ status: string; proposal: { reason: string } }>(
      mainHandoffRes,
    );
    expect(mainHandoffBody.status).toBe("pending_approval");
    expect(mainHandoffBody.proposal.reason).toBe("guardrail_main_workspace_requires_approval");

    // Guardrail #1 PASS on Handoff with managed Worktree -> auto-dispatches directly!
    const wtHandoffRes = await hubCtx.mcpCall("tools/call", {
      name: "handoff_coding_session",
      arguments: {
        sourceSessionId: mindSessionId,
        targetProjectId: machine.projectId,
        targetHarnessId: "claude",
        createWorktree: { branch: "koto/auto-handoff-wt" },
        autoStartTurn: false,
        note: "Handoff into fresh managed worktree",
        sourceMindSessionId: "mind-g1",
        sourceMindTurnId: "mind-turn-g1",
      },
    });
    expect(wtHandoffRes.result?.isError).toBe(false);
    const wtHandoffBody = getStructured<{
      status: string;
      session: { sessionId: string; worktreeId?: string; origin: string };
    }>(wtHandoffRes);
    expect(wtHandoffBody.status).toBe("dispatched");
    expect(wtHandoffBody.session.worktreeId).toBeDefined();

    // Explicitly allow main workspace dispatch on Project -> main workspace create now auto-dispatches!
    const policyRes = projectPolicyUpdateResultSchema.parse(
      await client.mux.request(
        "project.policy.update",
        {
          machineId: machine.machineId,
          projectId: machine.projectId,
          allowMainWorkspaceDispatch: true,
        },
        { clientActionId: "act-allow-main-ws" },
      ),
    );
    expect(policyRes.project.allowMainWorkspaceDispatch).toBe(true);

    const allowedMainCreate = await hubCtx.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: machine.projectId,
        harnessId: "codex",
        prompt: "Now main workspace auto-dispatch is allowed",
        useMainWorkspace: true,
        sourceMindSessionId: "mind-g1-main-ok",
        sourceMindTurnId: "mind-turn-main-ok",
      },
    });
    expect(allowedMainCreate.result?.isError).toBe(false);
    expect(getStructured<{ status: string }>(allowedMainCreate).status).toBe("dispatched");

    // ---- Guardrail #2: Never auto-interrupt human (origin: user) sessions ----
    const humanSession = sessionCreateResultSchema.parse(
      await client.mux.request(
        "session.create",
        {
          machineId: machine.machineId,
          projectId: machine.projectId,
          harnessId: "codex",
          title: "Human Active Work",
          origin: "user",
          prompt: "[HOLD] human coding in progress",
        },
        { clientActionId: "act-human-g2" },
      ),
    );
    await waitFor(() => machine.codex.activeRuns.has(humanSession.session.sessionId));
    await waitFor(() => hubCtx.hub.getStore().getSession(humanSession.session.sessionId));

    // Attempting to auto-interrupt human session -> downgraded to Dispatch Proposal!
    const intHumanRes = await hubCtx.mcpCall("tools/call", {
      name: "interrupt_coding_session",
      arguments: {
        sessionId: humanSession.session.sessionId,
        reason: "Mind wants to interrupt human",
        sourceMindSessionId: "mind-g2",
        sourceMindTurnId: "mind-turn-g2",
      },
    });
    expect(intHumanRes.result?.isError).toBe(false);
    const intHumanBody = getStructured<{ status: string; proposal: { reason: string } }>(
      intHumanRes,
    );
    expect(intHumanBody.status).toBe("pending_approval");
    expect(intHumanBody.proposal.reason).toBe(
      "guardrail_human_session_interrupt_requires_approval",
    );
    expect(machine.codex.activeRuns.has(humanSession.session.sessionId)).toBe(true);

    // Auto-interrupting an active origin: "mind" session SUCCEEDS directly!
    const activeMindSess = await hubCtx.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: machine.projectId,
        harnessId: "codex",
        prompt: "[HOLD] long Mind run",
        createWorktree: { branch: "koto/auto-int-mind" },
        sourceMindSessionId: "mind-g2",
        sourceMindTurnId: "mind-turn-g2",
      },
    });
    const activeMindId = getStructured<{ session: { sessionId: string } }>(activeMindSess).session
      .sessionId;
    await waitFor(() => machine.codex.activeRuns.has(activeMindId));
    await waitFor(() => hubCtx.hub.getStore().getSession(activeMindId));

    const intMindRes = await hubCtx.mcpCall("tools/call", {
      name: "interrupt_coding_session",
      arguments: {
        sessionId: activeMindId,
        reason: "Mind cancels its own run",
        sourceMindSessionId: "mind-g2",
        sourceMindTurnId: "mind-turn-g2",
      },
    });
    expect(intMindRes.result?.isError).toBe(false);
    expect(getStructured<{ status: string; cancelled: boolean }>(intMindRes)).toMatchObject({
      status: "dispatched",
      cancelled: true,
    });
    await waitFor(() => !machine.codex.activeRuns.has(activeMindId));

    // ---- Guardrail #3: Per-Mind-turn auto-dispatch cap <= 3 (4th attempt intercepted & downgraded!) ----
    for (let i = 1; i <= 3; i += 1) {
      const res = await hubCtx.mcpCall("tools/call", {
        name: "continue_coding_session",
        arguments: {
          sessionId: mindSessionId,
          prompt: `Turn cap dispatch #${i}`,
          sourceMindSessionId: "mind-cap-session",
          sourceMindTurnId: "turn-cap-A",
        },
      });
      expect(res.result?.isError).toBe(false);
      expect(getStructured<{ status: string }>(res).status).toBe("dispatched");
    }

    // 4th auto-dispatch in the SAME Mind turn ("turn-cap-A") MUST be intercepted & downgraded to Dispatch Proposal!
    const fourthRes = await hubCtx.mcpCall("tools/call", {
      name: "continue_coding_session",
      arguments: {
        sessionId: mindSessionId,
        prompt: "Turn cap dispatch #4 MUST be intercepted",
        sourceMindSessionId: "mind-cap-session",
        sourceMindTurnId: "turn-cap-A",
      },
    });
    expect(fourthRes.result?.isError).toBe(false);
    const fourthBody = getStructured<{ status: string; proposal: { reason: string } }>(fourthRes);
    expect(fourthBody.status).toBe("pending_approval");
    expect(fourthBody.proposal.reason).toBe("guardrail_turn_auto_dispatch_limit_exceeded");

    // New Mind turn ("turn-cap-B") gets a fresh budget of 3!
    const newTurnRes = await hubCtx.mcpCall("tools/call", {
      name: "continue_coding_session",
      arguments: {
        sessionId: mindSessionId,
        prompt: "Fresh Mind turn B dispatch #1",
        sourceMindSessionId: "mind-cap-session",
        sourceMindTurnId: "turn-cap-B",
      },
    });
    expect(newTurnRes.result?.isError).toBe(false);
    expect(getStructured<{ status: string }>(newTurnRes).status).toBe("dispatched");

    // Missing sourceMindTurnId still safely caps at 3 per session (never unlimited!)
    for (let i = 1; i <= 3; i += 1) {
      const r = await hubCtx.mcpCall("tools/call", {
        name: "continue_coding_session",
        arguments: {
          sessionId: mindSessionId,
          prompt: `Implicit turn #${i}`,
          sourceMindSessionId: "mind-implicit-cap",
        },
      });
      expect(getStructured<{ status: string }>(r).status).toBe("dispatched");
    }
    const implicitFourth = await hubCtx.mcpCall("tools/call", {
      name: "continue_coding_session",
      arguments: {
        sessionId: mindSessionId,
        prompt: "Implicit turn #4 MUST be intercepted",
        sourceMindSessionId: "mind-implicit-cap",
      },
    });
    expect(
      getStructured<{ status: string; proposal: { reason: string } }>(implicitFourth),
    ).toMatchObject({
      status: "pending_approval",
      proposal: { reason: "guardrail_turn_auto_dispatch_limit_exceeded" },
    });

    // Release human run before shutting down Machine for Guardrail #4
    machine.codex.activeRuns.get(humanSession.session.sessionId)?.resolve("end_turn");

    // ---- Guardrail #4: Target Machine offline -> immediate rejection (never silently queue!) ----
    await machine.stopDaemon();
    await waitFor(() => hubCtx.hub.getStore().getMachine(machine.machineId)?.status === "offline");

    const offlineCreate = await hubCtx.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: machine.projectId,
        harnessId: "codex",
        prompt: "Offline must reject immediately",
        createWorktree: { branch: "koto/offline-wt" },
        sourceMindSessionId: "mind-offline",
        sourceMindTurnId: "turn-offline",
      },
    });
    expect(offlineCreate.result?.isError).toBe(true);
    expect(getStructured<{ error: { code: string } }>(offlineCreate).error.code).toBe(
      "machine_disconnected",
    );

    const offlineContinue = await hubCtx.mcpCall("tools/call", {
      name: "continue_coding_session",
      arguments: {
        sessionId: mindSessionId,
        prompt: "Offline continue",
        sourceMindSessionId: "mind-offline",
        sourceMindTurnId: "turn-offline",
      },
    });
    expect(offlineContinue.result?.isError).toBe(true);
    expect(getStructured<{ error: { code: string } }>(offlineContinue).error.code).toBe(
      "machine_disconnected",
    );

    // Verify dual-side append-only audit logs on Hub AND Machine!
    const hubAudit = readAllAuditEntries(hubCtx.hub.config.auditDir);
    const machineAudit = readAllAuditEntries(join(machine.machineBaseDir, "userdata", "audit"));
    expect(
      hubAudit.some(
        (e) =>
          e.eventType === "dispatch.guardrail.downgraded" &&
          e.reason === "guardrail_main_workspace_requires_approval",
      ),
    ).toBe(true);
    expect(
      hubAudit.some(
        (e) =>
          e.eventType === "dispatch.guardrail.downgraded" &&
          e.reason === "guardrail_human_session_interrupt_requires_approval",
      ),
    ).toBe(true);
    expect(
      hubAudit.some(
        (e) =>
          e.eventType === "dispatch.guardrail.downgraded" &&
          e.reason === "guardrail_turn_auto_dispatch_limit_exceeded",
      ),
    ).toBe(true);
    expect(
      hubAudit.some((e) => e.eventType === "dispatch.denied" && e.reason === "machine_offline"),
    ).toBe(true);
    expect(hubAudit.some((e) => e.eventType === "dispatch.executed")).toBe(true);
    expect(machineAudit.some((e) => e.eventType === "dispatch.executed")).toBe(true);
  });

  it("executes Level 1 single-session force interrupt and Level 2 per-Machine & Global Panic Stop with sub-second cutoff, batch proposal cancellation, human-session preservation, Hub restart persistence, and dual-side audit", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-panic-two-level-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));

    const hubCtx = await startHub(root);
    const machineA = await spawnEnrolledMachine({
      hub: hubCtx.hub,
      root,
      label: "macA",
      localCeiling: "auto-dispatch",
      allowMainWorkspaceDispatch: false,
    });
    const machineB = await spawnEnrolledMachine({
      hub: hubCtx.hub,
      root,
      label: "macB",
      localCeiling: "auto-dispatch",
      allowMainWorkspaceDispatch: false,
    });
    const client = await hubCtx.connectClient("KotoIOS");

    // ---- Level 1: Single-session force interrupt via Hub proxy ----
    const singleMindCreate = await hubCtx.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: machineA.projectId,
        harnessId: "codex",
        prompt: "[HOLD] runaway single mind session",
        createWorktree: { branch: "koto/single-force-1" },
        sourceMindSessionId: "mind-l1",
        sourceMindTurnId: "turn-l1",
      },
    });
    const singleMindId = getStructured<{ session: { sessionId: string } }>(singleMindCreate).session
      .sessionId;
    await waitFor(() => machineA.codex.activeRuns.has(singleMindId));
    await waitFor(() => hubCtx.hub.getStore().getSession(singleMindId));

    // Queue a second turn on singleMindId
    await hubCtx.mcpCall("tools/call", {
      name: "continue_coding_session",
      arguments: {
        sessionId: singleMindId,
        prompt: "Queued turn on singleMindId",
        sourceMindSessionId: "mind-l1",
        sourceMindTurnId: "turn-l1",
      },
    });

    const forceCancelRes = sessionCancelResultSchema.parse(
      await client.mux.request(
        "session.cancel",
        {
          machineId: machineA.machineId,
          sessionId: singleMindId,
          force: true,
          reason: "human_level1_stop",
        },
        { clientActionId: "act-l1-force-cancel" },
      ),
    );
    expect(forceCancelRes.cancelled).toBe(true);
    await waitFor(() => !machineA.codex.activeRuns.has(singleMindId));
    expect(machineA.getDaemon()?.getStore().listQueuedTurns(singleMindId)).toHaveLength(0);

    // ---- Prepare active Mind + Human sessions & pending Dispatch Proposals on BOTH Machines ----
    const humanA = sessionCreateResultSchema.parse(
      await client.mux.request(
        "session.create",
        {
          machineId: machineA.machineId,
          projectId: machineA.projectId,
          harnessId: "codex",
          title: "Human A",
          origin: "user",
          prompt: "[HOLD] human A active",
        },
        { clientActionId: "act-human-a" },
      ),
    );
    const humanB = sessionCreateResultSchema.parse(
      await client.mux.request(
        "session.create",
        {
          machineId: machineB.machineId,
          projectId: machineB.projectId,
          harnessId: "codex",
          title: "Human B",
          origin: "user",
          prompt: "[HOLD] human B active",
        },
        { clientActionId: "act-human-b" },
      ),
    );
    await waitFor(() => machineA.codex.activeRuns.has(humanA.session.sessionId));
    await waitFor(() => machineB.codex.activeRuns.has(humanB.session.sessionId));

    const mindA = getStructured<{ session: { sessionId: string } }>(
      await hubCtx.mcpCall("tools/call", {
        name: "create_coding_session",
        arguments: {
          projectId: machineA.projectId,
          harnessId: "codex",
          prompt: "[HOLD] Mind A active",
          createWorktree: { branch: "koto/panic-mind-a" },
          sourceMindSessionId: "mind-panic-test",
          sourceMindTurnId: "turn-panic-setup",
        },
      }),
    ).session.sessionId;
    const mindB = getStructured<{ session: { sessionId: string } }>(
      await hubCtx.mcpCall("tools/call", {
        name: "create_coding_session",
        arguments: {
          projectId: machineB.projectId,
          harnessId: "codex",
          prompt: "[HOLD] Mind B active",
          createWorktree: { branch: "koto/panic-mind-b" },
          sourceMindSessionId: "mind-panic-test",
          sourceMindTurnId: "turn-panic-setup",
        },
      }),
    ).session.sessionId;
    await waitFor(() => machineA.codex.activeRuns.has(mindA));
    await waitFor(() => machineB.codex.activeRuns.has(mindB));

    // Create 1 pending Dispatch Proposal on Machine A and 1 on Machine B (via Guardrail #1 downgrade)
    const propAId = getStructured<{ proposalId: string }>(
      await hubCtx.mcpCall("tools/call", {
        name: "create_coding_session",
        arguments: {
          projectId: machineA.projectId,
          harnessId: "codex",
          prompt: "Pending proposal A",
          sourceMindSessionId: "mind-panic-test",
        },
      }),
    ).proposalId;
    const propBId = getStructured<{ proposalId: string }>(
      await hubCtx.mcpCall("tools/call", {
        name: "create_coding_session",
        arguments: {
          projectId: machineB.projectId,
          harnessId: "codex",
          prompt: "Pending proposal B",
          sourceMindSessionId: "mind-panic-test",
        },
      }),
    ).proposalId;

    // ---- Level 2a: Per-Machine Panic Stop on Machine A ONLY ----
    const tMachinePanicStart = Date.now();
    const machineAPanic = panicTriggerResultSchema.parse(
      await client.mux.request(
        "panic.trigger",
        {
          scope: "machine",
          machineId: machineA.machineId,
          reason: "isolate_machine_a",
        },
        { clientActionId: "act-panic-machine-a" },
      ),
    );
    expect(Date.now() - tMachinePanicStart).toBeLessThan(3_000);
    expect(machineAPanic.panic.active).toBe(true);
    expect(machineAPanic.panic.scope).toBe("machine");
    expect(machineAPanic.cancelledProposalIds).toEqual([propAId]);
    expect(machineAPanic.interruptedSessionIds).toContain(mindA);
    expect(machineAPanic.interruptedSessionIds).not.toContain(humanA.session.sessionId);

    // Machine A Mind session cancelled; Human A & Machine B Mind/Human/Proposal untouched!
    await waitFor(() => !machineA.codex.activeRuns.has(mindA));
    expect(machineA.codex.activeRuns.has(humanA.session.sessionId)).toBe(true);
    expect(machineB.codex.activeRuns.has(mindB)).toBe(true);
    expect(machineB.codex.activeRuns.has(humanB.session.sessionId)).toBe(true);
    expect(hubCtx.hub.getStore().getDispatchProposal(propAId)?.status).toBe("cancelled");
    expect(hubCtx.hub.getStore().getDispatchProposal(propBId)?.status).toBe("pending");
    expect(existsSync(join(machineA.machineBaseDir, "userdata", "panic.lock"))).toBe(true);
    expect(existsSync(join(machineB.machineBaseDir, "userdata", "panic.lock"))).toBe(false);

    // Situation snapshot reflects Machine A panic lock
    const sitMachineA = await hubCtx.getSituation();
    expect(sitMachineA.panic.globalActive).toBe(false);
    expect(sitMachineA.panic.lockedMachineIds).toContain(machineA.machineId);

    // Mind writes to Machine A are rejected with panic_stop_active
    const deniedOnA = await hubCtx.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: machineA.projectId,
        harnessId: "codex",
        prompt: "Blocked on panicked Machine A",
        createWorktree: { branch: "koto/blocked-a" },
        sourceMindSessionId: "mind-panic-test",
      },
    });
    expect(deniedOnA.result?.isError).toBe(true);
    expect(getStructured<{ error: { code: string } }>(deniedOnA).error.code).toBe("forbidden");

    // Clear Machine A panic and restart a fresh Mind run on Machine A before testing Global Panic Stop
    const clearA = panicClearResultSchema.parse(
      await client.mux.request(
        "panic.clear",
        { scope: "machine", machineId: machineA.machineId, reason: "clear_a_before_global" },
        { clientActionId: "act-clear-a" },
      ),
    );
    expect(clearA.panic.active).toBe(false);
    expect(existsSync(join(machineA.machineBaseDir, "userdata", "panic.lock"))).toBe(false);

    const mindA2 = getStructured<{ session: { sessionId: string } }>(
      await hubCtx.mcpCall("tools/call", {
        name: "create_coding_session",
        arguments: {
          projectId: machineA.projectId,
          harnessId: "codex",
          prompt: "[HOLD] Mind A2 active for global panic",
          createWorktree: { branch: "koto/panic-mind-a2" },
          sourceMindSessionId: "mind-global-panic",
          sourceMindTurnId: "turn-global-setup",
        },
      }),
    ).session.sessionId;
    await waitFor(() => machineA.codex.activeRuns.has(mindA2));

    const propA2Id = getStructured<{ proposalId: string }>(
      await hubCtx.mcpCall("tools/call", {
        name: "create_coding_session",
        arguments: {
          projectId: machineA.projectId,
          harnessId: "codex",
          prompt: "Pending proposal A2",
          sourceMindSessionId: "mind-global-panic",
        },
      }),
    ).proposalId;

    // ---- Level 2b: Global Panic Stop ----
    const tGlobalStart = Date.now();
    const globalPanic = panicTriggerResultSchema.parse(
      await client.mux.request(
        "panic.trigger",
        { scope: "global", reason: "emergency_global_stop" },
        { clientActionId: "act-panic-global" },
      ),
    );
    expect(Date.now() - tGlobalStart).toBeLessThan(3_000);
    expect(globalPanic.panic.active).toBe(true);
    expect(globalPanic.panic.scope).toBe("global");
    expect(new Set(globalPanic.cancelledProposalIds)).toEqual(new Set([propA2Id, propBId]));
    expect(new Set(globalPanic.interruptedSessionIds)).toEqual(new Set([mindA2, mindB]));

    // Both Machines locked to read-only with panic.lock on disk!
    await waitFor(
      () => !machineA.codex.activeRuns.has(mindA2) && !machineB.codex.activeRuns.has(mindB),
    );
    expect(existsSync(join(machineA.machineBaseDir, "userdata", "panic.lock"))).toBe(true);
    expect(existsSync(join(machineB.machineBaseDir, "userdata", "panic.lock"))).toBe(true);
    expect(machineA.getDaemon()?.getMachineState().effectiveAuthorizationLevel).toBe("read-only");
    expect(machineB.getDaemon()?.getMachineState().effectiveAuthorizationLevel).toBe("read-only");

    // Human sessions on BOTH Machines MUST still be alive & untouched!
    expect(machineA.codex.activeRuns.has(humanA.session.sessionId)).toBe(true);
    expect(machineB.codex.activeRuns.has(humanB.session.sessionId)).toBe(true);

    // Client received dispatch.proposal.resolved (cancelled) AND panic.triggered events!
    await waitFor(() =>
      client.events.some(
        (e) =>
          e.event === "panic.triggered" &&
          (e.payload.panic as { scope?: string; active?: boolean } | undefined)?.scope === "global",
      ),
    );
    expect(
      client.events.some(
        (e) =>
          e.event === "dispatch.proposal.resolved" &&
          (e.payload.proposal as { proposalId?: string; status?: string } | undefined)
            ?.proposalId === propBId &&
          (e.payload.proposal as { status?: string } | undefined)?.status === "cancelled",
      ),
    ).toBe(true);

    // Situation snapshot shows Global Panic active!
    const sitGlobal = await hubCtx.getSituation();
    expect(sitGlobal.panic.globalActive).toBe(true);
    expect(sitGlobal.panic.globalReason).toBe("emergency_global_stop");
    expect(sitGlobal.dispatchProposals.pendingCount).toBe(0);

    // Hub panic.status confirms global active
    const statusRes = panicStatusResultSchema.parse(await client.mux.request("panic.status", {}));
    expect(statusRes.global.active).toBe(true);

    // Release human runs before shutdown
    machineA.codex.activeRuns.get(humanA.session.sessionId)?.resolve("end_turn");
    machineB.codex.activeRuns.get(humanB.session.sessionId)?.resolve("end_turn");

    // Verify Hub restart preserves Global Panic Stop lock!
    const hubPort = hubCtx.info.port;
    await hubCtx.stop();
    const restartedHub = await startHub(root, hubPort);
    expect(restartedHub.hub.getStore().getGlobalPanicLock().active).toBe(true);
    expect(restartedHub.hub.getHubState().panicActive).toBe(true);

    // Verify dual-side append-only audit logs on Hub + Machine A + Machine B!
    const hubAudit = readAllAuditEntries(hubCtx.hub.config.auditDir);
    const auditA = readAllAuditEntries(join(machineA.machineBaseDir, "userdata", "audit"));
    const auditB = readAllAuditEntries(join(machineB.machineBaseDir, "userdata", "audit"));
    expect(hubAudit.some((e) => e.eventType === "panic.triggered")).toBe(true);
    expect(hubAudit.some((e) => e.eventType === "dispatch.proposal.cancelled")).toBe(true);
    expect(hubAudit.some((e) => e.eventType === "panic.session_interrupted")).toBe(true);
    expect(auditA.some((e) => e.eventType === "panic.triggered")).toBe(true);
    expect(auditA.some((e) => e.eventType === "panic.session_interrupted")).toBe(true);
    expect(auditB.some((e) => e.eventType === "panic.triggered")).toBe(true);
    expect(auditB.some((e) => e.eventType === "panic.session_interrupted")).toBe(true);
  }, 15_000);

  it("converges state consistently after offline `koto-machine panic`, daemon restart, and Hub reconnect, then unlocks cleanly on `koto-machine panic clear`", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-offline-panic-reconnect-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));

    const hubCtx = await startHub(root);
    const hubPort = hubCtx.info.port;
    const machine = await spawnEnrolledMachine({
      hub: hubCtx.hub,
      root,
      label: "roaming",
      localCeiling: "auto-dispatch",
      allowMainWorkspaceDispatch: false,
    });

    // Start an active Mind session + an active Human session on Machine, plus a pending Dispatch Proposal on Hub
    const client = await hubCtx.connectClient("KotoMac");
    const humanSess = sessionCreateResultSchema.parse(
      await client.mux.request(
        "session.create",
        {
          machineId: machine.machineId,
          projectId: machine.projectId,
          harnessId: "codex",
          title: "Local human session",
          origin: "user",
          prompt: "[HOLD] human coding on airplane",
        },
        { clientActionId: "act-roaming-human" },
      ),
    );
    const mindSessId = getStructured<{ session: { sessionId: string } }>(
      await hubCtx.mcpCall("tools/call", {
        name: "create_coding_session",
        arguments: {
          projectId: machine.projectId,
          harnessId: "codex",
          prompt: "[HOLD] Mind coding before network drop",
          createWorktree: { branch: "koto/roaming-mind" },
          sourceMindSessionId: "mind-roaming",
          sourceMindTurnId: "turn-roaming-1",
        },
      }),
    ).session.sessionId;
    await waitFor(() => machine.codex.activeRuns.has(humanSess.session.sessionId));
    await waitFor(() => machine.codex.activeRuns.has(mindSessId));

    const pendingPropId = getStructured<{ proposalId: string }>(
      await hubCtx.mcpCall("tools/call", {
        name: "create_coding_session",
        arguments: {
          projectId: machine.projectId,
          harnessId: "codex",
          prompt: "Pending proposal before offline panic",
          sourceMindSessionId: "mind-roaming",
        },
      }),
    ).proposalId;
    expect(hubCtx.hub.getStore().getDispatchProposal(pendingPropId)?.status).toBe("pending");

    // 1. Disconnect Hub completely so Machine is 100% offline!
    await hubCtx.stop();

    // 2. Execute offline CLI `koto-machine panic` with NO Hub connection!
    const cliBuf = createBufferIo();
    const exitCode = await runMachineCli(
      [
        "panic",
        "--base-dir",
        machine.machineBaseDir,
        "--reason",
        "airplane_offline_panic",
        "--json",
      ],
      cliBuf.io,
    );
    expect(exitCode).toBe(0);
    const cliOut = JSON.parse(cliBuf.getStdout()) as {
      locked: boolean;
      daemonNotified: boolean;
      interruptedSessionIds: string[];
      skippedHumanSessionIds: string[];
    };
    expect(cliOut.locked).toBe(true);
    expect(cliOut.daemonNotified).toBe(true);
    expect(cliOut.interruptedSessionIds).toContain(mindSessId);
    expect(cliOut.skippedHumanSessionIds).toContain(humanSess.session.sessionId);

    await waitFor(() => !machine.codex.activeRuns.has(mindSessId));
    expect(machine.codex.activeRuns.has(humanSess.session.sessionId)).toBe(true);
    machine.codex.activeRuns.get(humanSess.session.sessionId)?.resolve("end_turn");

    // 3. Restart MachineDaemon while Hub is STILL offline -> stays locked!
    const restarted = await machine.restartDaemon();
    expect(restarted.daemon.getMachineState().panicLocked).toBe(true);
    expect(restarted.daemon.getMachineState().effectiveAuthorizationLevel).toBe("read-only");

    // 4. Bring Hub back online on the same port -> Machine reconnects & Hub converges to LOCKED!
    const reconnectedHub = await startHub(root, hubPort);
    await restarted.daemon.getHubSyncClient()?.waitForSynced(8_000);

    await waitFor(
      () => reconnectedHub.hub.getStore().getMachinePanicLock(machine.machineId)?.active === true,
    );
    expect(reconnectedHub.hub.getStore().getMachine(machine.machineId)?.panicLocked).toBe(true);
    expect(
      reconnectedHub.hub.getStore().getMachine(machine.machineId)?.effectiveAuthorizationLevel,
    ).toBe("read-only");
    // Pending Dispatch Proposal targeting Machine was automatically cancelled on reconnect convergence!
    expect(reconnectedHub.hub.getStore().getDispatchProposal(pendingPropId)?.status).toBe(
      "cancelled",
    );

    // Hub rejects new Mind write attempts against the converged locked Machine
    const blockedAfterReconnect = await reconnectedHub.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: machine.projectId,
        harnessId: "codex",
        prompt: "Must stay blocked after reconnect convergence",
        createWorktree: { branch: "koto/blocked-converge" },
        sourceMindSessionId: "mind-roaming",
      },
    });
    expect(blockedAfterReconnect.result?.isError).toBe(true);
    expect(getStructured<{ error: { code: string } }>(blockedAfterReconnect).error.code).toBe(
      "forbidden",
    );

    // 5. Explicit `koto-machine panic clear` while connected -> BOTH Machine and Hub converge back to unlocked!
    const clearBuf = createBufferIo();
    expect(
      await runMachineCli(
        [
          "panic",
          "clear",
          "--base-dir",
          machine.machineBaseDir,
          "--reason",
          "back_online_safe",
          "--json",
        ],
        clearBuf.io,
      ),
    ).toBe(0);

    await waitFor(
      () => reconnectedHub.hub.getStore().getMachinePanicLock(machine.machineId)?.active === false,
    );
    expect(reconnectedHub.hub.getStore().getMachine(machine.machineId)?.panicLocked).toBe(false);
    expect(
      reconnectedHub.hub.getStore().getMachine(machine.machineId)?.effectiveAuthorizationLevel,
    ).toBe("auto-dispatch");

    // Mind auto-dispatch works cleanly again after explicit clear!
    const afterClearRes = await reconnectedHub.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: machine.projectId,
        harnessId: "codex",
        prompt: "Allowed after converged unlock",
        createWorktree: { branch: "koto/post-clear-wt" },
        sourceMindSessionId: "mind-roaming-unlocked",
        sourceMindTurnId: "turn-unlocked-1",
      },
    });
    expect(afterClearRes.result?.isError).toBe(false);
    expect(getStructured<{ status: string }>(afterClearRes).status).toBe("dispatched");
  });

  it("uses Hub-authoritative active Mind turn ID to enforce Guardrail #3 even when the LLM spoofs distinct sourceMindTurnId values on calls 1..4", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-authoritative-turn-cap-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));

    let activeTurnId: string | undefined = "hub-auth-turn-1";
    const hubCtx = await startHub(root, 0, {
      resolveActiveMindTurnId: (mindSessionId) =>
        mindSessionId === "mind-spoof-session" ? activeTurnId : undefined,
    });
    const machine = await spawnEnrolledMachine({
      hub: hubCtx.hub,
      root,
      label: "turn-cap",
      localCeiling: "auto-dispatch",
      allowMainWorkspaceDispatch: false,
    });

    // Seed a Mind coding session inside a managed worktree
    const created = await hubCtx.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: machine.projectId,
        harnessId: "codex",
        prompt: "Initial seed session",
        createWorktree: { branch: "koto/spoof-cap-wt" },
        sourceMindSessionId: "mind-seed",
        sourceMindTurnId: "seed-turn-1",
      },
    });
    expect(created.result?.isError).toBe(false);
    const targetSessionId = getStructured<{ session: { sessionId: string } }>(created).session
      .sessionId;
    await waitFor(() => hubCtx.hub.getStore().getSession(targetSessionId));

    // Calls 1..3 during a single active Hub Mind turn ("hub-auth-turn-1"), each passing a DIFFERENT
    // forged sourceMindTurnId -> all counted against "hub-auth-turn-1"
    for (let i = 1; i <= 3; i += 1) {
      const res = await hubCtx.mcpCall("tools/call", {
        name: "continue_coding_session",
        arguments: {
          sessionId: targetSessionId,
          prompt: `Spoof attempt #${i}`,
          sourceMindSessionId: "mind-spoof-session",
          sourceMindTurnId: `llm-forged-turn-${i}`,
        },
      });
      expect(res.result?.isError).toBe(false);
      expect(getStructured<{ status: string }>(res).status).toBe("dispatched");
    }

    // Call 4 passes YET ANOTHER forged sourceMindTurnId during the SAME active Mind turn -> MUST be downgraded!
    const fourth = await hubCtx.mcpCall("tools/call", {
      name: "continue_coding_session",
      arguments: {
        sessionId: targetSessionId,
        prompt: "Spoof attempt #4 MUST be intercepted",
        sourceMindSessionId: "mind-spoof-session",
        sourceMindTurnId: "llm-forged-turn-4",
      },
    });
    expect(fourth.result?.isError).toBe(false);
    expect(getStructured<{ status: string; proposal: { reason: string } }>(fourth)).toMatchObject({
      status: "pending_approval",
      proposal: { reason: "guardrail_turn_auto_dispatch_limit_exceeded" },
    });

    // Advancing the Hub-authoritative turn ID grants a fresh budget of 3
    activeTurnId = "hub-auth-turn-2";
    const nextTurn = await hubCtx.mcpCall("tools/call", {
      name: "continue_coding_session",
      arguments: {
        sessionId: targetSessionId,
        prompt: "Fresh authoritative turn",
        sourceMindSessionId: "mind-spoof-session",
        sourceMindTurnId: "llm-forged-turn-99",
      },
    });
    expect(nextTurn.result?.isError).toBe(false);
    expect(getStructured<{ status: string }>(nextTurn).status).toBe("dispatched");
  });

  it("does NOT re-lock a Machine when backfilling historical panic.triggered after offline panic -> daemon stop -> offline panic clear -> reconnect", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-backfill-panic-cleared-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));

    const hubCtx = await startHub(root);
    const hubPort = hubCtx.info.port;
    const machine = await spawnEnrolledMachine({
      hub: hubCtx.hub,
      root,
      label: "backfill-clear",
      localCeiling: "auto-dispatch",
      allowMainWorkspaceDispatch: false,
    });

    // 1. Hub goes offline while Machine daemon is still running
    await hubCtx.stop();

    // 2. Run `koto-machine panic` against live offline daemon -> emits `panic.triggered` into Machine event log!
    const trigBuf = createBufferIo();
    expect(
      await runMachineCli(
        [
          "panic",
          "--base-dir",
          machine.machineBaseDir,
          "--reason",
          "offline_live_panic_then_clear",
          "--json",
        ],
        trigBuf.io,
      ),
    ).toBe(0);
    expect(machine.getDaemon()?.getMachineState().panicLocked).toBe(true);

    // 3. Stop Machine daemon completely
    await machine.stopDaemon();

    // 4. Run `koto-machine panic clear` offline while daemon is stopped (removes panic.lock on disk
    // without appending a `panic.cleared` event to SQLite — so the event log still ends with `panic.triggered`!)
    const clrBuf = createBufferIo();
    expect(
      await runMachineCli(
        [
          "panic",
          "clear",
          "--base-dir",
          machine.machineBaseDir,
          "--reason",
          "cleared_while_daemon_stopped",
          "--json",
        ],
        clrBuf.io,
      ),
    ).toBe(0);
    expect(existsSync(join(machine.machineBaseDir, "userdata", "panic.lock"))).toBe(false);

    // 5. Bring Hub back online & restart Machine daemon -> sends unlocked `hello` AND backfills historical `panic.triggered`
    const reconnectedHub = await startHub(root, hubPort);
    const restarted = await machine.restartDaemon();
    expect(restarted.daemon.getMachineState().panicLocked).toBe(false);
    await restarted.daemon.getHubSyncClient()?.waitForSynced(8_000);

    // Wait briefly to confirm backfill batch has been processed and did NOT re-lock the Machine!
    await new Promise((r) => setTimeout(r, 150));

    const hubMachine = reconnectedHub.hub.getStore().getMachine(machine.machineId);
    expect(hubMachine).toBeDefined();
    expect(hubMachine?.panicLocked).toBe(false);
    expect(hubMachine?.effectiveAuthorizationLevel).toBe("auto-dispatch");
    expect(reconnectedHub.hub.getStore().getMachinePanicLock(machine.machineId)?.active).not.toBe(
      true,
    );
    if (hubMachine !== undefined) {
      expect(reconnectedHub.hub.getDispatchEngine().isPanicActiveForMachine(hubMachine)).toBe(
        false,
      );
    }

    // Mind auto-dispatch works immediately without being falsely blocked by historical backfill
    const res = await reconnectedHub.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: machine.projectId,
        harnessId: "codex",
        prompt: "Must succeed after offline clear + backfill",
        createWorktree: { branch: "koto/post-backfill-ok" },
        sourceMindSessionId: "mind-backfill-ok",
        sourceMindTurnId: "turn-backfill-ok",
      },
    });
    expect(res.result?.isError).toBe(false);
    expect(getStructured<{ status: string }>(res).status).toBe("dispatched");
  });

  it("global panic.clear clears Hub panicLocked state for offline Machines and reconciles stale hub_rpc locks on reconnect while preserving machine_cli locks", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-global-clear-offline-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));

    const hubCtx = await startHub(root);
    const machineA = await spawnEnrolledMachine({
      hub: hubCtx.hub,
      root,
      label: "offline-hub-lock",
      localCeiling: "auto-dispatch",
      allowMainWorkspaceDispatch: false,
    });
    const machineB = await spawnEnrolledMachine({
      hub: hubCtx.hub,
      root,
      label: "offline-never-locked",
      localCeiling: "auto-dispatch",
      allowMainWorkspaceDispatch: false,
    });
    const machineC = await spawnEnrolledMachine({
      hub: hubCtx.hub,
      root,
      label: "offline-cli-lock",
      localCeiling: "auto-dispatch",
      allowMainWorkspaceDispatch: false,
    });
    const client = await hubCtx.connectClient("KotoMac");

    // 1. Machine C gets a local CLI panic lock (synced to Hub), and Machine B goes offline BEFORE global panic
    const cliBufC = createBufferIo();
    expect(
      await runMachineCli(
        [
          "panic",
          "--base-dir",
          machineC.machineBaseDir,
          "--reason",
          "independent_cli_lock_c",
          "--json",
        ],
        cliBufC.io,
      ),
    ).toBe(0);
    await waitFor(
      () => hubCtx.hub.getStore().getMachinePanicLock(machineC.machineId)?.active === true,
    );
    expect(hubCtx.hub.getStore().getMachinePanicLock(machineC.machineId)?.source).toBe(
      "machine_cli",
    );

    await machineB.stopDaemon();
    await waitFor(() => hubCtx.hub.getStore().getMachine(machineB.machineId)?.status === "offline");

    // 2. Global panic.trigger runs: Machine A is online (writes source:'hub_rpc' panic.lock), Machine B is offline
    const trigRes = panicTriggerResultSchema.parse(
      await client.mux.request(
        "panic.trigger",
        { scope: "global", reason: "global_lock_with_offline" },
        { clientActionId: "act-global-trig-offline" },
      ),
    );
    expect(trigRes.panic.active).toBe(true);
    expect(existsSync(join(machineA.machineBaseDir, "userdata", "panic.lock"))).toBe(true);
    expect(hubCtx.hub.getStore().getMachine(machineB.machineId)?.panicLocked).toBe(true);

    // 3. Machine A and Machine C both go offline BEFORE global panic.clear!
    await machineA.stopDaemon();
    await machineC.stopDaemon();
    await waitFor(
      () =>
        hubCtx.hub.getStore().getMachine(machineA.machineId)?.status === "offline" &&
        hubCtx.hub.getStore().getMachine(machineC.machineId)?.status === "offline",
    );

    // 4. Global panic.clear runs while A, B, and C are ALL offline!
    const clrRes = panicClearResultSchema.parse(
      await client.mux.request(
        "panic.clear",
        { scope: "global", reason: "global_clear_while_offline" },
        { clientActionId: "act-global-clr-offline" },
      ),
    );
    expect(clrRes.panic.active).toBe(false);

    // Hub MUST clear panicLocked for offline Machine A & Machine B immediately (NOT stuck true!)
    const hubAWhileOffline = hubCtx.hub.getStore().getMachine(machineA.machineId);
    const hubBWhileOffline = hubCtx.hub.getStore().getMachine(machineB.machineId);
    const hubCWhileOffline = hubCtx.hub.getStore().getMachine(machineC.machineId);
    expect(hubAWhileOffline?.panicLocked).toBe(false);
    expect(hubBWhileOffline?.panicLocked).toBe(false);
    expect(hubCWhileOffline?.panicLocked).toBe(true);
    if (hubAWhileOffline !== undefined) {
      expect(hubCtx.hub.getDispatchEngine().isPanicActiveForMachine(hubAWhileOffline)).toBe(false);
    }
    if (hubBWhileOffline !== undefined) {
      expect(hubCtx.hub.getDispatchEngine().isPanicActiveForMachine(hubBWhileOffline)).toBe(false);
    }
    if (hubCWhileOffline !== undefined) {
      expect(hubCtx.hub.getDispatchEngine().isPanicActiveForMachine(hubCWhileOffline)).toBe(true);
    }

    const sitOffline = await hubCtx.getSituation();
    expect(sitOffline.panic.globalActive).toBe(false);
    expect(sitOffline.panic.lockedMachineIds).not.toContain(machineA.machineId);
    expect(sitOffline.panic.lockedMachineIds).not.toContain(machineB.machineId);
    expect(sitOffline.panic.lockedMachineIds).toContain(machineC.machineId);

    // 5. Machine A reconnects -> its on-disk panic.lock came from Hub (`hub_rpc`) while Hub is now clear,
    // so reconnect reconciliation MUST clear it cleanly!
    const restartedA = await machineA.restartDaemon();
    await restartedA.daemon.getHubSyncClient()?.waitForSynced(8_000);
    await waitFor(() => !existsSync(join(machineA.machineBaseDir, "userdata", "panic.lock")));
    expect(restartedA.daemon.getMachineState().panicLocked).toBe(false);
    expect(restartedA.daemon.getMachineState().effectiveAuthorizationLevel).toBe("auto-dispatch");
    expect(hubCtx.hub.getStore().getMachine(machineA.machineId)?.panicLocked).toBe(false);

    // Mind auto-dispatch works on Machine A immediately after reconnect reconciliation
    const dispatchA = await hubCtx.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: machineA.projectId,
        harnessId: "codex",
        prompt: "Allowed on Machine A after Hub panic cleared offline",
        createWorktree: { branch: "koto/reconciled-a" },
        sourceMindSessionId: "mind-reconcile-a",
        sourceMindTurnId: "turn-reconcile-a",
      },
    });
    expect(dispatchA.result?.isError).toBe(false);
    expect(getStructured<{ status: string }>(dispatchA).status).toBe("dispatched");

    // 6. Machine C reconnects -> its on-disk panic.lock has `source: "machine_cli"`, so reconciliation
    // MUST preserve it and remote Hub panic.clear MUST be refused!
    const restartedC = await machineC.restartDaemon();
    await restartedC.daemon.getHubSyncClient()?.waitForSynced(8_000);
    await new Promise((r) => setTimeout(r, 150));
    expect(existsSync(join(machineC.machineBaseDir, "userdata", "panic.lock"))).toBe(true);
    expect(restartedC.daemon.getMachineState().panicLocked).toBe(true);
    expect(hubCtx.hub.getStore().getMachine(machineC.machineId)?.panicLocked).toBe(true);

    await expect(
      client.mux.request(
        "panic.clear",
        { scope: "machine", machineId: machineC.machineId, reason: "remote_try_clear_c" },
        { clientActionId: "act-remote-try-clear-c" },
      ),
    ).rejects.toThrow();
    expect(existsSync(join(machineC.machineBaseDir, "userdata", "panic.lock"))).toBe(true);
  });
});
