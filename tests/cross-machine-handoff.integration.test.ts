import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import { MachineDaemon } from "../apps/machine/src/daemon.ts";
import type {
  HarnessAdapter,
  HarnessCreateSessionInput,
  HarnessPromptCallbacks,
  HarnessPromptInput,
  HarnessPromptResult,
  HarnessResumeSessionInput,
  HarnessSessionHandle,
} from "../apps/machine/src/harness/adapter.ts";
import { enrollMachineWithHub } from "../apps/machine/src/hub-credentials.ts";
import type {
  EventFrame,
  HarnessCapabilities,
  HarnessId,
  HubSessionHandoffPreviewResult,
  HubSessionHandoffResult,
  ProjectRegisterResult,
  SessionCreateResult,
} from "../packages/protocol/src/index.ts";
import {
  EVENTS_CHANNEL,
  isKotoTransportError,
  WssOutboundAdapter,
} from "../packages/transport/src/index.ts";

const FAKE_CAPABILITIES: HarnessCapabilities = {
  resumeSession: true,
  loadSession: true,
  listSessions: false,
  cancelTurn: true,
  steerTurn: false,
  requestPermission: false,
  thinkingStream: true,
  planStream: false,
  diffStream: true,
  imageInput: false,
  embeddedContext: false,
  rewindCheckpoint: false,
};

function createRecordingHarnessAdapter(
  harnessId: HarnessId,
  receivedPrompts: Array<{ readonly sessionId: string; readonly prompt: string }>,
): HarnessAdapter {
  let counter = 0;
  const loaded = new Set<string>();

  return {
    harnessId,
    getDefaultCapabilities: () => FAKE_CAPABILITIES,
    async probe() {
      return {
        status: "ready",
        models: [
          { id: `${harnessId}-model`, name: `${harnessId} Model`, supportedThinkingLevels: [] },
        ],
        capabilities: FAKE_CAPABILITIES,
      };
    },
    async createSession(input: HarnessCreateSessionInput): Promise<HarnessSessionHandle> {
      counter += 1;
      loaded.add(input.sessionId);
      return {
        harnessId,
        harnessSessionId: `${harnessId}-sess-${counter}`,
        capabilities: FAKE_CAPABILITIES,
      };
    },
    async resumeSession(input: HarnessResumeSessionInput): Promise<HarnessSessionHandle> {
      loaded.add(input.sessionId);
      return {
        harnessId,
        harnessSessionId: input.harnessSessionId,
        capabilities: FAKE_CAPABILITIES,
      };
    },
    async prompt(
      input: HarnessPromptInput,
      callbacks: HarnessPromptCallbacks,
    ): Promise<HarnessPromptResult> {
      receivedPrompts.push({ sessionId: input.sessionId, prompt: input.prompt });
      callbacks.onTextDelta(`Ack from ${harnessId}: received handoff`);
      callbacks.onDiffUpdate?.({
        diffHash: `diff-${Date.now()}`,
        files: [{ path: "src/app.ts", status: "modified", additions: 4, deletions: 1 }],
        totalAdditions: 4,
        totalDeletions: 1,
      });
      return {
        stopReason: "end_turn",
      };
    },
    async cancel(): Promise<void> {},
    async unloadSession(sessionId: string): Promise<void> {
      loaded.delete(sessionId);
    },
    isSessionLoaded: (sessionId: string) => loaded.has(sessionId),
    async dispose(): Promise<void> {
      loaded.clear();
    },
  };
}

