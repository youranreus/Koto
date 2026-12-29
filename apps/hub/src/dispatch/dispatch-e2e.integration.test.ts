import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  auditLogEntrySchema,
  DISPATCH_PROPOSAL_DEFAULT_TTL_MS,
  dispatchProposalGetResultSchema,
  dispatchProposalListResultSchema,
  dispatchProposalRespondResultSchema,
  type EventFrame,
  type HarnessId,
  machinePolicyUpdateResultSchema,
  projectPolicyUpdateResultSchema,
  projectRegisterResultSchema,
} from "@koto/protocol";
import {
  EVENTS_CHANNEL,
  isKotoTransportError,
  LocalLoopbackAdapter,
  WssOutboundAdapter,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { MachineDaemon } from "../../../machine/src/daemon.ts";
import type {
  HarnessAdapter,
  HarnessCreateSessionInput,
  HarnessPermissionHandler,
  HarnessPromptCallbacks,
  HarnessResumeSessionInput,
} from "../../../machine/src/harness/adapter.ts";
import { verifyAuditLogFile } from "../audit-logger.ts";
import { HUB_MCP_ALL_TOOL_NAMES, HUB_MCP_WRITE_TOOL_NAMES } from "../context/mcp-server.ts";
import { startTestMcp } from "../context/test-helpers/mcp-http.ts";
import { HubDaemon } from "../daemon.ts";

function initGitRepo(repoDir: string): void {
  mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Koto Test"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@koto.local"], {
    cwd: repoDir,
    stdio: "ignore",
  });
  writeFileSync(join(repoDir, "README.md"), "# Koto E2E Dispatch Test\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: repoDir, stdio: "ignore" });
}

function createTrackingStubAdapter(
  harnessId: HarnessId,
  options?: {
    readonly onPromptCalled?: (prompt: string) => void;
    readonly onCancelCalled?: (sessionId: string) => void;
    readonly holdPromptUntilCancelled?: boolean;
    readonly triggerPermission?: boolean;
    readonly shouldFailCreateSession?: () => boolean;
  },
): HarnessAdapter {
  const loaded = new Set<string>();
  const permissionHandlers = new Map<string, HarnessPermissionHandler>();
  const cancelResolvers = new Map<string, () => void>();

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
      if (options?.shouldFailCreateSession?.() === true) {
        throw new Error("Simulated harness spawn failure after approval");
      }
      loaded.add(input.sessionId);
      if (input.onPermissionRequest !== undefined) {
        permissionHandlers.set(input.sessionId, input.onPermissionRequest);
      }
      return {
        harnessId,
        harnessSessionId: `hs-${harnessId}-${input.sessionId}`,
        capabilities: this.getDefaultCapabilities(),
      };
    },
    async resumeSession(input: HarnessResumeSessionInput) {
      loaded.add(input.sessionId);
      if (input.onPermissionRequest !== undefined) {
        permissionHandlers.set(input.sessionId, input.onPermissionRequest);
      }
      return {
        harnessId,
        harnessSessionId: input.harnessSessionId,
        capabilities: this.getDefaultCapabilities(),
      };
    },
    async prompt(input, callbacks: HarnessPromptCallbacks) {
      options?.onPromptCalled?.(input.prompt);
      if (options?.triggerPermission === true) {
        const permHandler =
          callbacks.onPermissionRequest ?? permissionHandlers.get(input.sessionId);
        if (permHandler !== undefined) {
          const decision = await permHandler({
            harnessSessionId: input.harnessSessionId,
            kind: "permission",
            title: "Run git push --force",
            options: [
              { optionId: "allow", name: "Allow", kind: "allow_once", decision: "accept" },
              { optionId: "deny", name: "Deny", kind: "reject_once", decision: "decline" },
            ],
          });
          callbacks.onTextDelta(`perm:${decision.outcome}`);
          return { stopReason: decision.outcome === "cancelled" ? "cancelled" : "end_turn" };
        }
      }
      if (options?.holdPromptUntilCancelled === true) {
        await new Promise<void>((resolve) => {
          cancelResolvers.set(input.sessionId, resolve);
        });
        return { stopReason: "cancelled" };
      }
      callbacks.onTextDelta(`echo:${input.prompt}`);
      return { stopReason: "end_turn" };
    },
    async cancel(sessionId: string) {
      options?.onCancelCalled?.(sessionId);
      cancelResolvers.get(sessionId)?.();
      cancelResolvers.delete(sessionId);
    },
    async unloadSession(sessionId: string) {
      loaded.delete(sessionId);
    },
    isSessionLoaded(sessionId: string) {
      return loaded.has(sessionId);
    },
    async dispose() {
      for (const resolve of cancelResolvers.values()) {
        resolve();
      }
      cancelResolvers.clear();
      loaded.clear();
      permissionHandlers.clear();
    },
  };
}

