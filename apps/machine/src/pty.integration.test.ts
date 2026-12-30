import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type EphemeralFrame,
  type HarnessId,
  projectRegisterResultSchema,
  ptyCloseResultSchema,
  ptyExitedPayloadSchema,
  ptyResizeResultSchema,
  ptySpawnResultSchema,
  sessionCreateResultSchema,
} from "@koto/protocol";
import {
  createTransportConnection,
  InMemoryFrameChannel,
  isKotoTransportError,
  LocalLoopbackAdapter,
  type PtyStream,
  type PtyStreamCloseEvent,
  type StreamMux,
  WORKTREE_RPC_TIMEOUT_MS,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { MachineDaemon, type MachineDaemonOptions } from "./daemon.ts";
import type {
  HarnessAdapter,
  HarnessCreateSessionInput,
  HarnessResumeSessionInput,
} from "./harness/adapter.ts";
import type { PtyBackend, PtyProcess, PtyProcessExitInfo } from "./pty-manager.ts";

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5_000,
  intervalMs = 20,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = (): void => {
      if (predicate()) {
        resolve();
        return;
      }
      if (Date.now() - start >= timeoutMs) {
        reject(new Error(`Timed out after ${timeoutMs}ms waiting for condition`));
        return;
      }
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}

function initGitRepo(repoDir: string, initialBranch = "main"): void {
  mkdirSync(repoDir, { recursive: true });
  execFileSync("git", ["init", "-b", initialBranch], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Koto Test"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@koto.local"], {
    cwd: repoDir,
    stdio: "ignore",
  });
  writeFileSync(join(repoDir, "README.md"), "# Koto PTY Integration Test\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "initial commit"], { cwd: repoDir, stdio: "ignore" });
}

function createStubHarnessAdapter(harnessId: HarnessId): HarnessAdapter {
  const loaded = new Set<string>();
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
    async prompt(_input, callbacks) {
      callbacks.onTextDelta("ok");
      return { stopReason: "end_turn" };
    },
    async cancel() {},
    async unloadSession(sessionId: string) {
      loaded.delete(sessionId);
    },
    isSessionLoaded(sessionId: string) {
      return loaded.has(sessionId);
    },
    async dispose() {
      loaded.clear();
    },
  };
}

