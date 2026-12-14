import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  EventFrame,
  KanbanTaskCreateResult,
  MindSessionCreateResult,
  MindSessionGetResult,
  MindSessionListResult,
  MindSessionPinAddResult,
  MindSessionPinListResult,
  MindSessionPinRemoveResult,
  MindSessionPinSetResult,
  MindSessionSendResult,
  MindSettingsGetResult,
} from "@koto/protocol";
import {
  EVENTS_CHANNEL,
  isKotoTransportError,
  type StreamMux,
  WssOutboundAdapter,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { HubDaemon } from "../daemon.ts";
import { HUB_MCP_ALL_TOOL_NAMES } from "./mcp-server.ts";

const thisDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(thisDir, "../../../..");
const managedDir = resolve(repoRoot, "hermes/managed");
const fakeHermesScript = resolve(thisDir, "../hermes/test-helpers/fake-hermes-bin.mjs");

const defaultCaps = {
  resumeSession: true,
  loadSession: true,
  listSessions: true,
  cancelTurn: true,
  steerTurn: false,
  requestPermission: true,
  thinkingStream: true,
  planStream: false,
  diffStream: true,
  imageInput: true,
  embeddedContext: true,
  rewindCheckpoint: false,
};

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

describe("End-to-end koto-context pre_llm_call, Hub Loopback Read-Only MCP, and @koto:// Pin Focus (#47)", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.();
    }
  });

  async function startHubWithHermes(): Promise<{
    readonly baseDir: string;
    readonly hermesHome: string;
    readonly hub: HubDaemon;
    readonly httpUrl: string;
    readonly wsUrl: string;
  }> {
    const baseDir = mkdtempSync(join(tmpdir(), "koto-hub-ctx-e2e-"));
    cleanups.push(() => rmSync(baseDir, { recursive: true, force: true }));

    const dataDir = join(baseDir, "hub-data");
    const hermesHome = join(baseDir, "hermes-home");
    const socketPath = join(baseDir, "run", "gateway.sock");

    const hub = new HubDaemon({
      dataDir,
      host: "127.0.0.1",
      port: 0,
      hermesEnabled: true,
      hermesBin: process.execPath,
      hermesEnsureArgs: [fakeHermesScript, "gateway", "ensure", "--json"],
      hermesHome,
      hermesManagedDir: managedDir,
      hermesGatewaySocketPath: socketPath,
      hermesRestartInitialBackoffMs: 100,
      hermesRestartMaxBackoffMs: 500,
      hermesStopGraceMs: 3_000,
    });

    const listen = await hub.start();
    cleanups.push(async () => {
      await hub.shutdown({ drainTimeoutMs: 2_000 });
    });

    return {
      baseDir,
      hermesHome,
      hub,
      httpUrl: listen.httpUrl,
      wsUrl: listen.wsUrl,
    };
  }

  async function enrollAndConnect(
    hub: HubDaemon,
    httpUrl: string,
    wsUrl: string,
    role: "client" | "machine",
    deviceName: string,
  ): Promise<{
    readonly deviceId: string;
    readonly adapter: WssOutboundAdapter;
    readonly mux: StreamMux;
  }> {
    const issued = hub.issueLocalEnrollCode({ role, label: deviceName });
    const res = await fetch(`${httpUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code: issued.code, role, deviceName }),
    });
    expect(res.status).toBe(200);
    const enrolled = (await res.json()) as { deviceId: string; credential: string };

    const adapter = new WssOutboundAdapter({
      url: wsUrl,
      token: enrolled.credential,
      allowInsecureLoopbackWs: true,
      role,
      deviceId: enrolled.deviceId,
      capabilities: ["stream-mux"],
      autoReconnect: false,
    });
    const connection = await adapter.connect();
    const mux = connection.createStreamMux({ heartbeat: { enabled: false } });
    cleanups.push(() => {
      mux.close();
      adapter.close();
    });

    return { deviceId: enrolled.deviceId, adapter, mux };
  }

  it("wires live koto-context pre_llm_call, Hub loopback read-only MCP, @koto:// reference + pin focus resolution, and security locks end-to-end", async () => {
    const { hub, httpUrl, wsUrl, hermesHome } = await startHubWithHermes();
    const client = await enrollAndConnect(hub, httpUrl, wsUrl, "client", "mac-client");
    const onlineMachine = await enrollAndConnect(hub, httpUrl, wsUrl, "machine", "Mac Studio");
    const offlineMachine = await enrollAndConnect(hub, httpUrl, wsUrl, "machine", "Cloud Box");

    // Verify public Hub port NEVER exposes internal loopback endpoints
    expect((await fetch(`${httpUrl}/internal/v1/context/situation`)).status).toBe(404);
    expect((await fetch(`${httpUrl}/mcp`, { method: "POST" })).status).toBe(404);

    // Verify dedicated internal loopback server is strictly 127.0.0.1 and managed config locks IM & MCP
    const internalInfo = hub.getInternalLoopbackInfo();
    expect(internalInfo).not.toBeNull();
    expect(internalInfo?.host).toBe("127.0.0.1");

    const managedYaml = readFileSync(join(managedDir, "config.yaml"), "utf8");
    expect(managedYaml).toContain("mcp_servers:");
    expect(managedYaml).toContain(`url: "\${KOTO_HUB_MCP_URL}"`);
    expect(managedYaml).toContain("enabled: false");

    const settings = (await client.mux.request(
      "mind.settings.get",
      {},
    )) as unknown as MindSettingsGetResult;
    expect(settings.settings.managedLockedKeys).toContain("mcp_servers.koto_hub");
    expect(settings.settings.managedLockedKeys).toContain("platforms.*");

    // Verify child process env received ONLY internal loopback coordinates and zero Hub secrets
    const fakeState = JSON.parse(
      readFileSync(join(hermesHome, "fake-gateway-state.json"), "utf8"),
    ) as { lastChildEnvKeys: string[] };
    expect(fakeState.lastChildEnvKeys).toContain("KOTO_HUB_CONTEXT_URL");
    expect(fakeState.lastChildEnvKeys).toContain("KOTO_HUB_MCP_URL");
    expect(fakeState.lastChildEnvKeys).toContain("KOTO_HUB_INTERNAL_TOKEN");

    // Register online Machine RPC handlers for read-only deep read
    onlineMachine.mux.onRequest(async (req) => {
      if (req.method === "project.file.read") {
        return {
          projectId: String(req.params?.projectId ?? "proj-mac"),
          machineId: onlineMachine.deviceId,
          path: String(req.params?.path ?? "src/index.ts"),
          startLine: 1,
          endLine: 2,
          totalLines: 2,
          content: "export const kotoVersion = '1.0.0';\nexport const mode = 'readonly';",
          truncated: false,
          byteLength: 68,
          encoding: "utf-8",
        };
      }
      if (req.method === "project.git.status") {
        return {
          projectId: String(req.params?.projectId ?? "proj-mac"),
          machineId: onlineMachine.deviceId,
          cwd: "/Users/dev/koto",
          isGitRepository: true,
          branch: "feat/issue-47",
          upstream: "origin/master",
          ahead: 2,
          behind: 0,
          dirty: true,
          stagedCount: 1,
          unstagedCount: 1,
          untrackedCount: 0,
          entries: [
            {
              path: "apps/hub/src/context/mcp-server.ts",
              indexStatus: "A",
              worktreeStatus: " ",
              staged: true,
              unstaged: false,
              untracked: false,
            },
          ],
          generatedAt: new Date().toISOString(),
        };
      }
      throw new Error(`Unexpected Machine RPC ${req.method}`);
    });

    const nowIso = new Date().toISOString();

    // Sync Online Machine project + active session
    await onlineMachine.mux.request("hub.machine.sync.hello", {
      machine: {
        machineId: onlineMachine.deviceId,
        name: "Mac Studio",
        platform: "darwin",
        arch: "arm64",
        status: "online",
        epochId: "ep-mac-1",
        machineSeq: 2,
        localCeiling: "read-only",
        effectiveAuthorizationLevel: "read-only",
        maxRuntimeMode: "auto-accept-edits",
        mindMaxRuntimeMode: "approval-required",
        allowRemoteTerminal: false,
        startedAt: nowIso,
      },
      epochId: "ep-mac-1",
      machineSeq: 2,
      projects: [
        {
          projectId: "proj-mac",
          machineId: onlineMachine.deviceId,
          rootPath: "/Users/dev/koto",
          name: "Koto Mac",
          repoIdentity: "github.com/youranreus/Koto",
          defaultBranch: "feat/issue-47",
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ],
      sessions: [
        {
          sessionId: "sess-mac-live",
          projectId: "proj-mac",
          machineId: onlineMachine.deviceId,
          harnessId: "codex",
          title: "Implement koto-context MCP",
          cwd: "/Users/dev/koto",
          branch: "feat/issue-47",
          status: "running",
          runtimeMode: "approval-required",
          interactionMode: "default",
          origin: "user",
          capabilities: defaultCaps,
          sessionSeq: 2,
          queuedTurnCount: 0,
          pendingRuntimeRequestCount: 0,
          harnessLoaded: true,
          createdAt: nowIso,
          updatedAt: nowIso,
          lastActivityAt: nowIso,
        },
      ],
      diffSummaries: [
        {
          sessionId: "sess-mac-live",
          machineId: onlineMachine.deviceId,
          projectId: "proj-mac",
          diffHash: "diff-mac-live-1",
          branch: "feat/issue-47",
          files: [
            {
              path: "apps/hub/src/context/mcp-server.ts",
              status: "added",
              additions: 200,
              deletions: 0,
            },
          ],
          totalAdditions: 200,
          totalDeletions: 0,
          updatedAt: nowIso,
        },
      ],
    });

    // Sync Offline Machine project (shared repoIdentity) + failed session + transcript, then disconnect!
    await offlineMachine.mux.request("hub.machine.sync.hello", {
      machine: {
        machineId: offlineMachine.deviceId,
        name: "Cloud Box",
        platform: "linux",
        arch: "x64",
        status: "online",
        epochId: "ep-cloud-1",
        machineSeq: 2,
        localCeiling: "read-only",
        effectiveAuthorizationLevel: "read-only",
        maxRuntimeMode: "auto-accept-edits",
        mindMaxRuntimeMode: "approval-required",
        allowRemoteTerminal: false,
        startedAt: nowIso,
      },
      epochId: "ep-cloud-1",
      machineSeq: 2,
      projects: [
        {
          projectId: "proj-cloud",
          machineId: offlineMachine.deviceId,
          rootPath: "/srv/koto",
          name: "Koto Cloud",
          repoIdentity: "github.com/youranreus/Koto",
          defaultBranch: "fix/wal-stall",
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ],
      sessions: [
        {
          sessionId: "sess-cloud-wal",
          projectId: "proj-cloud",
          machineId: offlineMachine.deviceId,
          harnessId: "claude",
          title: "SQLite WAL Stall Analysis",
          cwd: "/srv/koto",
          branch: "fix/wal-stall",
          status: "failed",
          runtimeMode: "approval-required",
          interactionMode: "default",
          origin: "user",
          capabilities: defaultCaps,
          sessionSeq: 2,
          queuedTurnCount: 0,
          pendingRuntimeRequestCount: 0,
          harnessLoaded: false,
          createdAt: nowIso,
          updatedAt: nowIso,
          lastActivityAt: nowIso,
        },
      ],
      diffSummaries: [
        {
          sessionId: "sess-cloud-wal",
          machineId: offlineMachine.deviceId,
          projectId: "proj-cloud",
          diffHash: "diff-cloud-wal-9",
          branch: "fix/wal-stall",
          files: [
            {
              path: "apps/hub/src/store.ts",
              status: "modified",
              additions: 14,
              deletions: 3,
            },
          ],
          totalAdditions: 14,
          totalDeletions: 3,
          updatedAt: nowIso,
        },
      ],
    });

    await offlineMachine.mux.request("hub.machine.sync.push", {
      machineId: offlineMachine.deviceId,
      epochId: "ep-cloud-1",
      priority: "live",
      batchId: "cloud-b1",
      events: [
        {
          type: "event",
          channel: "session:sess-cloud-wal",
          event: "session.assistant_message",
          seq: 1,
          epochId: "ep-cloud-1",
          timestamp: nowIso,
          payload: {
            sessionId: "sess-cloud-wal",
            turnId: "t1",
            text: "Diagnosed wal_autocheckpoint bottleneck during large backfill ingestion.",
          },
        },
      ],
    });

    // Disconnect Cloud Box so it transitions to offline in Hub
    offlineMachine.mux.close();
    offlineMachine.adapter.close();
    await waitFor(
      () => hub.getStore().getMachine(offlineMachine.deviceId)?.status === "offline",
      4_000,
      "Cloud Box offline status transition",
    );

    // Create a Kanban Task and transition to `review` so situation snapshot shows 1 pending review
    const taskRes = (await client.mux.request("kanban.task.create", {
      title: "Audit M3 MCP read-only surface",
      description: "Verify zero write tools exposed to Hermes.",
      priority: "high",
    })) as unknown as KanbanTaskCreateResult;
    await client.mux.request("kanban.task.transition", {
      taskId: taskRes.task.taskId,
      status: "review",
    });

    // Subscribe to Hub events to verify mind.session.pins.updated broadcasts via hubSeq
    const hubEvents: EventFrame[] = [];
    client.mux.onEvent((ev) => hubEvents.push(ev));
    await client.mux.subscribe({
      id: "sub-hub-events",
      channel: EVENTS_CHANNEL,
      epochId: hub.getEpochId(),
      afterSeq: 0,
    });

    // Create Mind Session & test session-level Pin Focus RPCs + idempotency + role gate
    const created = (await client.mux.request("mind.session.create", {
      title: "Cross-Machine Triage",
    })) as unknown as MindSessionCreateResult;
    const mindSid = created.session.sessionId;

    // Machine role MUST be forbidden from mind.session.pin.* RPCs
    await expect(
      onlineMachine.mux.request("mind.session.pin.list", { sessionId: mindSid }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // Pin the OFFLINE machine's Coding Session using shorthand URI (with clientActionId idempotency!)
    const pinAdd1 = (await client.mux.request(
      "mind.session.pin.add",
      { sessionId: mindSid, uri: "koto://session/sess-cloud-wal" },
      { clientActionId: "act-pin-add-1" },
    )) as unknown as MindSessionPinAddResult;
    const pinAdd2 = (await client.mux.request(
      "mind.session.pin.add",
      { sessionId: mindSid, uri: "koto://session/sess-cloud-wal" },
      { clientActionId: "act-pin-add-1" },
    )) as unknown as MindSessionPinAddResult;
    expect(pinAdd2).toEqual(pinAdd1);
    expect(pinAdd1.pinned.uri).toBe(
      `koto://machine/${offlineMachine.deviceId}/project/proj-cloud/session/sess-cloud-wal`,
    );
    expect(pinAdd1.pinnedFocus).toHaveLength(1);

    // Verify mind.session.pins.updated was broadcast via hubSeq and persisted on detail/list
    await waitFor(
      () => hubEvents.some((e) => e.event === "mind.session.pins.updated"),
      4_000,
      "mind.session.pins.updated event",
    );

    const listedPins = (await client.mux.request("mind.session.pin.list", {
      sessionId: mindSid,
    })) as unknown as MindSessionPinListResult;
    expect(listedPins.pinnedFocus).toHaveLength(1);

    const sessionDetail = (await client.mux.request("mind.session.get", {
      sessionId: mindSid,
    })) as unknown as MindSessionGetResult;
    expect(sessionDetail.session.pinnedFocus).toHaveLength(1);
    expect(sessionDetail.pinnedFocus).toHaveLength(1);

    const sessionList = (await client.mux.request(
      "mind.session.list",
      {},
    )) as unknown as MindSessionListResult;
    expect(sessionList.sessions.find((s) => s.sessionId === mindSid)?.pinnedFocus).toHaveLength(1);

    // Send Mind prompt with explicit ref + inline @koto:// ref + session pin + live pre_llm_call & MCP probe!
    const sendRes = (await client.mux.request("mind.session.send", {
      sessionId: mindSid,
      text: [
        "[PROBE_KOTO_CONTEXT_AND_MCP]",
        `Compare @koto://kanban/${taskRes.task.taskId} with online project`,
        `[MCP_CALL:koto_search_sessions:${JSON.stringify({ query: "wal_autocheckpoint" })}]`,
        `[MCP_CALL:koto_read_project_file:${JSON.stringify({ projectId: "proj-mac", path: "src/index.ts" })}]`,
        `[MCP_CALL:koto_get_project_git_status:${JSON.stringify({ projectId: "proj-mac" })}]`,
        `[MCP_CALL:koto_read_project_file:${JSON.stringify({ projectId: "proj-cloud", path: "apps/hub/src/store.ts" })}]`,
      ].join("\n"),
      references: [{ uri: "koto://project/proj-mac" }],
    })) as unknown as MindSessionSendResult;

    expect(sendRes.status).toBe("streaming");
    expect(sendRes.resolvedReferences?.map((r) => r.kind)).toEqual([
      "project",
      "kanban",
      "session",
    ]);

    const completedEv = await waitFor(
      () =>
        hubEvents.find((e) => e.event === "mind.turn.completed" && e.payload.sessionId === mindSid),
      6_000,
      "mind.turn.completed for real pre_llm_call + MCP probe",
    );
    const replyText = String(completedEv.payload.text ?? "");

    // 1. Real Python koto-context pre_llm_call fetched live situation snapshot from Hub 127.0.0.1!
    expect(replyText).toContain("[PRE_LLM_CALL_CONTEXT]");
    expect(replyText).toContain("[Koto Live Situation]");
    expect(replyText).toContain("Mac Studio");
    expect(replyText).toContain("Cloud Box");
    expect(replyText).toContain("Implement koto-context MCP");
    expect(replyText).toContain("SQLite WAL Stall Analysis");
    expect(replyText).toContain("1 pending review");

    // 2. Hub loopback MCP server exposed strictly the 7 read-only + 4 managed Coding Session write tools (zero bare shell/file write/PTY)!
    expect(replyText).toContain(`[MCP_TOOLS]\n${JSON.stringify([...HUB_MCP_ALL_TOOL_NAMES])}`);

    // 3. Offline FTS5 search hit the disconnected Cloud Box transcript!
    expect(replyText).toContain("sess-cloud-wal");
    expect(replyText).toContain("wal_autocheckpoint");

    // 4. Online deep read succeeded on Mac Studio (file snippet + live git status)
    expect(replyText).toContain("kotoVersion = '1.0.0'");
    expect(replyText).toContain("feat/issue-47");

    // 5. Online deep read on OFFLINE Cloud Box immediately returned structured machine_disconnected!
    expect(replyText).toContain('"isError":true');
    expect(replyText).toContain('"code":"machine_disconnected"');

    // 6. Hub resolved & injected explicit project ref, inline kanban ref, and pinned session ref!
    expect(replyText).toContain("[Koto Focused Context References]");
    expect(replyText).toContain("Koto Mac");
    expect(replyText).toContain("Audit M3 MCP read-only surface");
    expect(replyText).toContain("diff-cloud-wal-9");

    // Test pin remove & pin set RPCs cleanly
    const removed = (await client.mux.request("mind.session.pin.remove", {
      sessionId: mindSid,
      uri: "koto://session/sess-cloud-wal",
    })) as unknown as MindSessionPinRemoveResult;
    expect(removed.removed).toBe(true);
    expect(removed.pinnedFocus).toHaveLength(0);

    const setRes = (await client.mux.request("mind.session.pin.set", {
      sessionId: mindSid,
      items: [
        { uri: `koto://machine/${onlineMachine.deviceId}` },
        { uri: `koto://kanban/${taskRes.task.taskId}` },
      ],
    })) as unknown as MindSessionPinSetResult;
    expect(setRes.pinnedFocus).toHaveLength(2);

    // Pin an unindexed session via shorthand URI, then remove it via canonical URI
    const preIndexAdded = (await client.mux.request("mind.session.pin.add", {
      sessionId: mindSid,
      uri: "koto://session/sess-preindex-42",
    })) as unknown as MindSessionPinAddResult;
    expect(preIndexAdded.pinned.uri).toBe("koto://session/sess-preindex-42");

    const removedViaCanonical = (await client.mux.request("mind.session.pin.remove", {
      sessionId: mindSid,
      uri: `koto://machine/${onlineMachine.deviceId}/project/proj-mac/session/sess-preindex-42`,
    })) as unknown as MindSessionPinRemoveResult;
    expect(removedViaCanonical.removed).toBe(true);
    expect(removedViaCanonical.pinnedFocus.some((p) => p.sessionId === "sess-preindex-42")).toBe(
      false,
    );
  });

  it("reports Kanban situation summary available=false before sync completes and after disconnect or stop", async () => {
    const { hub } = await startHubWithHermes();
    const service = hub.getHermesService();
    expect(service).not.toBeNull();
    if (service === null) {
      throw new Error("Expected HermesSidecarService");
    }

    // Wait for initial board sync to complete -> available=true
    await waitFor(
      () => service.getSituationTaskSummary().available === true,
      4_000,
      "initial Kanban board sync",
    );

    // Create a task in review so cached count is non-zero
    const createdTask = await service.createKanbanTask({
      title: "Review pending task",
      priority: "high",
    });
    await service.transitionKanbanTask({
      taskId: createdTask.task.taskId,
      status: "review",
    });
    expect(service.getSituationTaskSummary()).toMatchObject({
      available: true,
      pendingReviewCount: 1,
    });

    // Simulate pre-sync state while sidecar is still "ready" (e.g. initial getKanbanBoard pending/failed):
    // must NEVER return false-zero pendingReviewCount=0 with available=true!
    const internalService = service as unknown as {
      kanbanSummarySynced: boolean;
      kanbanTaskStatuses: Map<string, string>;
    };
    internalService.kanbanSummarySynced = false;
    internalService.kanbanTaskStatuses.clear();
    expect(service.supervisor.getHealth().status).toBe("ready");
    expect(service.getSituationTaskSummary()).toEqual({
      pendingReviewCount: 0,
      inProgressCount: 0,
      scheduledCount: 0,
      openCount: 0,
      available: false,
    });

    // Re-sync board -> available=true with pendingReviewCount=1
    await service.getKanbanBoard({});
    expect(service.getSituationTaskSummary()).toMatchObject({
      available: true,
      pendingReviewCount: 1,
    });

    // Simulate unexpected gateway/Kanban disconnect (SIGKILL sidecar): summary immediately resets to unavailable!
    const pidBeforeKill = service.supervisor.getHealth().pid;
    expect(pidBeforeKill).toBeGreaterThan(0);
    process.kill(pidBeforeKill as number, "SIGKILL");
    await waitFor(
      () => service.getSituationTaskSummary().available === false,
      4_000,
      "Kanban summary unavailable after sidecar disconnect",
    );

    // After supervisor restarts and re-syncs board, available becomes true again
    await waitFor(
      () =>
        service.supervisor.getHealth().status === "ready" &&
        service.getSituationTaskSummary().available === true,
      6_000,
      "Kanban summary re-synced after sidecar restart",
    );

    // On stop(), summary resets to available=false and clears cached statuses
    await service.stop();
    expect(service.getSituationTaskSummary()).toEqual({
      pendingReviewCount: 0,
      inProgressCount: 0,
      scheduledCount: 0,
      openCount: 0,
      available: false,
    });
  });

  it("immediately returns machine_disconnected from MCP if target Machine disconnects mid-call", async () => {
    const { hub, httpUrl, wsUrl } = await startHubWithHermes();
    const machine = await enrollAndConnect(hub, httpUrl, wsUrl, "machine", "Flaky Mac");
    const internalInfo = hub.getInternalLoopbackInfo();
    expect(internalInfo).not.toBeNull();
    if (internalInfo === null) {
      throw new Error("Missing internal loopback info");
    }

    const nowIso = new Date().toISOString();
    await machine.mux.request("hub.machine.sync.hello", {
      machine: {
        machineId: machine.deviceId,
        name: "Flaky Mac",
        platform: "darwin",
        arch: "arm64",
        status: "online",
        epochId: "ep-flaky-1",
        machineSeq: 1,
        localCeiling: "read-only",
        effectiveAuthorizationLevel: "read-only",
        maxRuntimeMode: "auto-accept-edits",
        mindMaxRuntimeMode: "approval-required",
        allowRemoteTerminal: false,
        startedAt: nowIso,
      },
      epochId: "ep-flaky-1",
      machineSeq: 1,
      projects: [
        {
          projectId: "proj-flaky",
          machineId: machine.deviceId,
          rootPath: "/Users/dev/flaky",
          name: "Flaky",
          createdAt: nowIso,
          updatedAt: nowIso,
        },
      ],
      sessions: [],
    });

    // Machine receives project.file.read and abruptly drops its connection mid-call!
    machine.mux.onRequest(async () => {
      setTimeout(() => {
        machine.mux.close();
        machine.adapter.close();
      }, 20);
      return await new Promise(() => {
        // Never resolves because connection drops mid-call
      });
    });

    const startedAt = Date.now();
    const res = await fetch(internalInfo.mcpUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${internalInfo.authToken}`,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: {
          name: "koto_read_project_file",
          arguments: { projectId: "proj-flaky", path: "README.md" },
        },
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      result: { isError: boolean; structuredContent: { error: { code: string } } };
    };
    expect(body.result.isError).toBe(true);
    expect(body.result.structuredContent.error.code).toBe("machine_disconnected");
    expect(Date.now() - startedAt).toBeLessThan(3_000);
  });
});