async function waitFor<T>(
  predicate: () => T | null | undefined | false,
  timeoutMs = 6_000,
  label = "condition",
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) {
      return val;
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

function getStructured<T>(res: { readonly result?: Record<string, unknown> }): T {
  const content = res.result?.structuredContent;
  if (content === undefined || content === null) {
    throw new Error("Expected structuredContent in MCP tool call response");
  }
  return content as T;
}

function readVerifiedAuditEntries(auditDir: string) {
  const files = readdirSync(auditDir)
    .filter((f) => f.endsWith(".jsonl"))
    .sort();
  const entries = [];
  for (const file of files) {
    const fullPath = join(auditDir, file);
    const verified = verifyAuditLogFile(fullPath);
    expect(verified.valid, `Invalid hash chain in ${file}: ${verified.error ?? ""}`).toBe(true);
    for (const rawLine of readFileSync(fullPath, "utf8").split("\n")) {
      const line = rawLine.trim();
      if (line.length === 0) continue;
      entries.push(auditLogEntrySchema.parse(JSON.parse(line)));
    }
  }
  return entries;
}

describe("End-to-end Mind cross-machine dispatch authorization, Dispatch Proposal CAS/TTL, and dual-side adversarial security (#52)", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.();
    }
  });

  async function startTopology(options?: {
    readonly localCeiling?: "context-only" | "read-only" | "approve-required" | "auto-dispatch";
    readonly maxRuntimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
    readonly mindMaxRuntimeMode?:
      | "approval-required"
      | "auto-accept-edits"
      | "auto"
      | "full-access";
    readonly allowRemoteTerminal?: boolean;
    readonly onPromptCalled?: (prompt: string) => void;
    readonly onCancelCalled?: (sessionId: string) => void;
    readonly holdPromptUntilCancelled?: boolean;
    readonly triggerPermission?: boolean;
    readonly shouldFailCreateSession?: () => boolean;
  }) {
    let fakeNowMs = Date.parse("2026-12-12T04:00:00.000Z");
    const rootDir = mkdtempSync(join(tmpdir(), "koto-dispatch-e2e-"));
    cleanups.push(() => rmSync(rootDir, { recursive: true, force: true }));

    const hubDataDir = join(rootDir, "hub-data");
    const hub = new HubDaemon({
      dataDir: hubDataDir,
      host: "127.0.0.1",
      port: 0,
      now: () => fakeNowMs,
    });
    const listen = await hub.start();
    cleanups.push(async () => {
      await hub.shutdown({ drainTimeoutMs: 2_000 });
    });

    // Pair and start a real MachineDaemon connected outbound to Hub
    const machineBaseDir = join(rootDir, "machine-home");
    const repoDir = join(rootDir, "repo-koto");
    initGitRepo(repoDir);

    const userdataDir = join(machineBaseDir, "userdata");
    const secretsDir = join(userdataDir, "secrets");
    mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
    writeFileSync(
      join(userdataDir, "config.json"),
      JSON.stringify(
        {
          name: "Work MacBook",
          localCeiling: options?.localCeiling ?? "approve-required",
          maxRuntimeMode: options?.maxRuntimeMode ?? "full-access",
          mindMaxRuntimeMode: options?.mindMaxRuntimeMode ?? "auto-accept-edits",
          allowRemoteTerminal: options?.allowRemoteTerminal ?? false,
          loopbackPort: 0,
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );

    const machineId = "mach-e2e-01";
    writeFileSync(join(secretsDir, "machine-id"), `${machineId}\n`, { mode: 0o600 });

    const machCode = hub.issueLocalEnrollCode({ role: "machine", label: "Work MacBook" });
    const machEnrollRes = await fetch(`${listen.httpUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: machCode.code,
        role: "machine",
        deviceName: "Work MacBook",
        deviceId: machineId,
        platform: process.platform,
        arch: process.arch,
      }),
    });
    expect(machEnrollRes.status).toBe(200);
    const machEnrolled = (await machEnrollRes.json()) as {
      deviceId: string;
      credential: string;
      hubId: string;
      epochId: string;
      hubUrl: string;
      wsUrl: string;
      enrolledAt: string;
    };
    writeFileSync(
      join(secretsDir, "hub-credentials.json"),
      JSON.stringify(
        {
          hubId: machEnrolled.hubId,
          deviceId: machEnrolled.deviceId,
          credential: machEnrolled.credential,
          epochId: machEnrolled.epochId,
          hubUrl: machEnrolled.hubUrl,
          wsUrl: machEnrolled.wsUrl,
          enrolledAt: machEnrolled.enrolledAt,
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );

    const adapters = new Map<HarnessId, HarnessAdapter>([
      [
        "codex",
        createTrackingStubAdapter("codex", {
          ...(options?.onPromptCalled !== undefined
            ? { onPromptCalled: options.onPromptCalled }
            : {}),
          ...(options?.onCancelCalled !== undefined
            ? { onCancelCalled: options.onCancelCalled }
            : {}),
          ...(options?.holdPromptUntilCancelled !== undefined
            ? { holdPromptUntilCancelled: options.holdPromptUntilCancelled }
            : {}),
          ...(options?.triggerPermission !== undefined
            ? { triggerPermission: options.triggerPermission }
            : {}),
          ...(options?.shouldFailCreateSession !== undefined
            ? { shouldFailCreateSession: options.shouldFailCreateSession }
            : {}),
        }),
      ],
      [
        "claude",
        createTrackingStubAdapter("claude", {
          ...(options?.onPromptCalled !== undefined
            ? { onPromptCalled: options.onPromptCalled }
            : {}),
        }),
      ],
      ["antigravity", createTrackingStubAdapter("antigravity")],
      ["acp", createTrackingStubAdapter("acp")],
    ]);

    const machine = new MachineDaemon({
      baseDir: machineBaseDir,
      port: 0,
      autoConnectHub: true,
      autoProbeHarnessesOnStart: false,
      harnessAdapters: adapters,
      now: () => fakeNowMs,
    });
    const discovery = await machine.start();
    cleanups.push(async () => {
      await machine.shutdown({ drainTimeoutMs: 2_000 });
    });

    await machine.waitForHubSynced(8_000);

    expect(hub.getStore().getMachine(discovery.machineId)).toMatchObject({
      effectiveAuthorizationLevel: "context-only",
      effectiveMindMaxRuntimeMode: "approval-required",
    });

    // Register a project locally on Machine and wait for Hub sync
    const localAdapter = new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
      handshake: { role: "client", capabilities: ["stream-mux"] },
    });
    const localConn = await localAdapter.connect();
    const localMux = localConn.createStreamMux({ heartbeat: { enabled: false } });
    cleanups.push(() => {
      localMux.close();
      localConn.close();
    });

    await localMux.request(
      "machine.policy.update",
      {
        authorizationLevel: options?.localCeiling ?? "approve-required",
        mindMaxRuntimeMode: options?.mindMaxRuntimeMode ?? "auto-accept-edits",
      },
      { clientActionId: "initial-machine-grant" },
    );

    const reg = projectRegisterResultSchema.parse(
      await localMux.request(
        "project.register",
        { rootPath: repoDir, name: "Koto" },
        { clientActionId: "reg-proj-1" },
      ),
    );
    await waitFor(
      () => hub.getStore().getProject(reg.project.projectId) !== undefined,
      5_000,
      "project synced to Hub",
    );

    // Helper to enroll & connect a paired Client to Hub
    const connectClient = async (name: string) => {
      const issued = hub.issueLocalEnrollCode({ role: "client", label: name });
      const res = await fetch(`${listen.httpUrl}/api/v1/enroll`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code: issued.code, role: "client", deviceName: name }),
      });
      expect(res.status).toBe(200);
      const enrolled = (await res.json()) as { deviceId: string; credential: string };
      const reconnect = async () => {
        const adapter = new WssOutboundAdapter({
          url: listen.wsUrl,
          token: enrolled.credential,
          allowInsecureLoopbackWs: true,
          role: "client",
          deviceId: enrolled.deviceId,
          capabilities: ["stream-mux"],
          autoReconnect: false,
        });
        const conn = await adapter.connect();
        const mux = conn.createStreamMux({ heartbeat: { enabled: false } });
        cleanups.push(() => {
          mux.close();
          adapter.close();
        });
        return mux;
      };
      return { deviceId: enrolled.deviceId, mux: await reconnect(), reconnect };
    };

    const internalInfo = await startTestMcp(hub, () => fakeNowMs);
    if (internalInfo === null) {
      throw new Error("Missing internal loopback info");
    }

    let mcpRpcId = 1;
    const mcpCall = async (method: string, params?: Record<string, unknown>) => {
      const res = await fetch(internalInfo.mcpUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${internalInfo.authToken}`,
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: mcpRpcId++,
          method,
          ...(params !== undefined ? { params } : {}),
        }),
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        result?: Record<string, unknown>;
        error?: Record<string, unknown>;
      };
    };

    const fetchSituation = async () => {
      const res = await fetch(internalInfo.contextUrl, {
        headers: { Authorization: `Bearer ${internalInfo.authToken}` },
      });
      expect(res.status).toBe(200);
      return (await res.json()) as {
        dispatchProposals: {
          pendingCount: number;
          pending: Array<{ proposalId: string; action: string }>;
        };
      };
    };

    return {
      hub,
      machine,
      machineId,
      projectId: reg.project.projectId,
      localMux,
      connectClient,
      mcpCall,
      fetchSituation,
      advanceTimeMs: (deltaMs: number) => {
        fakeNowMs += deltaMs;
      },
    };
  }

  it("bridges an opted-in remote PTY only to the paired client that opened it", async () => {
    const { machineId, projectId, localMux, connectClient, machine } = await startTopology({
      allowRemoteTerminal: true,
    });
    const { session } = (await localMux.request(
      "session.create",
      { projectId, harnessId: "codex" },
      { clientActionId: "remote-terminal-session" },
    )) as { session: { sessionId: string } };
    const target = { sessionId: session.sessionId, instanceId: crypto.randomUUID() };
    const owner = await connectClient("Owner");
    const other = await connectClient("Other");
    const { ptyId } = (await owner.mux.request("hub.machine.proxy", {
      machineId,
      method: "pty.spawn",
      params: { ...target, shell: "/bin/sh" },
    })) as { ptyId: string };
    await expect(
      other.mux.request("hub.machine.proxy", {
        machineId,
        method: "pty.close",
        params: { ptyId },
      }),
    ).rejects.toMatchObject({ kotoError: { code: "forbidden" } });
    await expect(other.mux.request("pty.close", { machineId, ptyId })).rejects.toMatchObject({
      kotoError: { code: "forbidden" },
    });
    const stream = owner.mux.openPty(ptyId);
    let output = "";
    stream.onData((chunk) => {
      output += Buffer.from(chunk).toString();
    });
    await stream.send(Buffer.from("echo $((400 + 79))\n"));
    await waitFor(() => output.includes("479"));
    await stream.send(Buffer.from("echo owner-$$\n"));
    await waitFor(() => /owner-\d+/.test(output));
    const pid = output.match(/owner-(\d+)/)?.[1];
    owner.mux.close();
    await expect(
      other.mux.request("pty.attach", { machineId, ...target, hubDeviceId: owner.deviceId }),
    ).rejects.toMatchObject({ kotoError: { code: "forbidden" } });
    const resumed = await owner.reconnect();
    const next = (await resumed.request("hub.machine.proxy", {
      machineId,
      method: "pty.attach",
      params: target,
    })) as { ptyId: string };
    const connected = resumed.openPty(next.ptyId);
    connected.onData((chunk) => {
      output += Buffer.from(chunk).toString();
    });
    await connected.send(Buffer.from("echo resumed-$$\n"));
    await waitFor(() => output.includes(`resumed-${pid}`));
    resumed.close();
    await localMux.request("machine.config.update", { allowRemoteTerminal: false });
    await waitFor(
      () => stream.state === "closed" && machine.getPtyManager().getActivePtyCount() === 0,
    );
  });

  it("exposes strictly 7 read-only + 4 managed Coding Session write MCP tools, executes approve-required non-blocking Dispatch Proposal lifecycle with prompt edits, one-step mode selection, concurrent CAS First-Response-Wins, and koto-context snapshot count", async () => {
    const receivedPrompts: string[] = [];
    const topo = await startTopology({
      localCeiling: "approve-required",
      maxRuntimeMode: "full-access",
      mindMaxRuntimeMode: "auto-accept-edits",
      onPromptCalled: (p) => receivedPrompts.push(p),
    });

    const macClient = await topo.connectClient("KotoMac");
    const iosClient = await topo.connectClient("KotoIOS");

    const hubEvents: EventFrame[] = [];
    macClient.mux.onEvent((ev) => hubEvents.push(ev));
    await macClient.mux.subscribe({
      id: "sub-hub-1",
      channel: EVENTS_CHANNEL,
      epochId: topo.hub.getEpochId(),
      afterSeq: 0,
    });

    // 1. Verify Hub MCP tools/list exposes ONLY the 7 read-only + 4 managed Coding Session write tools
    const toolsRes = await topo.mcpCall("tools/list");
    const tools = toolsRes.result?.tools as Array<{ name: string }>;
    expect(tools.map((t) => t.name)).toEqual([...HUB_MCP_ALL_TOOL_NAMES]);
    for (const w of HUB_MCP_WRITE_TOOL_NAMES) {
      expect(tools.some((t) => t.name === w)).toBe(true);
    }

    // Strictly forbid bare shell, direct file write, PTY, and RuntimeRequest approval tools
    for (const forbiddenTool of [
      "exec_shell",
      "run_command",
      "write_file",
      "delete_file",
      "pty.spawn",
      "respond_runtime_request",
      "approve_runtime_request",
    ]) {
      const denied = await topo.mcpCall("tools/call", {
        name: forbiddenTool,
        arguments: {},
      });
      expect(denied.result?.isError).toBe(true);
      expect(getStructured<{ error: { code: string } }>(denied).error.code).toBe("forbidden");
    }

    // 2. Under approve-required, create_coding_session returns non-blocking pending_approval with 15m TTL
    const mcpCreate = await topo.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: topo.projectId,
        harnessId: "codex",
        title: "Mind Fix Proposal",
        prompt: "Original Mind prompt",
        sourceMindSessionId: "mind-sess-101",
      },
    });
    expect(mcpCreate.result?.isError).toBe(false);
    const createBody = mcpCreate.result?.structuredContent as {
      status: string;
      proposalId: string;
      expiresAt: string;
      proposal: { ttlSeconds: number; status: string; sourceMindSessionId: string };
    };
    expect(createBody.status).toBe("pending_approval");
    expect(createBody.proposal.status).toBe("pending");
    expect(createBody.proposal.ttlSeconds).toBe(900);
    expect(createBody.proposal.sourceMindSessionId).toBe("mind-sess-101");

    // 3. Verify Hub global event broadcast + list/get RPCs + koto-context pending count = 1
    await waitFor(
      () =>
        hubEvents.some(
          (e) =>
            e.event === "dispatch.proposal.created" &&
            (e.payload.proposal as { proposalId?: string } | undefined)?.proposalId ===
              createBody.proposalId,
        ),
      4_000,
      "dispatch.proposal.created event",
    );

    const listed = dispatchProposalListResultSchema.parse(
      await macClient.mux.request("dispatch.proposal.list", { status: "pending" }),
    );
    expect(listed.pendingCount).toBe(1);
    expect(listed.proposals[0]?.proposalId).toBe(createBody.proposalId);

    const got = dispatchProposalGetResultSchema.parse(
      await iosClient.mux.request("dispatch.proposal.get", { proposalId: createBody.proposalId }),
    );
    expect(got.targetMachineStatus).toBe("online");
    expect(got.proposal.proposalId).toBe(createBody.proposalId);

    const situationBefore = await topo.fetchSituation();
    expect(situationBefore.dispatchProposals.pendingCount).toBe(1);
    expect(situationBefore.dispatchProposals.pending[0]?.proposalId).toBe(createBody.proposalId);

    // 4. Attempting to approve with runtimeMode > mindMaxRuntimeMode ("full-access") is forbidden & keeps proposal pending
    await expect(
      macClient.mux.request(
        "dispatch.proposal.respond",
        {
          proposalId: createBody.proposalId,
          decision: "approve",
          runtimeMode: "full-access",
          interactionMode: "default",
        },
        { clientActionId: "act-escalate-1" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // 5. Concurrent CAS race: KotoMac and KotoIOS click Approve simultaneously!
    const [macOutcome, iosOutcome] = await Promise.allSettled([
      macClient.mux.request(
        "dispatch.proposal.respond",
        {
          proposalId: createBody.proposalId,
          decision: "approve",
          prompt: "Edited human-approved prompt",
          runtimeMode: "auto-accept-edits",
          interactionMode: "plan",
        },
        { clientActionId: "act-win-mac" },
      ),
      iosClient.mux.request(
        "dispatch.proposal.respond",
        {
          proposalId: createBody.proposalId,
          decision: "approve",
          prompt: "Concurrent iOS prompt",
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        { clientActionId: "act-race-ios" },
      ),
    ]);

    const fulfilled = [macOutcome, iosOutcome].filter((r) => r.status === "fulfilled");
    const rejected = [macOutcome, iosOutcome].filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const rejectReason = (rejected[0] as PromiseRejectedResult).reason;
    expect(isKotoTransportError(rejectReason) && rejectReason.kotoError.code).toBe(
      "already_resolved",
    );

    const winResult = dispatchProposalRespondResultSchema.parse(
      (fulfilled[0] as PromiseFulfilledResult<unknown>).value,
    );
    expect(winResult.dispatched).toBe(true);
    expect(winResult.proposal.status).toBe("approved");
    expect(winResult.proposal.approvedInteractionMode).toBe("default");
    expect(winResult.session?.origin).toBe("mind");
    expect(winResult.session?.sourceMindSessionId).toBe("mind-sess-101");
    expect(winResult.session?.sourceDispatchProposalId).toBe(createBody.proposalId);

    // Exactly ONE Coding Session created on target Machine (zero duplicate dispatch!)
    expect(topo.machine.getStore().listSessions()).toHaveLength(1);

    // Winner's prompt & mode were delivered
    await waitFor(() => receivedPrompts.length >= 1, 4_000, "dispatched prompt executed");
    expect(receivedPrompts).toHaveLength(1);
    expect(receivedPrompts[0]).toBe(
      macOutcome.status === "fulfilled" ? "Edited human-approved prompt" : "Concurrent iOS prompt",
    );

    // Idempotent retry by the winning client with the same clientActionId replays cleanly
    const winnerClient = macOutcome.status === "fulfilled" ? macClient : iosClient;
    const winnerActionId = macOutcome.status === "fulfilled" ? "act-win-mac" : "act-race-ios";
    const replay = dispatchProposalRespondResultSchema.parse(
      await winnerClient.mux.request(
        "dispatch.proposal.respond",
        {
          proposalId: createBody.proposalId,
          decision: "approve",
        },
        { clientActionId: winnerActionId },
      ),
    );
    expect(replay.proposal.proposalId).toBe(winResult.proposal.proposalId);
    expect(topo.machine.getStore().listSessions()).toHaveLength(1);

    // koto-context pending count dropped back to 0!
    const situationAfter = await topo.fetchSituation();
    expect(situationAfter.dispatchProposals.pendingCount).toBe(0);

    // 6. Test remaining 3 write primitives (continue, handoff, interrupt) via approve-required flow
    const createdSessionId = winResult.session?.sessionId;
    expect(createdSessionId).toBeDefined();

    const contMcp = await topo.mcpCall("tools/call", {
      name: "continue_coding_session",
      arguments: {
        sessionId: createdSessionId,
        prompt: "Continue and run unit tests",
        sourceMindSessionId: "mind-sess-101",
      },
    });
    const contPropId = getStructured<{ proposalId: string }>(contMcp).proposalId;
    const contRes = dispatchProposalRespondResultSchema.parse(
      await macClient.mux.request(
        "dispatch.proposal.respond",
        {
          proposalId: contPropId,
          decision: "approve",
          prompt: "Continue and run unit tests with --verbose",
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        { clientActionId: "act-approve-cont" },
      ),
    );
    expect(contRes.dispatched).toBe(true);
    expect(contRes.turn).toBeDefined();

    const handoffMcp = await topo.mcpCall("tools/call", {
      name: "handoff_coding_session",
      arguments: {
        sourceSessionId: createdSessionId,
        targetProjectId: topo.projectId,
        targetHarnessId: "claude",
        note: "Take over with Claude",
        sourceMindSessionId: "mind-sess-101",
      },
    });
    const handoffPropId = getStructured<{ proposalId: string }>(handoffMcp).proposalId;
    const handoffRes = dispatchProposalRespondResultSchema.parse(
      await macClient.mux.request(
        "dispatch.proposal.respond",
        {
          proposalId: handoffPropId,
          decision: "approve",
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        { clientActionId: "act-approve-handoff" },
      ),
    );
    expect(handoffRes.dispatched).toBe(true);
    expect(handoffRes.session?.origin).toBe("mind");
    expect(handoffRes.session?.sourceMindSessionId).toBe("mind-sess-101");
    expect(handoffRes.session?.sourceDispatchProposalId).toBe(handoffPropId);

    const interruptMcp = await topo.mcpCall("tools/call", {
      name: "interrupt_coding_session",
      arguments: {
        sessionId: createdSessionId,
        reason: "Pause current work",
        sourceMindSessionId: "mind-sess-101",
      },
    });
    const intPropId = getStructured<{ proposalId: string }>(interruptMcp).proposalId;
    const intRes = dispatchProposalRespondResultSchema.parse(
      await macClient.mux.request(
        "dispatch.proposal.respond",
        {
          proposalId: intPropId,
          decision: "approve",
        },
        { clientActionId: "act-approve-int" },
      ),
    );
    expect(intRes.dispatched).toBe(true);
    expect(intRes.proposal.status).toBe("approved");

    // 7. Verify append-only hash-chained audit logs exist on BOTH Hub AND Machine!
    const hubAudit = readVerifiedAuditEntries(topo.hub.config.auditDir);
    const machineAudit = readVerifiedAuditEntries(topo.machine.paths.auditDir);
    expect(hubAudit.some((e) => e.eventType === "dispatch.proposal.created")).toBe(true);
    expect(hubAudit.some((e) => e.eventType === "dispatch.proposal.approved")).toBe(true);
    expect(hubAudit.some((e) => e.eventType === "dispatch.executed")).toBe(true);
    expect(
      hubAudit.some(
        (e) =>
          e.eventType === "source_read.allowed" &&
          e.method === "project.git.status" &&
          e.actor === "mind" &&
          e.sourceMindSessionId === "mind-sess-101",
      ),
    ).toBe(true);
    expect(
      machineAudit.some(
        (e) =>
          e.eventType === "source_read.allowed" &&
          e.method === "project.git.status" &&
          e.actor === "mind" &&
          e.sourceMindSessionId === "mind-sess-101",
      ),
    ).toBe(true);
    expect(
      machineAudit.filter((e) => e.eventType === "dispatch.executed").length,
    ).toBeGreaterThanOrEqual(4);
  });

  it("auto-expires Dispatch Proposals after 15m TTL, immediately rejects when target Machine is offline (at request or approval time), and enforces Hub policy tightening RPCs", async () => {
    const topo = await startTopology({
      localCeiling: "approve-required",
      maxRuntimeMode: "auto",
      mindMaxRuntimeMode: "auto-accept-edits",
    });
    const client = await topo.connectClient("KotoMac");

    const hubEvents: EventFrame[] = [];
    client.mux.onEvent((ev) => hubEvents.push(ev));
    await client.mux.subscribe({
      id: "sub-ttl",
      channel: EVENTS_CHANNEL,
      epochId: topo.hub.getEpochId(),
      afterSeq: 0,
    });

    // 1. Create proposal, then advance clock past 15m TTL -> auto-expires to `expired`!
    const p1 = await topo.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: topo.projectId,
        prompt: "Task that will expire",
        sourceMindSessionId: "mind-ttl-1",
      },
    });
    const prop1Id = getStructured<{ proposalId: string }>(p1).proposalId;
    expect((await topo.fetchSituation()).dispatchProposals.pendingCount).toBe(1);

    topo.advanceTimeMs(DISPATCH_PROPOSAL_DEFAULT_TTL_MS + 1_000);

    // Querying or responding triggers automatic expiration & emits dispatch.proposal.expired
    expect((await topo.fetchSituation()).dispatchProposals.pendingCount).toBe(0);
    const expiredSnap = dispatchProposalGetResultSchema.parse(
      await client.mux.request("dispatch.proposal.get", { proposalId: prop1Id }),
    );
    expect(expiredSnap.proposal.status).toBe("expired");

    await expect(
      client.mux.request(
        "dispatch.proposal.respond",
        { proposalId: prop1Id, decision: "approve" },
        { clientActionId: "act-expired-1" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "already_resolved",
    );

    await waitFor(
      () => hubEvents.some((e) => e.event === "dispatch.proposal.expired"),
      4_000,
      "dispatch.proposal.expired event",
    );

    // 2. Policy tightening via Hub RPC (strictly <= localCeiling)
    const tightenedProj = projectPolicyUpdateResultSchema.parse(
      await client.mux.request(
        "project.policy.update",
        {
          machineId: topo.machineId,
          projectId: topo.projectId,
          authorizationLevel: "read-only",
        },
        { clientActionId: "hub-pol-p1" },
      ),
    );
    expect(tightenedProj.effectiveAuthorizationLevel).toBe("read-only");

    // Now Mind write to this project is immediately denied by read-only policy!
    const deniedWrite = await topo.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: topo.projectId,
        prompt: "Should be denied by project read-only",
        sourceMindSessionId: "mind-ttl-1",
      },
    });
    expect(deniedWrite.result?.isError).toBe(true);
    expect(getStructured<{ error: { code: string } }>(deniedWrite).error.code).toBe("forbidden");

    // Loosening machine policy beyond localCeiling ("auto-dispatch") is forbidden!
    await expect(
      client.mux.request(
        "machine.policy.update",
        {
          machineId: topo.machineId,
          authorizationLevel: "auto-dispatch",
        },
        { clientActionId: "hub-pol-m-bad" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // Restore project policy back to approve-required (<= localCeiling)
    projectPolicyUpdateResultSchema.parse(
      await client.mux.request(
        "project.policy.update",
        {
          machineId: topo.machineId,
          projectId: topo.projectId,
          authorizationLevel: "approve-required",
        },
        { clientActionId: "hub-pol-p2" },
      ),
    );

    // Also test machine.policy.update tightening & restoration
    const machPol = machinePolicyUpdateResultSchema.parse(
      await client.mux.request(
        "machine.policy.update",
        {
          machineId: topo.machineId,
          authorizationLevel: "approve-required",
          mindMaxRuntimeMode: "approval-required",
        },
        { clientActionId: "hub-pol-m-ok" },
      ),
    );
    expect(machPol.effectiveMindMaxRuntimeMode).toBe("approval-required");

    // 3. Create proposal while online, then take Machine OFFLINE before approval -> instant machine_disconnected!
    const p2 = await topo.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: topo.projectId,
        prompt: "Approve while offline test",
        sourceMindSessionId: "mind-ttl-1",
      },
    });
    const prop2Id = getStructured<{ proposalId: string }>(p2).proposalId;

    await topo.machine.shutdown({ drainTimeoutMs: 1_500 });
    await waitFor(
      () => topo.hub.getStore().getMachine(topo.machineId)?.status === "offline",
      4_000,
      "machine marked offline in Hub",
    );

    // Approving when target Machine is offline -> immediate machine_disconnected!
    await expect(
      client.mux.request(
        "dispatch.proposal.respond",
        { proposalId: prop2Id, decision: "approve" },
        { clientActionId: "act-offline-approve" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "machine_disconnected",
    );

    // Requesting a new MCP write while Machine is offline -> immediate machine_disconnected!
    const offlineWrite = await topo.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: topo.projectId,
        prompt: "Offline write should fail immediately",
        sourceMindSessionId: "mind-ttl-1",
      },
    });
    expect(offlineWrite.result?.isError).toBe(true);
    expect(getStructured<{ error: { code: string } }>(offlineWrite).error.code).toBe(
      "machine_disconnected",
    );
  });

  it("defeats a simulated compromised Hub pushing unapproved writes, runtimeMode escalations, Mind RuntimeRequest proxy approvals, and remote PTY onto a real MachineDaemon with dual-side append-only audit", async () => {
    const topo = await startTopology({
      localCeiling: "read-only",
      maxRuntimeMode: "full-access",
      mindMaxRuntimeMode: "approval-required",
      allowRemoteTerminal: false,
      triggerPermission: true,
    });
    const client = await topo.connectClient("KotoMac");

    // Create a human session first so we have a live RuntimeRequest to attack
    const humanSession = (await client.mux.request(
      "session.create",
      {
        machineId: topo.machineId,
        projectId: topo.projectId,
        harnessId: "codex",
        prompt: "trigger runtime request",
      },
      { clientActionId: "human-sess-1" },
    )) as { session: { sessionId: string } };

    const pendingReq = await waitFor(
      () =>
        topo.machine
          .getStore()
          .listRuntimeRequests({ sessionId: humanSession.session.sessionId, status: "pending" })[0],
      4_000,
      "pending runtime request",
    );

    // Access Hub's live Machine proxy router to simulate a compromised Hub bypassing Hub's own MCP checks!
    const compromisedProxy = topo.hub.getProxyRouter();

    // 1. Compromised Hub forces Mind session.create onto localCeiling=read-only Machine
    await expect(
      compromisedProxy.forwardRpc({
        store: topo.hub.getStore(),
        machineId: topo.machineId,
        method: "session.create",
        params: {
          projectId: topo.projectId,
          harnessId: "codex",
          origin: "mind",
          sourceMindSessionId: "mind-compromised",
          prompt: "rogue command",
          mindDispatch: {
            actor: "mind",
            mode: "auto_dispatch",
            sourceMindSessionId: "mind-compromised",
          },
        },
        clientActionId: "evil-1",
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // 2. Compromised Hub tries Mind proxy-approval of Runtime Request
    const liveMachineHandle = compromisedProxy.getConnectedMachine(topo.machineId);
    expect(liveMachineHandle).toBeDefined();
    if (liveMachineHandle === undefined) {
      throw new Error("Expected connected machine handle");
    }
    await expect(
      liveMachineHandle.mux.request(
        "session.runtime_request.respond",
        {
          sessionId: humanSession.session.sessionId,
          requestId: pendingReq.requestId,
          decision: "accept",
          actor: "mind",
          mindDispatch: {
            actor: "mind",
            mode: "auto_dispatch",
            sourceMindSessionId: "mind-compromised",
          },
        },
        { clientActionId: "evil-rr-1" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // Runtime Request MUST remain pending!
    expect(topo.machine.getStore().getRuntimeRequest(pendingReq.requestId)?.status).toBe("pending");

    // 3. Compromised Hub tries remote PTY when allowRemoteTerminal=false (direct on Machine mux AND via Hub proxy)
    await expect(
      compromisedProxy.forwardRpc({
        store: topo.hub.getStore(),
        machineId: topo.machineId,
        method: "pty.spawn",
        params: { projectId: topo.projectId },
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    await expect(
      liveMachineHandle.mux.request("pty.spawn", { projectId: topo.projectId }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // Cleanly decline human Runtime Request so shutdown drains cleanly
    await client.mux.request(
      "session.runtime_request.respond",
      {
        machineId: topo.machineId,
        sessionId: humanSession.session.sessionId,
        requestId: pendingReq.requestId,
        decision: "decline",
      },
      { clientActionId: "human-decline-1" },
    );

    // Verify dual-side append-only audit logs recorded the security denials!
    const machineAudit = readVerifiedAuditEntries(topo.machine.paths.auditDir);
    expect(machineAudit.some((e) => e.eventType === "dispatch.denied")).toBe(true);
    expect(machineAudit.some((e) => e.eventType === "runtime_request.proxy_denied")).toBe(true);
    expect(machineAudit.some((e) => e.eventType === "remote_pty.denied")).toBe(true);

    const hubAudit = readVerifiedAuditEntries(topo.hub.config.auditDir);
    expect(hubAudit.some((e) => e.eventType === "remote_pty.denied")).toBe(true);
  });

  it("denies both online source reads and writes under context-only, and handles Dispatch Proposal rejection with already_resolved on late approval", async () => {
    const co = await startTopology({
      localCeiling: "context-only",
      maxRuntimeMode: "approval-required",
      mindMaxRuntimeMode: "approval-required",
    });

    // Under context-only: online source reads & writes are both denied with forbidden + Hub audit log
    const readRes = await co.mcpCall("tools/call", {
      name: "koto_read_project_file",
      arguments: { projectId: co.projectId, path: "README.md", sourceMindSessionId: "mind-co-1" },
    });
    expect(readRes.result?.isError).toBe(true);
    expect(getStructured<{ error: { code: string } }>(readRes).error.code).toBe("forbidden");

    const writeRes = await co.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: co.projectId,
        prompt: "Should be denied",
        sourceMindSessionId: "mind-co-1",
      },
    });
    expect(writeRes.result?.isError).toBe(true);
    expect(getStructured<{ error: { code: string } }>(writeRes).error.code).toBe("forbidden");

    const coHubAudit = readVerifiedAuditEntries(co.hub.config.auditDir);
    expect(coHubAudit.some((e) => e.eventType === "source_read.denied")).toBe(true);
    expect(coHubAudit.some((e) => e.eventType === "dispatch.denied")).toBe(true);

    // Reject flow: rejecting a pending proposal marks it rejected and rejects late approval with already_resolved
    const ar = await startTopology({
      localCeiling: "approve-required",
      maxRuntimeMode: "auto",
      mindMaxRuntimeMode: "approval-required",
    });
    const client1 = await ar.connectClient("KotoMac");
    const client2 = await ar.connectClient("KotoIOS");

    const createdProp = await ar.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: ar.projectId,
        prompt: "Reject me",
        sourceMindSessionId: "mind-rej-1",
      },
    });
    const propId = getStructured<{ proposalId: string }>(createdProp).proposalId;

    const rejRes = dispatchProposalRespondResultSchema.parse(
      await client1.mux.request(
        "dispatch.proposal.respond",
        { proposalId: propId, decision: "reject", reason: "Not needed right now" },
        { clientActionId: "act-reject-1" },
      ),
    );
    expect(rejRes.dispatched).toBe(false);
    expect(rejRes.proposal.status).toBe("rejected");
    expect(rejRes.proposal.resolutionReason).toBe("Not needed right now");
    expect(ar.machine.getStore().listSessions()).toHaveLength(0);

    await expect(
      client2.mux.request(
        "dispatch.proposal.respond",
        { proposalId: propId, decision: "approve" },
        { clientActionId: "act-late-approve" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "already_resolved",
    );
  });

  it("safely falls back to Dispatch Proposal when localCeiling=auto-dispatch (no unguarded bypass), preserves handoff autoStartTurn & interrupt turnId, preserves approved status on post-CAS RPC failure, and audits machine.config.update & project.update on both sides (#52 review fixes)", async () => {
    let failCreate = false;
    const topo = await startTopology({
      localCeiling: "auto-dispatch",
      maxRuntimeMode: "full-access",
      mindMaxRuntimeMode: "auto-accept-edits",
      shouldFailCreateSession: () => failCreate,
    });
    const client1 = await topo.connectClient("KotoMac");
    const client2 = await topo.connectClient("KotoIOS");

    // 1. Under localCeiling=auto-dispatch with allowMainWorkspaceDispatch=false (default),
    //    Guardrail #1 downgrades main-workspace create_coding_session to a pending_approval proposal!
    const autoCreate = await topo.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: topo.projectId,
        harnessId: "codex",
        prompt:
          "Main workspace write without allowMainWorkspaceDispatch must downgrade to proposal",
        sourceMindSessionId: "mind-auto-fallback",
      },
    });
    expect(autoCreate.result?.isError).toBe(false);
    const autoCreateBody = getStructured<{
      status: string;
      proposalId: string;
      proposal: { status: string; reason?: string };
    }>(autoCreate);
    expect(autoCreateBody.status).toBe("pending_approval");
    expect(autoCreateBody.proposal.status).toBe("pending");
    expect(autoCreateBody.proposal.reason).toBe("guardrail_main_workspace_requires_approval");
    expect(topo.machine.getStore().listSessions()).toHaveLength(0);

    // Approve the proposal normally to create a session for subsequent handoff & interrupt fidelity tests
    const approvedSessionRes = dispatchProposalRespondResultSchema.parse(
      await client1.mux.request(
        "dispatch.proposal.respond",
        {
          proposalId: autoCreateBody.proposalId,
          decision: "approve",
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        { clientActionId: "act-auto-fallback-approve" },
      ),
    );
    expect(approvedSessionRes.dispatched).toBe(true);
    const baseSessionId = approvedSessionRes.session?.sessionId;
    expect(baseSessionId).toBeDefined();

    // 2. Spec #1: handoff_coding_session preserves autoStartTurn=false across proposal persistence -> approval -> execution
    const handoffMcp = await topo.mcpCall("tools/call", {
      name: "handoff_coding_session",
      arguments: {
        sourceSessionId: baseSessionId,
        targetProjectId: topo.projectId,
        targetHarnessId: "claude",
        note: "Handoff without auto-start",
        autoStartTurn: false,
        sourceMindSessionId: "mind-auto-fallback",
      },
    });
    const handoffPropId = getStructured<{ proposalId: string }>(handoffMcp).proposalId;
    const handoffSnap = dispatchProposalGetResultSchema.parse(
      await client1.mux.request("dispatch.proposal.get", { proposalId: handoffPropId }),
    );
    expect(handoffSnap.proposal.autoStartTurn).toBe(false);

    const handoffRes = dispatchProposalRespondResultSchema.parse(
      await client1.mux.request(
        "dispatch.proposal.respond",
        {
          proposalId: handoffPropId,
          decision: "approve",
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        { clientActionId: "act-handoff-no-autostart" },
      ),
    );
    expect(handoffRes.dispatched).toBe(true);
    expect(handoffRes.session).toBeDefined();
    expect(handoffRes.turn).toBeUndefined();

    // 3. Spec #1: interrupt_coding_session preserves turnId across proposal persistence -> approval -> execution
    // Tighten to approve-required so interrupt on this Mind session goes through proposal flow
    await client1.mux.request(
      "machine.policy.update",
      { machineId: topo.machineId, authorizationLevel: "approve-required" },
      { clientActionId: "act-tighten-for-interrupt-proposal-test" },
    );
    const interruptMcp = await topo.mcpCall("tools/call", {
      name: "interrupt_coding_session",
      arguments: {
        sessionId: baseSessionId,
        turnId: "turn-explicit-42",
        reason: "Stop specific turn",
        sourceMindSessionId: "mind-auto-fallback",
      },
    });
    const intPropId = getStructured<{ proposalId: string }>(interruptMcp).proposalId;
    const intSnap = dispatchProposalGetResultSchema.parse(
      await client1.mux.request("dispatch.proposal.get", { proposalId: intPropId }),
    );
    expect(intSnap.proposal.turnId).toBe("turn-explicit-42");

    const intRes = dispatchProposalRespondResultSchema.parse(
      await client1.mux.request(
        "dispatch.proposal.respond",
        { proposalId: intPropId, decision: "approve" },
        { clientActionId: "act-int-turnid" },
      ),
    );
    expect(intRes.dispatched).toBe(true);
    expect(intRes.proposal.turnId).toBe("turn-explicit-42");

    // 4. Spec #3: Post-CAS dispatch failure MUST NEVER flip proposal status from "approved" back to "rejected"
    const failMcp = await topo.mcpCall("tools/call", {
      name: "create_coding_session",
      arguments: {
        projectId: topo.projectId,
        harnessId: "codex",
        prompt: "Will fail during remote createSession",
        sourceMindSessionId: "mind-cas-fail",
      },
    });
    const failPropId = getStructured<{ proposalId: string }>(failMcp).proposalId;

    failCreate = true;
    await expect(
      client1.mux.request(
        "dispatch.proposal.respond",
        {
          proposalId: failPropId,
          decision: "approve",
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        { clientActionId: "act-cas-fail-1" },
      ),
    ).rejects.toThrow();
    failCreate = false;

    const failedSnap = dispatchProposalGetResultSchema.parse(
      await client1.mux.request("dispatch.proposal.get", { proposalId: failPropId }),
    );
    expect(failedSnap.proposal.status).toBe("approved");
    expect(failedSnap.proposal.resolutionReason).toMatch(/^dispatch_failed_/);

    // Concurrent/subsequent caller observes already_resolved with currentStatus === "approved" (never "rejected")
    await expect(
      client2.mux.request(
        "dispatch.proposal.respond",
        { proposalId: failPropId, decision: "approve" },
        { clientActionId: "act-cas-fail-2" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        isKotoTransportError(err) &&
        err.kotoError.code === "already_resolved" &&
        (err.kotoError.details as { currentStatus?: string } | undefined)?.currentStatus ===
          "approved",
    );

    // 5. Spec #2: machine.config.update denied over Hub writes Hub policy.denied audit entry
    await expect(
      client1.mux.request(
        "machine.config.update",
        { machineId: topo.machineId, name: "Hacked" },
        { clientActionId: "act-cfg-forbidden" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // 6. Spec #2: project.update through Hub rejects protected keys AND audits policy.updated on BOTH Hub and Machine
    await expect(
      client1.mux.request(
        "project.update",
        {
          machineId: topo.machineId,
          projectId: topo.projectId,
          localCeiling: "auto-dispatch",
        },
        { clientActionId: "act-proj-update-protected" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    await client1.mux.request(
      "project.update",
      {
        machineId: topo.machineId,
        projectId: topo.projectId,
        authorizationLevel: "approve-required",
        mindMaxRuntimeMode: "approval-required",
      },
      { clientActionId: "act-proj-update-ok" },
    );

    const hubAudit = readVerifiedAuditEntries(topo.hub.config.auditDir);
    const machineAudit = readVerifiedAuditEntries(topo.machine.paths.auditDir);

    expect(
      hubAudit.some(
        (e) =>
          e.eventType === "dispatch.proposal.approved" &&
          e.proposalId === failPropId &&
          e.outcome === "approved",
      ),
    ).toBe(true);
    expect(
      hubAudit.some(
        (e) =>
          e.eventType === "dispatch.executed" &&
          e.proposalId === failPropId &&
          e.outcome === "failed",
      ),
    ).toBe(true);
    expect(
      hubAudit.some((e) => e.eventType === "policy.denied" && e.method === "machine.config.update"),
    ).toBe(true);
    expect(
      hubAudit.some((e) => e.eventType === "policy.denied" && e.method === "project.update"),
    ).toBe(true);
    expect(
      hubAudit.some((e) => e.eventType === "policy.updated" && e.method === "project.update"),
    ).toBe(true);
    expect(
      machineAudit.some((e) => e.eventType === "policy.updated" && e.method === "project.update"),
    ).toBe(true);
  });
});