describe("koto-machine local loopback PTY integration", () => {
  const tempDirs: string[] = [];
  const daemons: MachineDaemon[] = [];
  const openMuxes: StreamMux[] = [];

  afterEach(async () => {
    for (const mux of openMuxes.splice(0)) {
      if (mux.state === "open") {
        mux.close();
      }
    }
    for (const daemon of daemons.splice(0)) {
      await daemon.shutdown({ drainTimeoutMs: 2_000 });
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  async function startTestDaemon(
    overrides?: Partial<Pick<MachineDaemonOptions, "harnessAdapters" | "ptyBackend">> & {
      readonly initGit?: boolean;
    },
  ): Promise<{
    daemon: MachineDaemon;
    baseDir: string;
    projectDir: string;
    clientMux: StreamMux;
  }> {
    const root = mkdtempSync(join(tmpdir(), "koto-pty-test-"));
    tempDirs.push(root);
    const baseDir = join(root, "koto-home");
    const projectDir = join(root, "project");
    if (overrides?.initGit) {
      initGitRepo(projectDir);
    } else {
      mkdirSync(projectDir, { recursive: true });
    }

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shell: "/bin/sh",
      shellCapturer: async () => ({
        PATH: process.env.PATH ?? "/usr/bin:/bin",
      }),
      ...(overrides?.harnessAdapters !== undefined
        ? { harnessAdapters: overrides.harnessAdapters }
        : {}),
      ...(overrides?.ptyBackend !== undefined ? { ptyBackend: overrides.ptyBackend } : {}),
    });
    daemons.push(daemon);

    const discovery = await daemon.start();
    const adapter = new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
      handshake: {
        role: "client",
        capabilities: [
          "stream-mux",
          "local-loopback",
          "projects",
          "worktrees",
          "sessions",
          "codex",
          "pty",
        ],
      },
    });
    const connection = await adapter.connect();
    const clientMux = connection.createStreamMux();
    openMuxes.push(clientMux);

    return {
      daemon,
      baseDir,
      projectDir: realpathSync(projectDir),
      clientMux,
    };
  }

  it("spawns interactive PTY bound to project/session cwd, exchanges I/O, resizes, and closes cleanly", async () => {
    const { daemon, projectDir, clientMux } = await startTestDaemon();

    const regResult = (await clientMux.request(
      "project.register",
      { rootPath: projectDir, name: "PTY Demo" },
      { clientActionId: "act-reg-1" },
    )) as { project: { projectId: string } };

    const spawnRaw = await clientMux.request("pty.spawn", {
      projectId: regResult.project.projectId,
      cols: 90,
      rows: 28,
      shell: "/bin/sh",
    });
    const spawned = ptySpawnResultSchema.parse(spawnRaw);
    expect(spawned.cwd).toBe(projectDir);
    expect(spawned.cols).toBe(90);
    expect(spawned.rows).toBe(28);
    expect(spawned.channel).toBe(`pty:${spawned.ptyId}`);
    expect(daemon.getPtyManager().getActivePtyCount()).toBe(1);

    expect(await clientMux.request("machine.drain", { action: "preflight" })).toMatchObject({
      activeTerminals: 1,
    });
    expect(
      await clientMux.request("machine.drain", { action: "begin", lease: crypto.randomUUID() }),
    ).toBe("busy");

    const stream = clientMux.openPty(spawned.ptyId);
    let output = "";
    stream.onData((chunk) => {
      output += textDecoder.decode(chunk, { stream: true });
    });

    const exitedEvents: EphemeralFrame[] = [];
    clientMux.onChannelEphemeral(`pty:${spawned.ptyId}`, (frame) => {
      exitedEvents.push(frame);
    });

    await stream.send(textEncoder.encode("pwd\n"));
    await waitForCondition(() => output.includes(projectDir));

    await stream.send(textEncoder.encode("echo KOTO_PTY_HELLO_123\n"));
    await waitForCondition(() => output.includes("KOTO_PTY_HELLO_123"));

    // Resize PTY and verify real POSIX TIOCSWINSZ via `stty size`
    const resized = ptyResizeResultSchema.parse(
      await clientMux.request("pty.resize", {
        ptyId: spawned.ptyId,
        cols: 132,
        rows: 41,
      }),
    );
    expect(resized.cols).toBe(132);
    expect(resized.rows).toBe(41);

    await stream.send(textEncoder.encode("stty size\n"));
    await waitForCondition(() => output.includes("41 132"));

    // Close PTY cleanly via RPC
    const closeRes = ptyCloseResultSchema.parse(
      await clientMux.request("pty.close", { ptyId: spawned.ptyId }),
    );
    expect(closeRes.closed).toBe(true);

    await waitForCondition(() => exitedEvents.length >= 1);
    const exitPayload = ptyExitedPayloadSchema.parse(exitedEvents[0]?.payload);
    expect(exitPayload.ptyId).toBe(spawned.ptyId);
    expect(exitPayload.reason).toBe("closed");

    await waitForCondition(() => daemon.getPtyManager().getActivePtyCount() === 0);
  });

  it("emits pty.exited with exitCode when shell exits naturally", async () => {
    const { daemon, projectDir, clientMux } = await startTestDaemon();

    const spawned = ptySpawnResultSchema.parse(
      await clientMux.request("pty.spawn", {
        cwd: projectDir,
        cols: 80,
        rows: 24,
        shell: "/bin/sh",
      }),
    );

    const stream = clientMux.openPty(spawned.ptyId);
    const exitedEvents: EphemeralFrame[] = [];
    clientMux.onChannelEphemeral(`pty:${spawned.ptyId}`, (frame) => {
      exitedEvents.push(frame);
    });

    await stream.send(textEncoder.encode("exit 7\n"));
    await waitForCondition(() => exitedEvents.length >= 1);

    const exitPayload = ptyExitedPayloadSchema.parse(exitedEvents[0]?.payload);
    expect(exitPayload.ptyId).toBe(spawned.ptyId);
    expect(exitPayload.exitCode).toBe(7);
    expect(exitPayload.reason).toBe("exited");

    await waitForCondition(() => daemon.getPtyManager().getActivePtyCount() === 0);
  });

  function connectHub(daemon: MachineDaemon) {
    const clientCh = new InMemoryFrameChannel();
    const serverCh = new InMemoryFrameChannel();
    clientCh.attachPeer(serverCh);
    serverCh.attachPeer(clientCh);
    const remoteServerConn = createTransportConnection({
      adapterId: "wss-outbound",
      isLocal: false,
      channel: serverCh,
    });
    const remoteClientConn = createTransportConnection({
      adapterId: "wss-outbound",
      isLocal: false,
      channel: clientCh,
    });

    daemon.attachConnection(remoteServerConn);
    const remoteClientMux = remoteClientConn.createStreamMux({
      heartbeat: { enabled: false },
    });
    openMuxes.push(remoteClientMux);

    return remoteClientMux;
  }

  it("hard-rejects non-loopback PTY RPCs and binary streams when allowRemoteTerminal is false", async () => {
    const { daemon, projectDir, clientMux } = await startTestDaemon();

    const remoteClientMux = connectHub(daemon);

    // Control RPC on non-loopback connection should still work (e.g. machine.status)
    const status = (await remoteClientMux.request("machine.status")) as {
      machine: { allowRemoteTerminal: boolean };
    };
    expect(status.machine.allowRemoteTerminal).toBe(false);

    for (const action of ["preflight", "begin", "cancel", "commit"]) {
      await expect(remoteClientMux.request("machine.drain", { action })).rejects.toMatchObject({
        code: "forbidden",
      });
    }

    // pty.spawn MUST be hard-rejected with forbidden
    await expect(
      remoteClientMux.request("pty.spawn", { cwd: projectDir, cols: 80, rows: 24 }),
    ).rejects.toSatisfy((err: unknown) => {
      return isKotoTransportError(err) && err.kotoError.code === "forbidden";
    });

    // pty.resize and pty.close MUST also be hard-rejected with forbidden
    await expect(
      remoteClientMux.request("pty.resize", { ptyId: "pty_fake", cols: 80, rows: 24 }),
    ).rejects.toSatisfy((err: unknown) => {
      return isKotoTransportError(err) && err.kotoError.code === "forbidden";
    });
    await expect(remoteClientMux.request("pty.close", { ptyId: "pty_fake" })).rejects.toSatisfy(
      (err: unknown) => {
        return isKotoTransportError(err) && err.kotoError.code === "forbidden";
      },
    );

    // Unsolicited binary PTY frame from non-loopback peer must be immediately closed with forbidden
    const remoteStream: PtyStream = remoteClientMux.openPty("unsolicited_1");
    let closeErrorCode: string | undefined;
    remoteStream.onClose((ev) => {
      closeErrorCode = ev.error?.code;
    });
    await remoteStream.send(textEncoder.encode("id\n")).catch(() => {});
    await waitForCondition(() => remoteStream.state === "closed");
    expect(closeErrorCode).toBe("forbidden");
    expect(daemon.getPtyManager().getActivePtyCount()).toBe(0);

    await clientMux.request("machine.config.update", { allowRemoteTerminal: true });
    const params = { cwd: projectDir, cols: 80, rows: 24, shell: "/bin/sh" };
    const local = ptySpawnResultSchema.parse(await clientMux.request("pty.spawn", params));
    const remote = ptySpawnResultSchema.parse(await remoteClientMux.request("pty.spawn", params));
    const remotePty = remoteClientMux.openPty(remote.ptyId);
    expect(daemon.getPtyManager().getActivePtyCount()).toBe(2);

    await clientMux.request("machine.config.update", { allowRemoteTerminal: false });
    await waitForCondition(() => remotePty.state === "closed");
    await waitForCondition(() => daemon.getPtyManager().getActivePtyCount() === 1);
    await clientMux.request("pty.resize", { ptyId: local.ptyId, cols: 100, rows: 30 });
    await expect(remoteClientMux.request("pty.spawn", params)).rejects.toMatchObject({
      kotoError: { code: "forbidden" },
    });
  });

  it("still releases legacy terminals without a session recovery ID on disconnect", async () => {
    const { daemon, projectDir, clientMux } = await startTestDaemon();

    const spawned = ptySpawnResultSchema.parse(
      await clientMux.request("pty.spawn", {
        cwd: projectDir,
        cols: 80,
        rows: 24,
        shell: "/bin/sh",
      }),
    );
    expect(spawned.ptyId).toBeTruthy();
    expect(daemon.getPtyManager().getActivePtyCount()).toBe(1);

    clientMux.close();
    await waitForCondition(() => daemon.getPtyManager().getActivePtyCount() === 0);
  });

  async function reconnect(daemon: MachineDaemon) {
    const info = daemon.getDiscoveryInfo();
    if (!info) throw new Error("No active machine");
    const connection = await new LocalLoopbackAdapter({
      url: info.wsUrl,
      token: info.loopbackToken,
      handshake: { role: "client", capabilities: ["stream-mux", "pty"] },
    }).connect();
    const mux = connection.createStreamMux();
    openMuxes.push(mux);
    return mux;
  }

  async function startSessionTerminalFixture() {
    const { daemon, projectDir, clientMux, baseDir } = await startTestDaemon({
      initGit: true,
      harnessAdapters: new Map([["codex", createStubHarnessAdapter("codex")]]),
    });
    const { project } = projectRegisterResultSchema.parse(
      await clientMux.request(
        "project.register",
        { rootPath: projectDir, name: "PTY" },
        { clientActionId: "register" },
      ),
    );
    const { session } = sessionCreateResultSchema.parse(
      await clientMux.request(
        "session.create",
        { projectId: project.projectId, harnessId: "codex" },
        { clientActionId: "create" },
      ),
    );
    const target = { sessionId: session.sessionId, instanceId: crypto.randomUUID() };
    return { daemon, clientMux, baseDir, target };
  }

  it("restores an unclosed tab across process exits and forgets it on explicit close", async () => {
    const { clientMux, target, daemon } = await startSessionTerminalFixture();
    const spawn = async () =>
      ptySpawnResultSchema.parse(
        await clientMux.request("pty.spawn", { ...target, shell: "/bin/sh", restore: true }),
      );
    const first = await spawn();
    expect(first.history).toBe(true);
    mkdirSync(join(first.cwd, "nested"));
    const stream = clientMux.openPty(first.ptyId);
    let output = "";
    stream.onData((bytes) => {
      output += textDecoder.decode(bytes);
    });
    await stream.send(
      textEncoder.encode(
        `cd nested && printf '\\033]7;file://%s\\007' "$PWD" && echo history-$(echo preserved)\n`,
      ),
    );
    await waitForCondition(() => output.includes("history-preserved"));
    const history = async (ptyId: string) => clientMux.request("pty.history", { ...target, ptyId });
    expect(await history(first.ptyId)).toMatchObject({
      data: expect.stringContaining("history-preserved"),
    });
    await expect(history("unrelated")).rejects.toMatchObject({ kotoError: { code: "forbidden" } });
    await stream.send(textEncoder.encode("exit\n"));
    await waitForCondition(() => daemon.getPtyManager().getActivePtyCount() === 0);
    const second = await spawn();
    clientMux.openPty(second.ptyId);
    expect(second.cwd).toBe(join(first.cwd, "nested"));
    expect(await history(second.ptyId)).toMatchObject({
      data: expect.stringMatching(/history-preserved[\s\S]*上次终端已结束/),
    });
    await clientMux.request("pty.close", { ptyId: second.ptyId });
    await waitForCondition(() => daemon.getPtyManager().getActivePtyCount() === 0);
    await expect(clientMux.request("pty.history", target)).rejects.toMatchObject({
      kotoError: { code: "not_found" },
    });
  });

  it("captures detached output, persists it across Machine restart and respects local deletion", async () => {
    const { daemon, clientMux, baseDir, target } = await startSessionTerminalFixture();
    const first = ptySpawnResultSchema.parse(
      await clientMux.request("pty.spawn", { ...target, shell: "/bin/sh" }),
    );
    const stream = clientMux.openPty(first.ptyId);
    let output = "";
    stream.onData((chunk) => {
      output += textDecoder.decode(chunk);
    });
    await stream.send(Buffer.from("echo ready-$$; sleep 0.25; echo detached-$$\n"));
    await waitForCondition(() => /ready-\d+/.test(output));
    clientMux.close();
    await new Promise((resolve) => setTimeout(resolve, 450));
    const next = await reconnect(daemon);
    const resumed = ptySpawnResultSchema.parse(await next.request("pty.attach", target));
    next.openPty(resumed.ptyId);
    expect(await next.request("pty.history", { ...target, ptyId: resumed.ptyId })).toMatchObject({
      data: expect.stringMatching(/detached-\d+/),
    });
    await daemon.shutdown({ drainTimeoutMs: 2000 });
    const replacement = new MachineDaemon({
      baseDir,
      port: 0,
      shell: "/bin/sh",
      shellCapturer: async () => ({ PATH: "/usr/bin:/bin" }),
    });
    daemons.push(replacement);
    await replacement.start();
    const fresh = await reconnect(replacement);
    expect(await fresh.request("pty.history", target)).toMatchObject({
      data: expect.stringMatching(/detached-\d+/),
    });
    await fresh.request(
      "machine.config.update",
      { saveTerminalHistory: false, clearTerminalHistory: true },
      { clientActionId: crypto.randomUUID() },
    );
    await expect(fresh.request("pty.history", target)).rejects.toMatchObject({
      kotoError: { code: "not_found" },
    });
  });

  it("can reattach and close a detached shell after its workspace was renamed", async () => {
    const { daemon, clientMux, target } = await startSessionTerminalFixture();
    const first = ptySpawnResultSchema.parse(
      await clientMux.request("pty.spawn", { ...target, shell: "/bin/sh" }),
    );
    clientMux.close();
    renameSync(first.cwd, `${first.cwd}-moved`);
    const next = await reconnect(daemon);
    await expect(next.request("pty.spawn", { sessionId: target.sessionId })).rejects.toMatchObject({
      kotoError: { code: "not_found" },
    });
    await expect(
      next.request("pty.attach", { ...target, sessionId: "other" }),
    ).rejects.toMatchObject({ kotoError: { code: "forbidden" } });
    const resumed = ptySpawnResultSchema.parse(await next.request("pty.attach", target));
    expect(resumed.pid).toBe(first.pid);
    expect(await next.request("pty.close", { ptyId: resumed.ptyId })).toMatchObject({
      closed: true,
    });
    await waitForCondition(() => daemon.getPtyManager().getActivePtyCount() === 0);
    await expect(next.request("pty.attach", target)).rejects.toMatchObject({
      kotoError: { code: "not_found" },
    });
  });

  it("rejects a replaced session directory before starting a shell or a run action", async () => {
    const { clientMux, baseDir, target, daemon } = await startSessionTerminalFixture();
    const project = realpathSync(join(baseDir, "..", "project"));
    renameSync(project, `${project}-old`);
    mkdirSync(project);
    for (const params of [{ runCommand: "touch unexpected" }, { shell: "/bin/sh" }]) {
      await expect(clientMux.request("pty.spawn", { ...target, ...params })).rejects.toMatchObject({
        kotoError: { code: "conflict" },
      });
    }
    expect(daemon.getPtyManager().getActivePtyCount()).toBe(0);
    expect(existsSync(join(project, "unexpected"))).toBe(false);
  });

  it("starts run actions in the authorized directory without running a login profile", async () => {
    const { clientMux, baseDir, target } = await startSessionTerminalFixture();
    const project = realpathSync(join(baseDir, "..", "project"));
    const dir = "apps 'one' $(touch injected)";
    mkdirSync(join(project, dir));
    const login = join(baseDir, "redirect-shell");
    writeFileSync(login, "#!/bin/sh\ncd /tmp\nexec /bin/sh\n", { mode: 0o755 });
    const spawned = ptySpawnResultSchema.parse(
      await clientMux.request("pty.spawn", {
        ...target,
        cwd: dir,
        shell: login,
        runCommand: "pwd; printf 'ok'\nexit 7",
      }),
    );
    const stream = clientMux.openPty(spawned.ptyId);
    let output = "";
    stream.onData((bytes) => {
      output += textDecoder.decode(bytes);
    });
    const events: EphemeralFrame[] = [];
    clientMux.onChannelEphemeral(`pty:${spawned.ptyId}`, (frame) => {
      events.push(frame);
    });
    expect(spawned.runStarted).toBe(true);
    await waitForCondition(() => events.length > 0);
    expect(output).toContain(join(project, dir));
    expect(output).toContain("ok");
    expect(ptyExitedPayloadSchema.parse(events[0]?.payload).exitCode).toBe(7);
    expect(existsSync(join(project, dir, "injected"))).toBe(false);
    await expect(
      clientMux.request("pty.spawn", {
        ...target,
        cwd: "missing",
        runCommand: "touch unexpected",
      }),
    ).rejects.toMatchObject({ kotoError: { code: "not_found" } });
    await expect(
      clientMux.request("pty.spawn", { ...target, cwd: "..", runCommand: "touch unexpected" }),
    ).rejects.toMatchObject({ kotoError: { code: "forbidden" } });
    await expect(
      clientMux.request("pty.spawn", { cwd: project, runCommand: "touch unexpected" }),
    ).rejects.toMatchObject({ kotoError: { code: "invalid_request" } });
    expect(existsSync(join(project, "unexpected"))).toBe(false);
  });

  it("accepts old Hub stream reservations without granting an anonymous recovery identity", async () => {
    const { daemon, clientMux, target } = await startSessionTerminalFixture();
    await clientMux.request("machine.config.update", { allowRemoteTerminal: true });
    const hub = connectHub(daemon);
    const legacy = ptySpawnResultSchema.parse(
      await hub.request("pty.spawn", {
        ...target,
        hubPtyId: "pty_0123456789abcdef0123456789abcdef",
      }),
    );
    await expect(
      hub.request("pty.attach", {
        ...target,
        hubDeviceId: "other",
        hubPtyId: "pty_0123456789abcdef0123456789abcdee",
      }),
    ).rejects.toMatchObject({ kotoError: { code: "not_found" } });
    hub.openPty(legacy.ptyId).close();
    await waitForCondition(() => daemon.getPtyManager().getActivePtyCount() === 0);
  });

  it("reconnects the original shell across repeated disconnects and refuses stale or foreign sessions", async () => {
    const { daemon, clientMux, baseDir, target } = await startSessionTerminalFixture();
    const first = ptySpawnResultSchema.parse(
      await clientMux.request("pty.spawn", { ...target, shell: "/bin/sh" }),
    );
    const stream = clientMux.openPty(first.ptyId);
    let before = "";
    stream.onData((chunk) => {
      before += Buffer.from(chunk).toString();
    });
    await stream.send(
      Buffer.from(
        "KOTO_TEST=alive; echo before-$$; while [ ! -f start ]; do sleep 0.02; done; echo detached-$$; touch done\n",
      ),
    );
    await waitForCondition(() => /before-\d+/.test(before));
    const shellPid = before.match(/before-(\d+)/)?.[1];
    clientMux.close();
    writeFileSync(join(first.cwd, "start"), "");
    await waitForCondition(() => existsSync(join(first.cwd, "done")));
    for (let round = 0; round < 2; round++) {
      const next = await reconnect(daemon);
      await expect(
        next.request("pty.attach", { ...target, sessionId: "other" }),
      ).rejects.toMatchObject({ kotoError: { code: "forbidden" } });
      const resumed = ptySpawnResultSchema.parse(await next.request("pty.attach", target));
      expect(resumed.pid).toBe(first.pid);
      expect(resumed.ptyId).not.toBe(first.ptyId);
      const active = next.openPty(resumed.ptyId);
      let output = "";
      active.onData((chunk) => {
        output += Buffer.from(chunk).toString();
      });
      await active.send(Buffer.from("echo after-$$-$KOTO_TEST\n"));
      await waitForCondition(() => output.includes(`after-${shellPid}-alive`));
      expect(output.split(`detached-${shellPid}`).length - 1).toBe(round === 0 ? 1 : 0);
      if (round === 1) {
        await next.request("pty.close", { ptyId: resumed.ptyId });
        await waitForCondition(() => active.state === "closed");
        await expect(next.request("pty.attach", target)).rejects.toMatchObject({
          kotoError: { code: "not_found" },
        });
        await next.request("pty.spawn", target);
      }
      next.close();
    }
    await daemon.shutdown({ drainTimeoutMs: 2000 });
    const replacement = new MachineDaemon({
      baseDir,
      port: 0,
      shell: "/bin/sh",
      shellCapturer: async () => ({ PATH: "/usr/bin:/bin" }),
    });
    daemons.push(replacement);
    await replacement.start();
    const next = await reconnect(replacement);
    await expect(next.request("pty.attach", target)).rejects.toMatchObject({
      kotoError: { code: "not_found" },
    });
  });

  it("keeps control RPCs responsive during high-throughput PTY output", async () => {
    const { daemon, projectDir, clientMux } = await startTestDaemon();

    const spawned = ptySpawnResultSchema.parse(
      await clientMux.request("pty.spawn", {
        cwd: projectDir,
        cols: 80,
        rows: 24,
        shell: "/bin/sh",
      }),
    );

    const stream = clientMux.openPty(spawned.ptyId);
    let receivedBytes = 0;
    stream.onData((chunk) => {
      receivedBytes += chunk.byteLength;
    });

    // Generate ~128 KiB of rapid output inside PTY while concurrently firing control RPCs
    await stream.send(
      textEncoder.encode(
        'python3 -c \'import sys; [sys.stdout.write("A" * 1024 + "\\n") for _ in range(128)]; sys.stdout.flush()\'\n',
      ),
    );

    const statusResponses = await Promise.all([
      clientMux.request("machine.status"),
      clientMux.request("machine.status"),
      clientMux.request("machine.status"),
    ]);
    expect(statusResponses).toHaveLength(3);

    await waitForCondition(() => receivedBytes >= 64 * 1024);

    await clientMux.request("pty.close", { ptyId: spawned.ptyId });
    await waitForCondition(() => daemon.getPtyManager().getActivePtyCount() === 0);
  });

  it("spawns PTY by sessionId bound to a managed Git Worktree and runs in the worktree cwd", async () => {
    const harnessAdapters = new Map<HarnessId, HarnessAdapter>([
      ["codex", createStubHarnessAdapter("codex")],
    ]);
    const { daemon, projectDir, clientMux } = await startTestDaemon({
      initGit: true,
      harnessAdapters,
    });

    const reg = projectRegisterResultSchema.parse(
      await clientMux.request(
        "project.register",
        { rootPath: projectDir, name: "PTY Worktree Repo" },
        { clientActionId: "act-reg-wt" },
      ),
    );

    const createdSession = sessionCreateResultSchema.parse(
      await clientMux.request(
        "session.create",
        {
          projectId: reg.project.projectId,
          harnessId: "codex",
          createWorktree: {
            branch: "feat/pty-worktree",
            baseRef: "main",
          },
        },
        { clientActionId: "act-sess-wt", timeoutMs: WORKTREE_RPC_TIMEOUT_MS },
      ),
    );

    const expectedWorktreePath = createdSession.session.worktreePath;
    expect(expectedWorktreePath).toBeTruthy();
    if (expectedWorktreePath === undefined) {
      throw new Error("Expected session to be bound to a managed worktree");
    }
    const resolvedWorktreePath = realpathSync(expectedWorktreePath);
    expect(resolvedWorktreePath).not.toBe(projectDir);

    const spawned = ptySpawnResultSchema.parse(
      await clientMux.request("pty.spawn", {
        sessionId: createdSession.session.sessionId,
        cols: 80,
        rows: 24,
        shell: "/bin/sh",
      }),
    );
    expect(spawned.sessionId).toBe(createdSession.session.sessionId);
    expect(spawned.projectId).toBe(reg.project.projectId);
    expect(spawned.cwd).toBe(resolvedWorktreePath);

    const sessionId = createdSession.session.sessionId;
    const nested = join(resolvedWorktreePath, "nested");
    mkdirSync(nested);
    symlinkSync(projectDir, join(nested, "escape"));
    for (const cwd of [projectDir, "nested/escape", ".."]) {
      await expect(clientMux.request("pty.spawn", { sessionId, cwd })).rejects.toMatchObject({
        kotoError: { code: "forbidden" },
      });
    }
    const sibling = ptySpawnResultSchema.parse(
      await clientMux.request("pty.spawn", { sessionId, cwd: "nested", shell: "/bin/sh" }),
    );
    expect(sibling.cwd).toBe(nested);
    expect(sibling.ptyId).not.toBe(spawned.ptyId);
    await clientMux.request("pty.close", { ptyId: sibling.ptyId });
    await waitForCondition(() => daemon.getPtyManager().getActivePtyCount() === 1);

    const stream = clientMux.openPty(spawned.ptyId);
    let output = "";
    stream.onData((chunk) => {
      output += textDecoder.decode(chunk, { stream: true });
    });

    await stream.send(textEncoder.encode("pwd\n"));
    await waitForCondition(() => output.includes(resolvedWorktreePath));

    await clientMux.request("pty.close", { ptyId: spawned.ptyId });
    await waitForCondition(() => daemon.getPtyManager().getActivePtyCount() === 0);
  });

  async function startFloodFixture() {
    const floodProcesses: Array<{
      paused: boolean;
      readonly emitData: (chunk: Uint8Array) => void;
    }> = [];

    const mockBackend: PtyBackend = {
      spawn(): PtyProcess {
        const dataListeners = new Set<(chunk: Uint8Array) => void>();
        const exitListeners = new Set<(info: PtyProcessExitInfo) => void>();
        let exited = false;
        let resolveExit: (() => void) | null = null;
        const exitPromise = new Promise<void>((resolve) => {
          resolveExit = resolve;
        });

        const finish = (info: PtyProcessExitInfo): void => {
          if (exited) {
            return;
          }
          exited = true;
          for (const listener of [...exitListeners]) {
            listener(info);
          }
          resolveExit?.();
        };

        const emitData = (chunk: Uint8Array): void => {
          if (exited) {
            return;
          }
          for (const listener of [...dataListeners]) {
            listener(chunk);
          }
        };

        const output = { emitData, paused: false };
        floodProcesses.push(output);

        return {
          pid: 4242,
          write(data) {
            const text = textDecoder.decode(data);
            if (text.includes("ping")) {
              emitData(textEncoder.encode("pong\n"));
            }
          },
          resize() {},
          pause() {
            output.paused = true;
          },
          resume() {
            output.paused = false;
          },
          kill(signal = "SIGHUP") {
            finish({ signal });
          },
          onData(listener) {
            dataListeners.add(listener);
            return () => dataListeners.delete(listener);
          },
          onExit(listener) {
            exitListeners.add(listener);
            return () => exitListeners.delete(listener);
          },
          async waitForExit() {
            await exitPromise;
          },
        };
      },
    };

    const { daemon, projectDir, clientMux } = await startTestDaemon({
      ptyBackend: mockBackend,
    });

    return { daemon, projectDir, clientMux, floodProcesses };
  }

  it("resumes a PTY on delayed credit after exactly exhausting the window", async () => {
    const { projectDir, clientMux, floodProcesses } = await startFloodFixture();
    const { ptyId } = ptySpawnResultSchema.parse(
      await clientMux.request("pty.spawn", { cwd: projectDir }),
    );
    const stream = clientMux.openPty(ptyId);
    const proc = floodProcesses[0];
    if (!proc) throw Error("missing process");
    const gate = Promise.withResolvers<void>();
    let received = 0;
    stream.onData(async (chunk) => {
      received += chunk.byteLength;
      await gate.promise;
    });
    try {
      proc.emitData(new Uint8Array(240 * 1024));
      await waitForCondition(() => received > 0);
      proc.emitData(new Uint8Array(16 * 1024));
      await waitForCondition(() => proc.paused, 1000);
      // Let the final send settle while the receiver is still withholding credit.
      await clientMux.request("machine.status");
      expect(proc.paused).toBe(true);
      gate.resolve();
      await waitForCondition(() => received === 256 * 1024);
      await waitForCondition(() => !proc.paused, 1000);
      proc.emitData(Uint8Array.of(42));
      await waitForCondition(() => received === 256 * 1024 + 1);
    } finally {
      gate.resolve();
      await clientMux.request("pty.close", { ptyId });
    }
  });

  it("isolates slow_consumer backpressure to the stalled PTY stream without dropping WebSocket or control RPCs", async () => {
    const { daemon, projectDir, clientMux, floodProcesses } = await startFloodFixture();
    const stalledSpawn = ptySpawnResultSchema.parse(
      await clientMux.request("pty.spawn", { cwd: projectDir, cols: 80, rows: 24 }),
    );
    const healthySpawn = ptySpawnResultSchema.parse(
      await clientMux.request("pty.spawn", { cwd: projectDir, cols: 80, rows: 24 }),
    );

    const stalledStream = clientMux.openPty(stalledSpawn.ptyId);
    stalledStream.pause();
    const stalledCloses: PtyStreamCloseEvent[] = [];
    stalledStream.onClose((ev) => stalledCloses.push(ev));

    const stalledExited: EphemeralFrame[] = [];
    clientMux.onChannelEphemeral(`pty:${stalledSpawn.ptyId}`, (frame) => {
      stalledExited.push(frame);
    });

    const healthyStream = clientMux.openPty(healthySpawn.ptyId);
    let healthyOutput = "";
    healthyStream.onData((chunk) => {
      healthyOutput += textDecoder.decode(chunk, { stream: true });
    });

    // Flood > 512 KiB (initialCreditBytes + maxBufferedBytesPerStream) into the paused PTY
    const burst = new Uint8Array(600 * 1024).fill(0x5a);
    floodProcesses[0]?.emitData(burst);

    await waitForCondition(() => stalledStream.state === "closed");
    expect(stalledCloses[0]?.error?.code).toBe("slow_consumer");

    await waitForCondition(() => stalledExited.length >= 1);
    const exitPayload = ptyExitedPayloadSchema.parse(stalledExited[0]?.payload);
    expect(exitPayload.ptyId).toBe(stalledSpawn.ptyId);
    expect(exitPayload.reason).toBe("slow_consumer");

    // WebSocket / StreamMux, control RPCs, and the healthy PTY must remain open and functional
    expect(clientMux.state).toBe("open");
    expect(healthyStream.state).toBe("open");

    const status = (await clientMux.request("machine.status")) as {
      machine: { status: string };
    };
    expect(status.machine.status).toBe("online");

    await healthyStream.send(textEncoder.encode("ping\n"));
    await waitForCondition(() => healthyOutput.includes("pong"));

    await clientMux.request("pty.close", { ptyId: healthySpawn.ptyId });
    await waitForCondition(() => daemon.getPtyManager().getActivePtyCount() === 0);
  });
});
