import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createConnection, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import { MachineDaemon } from "../apps/machine/src/daemon.ts";
import { runMachineDoctor } from "../apps/machine/src/doctor.ts";
import type {
  HarnessAdapter,
  HarnessCreateSessionInput,
  HarnessPromptCallbacks,
  HarnessPromptInput,
  HarnessPromptResult,
  HarnessResumeSessionInput,
  HarnessSessionHandle,
} from "../apps/machine/src/harness/adapter.ts";
import {
  enrollMachineWithHub,
  loadHubCredentials,
  saveHubCredentials,
} from "../apps/machine/src/hub-credentials.ts";
import { resolveMachinePaths } from "../apps/machine/src/paths.ts";
import type {
  EventFrame,
  HarnessCapabilities,
  HubMachinesListResult,
  HubProjectsListResult,
  HubSearchResult,
  HubSessionDiffSummaryResult,
  HubSessionTranscriptResult,
  JsonObject,
  ProjectFileReadResult,
  ProjectGitStatusResult,
  SessionCreateResult,
} from "../packages/protocol/src/index.ts";
import {
  EVENTS_CHANNEL,
  isKotoTransportError,
  MACHINE_BACKFILL_MAX_BATCH_BYTES,
  MACHINE_BACKFILL_MAX_BATCH_EVENTS,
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

function createFakeHarnessAdapter(options?: {
  readonly hangProbe?: boolean;
  readonly onProbeHangStarted?: () => void;
}): HarnessAdapter {
  let counter = 0;
  const loadedSessions = new Set<string>();
  const pendingProbeResolvers: Array<() => void> = [];

  return {
    harnessId: "antigravity",
    getDefaultCapabilities: () => FAKE_CAPABILITIES,
    async probe() {
      if (options?.hangProbe === true) {
        options.onProbeHangStarted?.();
        await new Promise<void>((resolve) => {
          pendingProbeResolvers.push(resolve);
          const timer = setTimeout(resolve, 30_000);
          timer.unref();
        });
      }
      return {
        status: "ready",
        models: [{ id: "fake-model", name: "Fake Model", supportedThinkingLevels: [] }],
        capabilities: FAKE_CAPABILITIES,
      };
    },
    async createSession(input: HarnessCreateSessionInput): Promise<HarnessSessionHandle> {
      counter += 1;
      loadedSessions.add(input.sessionId);
      const harnessSessionId = `fake-sess-${counter}`;
      return {
        harnessId: "antigravity",
        harnessSessionId,
        capabilities: FAKE_CAPABILITIES,
      };
    },
    async resumeSession(input: HarnessResumeSessionInput): Promise<HarnessSessionHandle> {
      loadedSessions.add(input.sessionId);
      return {
        harnessId: "antigravity",
        harnessSessionId: input.harnessSessionId,
        capabilities: FAKE_CAPABILITIES,
      };
    },
    async prompt(
      input: HarnessPromptInput,
      callbacks: HarnessPromptCallbacks,
    ): Promise<HarnessPromptResult> {
      callbacks.onThinkingDelta(`Thinking about: ${input.prompt}`);
      callbacks.onTextDelta(`Completed task: ${input.prompt}`);
      callbacks.onDiffUpdate?.({
        diffHash: `sha256:diff-${counter}`,
        files: [
          {
            path: "src/synced-feature.ts",
            status: "modified",
            additions: 14,
            deletions: 2,
          },
        ],
        totalAdditions: 14,
        totalDeletions: 2,
      });
      return { stopReason: "end_turn" };
    },
    async cancel() {},
    async unloadSession(sessionId: string) {
      loadedSessions.delete(sessionId);
    },
    isSessionLoaded(sessionId: string) {
      return loadedSessions.has(sessionId);
    },
    async dispose() {
      loadedSessions.clear();
      for (const resolve of pendingProbeResolvers.splice(0)) {
        resolve();
      }
    },
  };
}

function initGitRepoWithRemote(dir: string, remoteUrl: string): void {
  mkdirSync(join(dir, "src"), { recursive: true });
  execFileSync("git", ["init", "-b", "master"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "dev@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Koto Dev"], { cwd: dir });
  execFileSync("git", ["remote", "add", "origin", remoteUrl], { cwd: dir });
  writeFileSync(
    join(dir, "src/synced-feature.ts"),
    "export const greeting = 'hello from remote machine';\nexport const answer = 42;\n",
    "utf8",
  );
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: dir });
}