function initBareRemoteAndClones(baseDir: string): {
  readonly bareRemoteDir: string;
  readonly repoA: string;
  readonly repoB: string;
  readonly unrelatedRepoB: string;
} {
  const bareRemoteDir = join(baseDir, "origin-koto.git");
  const repoA = join(baseDir, "machine-a-koto");
  const repoB = join(baseDir, "machine-b-koto");
  const unrelatedRepoB = join(baseDir, "machine-b-unrelated");

  mkdirSync(bareRemoteDir, { recursive: true });
  execFileSync("git", ["init", "--bare", "-b", "main"], { cwd: bareRemoteDir, stdio: "ignore" });

  execFileSync("git", ["clone", bareRemoteDir, repoA], { stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Koto Test"], { cwd: repoA, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@koto.local"], { cwd: repoA, stdio: "ignore" });
  writeFileSync(join(repoA, "README.md"), "# Koto Repo\n", "utf8");
  mkdirSync(join(repoA, "src"), { recursive: true });
  writeFileSync(join(repoA, "src/app.ts"), "export const v = 1;\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: repoA, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: repoA, stdio: "ignore" });
  execFileSync("git", ["push", "-u", "origin", "main"], { cwd: repoA, stdio: "ignore" });

  execFileSync("git", ["clone", bareRemoteDir, repoB], { stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Koto Test"], { cwd: repoB, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@koto.local"], { cwd: repoB, stdio: "ignore" });

  // Configure canonical remote URLs (HTTPS on Machine A, SSH on Machine B -> identical repoIdentity)
  execFileSync("git", ["remote", "set-url", "origin", "https://github.com/youranreus/Koto.git"], {
    cwd: repoA,
    stdio: "ignore",
  });
  execFileSync("git", ["remote", "set-url", "origin", "git@github.com:youranreus/Koto.git"], {
    cwd: repoB,
    stdio: "ignore",
  });

  mkdirSync(unrelatedRepoB, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: unrelatedRepoB, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Koto Test"], {
    cwd: unrelatedRepoB,
    stdio: "ignore",
  });
  execFileSync("git", ["config", "user.email", "test@koto.local"], {
    cwd: unrelatedRepoB,
    stdio: "ignore",
  });
  writeFileSync(join(unrelatedRepoB, "notes.txt"), "unrelated\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: unrelatedRepoB, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init unrelated"], { cwd: unrelatedRepoB, stdio: "ignore" });

  return { bareRemoteDir, repoA, repoB, unrelatedRepoB };
}