async function waitForCondition(
  check: () => boolean | Promise<boolean>,
  timeoutMs = 8_000,
  intervalMs = 30,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

// Route only the test Machine's WebSocket through an interruptible TCP link.
async function interruptibleLink(path: string) {
  const credentials = loadHubCredentials(path);
  if (!credentials) throw new Error("Missing test enrollment");
  const url = new URL(credentials.wsUrl);
  const port = Number(url.port);
  let offline = false;
  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    if (offline) {
      socket.destroy();
      return;
    }
    const upstream = createConnection(port, "127.0.0.1");
    sockets.add(socket);
    const close = () => {
      sockets.delete(socket);
      socket.destroy();
      upstream.destroy();
    };
    socket.on("error", close).on("close", close);
    upstream.on("error", close).on("close", close);
    socket.pipe(upstream).pipe(socket);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected TCP address");
  url.port = String(address.port);
  saveHubCredentials(path, { ...credentials, wsUrl: url.href }, { force: true });
  return {
    drop() {
      offline = true;
      for (const socket of sockets) socket.destroy();
    },
    restore() {
      offline = false;
    },
    close() {
      server.close();
      for (const socket of sockets) socket.destroy();
    },
  };
}

const measureRecovery = process.env.KOTO_MEASURE_RECOVERY === "1";

describe("Dual-Machine + Hub end-to-end integration (#44)", () => {
  const tempDirs: string[] = [];
  const cleanupFns: Array<() => Promise<void> | void> = [];

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    for (const fn of cleanupFns.splice(0).reverse()) {
      try {
        await fn();
      } catch {
        // ignore cleanup error
      }
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("runs dual-Machine enroll, outbound WSS sync, repoIdentity soft-aggregation, FTS5 offline search, online deep-read proxy, PTY hard block, mid-request disconnect, and chunked backfill", {
    timeout: measureRecovery ? 75_000 : 30_000,
  }, async () => {
    // 1. Start HubDaemon
    const hubDir = makeTempDir("koto-e2e-hub-");
    const hub = new HubDaemon({
      dataDir: hubDir,
      host: "127.0.0.1",
      port: 0,
      drainTimeoutMs: 2_000,
    });
    const hubInfo = await hub.start();
    cleanupFns.push(() => hub.shutdown({ drainTimeoutMs: 1_000 }).then(() => undefined));

    // 2. Issue one-time enroll codes for Machine A, Machine B, and Client
    const enrollCodeA = hub.issueLocalEnrollCode({ role: "machine", label: "Mac-A" });
    const enrollCodeB = hub.issueLocalEnrollCode({ role: "machine", label: "Linux-B" });
    const enrollCodeClient = hub.issueLocalEnrollCode({ role: "client", label: "Desktop-Client" });

    const machineADir = makeTempDir("koto-e2e-machine-a-");
    const machineBDir = makeTempDir("koto-e2e-machine-b-");

    // Enroll Machine A & Machine B via real HTTP POST /api/v1/enroll
    const enrolledA = await enrollMachineWithHub({
      enrollUri: enrollCodeA.enrollUri,
      baseDir: machineADir,
      deviceName: "Mac-A",
    });
    const enrolledB = await enrollMachineWithHub({
      enrollUri: enrollCodeB.enrollUri,
      baseDir: machineBDir,
      deviceName: "Linux-B",
    });

    const pathsA = resolveMachinePaths(machineADir);
    const pathsB = resolveMachinePaths(machineBDir);
    expect(statSync(pathsA.userdataDir).mode & 0o777).toBe(0o700);
    expect(statSync(pathsA.secretsDir).mode & 0o777).toBe(0o700);
    expect(statSync(pathsA.hubCredentialsPath).mode & 0o777).toBe(0o600);
    expect(statSync(pathsB.hubCredentialsPath).mode & 0o777).toBe(0o600);

    // Verify koto-machine doctor sees live Hub /healthz=ok
    const doctorA = await runMachineDoctor({ baseDir: machineADir });
    expect(doctorA.checks.find((c) => c.id === "hub_connectivity")?.status).toBe("pass");
    expect(doctorA.checks.find((c) => c.id === "directories")?.status).toBe("pass");

    // Enroll Client via real HTTP POST /api/v1/enroll
    const clientEnrollHttp = await fetch(`${hubInfo.httpUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: enrollCodeClient.code,
        role: "client",
        deviceName: "Desktop-Client",
      }),
    });
    expect(clientEnrollHttp.status).toBe(200);
    const clientEnrollRes = (await clientEnrollHttp.json()) as {
      deviceId: string;
      credential: string;
      wsUrl: string;
    };

    // Connect two Clients to Hub:
    // - clientAll observes all machines
    // - clientExcludingA excludes Machine A (ADR-0001 dual-path mutual exclusion)
    const clientAllAdapter = new WssOutboundAdapter({
      url: clientEnrollRes.wsUrl,
      allowInsecureLoopbackWs: true,
      role: "client",
      deviceId: clientEnrollRes.deviceId,
      token: clientEnrollRes.credential,
      autoReconnect: false,
    });
    const clientAllConn = await clientAllAdapter.connect();
    const clientAllMux = clientAllConn.createStreamMux();
    cleanupFns.push(() => clientAllAdapter.close());

    const clientExclAdapter = new WssOutboundAdapter({
      url: clientEnrollRes.wsUrl,
      allowInsecureLoopbackWs: true,
      role: "client",
      deviceId: clientEnrollRes.deviceId,
      token: clientEnrollRes.credential,
      autoReconnect: false,
    });
    const clientExclConn = await clientExclAdapter.connect();
    const clientExclMux = clientExclConn.createStreamMux();
    cleanupFns.push(() => clientExclAdapter.close());

    const allHubEvents: EventFrame[] = [];
    const exclHubEvents: EventFrame[] = [];
    clientAllMux.onEvent((ev) => allHubEvents.push(ev));
    clientExclMux.onEvent((ev) => exclHubEvents.push(ev));

    await clientAllMux.subscribe({
      id: "sub-all",
      channel: EVENTS_CHANNEL,
      epochId: hubInfo.epochId,
      afterSeq: 0,
    });
    await clientExclMux.subscribe({
      id: "sub-excl",
      channel: EVENTS_CHANNEL,
      epochId: hubInfo.epochId,
      afterSeq: 0,
      excludeMachineIds: [enrolledA.machineId],
    });

    // 3. Start Machine A and Machine B in parallel — both auto-connect to Hub via WssOutboundAdapter
    let hangStartedResolve: (() => void) | null = null;
    const hangStartedPromise = new Promise<void>((resolve) => {
      hangStartedResolve = resolve;
    });

    const machineA = new MachineDaemon({
      baseDir: machineADir,
      port: 0,
      shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      autoProbeHarnessesOnStart: false,
      harnessAdapters: new Map([["antigravity", createFakeHarnessAdapter()]]),
      hubBackoff: { initialDelayMs: 30, maxDelayMs: 100, jitterRatio: 0 },
      hubBackfillYieldMs: 0,
    });
    const machineB = new MachineDaemon({
      baseDir: machineBDir,
      port: 0,
      shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      autoProbeHarnessesOnStart: false,
      harnessAdapters: new Map([
        [
          "antigravity",
          createFakeHarnessAdapter({
            hangProbe: true,
            onProbeHangStarted: () => hangStartedResolve?.(),
          }),
        ],
      ]),
      hubBackoff: { initialDelayMs: 30, maxDelayMs: 100, jitterRatio: 0 },
      hubBackfillYieldMs: 0,
    });

    await Promise.all([machineA.start(), machineB.start()]);
    cleanupFns.push(() => machineA.shutdown({ drainTimeoutMs: 1_000 }).then(() => undefined));
    cleanupFns.push(() => machineB.shutdown({ drainTimeoutMs: 1_000 }).then(() => undefined));

    await Promise.all([machineA.waitForHubSynced(5_000), machineB.waitForHubSynced(5_000)]);

    // Verify Hub sees both machines online
    const machinesList = (await clientAllMux.request(
      "hub.machines.list",
      {},
    )) as unknown as HubMachinesListResult;
    expect(machinesList.machines.map((m) => m.machineId).sort()).toEqual(
      [enrolledA.machineId, enrolledB.machineId].sort(),
    );
    expect(machinesList.machines.every((m) => m.status === "online")).toBe(true);

    // Verify excludeMachineIds filtered out Machine A's connection events on clientExclMux
    await waitForCondition(() =>
      exclHubEvents.some(
        (e) =>
          e.event === "machine.connected" &&
          (e.payload.machine as { machineId?: string } | undefined)?.machineId ===
            enrolledB.machineId,
      ),
    );
    expect(
      exclHubEvents.some(
        (e) =>
          (e.payload.machine as { machineId?: string } | undefined)?.machineId ===
          enrolledA.machineId,
      ),
    ).toBe(false);

    // 4. Register same-repo Git projects on BOTH Machine A and Machine B (+ non-git dir on B)
    const sharedRemote = "git@github.com:youranreus/Koto.git";
    const repoA = makeTempDir("koto-e2e-repo-a-");
    const repoB = makeTempDir("koto-e2e-repo-b-");
    const plainB = makeTempDir("koto-e2e-plain-b-");
    const outsideB = makeTempDir("koto-e2e-outside-b-");

    initGitRepoWithRemote(repoA, sharedRemote);
    initGitRepoWithRemote(repoB, sharedRemote);
    writeFileSync(join(outsideB, "secret.txt"), "OUTSIDE SECRET", "utf8");
    symlinkSync(join(outsideB, "secret.txt"), join(repoB, "src/escape-link.txt"));
    // Create an untracked file in repoB so live git status reports dirty
    writeFileSync(join(repoB, "src/untracked.ts"), "export const u = 1;\n", "utf8");

    const regProjA = (await clientAllMux.request(
      "project.register",
      { machineId: enrolledA.machineId, rootPath: repoA, name: "Koto-MacA" },
      { clientActionId: randomUUID() },
    )) as unknown as { project: { projectId: string; repoIdentity?: string } };
    const regProjB = (await clientAllMux.request(
      "project.register",
      { machineId: enrolledB.machineId, rootPath: repoB, name: "Koto-LinuxB" },
      { clientActionId: randomUUID() },
    )) as unknown as { project: { projectId: string; repoIdentity?: string } };
    await clientAllMux.request(
      "project.register",
      { machineId: enrolledB.machineId, rootPath: plainB, name: "PlainNotes" },
      { clientActionId: randomUUID() },
    );

    expect(regProjA.project.repoIdentity).toBe("github.com/youranreus/Koto");
    expect(regProjB.project.repoIdentity).toBe("github.com/youranreus/Koto");

    // Wait for real-time project events to land in Hub index
    await waitForCondition(async () => {
      const list = (await clientAllMux.request(
        "hub.projects.list",
        {},
      )) as unknown as HubProjectsListResult;
      return list.projects.length === 3 && list.repoGroups.length === 1;
    });

    const projectsAfterReg = (await clientAllMux.request(
      "hub.projects.list",
      {},
    )) as unknown as HubProjectsListResult;
    expect(projectsAfterReg.repoGroups[0]?.repoIdentity).toBe("github.com/youranreus/Koto");
    expect(projectsAfterReg.repoGroups[0]?.machineIds.sort()).toEqual(
      [enrolledA.machineId, enrolledB.machineId].sort(),
    );

    // 5. Create Coding Session on Machine B via Hub proxy and execute a prompt turn
    const createSessB = (await clientAllMux.request(
      "session.create",
      {
        machineId: enrolledB.machineId,
        projectId: regProjB.project.projectId,
        harnessId: "antigravity",
        title: "Cross-Machine Sync Session",
      },
      { clientActionId: randomUUID() },
    )) as unknown as SessionCreateResult;
    const sessionIdB = createSessB.session.sessionId;

    await waitForCondition(async () => {
      const res = (await clientAllMux.request("hub.sessions.list", {
        machineId: enrolledB.machineId,
      })) as unknown as { sessions: Array<{ sessionId: string }> };
      return res.sessions.some((s) => s.sessionId === sessionIdB);
    });

    const sentActionId = randomUUID();
    // Transparent proxy routing by sessionId (no machineId needed!)
    await clientAllMux.request(
      "session.prompt",
      {
        sessionId: sessionIdB,
        prompt: "Refactor quantum_flux_capacitor module",
      },
      { clientActionId: sentActionId },
    );

    const proxyTimings: unknown[] = [];
    const unsubscribe = clientAllMux.onRequestTiming((t) => proxyTimings.push(t));
    const receipt = {
      machineId: enrolledB.machineId,
      method: "session.prompt.get",
      params: { sessionId: sessionIdB, clientActionId: sentActionId },
    };
    expect(await clientAllMux.request("hub.machine.proxy", receipt)).toEqual({
      status: "accepted",
    });
    expect(
      await clientAllMux.request("hub.machine.proxy", {
        ...receipt,
        params: { ...receipt.params, sessionId: "another-session" },
      }),
    ).toEqual({ status: "unknown" });
    expect(
      await clientAllMux.request("hub.machine.proxy", {
        ...receipt,
        params: { ...receipt.params, clientActionId: randomUUID() },
      }),
    ).toEqual({ status: "unknown" });

    unsubscribe();
    expect(proxyTimings[0]).toMatchObject({
      method: "session.prompt.get",
      machineId: enrolledB.machineId,
    });
    // Wait until real-time transcript + compact diff summary sync to Hub FTS5
    await waitForCondition(async () => {
      const search = (await clientAllMux.request("hub.search", {
        query: "quantum_flux_capacitor",
        scope: "transcript",
      })) as unknown as HubSearchResult;
      const diff = (await clientAllMux.request("hub.session.diff_summary", {
        sessionId: sessionIdB,
      })) as unknown as HubSessionDiffSummaryResult;
      return search.totalCount >= 1 && diff.summary !== undefined;
    });

    const diffOnline = (await clientAllMux.request("hub.session.diff_summary", {
      sessionId: sessionIdB,
    })) as unknown as HubSessionDiffSummaryResult;
    expect(diffOnline.stale).toBe(false);
    expect(diffOnline.machineStatus).toBe("online");
    expect(diffOnline.summary?.files[0]?.path).toBe("src/synced-feature.ts");

    // 6. Online read-only deep-read RPCs via Hub proxy + path/symlink escape protection
    const measured: unknown[] = [];
    const stopMeasuring = clientAllMux.onRequestTiming((timing) => measured.push(timing));
    const fileSnippet = (await clientAllMux.request("project.file.read", {
      projectId: regProjB.project.projectId,
      path: "src/synced-feature.ts",
      startLine: 1,
      endLine: 1,
    })) as unknown as ProjectFileReadResult;
    stopMeasuring();
    expect(measured).toEqual([
      expect.objectContaining({
        method: "project.file.read",
        machineId: enrolledB.machineId,
        hubMs: expect.any(Number),
        machineMs: expect.any(Number),
        totalMs: expect.any(Number),
      }),
    ]);
    expect(fileSnippet.content).toContain("hello from remote machine");
    expect(fileSnippet.machineId).toBe(enrolledB.machineId);

    const remoteSearch = {
      projectId: regProjB.project.projectId,
      sessionId: sessionIdB,
      searchId: "remote",
      mode: "text",
      query: "hello from remote machine",
    };
    expect(await clientAllMux.request("project.search", remoteSearch)).toMatchObject({
      machineId: enrolledB.machineId,
      matches: expect.arrayContaining([
        expect.objectContaining({ path: "src/synced-feature.ts", line: 1 }),
      ]),
    });
    expect(
      await clientAllMux.request("project.search", {
        ...remoteSearch,
        query: "no-such-content-000",
      }),
    ).toMatchObject({ matches: [] });
    await expect(
      clientAllMux.request("project.search", { ...remoteSearch, cwd: ".." }),
    ).rejects.toMatchObject({ kotoError: { code: "invalid_request" } });
    const pendingSearch = clientAllMux.request("project.search", remoteSearch);
    await clientAllMux.request("project.search.cancel", {
      projectId: remoteSearch.projectId,
      sessionId: sessionIdB,
      searchId: "remote",
    });
    expect(await pendingSearch).toMatchObject({ cancelled: true, matches: [] });

    const remoteFile = { projectId: regProjB.project.projectId, path: "large.log" };
    const log = join(repoB, remoteFile.path);
    writeFileSync(log, `${"x".repeat(2097151)}中\n你好 world`);
    const remotePage = (await clientAllMux.request("project.file.read", {
      ...remoteFile,
      startLine: 2,
      maxBytes: 4,
    })) as unknown as ProjectFileReadResult;
    expect(remotePage.content).toBe("你");
    expect(remotePage.lastLinePartial).toBe(true);
    if (!remotePage.revision) throw new Error("Missing remote revision");
    expect(
      await clientAllMux.request("project.file.read", {
        ...remoteFile,
        startLine: 2,
        lineByteOffset: 3,
        revision: remotePage.revision,
      }),
    ).toMatchObject({ content: "好 world", firstLinePartial: true });
    writeFileSync(log, "different version");
    await expect(
      clientAllMux.request("project.file.read", { ...remoteFile, revision: remotePage.revision }),
    ).rejects.toMatchObject({ code: "conflict" });
    rmSync(log);

    // Symlink escape rejected with forbidden
    await expect(
      clientAllMux.request("project.file.read", {
        projectId: regProjB.project.projectId,
        path: "src/escape-link.txt",
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // Path traversal rejected with forbidden
    await expect(
      clientAllMux.request("project.file.read", {
        projectId: regProjB.project.projectId,
        path: "../secret.txt",
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // Live git status via Hub proxy
    const gitStatus = (await clientAllMux.request("project.git.status", {
      projectId: regProjB.project.projectId,
    })) as unknown as ProjectGitStatusResult;
    expect(gitStatus.isGitRepository).toBe(true);
    expect(gitStatus.dirty).toBe(true);
    expect(gitStatus.untrackedCount).toBe(2);
    expect(gitStatus.entries.some((e) => e.path === "src/untracked.ts")).toBe(true);

    // 7. Dual-side remote PTY hard block when allowRemoteTerminal=false
    await expect(
      clientAllMux.request("pty.spawn", {
        machineId: enrolledB.machineId,
        projectId: regProjB.project.projectId,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );
    await expect(
      clientAllMux.request("hub.machine.proxy", {
        machineId: enrolledB.machineId,
        method: "pty.spawn",
        params: { projectId: regProjB.project.projectId },
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // 8. Mid-request disconnect: trigger a slow RPC on Machine B, then drop Machine B mid-flight
    const inFlightRpc = clientAllMux.request("harness.catalog.refresh", {
      machineId: enrolledB.machineId,
      harnessIds: ["antigravity"],
    });
    await hangStartedPromise;

    // Close Machine B's Hub connection abruptly to simulate mid-request disconnect
    await machineB.getHubSyncClient()?.close();

    await expect(inFlightRpc).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "machine_disconnected",
    );

    // Hub broadcasts machine.disconnected / offline over hubSeq
    await waitForCondition(() =>
      allHubEvents.some(
        (e) =>
          e.event === "machine.disconnected" &&
          (e.payload.machine as { machineId?: string } | undefined)?.machineId ===
            enrolledB.machineId,
      ),
    );

    const observations = await clientAllMux.request("hub.connection.diagnostics");
    expect(observations).toMatchObject({
      machines: {
        [enrolledA.machineId]: { disconnects24h: 0 },
        [enrolledB.machineId]: {
          disconnects24h: 1,
          events: [{ kind: "connected" }, { kind: "disconnected", reason: "unknown" }],
        },
      },
    });
    expect(JSON.stringify(observations)).not.toContain("quantum_flux_capacitor");
    // 9. While Machine B is offline:
    // (a) Offline FTS5 search, paginated transcript & diff summary STILL succeed from hub.db!
    const offlineSearch = (await clientAllMux.request("hub.search", {
      query: "quantum_flux_capacitor",
    })) as unknown as HubSearchResult;
    expect(offlineSearch.totalCount).toBeGreaterThanOrEqual(1);

    const offlineTranscript = (await clientAllMux.request("hub.session.transcript", {
      sessionId: sessionIdB,
      limit: 2,
    })) as unknown as HubSessionTranscriptResult;
    expect(offlineTranscript.entries.length).toBeGreaterThan(0);

    const offlineDiff = (await clientAllMux.request("hub.session.diff_summary", {
      sessionId: sessionIdB,
    })) as unknown as HubSessionDiffSummaryResult;
    expect(offlineDiff.machineStatus).toBe("offline");
    expect(offlineDiff.stale).toBe(true);
    expect(offlineDiff.summary?.files[0]?.path).toBe("src/synced-feature.ts");

    // (b) ALL write RPCs AND online deep-read RPCs targeting offline Machine B immediately fail with machine_disconnected
    await expect(
      clientAllMux.request(
        "session.prompt",
        { sessionId: sessionIdB, prompt: "should not queue" },
        { clientActionId: randomUUID() },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "machine_disconnected",
    );
    await expect(
      clientAllMux.request("project.file.read", {
        projectId: regProjB.project.projectId,
        path: "src/synced-feature.ts",
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "machine_disconnected",
    );
    await expect(
      clientAllMux.request("project.git.status", {
        projectId: regProjB.project.projectId,
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "machine_disconnected",
    );

    // 10. Generate > 100 durable events locally on Machine B while offline, then reconnect and verify chunked idempotent backfill!
    const offlineEventCount = 125;
    const storeB = machineB.getStore();
    for (let i = 1; i <= offlineEventCount; i += 1) {
      storeB.appendSessionEvent(sessionIdB, "session.assistant_message", {
        sessionId: sessionIdB,
        turnId: `offline-turn-${i}`,
        text:
          i === offlineEventCount
            ? `Final offline message with offline_backfill_needle_44 #${i}`
            : `Offline durable transcript message #${i}`,
      });
    }
    const expectedTotalTranscriptEvents = storeB.getSessionEventsAfter(sessionIdB, 0).length;

    // Shut down old Machine B instance and start a fresh Machine B instance to auto-reconnect & backfill
    await machineB.shutdown({ drainTimeoutMs: 500 });
    const link = measureRecovery ? await interruptibleLink(pathsB.hubCredentialsPath) : undefined;
    if (link) cleanupFns.push(link.close);
    const machineBReconnected = new MachineDaemon({
      baseDir: machineBDir,
      port: 0,
      shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      autoProbeHarnessesOnStart: false,
      harnessAdapters: new Map([["antigravity", createFakeHarnessAdapter()]]),
      ...(link ? {} : { hubBackoff: { initialDelayMs: 30, maxDelayMs: 100, jitterRatio: 0 } }),
      hubBackfillYieldMs: 0,
    });
    await machineBReconnected.start();
    cleanupFns.push(() =>
      machineBReconnected.shutdown({ drainTimeoutMs: 1_000 }).then(() => undefined),
    );
    await machineBReconnected.waitForHubSynced(8_000);

    // Verify backfill respected <= 100 events / <= 1 MiB per batch across >= 2 batches
    const backfillStats = machineBReconnected.getHubSyncClient()?.getStats();
    expect(backfillStats).toBeDefined();
    expect(backfillStats?.backfillBatchesSent).toBeGreaterThanOrEqual(2);
    expect(backfillStats?.maxBatchEvents).toBeLessThanOrEqual(MACHINE_BACKFILL_MAX_BATCH_EVENTS);
    expect(backfillStats?.maxBatchBytes).toBeLessThanOrEqual(MACHINE_BACKFILL_MAX_BATCH_BYTES);

    // Verify zero lost events & zero duplicates in Hub SQLite + FTS5!
    const fullTranscript = (await clientAllMux.request("hub.session.transcript", {
      sessionId: sessionIdB,
      limit: 200,
    })) as unknown as HubSessionTranscriptResult;
    expect(fullTranscript.totalCount).toBe(expectedTotalTranscriptEvents);
    expect(fullTranscript.entries).toHaveLength(expectedTotalTranscriptEvents);

    const backfillSearch = (await clientAllMux.request("hub.search", {
      query: "offline_backfill_needle_44",
    })) as unknown as HubSearchResult;
    expect(backfillSearch.totalCount).toBe(1);
    expect(backfillSearch.hits[0]?.sessionId).toBe(sessionIdB);

    if (link) {
      const read = () => clientAllMux.request("hub.machine.proxy", receipt);
      const samples: number[] = [];
      for (let i = 0; i < 100; i++) {
        const start = performance.now();
        const result = await read();
        samples.push(performance.now() - start);
        expect(result).toEqual({ status: "accepted" });
      }
      samples.sort((a, b) => a - b);
      console.info("session.prompt.get (ms)", {
        n: samples.length,
        median: samples[49],
        p95: samples[94],
        max: samples[99],
      });
      link.drop();
      machineBReconnected.getStore().appendSessionEvent(sessionIdB, "session.assistant_message", {
        sessionId: sessionIdB,
        turnId: "interruption",
        text: "message during interruption",
      });
      await new Promise((resolve) => setTimeout(resolve, 20_000));
      await expect(read()).rejects.toSatisfy(
        (err: unknown) =>
          isKotoTransportError(err) && err.kotoError.code === "machine_disconnected",
      );
      const restored = performance.now();
      link.restore();
      await waitForCondition(async () => {
        try {
          expect(await read()).toEqual({ status: "accepted" });
          return true;
        } catch (err) {
          if (isKotoTransportError(err) && err.kotoError.code === "machine_disconnected")
            return false;
          throw err;
        }
      });
      console.info("recovery (ms)", performance.now() - restored);
      await waitForCondition(async () => {
        const transcript = (await clientAllMux.request("hub.session.transcript", {
          sessionId: sessionIdB,
          limit: 200,
        })) as unknown as HubSessionTranscriptResult;
        return (
          transcript.entries.filter((e) => e.text === "message during interruption").length === 1
        );
      });
    }

    // iOS sends one combined request. A lost response can be checked without
    // writing to either Machine, even before the Hub directory catches up.
    const action = { clientActionId: randomUUID() };
    const create = () =>
      clientAllMux.request(
        "hub.machine.proxy",
        {
          machineId: enrolledB.machineId,
          method: "session.create",
          params: {
            projectId: regProjB.project.projectId,
            harnessId: "antigravity",
            prompt: "start from phone",
          },
        },
        action,
      );
    const [first, duplicate] = await Promise.all([create(), create()]);
    expect(duplicate).toEqual(first);
    const lookup = (machineId: string) =>
      clientAllMux.request("hub.machine.proxy", {
        machineId,
        method: "session.creation.get",
        params: action,
      });
    await expect(lookup(enrolledB.machineId)).resolves.toMatchObject({
      session: { sessionId: (first as unknown as SessionCreateResult).session.sessionId },
      firstTurnAccepted: true,
    });
    await expect(lookup(enrolledA.machineId)).resolves.toEqual({ created: false });
  });

  it("enforces 15s vs 60s proxy timeouts, independent Machine-side remote PTY blocking, draining state broadcast, and <= 1 MiB byte-bounded backfill", {
    timeout: 20_000,
  }, async () => {
    const hubDir = makeTempDir("koto-e2e-edge-hub-");
    const machineDir = makeTempDir("koto-e2e-edge-machine-");
    const projectDir = makeTempDir("koto-e2e-edge-proj-");

    // Configure short proxy timeouts (150ms default, 600ms worktree) to verify both tiers deterministically
    const hub = new HubDaemon({
      dataDir: hubDir,
      host: "127.0.0.1",
      port: 0,
      drainTimeoutMs: 1_000,
      proxyDefaultTimeoutMs: 150,
      proxyWorktreeTimeoutMs: 600,
    });
    const hubInfo = await hub.start();
    cleanupFns.push(() => hub.shutdown({ drainTimeoutMs: 500 }).then(() => undefined));

    const machineCode = hub.issueLocalEnrollCode({ role: "machine" });
    const clientCode = hub.issueLocalEnrollCode({ role: "client" });

    const enrolledMachine = await enrollMachineWithHub({
      enrollUri: machineCode.enrollUri,
      baseDir: machineDir,
      deviceName: "Edge-Machine",
    });

    const clientEnrollHttp = await fetch(`${hubInfo.httpUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: clientCode.code,
        role: "client",
        deviceName: "Edge-Client",
      }),
    });
    const clientCred = (await clientEnrollHttp.json()) as {
      deviceId: string;
      credential: string;
      wsUrl: string;
    };

    const clientAdapter = new WssOutboundAdapter({
      url: clientCred.wsUrl,
      allowInsecureLoopbackWs: true,
      role: "client",
      deviceId: clientCred.deviceId,
      token: clientCred.credential,
      autoReconnect: false,
    });
    const clientConn = await clientAdapter.connect();
    const clientMux = clientConn.createStreamMux();
    cleanupFns.push(() => clientAdapter.close());

    const statusTransitions: string[] = [];
    clientMux.onEvent((ev) => {
      if (ev.event === "machine.status_changed") {
        const st = (ev.payload.machine as { status?: string } | undefined)?.status;
        if (typeof st === "string") {
          statusTransitions.push(st);
        }
      }
    });
    await clientMux.subscribe({
      id: "sub-edge",
      channel: EVENTS_CHANNEL,
      epochId: hubInfo.epochId,
      afterSeq: 0,
    });

    const machine = new MachineDaemon({
      baseDir: machineDir,
      port: 0,
      shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      autoProbeHarnessesOnStart: false,
      harnessAdapters: new Map([["antigravity", createFakeHarnessAdapter({ hangProbe: true })]]),
      hubBackoff: { initialDelayMs: 30, maxDelayMs: 100, jitterRatio: 0 },
      hubBackfillYieldMs: 0,
    });
    await machine.start();
    cleanupFns.push(() => machine.shutdown({ drainTimeoutMs: 500 }).then(() => undefined));
    await machine.waitForHubSynced(5_000);

    // 1. Default proxy timeout (150ms) triggers KotoError("timeout") on slow non-worktree RPC
    await expect(
      clientMux.request("harness.catalog.refresh", {
        machineId: enrolledMachine.machineId,
        harnessIds: ["antigravity"],
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "timeout",
    );

    // 2. Register project & create session, then test byte-capped (> 1 MiB) offline backfill
    const regProj = (await clientMux.request(
      "project.register",
      { machineId: enrolledMachine.machineId, rootPath: projectDir, name: "ByteCapProj" },
      { clientActionId: randomUUID() },
    )) as unknown as { project: { projectId: string } };
    const createdSess = (await clientMux.request(
      "session.create",
      {
        machineId: enrolledMachine.machineId,
        projectId: regProj.project.projectId,
        harnessId: "antigravity",
        title: "Byte Cap Session",
      },
      { clientActionId: randomUUID() },
    )) as unknown as SessionCreateResult;
    const sessId = createdSess.session.sessionId;

    // 3. Test graceful shutdown broadcasts draining -> offline over hubSeq (with zero duplicate draining events)
    await machine.shutdown({ drainTimeoutMs: 500 });
    await waitForCondition(
      () => statusTransitions.includes("draining") && statusTransitions.includes("offline"),
    );
    expect(statusTransitions.filter((s) => s === "draining")).toHaveLength(1);

    // 4. Write 6 large (~250 KiB each = ~1.5 MiB total) durable session events while Machine is offline
    const offlineMachine = new MachineDaemon({
      baseDir: machineDir,
      port: 0,
      shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      autoProbeHarnessesOnStart: false,
      autoConnectHub: false,
    });
    await offlineMachine.start();
    const bigChunk = "Z".repeat(250 * 1024);
    for (let i = 1; i <= 6; i += 1) {
      offlineMachine.getStore().appendSessionEvent(sessId, "session.assistant_message", {
        sessionId: sessId,
        turnId: `big-turn-${i}`,
        text: `BIG_MARKER_${i} ${bigChunk}`,
      });
    }
    const largeOutput = "大文件🧪".repeat(340000);
    offlineMachine.getStore().appendSessionEvent(sessId, "session.tool_call.updated", {
      sessionId: sessId,
      turnId: "big-turn-6",
      toolCall: {
        toolCallId: "tool",
        title: "Large output",
        status: "completed",
        rawOutput: largeOutput,
      },
    });
    const giant = "超长输出🐳".repeat(1_060_000);
    offlineMachine.getStore().appendSessionEvent(sessId, "session.tool_call.updated", {
      sessionId: sessId,
      turnId: "big-turn-6",
      toolCall: { toolCallId: "giant", title: "Huge", status: "completed", rawOutput: giant },
    });
    offlineMachine.getStore().appendSessionEvent(sessId, "session.assistant_message", {
      sessionId: sessId,
      turnId: "big-turn-6",
      text: "survived",
    });
    await offlineMachine.shutdown({ drainTimeoutMs: 500 });

    // Reconnect Machine and verify backfill stayed strictly <= 1 MiB per batch across >= 2 batches
    const reconnected = new MachineDaemon({
      baseDir: machineDir,
      port: 0,
      shellCapturer: async () => ({ PATH: process.env.PATH ?? "/usr/bin:/bin" }),
      autoProbeHarnessesOnStart: false,
      hubBackoff: { initialDelayMs: 30, maxDelayMs: 100, jitterRatio: 0 },
      hubBackfillYieldMs: 0,
    });
    await reconnected.start();
    cleanupFns.push(() => reconnected.shutdown({ drainTimeoutMs: 500 }).then(() => undefined));
    await reconnected.waitForHubSynced(8_000);

    const stats = reconnected.getHubSyncClient()?.getStats();
    expect(stats).toBeDefined();
    expect(stats?.backfillBatchesSent).toBeGreaterThanOrEqual(2);
    expect(stats?.maxBatchBytes).toBeLessThanOrEqual(MACHINE_BACKFILL_MAX_BATCH_BYTES);

    const transcript = (await clientMux.request("hub.session.transcript", {
      sessionId: sessId,
      limit: 20,
    })) as unknown as HubSessionTranscriptResult;
    expect(transcript.totalCount).toBe(9);
    expect(transcript.entries[8]?.payload.text).toBe("survived");
    const entry = transcript.entries[7];
    if (!entry) throw new Error("missing large event");
    const content = entry.payload.contentRef as JsonObject;
    expect(transcript.entries[6]?.payload.toolCall).toEqual({
      toolCallId: "tool",
      title: "Large output",
      status: "completed",
    });
    const indexed = hub.getStore().getSessionTranscript({ sessionId: sessId, afterSeq: 6 });
    expect(indexed.entries[0]?.payload.toolCall).toMatchObject({ rawOutput: largeOutput });

    // 5. Verify Machine-side independent remote PTY enforcement (even if Hub proxy check were bypassed)
    const directToMachine = await (async () => {
      // Test via MachineDaemon directly: simulate a non-local connection calling pty.spawn
      const { createInMemoryDuplexPair, createTransportConnection } = await import(
        "../packages/transport/src/index.ts"
      );
      const pair = createInMemoryDuplexPair();
      const remoteMachineConn = createTransportConnection({
        adapterId: "wss-outbound",
        isLocal: false,
        channel: pair.left,
        handshake: {
          protocolVersion: 1,
          localRole: "machine",
          peerRole: "hub",
          localCapabilities: ["stream-mux"],
          peerCapabilities: ["stream-mux"],
          negotiatedCapabilities: ["stream-mux"],
          epochId: reconnected.getStore().getEpochId(),
        },
      });
      const simulatedHubConn = createTransportConnection({
        adapterId: "wss-outbound",
        isLocal: false,
        channel: pair.right,
        handshake: {
          protocolVersion: 1,
          localRole: "hub",
          peerRole: "machine",
          localCapabilities: ["stream-mux"],
          peerCapabilities: ["stream-mux"],
          negotiatedCapabilities: ["stream-mux"],
          epochId: hubInfo.epochId,
        },
      });
      reconnected.attachConnection(remoteMachineConn);
      const simHubMux = simulatedHubConn.createStreamMux();
      try {
        await simHubMux.request("pty.spawn", { projectId: regProj.project.projectId });
        return "allowed";
      } catch (err) {
        return isKotoTransportError(err) ? err.kotoError.code : "other_error";
      } finally {
        simHubMux.close();
        remoteMachineConn.close();
      }
    })();
    expect(directToMachine).toBe("forbidden");

    // 6. Verify machine.config.update is strictly forbidden both transparently and via hub.machine.proxy
    await expect(
      clientMux.request("machine.config.update", {
        machineId: enrolledMachine.machineId,
        name: "Attempted Remote Rename",
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );
    await expect(
      clientMux.request("hub.machine.proxy", {
        machineId: enrolledMachine.machineId,
        method: "machine.config.update",
        params: { name: "Attempted Remote Rename" },
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // 7. Machine credentials cannot read cross-machine content.
    const secondMachineCode = hub.issueLocalEnrollCode({ role: "machine" });
    const machineEnrollHttp = await fetch(`${hubInfo.httpUrl}/api/v1/enroll`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        code: secondMachineCode.code,
        role: "machine",
        deviceName: "Role-Gate-Machine",
      }),
    });
    const machineCred = (await machineEnrollHttp.json()) as {
      deviceId: string;
      credential: string;
      wsUrl: string;
    };
    const machineRoleAdapter = new WssOutboundAdapter({
      url: machineCred.wsUrl,
      allowInsecureLoopbackWs: true,
      role: "machine",
      deviceId: machineCred.deviceId,
      token: machineCred.credential,
      autoReconnect: false,
    });
    const machineRoleConn = await machineRoleAdapter.connect();
    const machineRoleMux = machineRoleConn.createStreamMux();
    cleanupFns.push(() => machineRoleAdapter.close());

    const forbiddenMachineQueryRpcs: ReadonlyArray<readonly [string, JsonObject]> = [
      ["hub.machines.list", {}],
      ["hub.projects.list", {}],
      ["hub.sessions.list", {}],
      ["hub.search", { query: "BIG_MARKER_1" }],
      ["hub.session.transcript", { sessionId: sessId }],
      ["hub.session.content", { sessionId: sessId }],
      ["hub.session.diff_summary", { sessionId: sessId }],
    ];
    for (const [method, params] of forbiddenMachineQueryRpcs) {
      await expect(machineRoleMux.request(method, params)).rejects.toSatisfy(
        (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
      );
    }

    // 8. Recovery does not depend on a running source Machine or an in-memory partial.
    await reconnected.shutdown({ drainTimeoutMs: 500 });
    await hub.shutdown({ drainTimeoutMs: 500 });
    const restored = new HubDaemon({ dataDir: hubDir, host: "127.0.0.1", port: 0 });
    const restoredInfo = await restored.start();
    cleanupFns.push(() => restored.shutdown({ drainTimeoutMs: 500 }).then(() => undefined));
    const restoredAdapter = new WssOutboundAdapter({
      url: restoredInfo.wsUrl,
      allowInsecureLoopbackWs: true,
      role: "client",
      deviceId: clientCred.deviceId,
      token: clientCred.credential,
      autoReconnect: false,
    });
    cleanupFns.push(() => restoredAdapter.close());
    const restoredMux = (await restoredAdapter.connect()).createStreamMux();
    const parts: Buffer[] = [];
    for (let index = 0; index < Number(content.partCount); index++) {
      const part = (await restoredMux.request("hub.session.content", {
        sessionId: sessId,
        machineId: entry.machineId,
        epochId: entry.epochId,
        sessionSeq: entry.sessionSeq,
        index,
      })) as JsonObject;
      parts.push(Buffer.from(String(part.data), "base64"));
    }
    expect(JSON.parse(Buffer.concat(parts).toString("utf8")).toolCall.rawOutput === giant).toBe(
      true,
    );
  });
});