async function waitFor<T>(
  predicate: () => T | Promise<T | undefined | false> | undefined | false,
  timeoutMs = 10_000,
  intervalMs = 30,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) {
      return val;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms`);
}

describe("Cross-Machine Handoff E2E Integration (Hub + Machine A + Machine B)", () => {
  const tempDirs: string[] = [];
  const cleanups: Array<() => Promise<void>> = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      try {
        await fn();
      } catch {
        // ignore teardown errors
      }
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  async function enrollClient(hub: HubDaemon, deviceName: string) {
    const listen = hub.getListenInfo();
    if (!listen) throw new Error("Hub not started");
    const issued = hub.issueLocalEnrollCode({ role: "client", label: deviceName });
    const res = await fetch(`${listen.httpUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: issued.code,
        role: "client",
        deviceName,
        platform: "darwin",
        arch: "arm64",
      }),
    });
    expect(res.status).toBe(200);
    return (await res.json()) as {
      readonly deviceId: string;
      readonly credential: string;
      readonly wsUrl: string;
    };
  }

  it("supports repoIdentity recommendation, live uncommitted/unpushed warnings, offline source fallback, lineage pointers, role gating, and clientActionId idempotency", async () => {
    const rootDir = makeTempDir("koto-xm-handoff-");
    const hubDataDir = join(rootDir, "hub-data");
    const machineADir = join(rootDir, "machine-a");
    const machineBDir = join(rootDir, "machine-b");
    const { repoA, repoB, unrelatedRepoB } = initBareRemoteAndClones(join(rootDir, "repos"));

    const hub = new HubDaemon({
      host: "127.0.0.1",
      port: 0,
      dataDir: hubDataDir,
      hermesEnabled: false,
    });
    cleanups.push(async () => {
      await hub.shutdown({ drainTimeoutMs: 1_000 });
    });
    const hubListen = await hub.start();

    // Enroll Machine A & Machine B
    const machineAIssued = hub.issueLocalEnrollCode({ role: "machine", label: "MacBook Pro" });
    await enrollMachineWithHub({
      baseDir: machineADir,
      enrollUri: machineAIssued.enrollUri,
      deviceName: "MacBook Pro",
    });

    const machineBIssued = hub.issueLocalEnrollCode({ role: "machine", label: "Cloud VPS" });
    await enrollMachineWithHub({
      baseDir: machineBDir,
      enrollUri: machineBIssued.enrollUri,
      deviceName: "Cloud VPS",
    });

    const promptsA: Array<{ readonly sessionId: string; readonly prompt: string }> = [];
    const promptsB: Array<{ readonly sessionId: string; readonly prompt: string }> = [];

    const machineA = new MachineDaemon({
      baseDir: machineADir,
      port: 0,
      shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      autoProbeHarnessesOnStart: false,
      harnessAdapters: new Map([
        ["antigravity", createRecordingHarnessAdapter("antigravity", promptsA)],
      ]),
      hubBackoff: { initialDelayMs: 30, maxDelayMs: 100, jitterRatio: 0 },
      hubBackfillYieldMs: 0,
    });
    cleanups.push(async () => {
      await machineA.shutdown({ drainTimeoutMs: 1_000 });
    });
    await machineA.start();

    const machineB = new MachineDaemon({
      baseDir: machineBDir,
      port: 0,
      shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      autoProbeHarnessesOnStart: false,
      harnessAdapters: new Map([["codex", createRecordingHarnessAdapter("codex", promptsB)]]),
      hubBackoff: { initialDelayMs: 30, maxDelayMs: 100, jitterRatio: 0 },
      hubBackfillYieldMs: 0,
    });
    cleanups.push(async () => {
      await machineB.shutdown({ drainTimeoutMs: 1_000 });
    });
    await machineB.start();

    const discoveryA = machineA.getDiscoveryInfo();
    const discoveryB = machineB.getDiscoveryInfo();
    if (discoveryA === null || discoveryB === null) {
      throw new Error("Machine discovery info missing");
    }
    const machineAId = discoveryA.machineId;
    const machineBId = discoveryB.machineId;

    // Wait for both machines to connect & hello-sync with Hub
    await waitFor(() => {
      const machines = hub.getStore().listMachines().machines;
      const onlineIds = new Set(
        machines.filter((m) => m.status === "online").map((m) => m.machineId),
      );
      return onlineIds.has(machineAId) && onlineIds.has(machineBId);
    });

    // Connect a paired Client to Hub
    const clientCred = await enrollClient(hub, "KotoMac Test");
    const clientAdapter = new WssOutboundAdapter({
      url: clientCred.wsUrl,
      token: clientCred.credential,
      role: "client",
      deviceId: clientCred.deviceId,
      allowInsecureLoopbackWs: true,
      autoReconnect: false,
    });
    const clientConn = await clientAdapter.connect();
    const clientMux = clientConn.createStreamMux({ heartbeat: { enabled: false } });
    const hubEvents: EventFrame[] = [];
    clientMux.onEvent((ev) => hubEvents.push(ev));
    cleanups.push(async () => {
      clientMux.close();
      clientConn.close();
    });
    await clientMux.subscribe({ id: randomUUID(), channel: EVENTS_CHANNEL });

    // Register same-repo projects on Machine A and Machine B, plus an unrelated project on Machine B
    const regProjA = (await clientMux.request(
      "hub.machine.proxy",
      {
        machineId: machineAId,
        method: "project.register",
        params: { rootPath: repoA, name: "Koto Mac" },
      },
      { clientActionId: randomUUID() },
    )) as ProjectRegisterResult;

    const regProjBUnrelated = (await clientMux.request(
      "hub.machine.proxy",
      {
        machineId: machineBId,
        method: "project.register",
        params: { rootPath: unrelatedRepoB, name: "AAA Unrelated" },
      },
      { clientActionId: randomUUID() },
    )) as ProjectRegisterResult;

    const regProjBSameRepo = (await clientMux.request(
      "hub.machine.proxy",
      {
        machineId: machineBId,
        method: "project.register",
        params: { rootPath: repoB, name: "ZZZ Koto VPS" },
      },
      { clientActionId: randomUUID() },
    )) as ProjectRegisterResult;

    expect(regProjA.project.repoIdentity).toBeTruthy();
    expect(regProjBSameRepo.project.repoIdentity).toBe(regProjA.project.repoIdentity);
    expect(regProjBUnrelated.project.repoIdentity).not.toBe(regProjA.project.repoIdentity);

    // Wait for Hub to index all 3 projects
    await waitFor(() => hub.getStore().listProjects().projects.length >= 3);

    // Create a Coding Session on Machine A with a real user prompt turn
    const createdA = (await clientMux.request(
      "hub.machine.proxy",
      {
        machineId: machineAId,
        method: "session.create",
        params: {
          projectId: regProjA.project.projectId,
          harnessId: "antigravity",
          title: "Refactor auth flow",
          prompt: "Please inspect src/app.ts and outline the refactor plan",
        },
      },
      { clientActionId: randomUUID() },
    )) as SessionCreateResult;

    // Wait for Machine A's turn + transcript + diff summary to sync to Hub
    await waitFor(() => {
      const transcript = hub.getStore().getSessionTranscript({
        sessionId: createdA.session.sessionId,
        machineId: machineAId,
      });
      const diff = hub.getStore().getSessionDiffSummary({
        sessionId: createdA.session.sessionId,
        machineId: machineAId,
      });
      return transcript.entries.length >= 2 && diff.summary !== undefined;
    });

    // Introduce BOTH an unpushed commit AND an uncommitted file on Machine A!
    writeFileSync(join(repoA, "src/app.ts"), "export const v = 2;\n", "utf8");
    execFileSync("git", ["add", "src/app.ts"], { cwd: repoA, stdio: "ignore" });
    execFileSync("git", ["commit", "-m", "local unpushed refactor"], {
      cwd: repoA,
      stdio: "ignore",
    });
    writeFileSync(join(repoA, "src/uncommitted-secret.ts"), "export const wip = true;\n", "utf8");

    // 1. Preview cross-Machine Handoff while Machine A is ONLINE
    const previewOnline = (await clientMux.request("hub.session.handoff.preview", {
      sourceSessionId: createdA.session.sessionId,
      sourceMachineId: machineAId,
    })) as HubSessionHandoffPreviewResult;

    expect(previewOnline.sourceMachineOnline).toBe(true);
    expect(previewOnline.workspaceVerified).toBe(true);
    expect(previewOnline.hasUncommittedChanges).toBe(true);
    expect(previewOnline.hasUnpushedCommits).toBe(true);
    expect(previewOnline.workspace.isDirty).toBe(true);
    expect(previewOnline.workspace.changedFilesCount).toBeGreaterThanOrEqual(1);
    expect(previewOnline.workspace.dirtySummary).toContain("src/uncommitted-secret.ts");
    expect(previewOnline.workspace.unpushedCommitCount).toBe(1);
    expect(previewOnline.warnings.some((w) => w.includes("未提交"))).toBe(true);
    expect(previewOnline.warnings.some((w) => w.includes("未 push"))).toBe(true);
    // Same repoIdentity on online remote Machine B MUST be ranked #1 (even though alphabetically "ZZZ" > "AAA")
    expect(previewOnline.recommendedTargetProjects[0]?.projectId).toBe(
      regProjBSameRepo.project.projectId,
    );

    // 2. Execute cross-Machine Handoff (Machine A -> Machine B, Antigravity -> Codex, with new Worktree)
    const handoffActionId = randomUUID();
    const handoffRes = (await clientMux.request(
      "hub.session.handoff",
      {
        sourceSessionId: createdA.session.sessionId,
        targetMachineId: machineBId,
        targetProjectId: regProjBSameRepo.project.projectId,
        targetHarnessId: "codex",
        createWorktree: {
          branch: "feat/handoff-vps",
          createBranch: true,
        },
        note: "Continue refactor on VPS after pulling branch",
        autoStartTurn: true,
      },
      { clientActionId: handoffActionId, timeoutMs: 30_000 },
    )) as HubSessionHandoffResult;

    expect(handoffRes.sourceMachineOnline).toBe(true);
    expect(handoffRes.workspaceVerified).toBe(true);
    expect(handoffRes.session.machineId).toBe(machineBId);
    expect(handoffRes.session.projectId).toBe(regProjBSameRepo.project.projectId);
    expect(handoffRes.session.harnessId).toBe("codex");
    expect(handoffRes.session.origin).toBe("handoff");
    expect(handoffRes.session.handoffFromSessionId).toBe(createdA.session.sessionId);
    expect(handoffRes.session.handoffSource?.machineId).toBe(machineAId);
    expect(handoffRes.session.handoffSource?.sessionId).toBe(createdA.session.sessionId);
    expect(handoffRes.session.branch).toBe("feat/handoff-vps");
    expect(handoffRes.brief.renderedPrompt).toContain("Uncommitted Changes**: YES");
    expect(handoffRes.brief.renderedPrompt).toContain("NOT automatically synced across Machines");
    expect(handoffRes.brief.renderedPrompt).toContain("Unpushed Commits**: 1");
    expect(handoffRes.brief.renderedPrompt).toContain("src/uncommitted-secret.ts");
    expect(handoffRes.brief.renderedPrompt).toContain("Please inspect src/app.ts");

    // Verify Machine B received the exact handoff brief prompt and did NOT receive Machine A's uncommitted file!
    await waitFor(() => promptsB.some((p) => p.sessionId === handoffRes.session.sessionId));
    expect(existsSync(join(handoffRes.session.cwd, "src/uncommitted-secret.ts"))).toBe(false);
    expect(existsSync(join(repoB, "src/uncommitted-secret.ts"))).toBe(false);

    // Verify Hub broadcast session.created for the new cross-machine session
    await waitFor(() =>
      hubEvents.some(
        (ev) =>
          ev.event === "session.created" &&
          (ev.payload as { session?: { sessionId?: string } }).session?.sessionId ===
            handoffRes.session.sessionId,
      ),
    );

    // 3. Verify 24h clientActionId idempotency on hub.session.handoff
    const retryRes = (await clientMux.request(
      "hub.session.handoff",
      {
        sourceSessionId: createdA.session.sessionId,
        targetMachineId: machineBId,
        targetProjectId: regProjBSameRepo.project.projectId,
        targetHarnessId: "codex",
        note: "Continue refactor on VPS after pulling branch",
        autoStartTurn: true,
      },
      { clientActionId: handoffActionId },
    )) as HubSessionHandoffResult;
    expect(retryRes.session.sessionId).toBe(handoffRes.session.sessionId);

    // 4. Verify role gating: machine role CANNOT call hub.session.handoff.preview or hub.session.handoff
    const rogueMachineIssued = hub.issueLocalEnrollCode({ role: "machine", label: "Rogue Box" });
    const rogueRes = await fetch(`${hubListen.httpUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: rogueMachineIssued.code,
        role: "machine",
        deviceName: "Rogue Box",
      }),
    });
    const rogueCred = (await rogueRes.json()) as {
      readonly deviceId: string;
      readonly credential: string;
      readonly wsUrl: string;
    };
    const rogueAdapter = new WssOutboundAdapter({
      url: rogueCred.wsUrl,
      token: rogueCred.credential,
      role: "machine",
      deviceId: rogueCred.deviceId,
      allowInsecureLoopbackWs: true,
      autoReconnect: false,
    });
    const rogueConn = await rogueAdapter.connect();
    const rogueMux = rogueConn.createStreamMux({ heartbeat: { enabled: false } });
    cleanups.push(async () => {
      rogueMux.close();
      rogueConn.close();
    });

    await expect(
      rogueMux.request("hub.session.handoff.preview", {
        sourceSessionId: createdA.session.sessionId,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    await expect(
      rogueMux.request(
        "hub.session.handoff",
        {
          sourceSessionId: createdA.session.sessionId,
          targetMachineId: machineBId,
          targetProjectId: regProjBSameRepo.project.projectId,
          targetHarnessId: "codex",
        },
        { clientActionId: randomUUID() },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // 5. Offline source Machine fallback: stop Machine A, then preview & execute handoff to online Machine B
    await machineA.shutdown({ drainTimeoutMs: 1_000 });
    await waitFor(() => hub.getStore().getMachine(machineAId)?.status === "offline");

    const previewOffline = (await clientMux.request("hub.session.handoff.preview", {
      sourceSessionId: createdA.session.sessionId,
      sourceMachineId: machineAId,
    })) as HubSessionHandoffPreviewResult;

    expect(previewOffline.sourceMachineOnline).toBe(false);
    expect(previewOffline.workspaceVerified).toBe(false);
    expect(
      previewOffline.warnings.some((w) => w.includes("离线") && w.includes("无法实时验证")),
    ).toBe(true);

    const offlineHandoffRes = (await clientMux.request(
      "hub.session.handoff",
      {
        sourceSessionId: createdA.session.sessionId,
        targetMachineId: machineBId,
        targetProjectId: regProjBSameRepo.project.projectId,
        targetHarnessId: "codex",
        useMainWorkspace: true,
        autoStartTurn: false,
      },
      { clientActionId: randomUUID() },
    )) as HubSessionHandoffResult;

    expect(offlineHandoffRes.sourceMachineOnline).toBe(false);
    expect(offlineHandoffRes.workspaceVerified).toBe(false);
    expect(offlineHandoffRes.session.machineId).toBe(machineBId);
    expect(offlineHandoffRes.session.handoffFromSessionId).toBe(createdA.session.sessionId);
    expect(offlineHandoffRes.brief.renderedPrompt).toContain(
      "WARNING (Source Machine Offline / Unverified Workspace)",
    );
    expect(offlineHandoffRes.brief.recentTranscript.length).toBeGreaterThanOrEqual(1);
    expect(offlineHandoffRes.brief.workspace.diffFiles?.length).toBeGreaterThanOrEqual(1);

    // 6. Offline target Machine rejection (Invariant 2)
    await machineB.shutdown({ drainTimeoutMs: 1_000 });
    await waitFor(() => hub.getStore().getMachine(machineBId)?.status === "offline");

    await expect(
      clientMux.request(
        "hub.session.handoff",
        {
          sourceSessionId: createdA.session.sessionId,
          targetMachineId: machineBId,
          targetProjectId: regProjBSameRepo.project.projectId,
          targetHarnessId: "codex",
        },
        { clientActionId: randomUUID() },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "machine_disconnected",
    );
  }, 30_000);

  it("synthesizes clientActionId when omitted on hub.session.handoff and preserves sourceMachineOnline=true on non-connectivity workspace errors", async () => {
    const rootDir = makeTempDir("koto-xm-handoff-edge-");
    const hubDataDir = join(rootDir, "hub-data");
    const machineADir = join(rootDir, "machine-a");
    const machineBDir = join(rootDir, "machine-b");
    const { repoA, repoB } = initBareRemoteAndClones(join(rootDir, "repos"));

    const hub = new HubDaemon({
      host: "127.0.0.1",
      port: 0,
      dataDir: hubDataDir,
      hermesEnabled: false,
    });
    cleanups.push(async () => {
      await hub.shutdown({ drainTimeoutMs: 1_000 });
    });
    await hub.start();

    const machineAIssued = hub.issueLocalEnrollCode({ role: "machine", label: "Source Mac" });
    await enrollMachineWithHub({
      baseDir: machineADir,
      enrollUri: machineAIssued.enrollUri,
      deviceName: "Source Mac",
    });

    const machineBIssued = hub.issueLocalEnrollCode({ role: "machine", label: "Target VPS" });
    await enrollMachineWithHub({
      baseDir: machineBDir,
      enrollUri: machineBIssued.enrollUri,
      deviceName: "Target VPS",
    });

    const promptsA: Array<{ readonly sessionId: string; readonly prompt: string }> = [];
    const promptsB: Array<{ readonly sessionId: string; readonly prompt: string }> = [];

    const machineA = new MachineDaemon({
      baseDir: machineADir,
      port: 0,
      shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      autoProbeHarnessesOnStart: false,
      harnessAdapters: new Map([
        ["antigravity", createRecordingHarnessAdapter("antigravity", promptsA)],
        ["codex", createRecordingHarnessAdapter("codex", promptsA)],
      ]),
      hubBackoff: { initialDelayMs: 30, maxDelayMs: 100, jitterRatio: 0 },
      hubBackfillYieldMs: 0,
    });
    cleanups.push(async () => {
      await machineA.shutdown({ drainTimeoutMs: 1_000 });
    });
    await machineA.start();

    const machineB = new MachineDaemon({
      baseDir: machineBDir,
      port: 0,
      shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      autoProbeHarnessesOnStart: false,
      harnessAdapters: new Map([["codex", createRecordingHarnessAdapter("codex", promptsB)]]),
      hubBackoff: { initialDelayMs: 30, maxDelayMs: 100, jitterRatio: 0 },
      hubBackfillYieldMs: 0,
    });
    cleanups.push(async () => {
      await machineB.shutdown({ drainTimeoutMs: 1_000 });
    });
    await machineB.start();

    const machineAId = machineA.getDiscoveryInfo()?.machineId;
    const machineBId = machineB.getDiscoveryInfo()?.machineId;
    if (!machineAId || !machineBId) {
      throw new Error("Machine discovery info missing");
    }

    await waitFor(() => {
      const onlineIds = new Set(
        hub
          .getStore()
          .listMachines()
          .machines.filter((m) => m.status === "online")
          .map((m) => m.machineId),
      );
      return onlineIds.has(machineAId) && onlineIds.has(machineBId);
    });

    const clientCred = await enrollClient(hub, "KotoMac Edge Test");
    const clientAdapter = new WssOutboundAdapter({
      url: clientCred.wsUrl,
      token: clientCred.credential,
      role: "client",
      deviceId: clientCred.deviceId,
      allowInsecureLoopbackWs: true,
      autoReconnect: false,
    });
    const clientConn = await clientAdapter.connect();
    const clientMux = clientConn.createStreamMux({ heartbeat: { enabled: false } });
    cleanups.push(async () => {
      clientMux.close();
      clientConn.close();
    });

    const regProjA = (await clientMux.request(
      "hub.machine.proxy",
      {
        machineId: machineAId,
        method: "project.register",
        params: { rootPath: repoA, name: "Source Repo" },
      },
      { clientActionId: randomUUID() },
    )) as ProjectRegisterResult;

    const regProjB = (await clientMux.request(
      "hub.machine.proxy",
      {
        machineId: machineBId,
        method: "project.register",
        params: { rootPath: repoB, name: "Target Repo" },
      },
      { clientActionId: randomUUID() },
    )) as ProjectRegisterResult;

    await waitFor(() => hub.getStore().listProjects().projects.length >= 2);

    const createdA = (await clientMux.request(
      "hub.machine.proxy",
      {
        machineId: machineAId,
        method: "session.create",
        params: {
          projectId: regProjA.project.projectId,
          harnessId: "antigravity",
          title: "Edge case source session",
          prompt: "Inspect repo before deletion",
        },
      },
      { clientActionId: randomUUID() },
    )) as SessionCreateResult;

    await waitFor(() => {
      const transcript = hub.getStore().getSessionTranscript({
        sessionId: createdA.session.sessionId,
        machineId: machineAId,
      });
      return transcript.entries.length >= 2;
    });

    // 1. Calling hub.session.handoff WITHOUT clientActionId must succeed cleanly (cross-machine & same-machine)
    const crossNoActionId = (await clientMux.request(
      "hub.session.handoff",
      {
        sourceSessionId: createdA.session.sessionId,
        targetMachineId: machineBId,
        targetProjectId: regProjB.project.projectId,
        targetHarnessId: "codex",
        useMainWorkspace: true,
        autoStartTurn: false,
      },
      { timeoutMs: 30_000 },
    )) as HubSessionHandoffResult;

    expect(crossNoActionId.session.machineId).toBe(machineBId);
    expect(crossNoActionId.session.handoffFromSessionId).toBe(createdA.session.sessionId);
    expect(crossNoActionId.sourceMachineOnline).toBe(true);
    expect(crossNoActionId.workspaceVerified).toBe(true);

    const sameNoActionId = (await clientMux.request(
      "hub.session.handoff",
      {
        sourceSessionId: createdA.session.sessionId,
        targetMachineId: machineAId,
        targetProjectId: regProjA.project.projectId,
        targetHarnessId: "codex",
        useMainWorkspace: true,
        autoStartTurn: false,
      },
      { timeoutMs: 30_000 },
    )) as HubSessionHandoffResult;

    expect(sameNoActionId.session.machineId).toBe(machineAId);
    expect(sameNoActionId.session.handoffFromSessionId).toBe(createdA.session.sessionId);

    // 2. Delete source workspace directory on disk while Machine A remains ONLINE -> non-connectivity git error
    rmSync(repoA, { recursive: true, force: true });
    expect(hub.getStore().getMachine(machineAId)?.status).toBe("online");

    const previewBrokenWorkspace = (await clientMux.request("hub.session.handoff.preview", {
      sourceSessionId: createdA.session.sessionId,
      sourceMachineId: machineAId,
    })) as HubSessionHandoffPreviewResult;

    expect(previewBrokenWorkspace.sourceMachineOnline).toBe(true);
    expect(previewBrokenWorkspace.workspaceVerified).toBe(false);
    expect(previewBrokenWorkspace.workspace.sourceMachineOnline).toBe(true);
    expect(previewBrokenWorkspace.workspace.workspaceVerified).toBe(false);
    expect(previewBrokenWorkspace.warnings.some((w) => w.includes("当前离线"))).toBe(false);
    expect(
      previewBrokenWorkspace.warnings.some((w) => w.includes("在线") && w.includes("Git 状态失败")),
    ).toBe(true);

    const handoffBrokenWorkspace = (await clientMux.request(
      "hub.session.handoff",
      {
        sourceSessionId: createdA.session.sessionId,
        targetMachineId: machineBId,
        targetProjectId: regProjB.project.projectId,
        targetHarnessId: "codex",
        useMainWorkspace: true,
        autoStartTurn: false,
      },
      { timeoutMs: 30_000 },
    )) as HubSessionHandoffResult;

    expect(handoffBrokenWorkspace.sourceMachineOnline).toBe(true);
    expect(handoffBrokenWorkspace.workspaceVerified).toBe(false);
    expect(handoffBrokenWorkspace.warnings.some((w) => w.includes("当前离线"))).toBe(false);
    expect(handoffBrokenWorkspace.brief.renderedPrompt).toContain(
      "WARNING (Workspace Verification Failed on Online Source Machine)",
    );
    expect(handoffBrokenWorkspace.brief.renderedPrompt).not.toContain(
      "WARNING (Source Machine Offline / Unverified Workspace)",
    );
  }, 30_000);
});
