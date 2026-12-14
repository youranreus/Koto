import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type AuditLogEntry,
  auditLogEntrySchema,
  type HarnessId,
  panicClearResultSchema,
  panicStatusResultSchema,
  panicTriggerResultSchema,
  projectRegisterResultSchema,
  sessionCancelResultSchema,
  sessionCreateResultSchema,
  sessionPromptResultSchema,
} from "@koto/protocol";
import {
  createTransportConnection,
  InMemoryFrameChannel,
  isKotoTransportError,
  LocalLoopbackAdapter,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { verifyAuditLogFile } from "./audit-logger.ts";
import { runMachineCli } from "./cli.ts";
import { MachineDaemon } from "./daemon.ts";
import type {
  HarnessAdapter,
  HarnessCreateSessionInput,
  HarnessPromptCallbacks,
  HarnessResumeSessionInput,
} from "./harness/adapter.ts";
import { readPanicLock } from "./panic-lock.ts";

function initTempGitRepo(dir: string): void {
  mkdirSync(dir, { recursive: true });
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "koto@example.com"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Koto Test"], { cwd: dir, stdio: "ignore" });
  writeFileSync(join(dir, "README.md"), "# Koto Panic & Guardrails Test Repo\n", "utf8");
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
        callbacks.onTextDelta("working...");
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
  timeoutMs = 5_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) {
      return val;
    }
    await new Promise((r) => setTimeout(r, 20));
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

describe("Machine-side auto-dispatch guardrails, panic.lock fail-closed persistence, single-session force cancel, and offline CLI (#53)", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn !== undefined) {
        await fn();
      }
    }
  });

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

  it("independently enforces all auto-dispatch guardrails on Machine even against a compromised Hub (Worktree / allowMainWorkspaceDispatch, no human auto-interrupt, per-turn <= 3 cap)", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-machine-guardrails-"));
    const baseDir = join(root, "koto-home");
    const repoDir = join(root, "repo");
    initTempGitRepo(repoDir);
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));

    mkdirSync(join(baseDir, "userdata"), { recursive: true, mode: 0o700 });
    writeFileSync(
      join(baseDir, "userdata", "config.json"),
      JSON.stringify(
        {
          name: "Auto-Dispatch Box",
          localCeiling: "auto-dispatch",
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

    const codex = createControllableStubAdapter("codex");
    const claude = createControllableStubAdapter("claude");
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      autoConnectHub: false,
      autoProbeHarnessesOnStart: false,
      harnessAdapters: new Map<HarnessId, HarnessAdapter>([
        ["codex", codex.adapter],
        ["claude", claude.adapter],
      ]),
    });
    const discovery = await daemon.start();
    daemon.getStore().setEffectiveMachinePolicy({
      authorizationLevel: "auto-dispatch",
      mindMaxRuntimeMode: "auto-accept-edits",
    });
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 1_500 }).then(() => undefined));

    // Local loopback client to register project & create a human session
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

    const reg = projectRegisterResultSchema.parse(
      await localMux.request(
        "project.register",
        { rootPath: repoDir, name: "Guarded Repo" },
        { clientActionId: "act-reg-1" },
      ),
    );
    const projectId = reg.project.projectId;

    // Human active session
    const humanCreated = sessionCreateResultSchema.parse(
      await localMux.request(
        "session.create",
        {
          projectId,
          harnessId: "codex",
          title: "Human coding",
          origin: "user",
          prompt: "[HOLD] human editing",
        },
        { clientActionId: "act-human-sess" },
      ),
    );
    await waitFor(() => codex.activeRuns.has(humanCreated.session.sessionId));

    // Attach simulated remote Hub link (isLocal: false)
    const hubSide = new InMemoryFrameChannel();
    const machineSide = new InMemoryFrameChannel();
    hubSide.attachPeer(machineSide);
    machineSide.attachPeer(hubSide);
    const remoteMachineConn = createTransportConnection({
      adapterId: "wss-outbound",
      isLocal: false,
      channel: machineSide,
    });
    const remoteHubConn = createTransportConnection({
      adapterId: "wss-outbound",
      isLocal: false,
      channel: hubSide,
    });
    daemon.attachConnection(remoteMachineConn);
    const hubMux = remoteHubConn.createStreamMux({ heartbeat: { enabled: false } });
    cleanups.push(() => {
      hubMux.close();
      remoteHubConn.close();
      remoteMachineConn.close();
    });

    // Guardrail #1 (Machine-side independent enforcement): auto_dispatch session.create to main workspace MUST be denied!
    await expect(
      hubMux.request(
        "session.create",
        {
          projectId,
          harnessId: "codex",
          prompt: "Bypass guardrail 1 into main workspace",
          origin: "mind",
          sourceMindSessionId: "mind-s1",
          mindDispatch: {
            actor: "mind",
            mode: "auto_dispatch",
            sourceMindSessionId: "mind-s1",
            sourceMindTurnId: "turn-1",
          },
        },
        { clientActionId: "act-g1-main-denied" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        isKotoTransportError(err) &&
        err.kotoError.code === "forbidden" &&
        err.kotoError.details?.reason === "auto_dispatch_main_workspace_forbidden",
    );

    // Guardrail #1 PASS: auto_dispatch session.create WITH managed worktree SUCCEEDS!
    const mindCreated = sessionCreateResultSchema.parse(
      await hubMux.request(
        "session.create",
        {
          projectId,
          harnessId: "codex",
          prompt: "[HOLD] Mind worktree task",
          origin: "mind",
          sourceMindSessionId: "mind-s1",
          createWorktree: { branch: "koto/auto-guardrail-1" },
          mindDispatch: {
            actor: "mind",
            mode: "auto_dispatch",
            sourceMindSessionId: "mind-s1",
            sourceMindTurnId: "turn-1",
          },
        },
        { clientActionId: "act-g1-wt-ok" },
      ),
    );
    expect(mindCreated.session.worktreeId).toBeDefined();
    expect(mindCreated.session.origin).toBe("mind");
    await waitFor(() => codex.activeRuns.has(mindCreated.session.sessionId));

    // Guardrail #2 (Machine-side): auto_dispatch interrupt on human session MUST be denied!
    await expect(
      hubMux.request(
        "session.cancel",
        {
          sessionId: humanCreated.session.sessionId,
          mindDispatch: {
            actor: "mind",
            mode: "auto_dispatch",
            sourceMindSessionId: "mind-s1",
            sourceMindTurnId: "turn-1",
          },
        },
        { clientActionId: "act-g2-human-denied" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        isKotoTransportError(err) &&
        err.kotoError.code === "forbidden" &&
        err.kotoError.details?.reason === "auto_dispatch_human_session_interrupt_forbidden",
    );
    expect(codex.activeRuns.has(humanCreated.session.sessionId)).toBe(true);

    // Guardrail #2 PASS: auto_dispatch interrupt on origin === "mind" session SUCCEEDS (dispatch #2 in turn-1)
    const cancelledMind = sessionCancelResultSchema.parse(
      await hubMux.request(
        "session.cancel",
        {
          sessionId: mindCreated.session.sessionId,
          mindDispatch: {
            actor: "mind",
            mode: "auto_dispatch",
            sourceMindSessionId: "mind-s1",
            sourceMindTurnId: "turn-1",
          },
        },
        { clientActionId: "act-g2-mind-ok" },
      ),
    );
    expect(cancelledMind.cancelled).toBe(true);
    await waitFor(() => !codex.activeRuns.has(mindCreated.session.sessionId));

    // Guardrail #3 (Machine-side per-turn cap <= 3): dispatch #3 in turn-1 succeeds, #4 is rate-limited!
    const thirdDispatch = sessionPromptResultSchema.parse(
      await hubMux.request(
        "session.prompt",
        {
          sessionId: mindCreated.session.sessionId,
          prompt: "Third auto-dispatch in turn-1",
          mindDispatch: {
            actor: "mind",
            mode: "auto_dispatch",
            sourceMindSessionId: "mind-s1",
            sourceMindTurnId: "turn-1",
          },
        },
        { clientActionId: "act-g3-third-ok" },
      ),
    );
    expect(thirdDispatch.turn.turnId).toBeDefined();

    await expect(
      hubMux.request(
        "session.prompt",
        {
          sessionId: mindCreated.session.sessionId,
          prompt: "Fourth auto-dispatch in turn-1 MUST be blocked by Machine",
          mindDispatch: {
            actor: "mind",
            mode: "auto_dispatch",
            sourceMindSessionId: "mind-s1",
            sourceMindTurnId: "turn-1",
          },
        },
        { clientActionId: "act-g3-fourth-blocked" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        isKotoTransportError(err) &&
        err.kotoError.code === "rate_limited" &&
        err.kotoError.details?.reason === "auto_dispatch_turn_limit_exceeded",
    );

    // Release human run so shutdown is clean
    codex.activeRuns.get(humanCreated.session.sessionId)?.resolve("end_turn");

    const auditEntries = readAllAuditEntries(join(baseDir, "userdata", "audit"));
    expect(
      auditEntries.some(
        (e) =>
          e.eventType === "dispatch.denied" &&
          e.reason === "auto_dispatch_main_workspace_forbidden",
      ),
    ).toBe(true);
    expect(
      auditEntries.some(
        (e) =>
          e.eventType === "dispatch.denied" &&
          e.reason === "auto_dispatch_human_session_interrupt_forbidden",
      ),
    ).toBe(true);
    expect(
      auditEntries.some(
        (e) =>
          e.eventType === "dispatch.denied" && e.reason === "auto_dispatch_turn_limit_exceeded",
      ),
    ).toBe(true);
  });

  it("executes offline CLI `koto-machine panic` without Hub: interrupts only origin:mind active+queued sessions, preserves human sessions, persists 0600 panic.lock across daemon restarts, fails closed on corrupt lock, and unlocks only on explicit `panic clear`", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-machine-panic-cli-"));
    const baseDir = join(root, "koto-home");
    const repoDir = join(root, "repo");
    initTempGitRepo(repoDir);
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));

    mkdirSync(join(baseDir, "userdata"), { recursive: true, mode: 0o700 });
    writeFileSync(
      join(baseDir, "userdata", "config.json"),
      JSON.stringify(
        {
          name: "Offline Laptop",
          localCeiling: "auto-dispatch",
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

    const codex1 = createControllableStubAdapter("codex");
    const daemon1 = new MachineDaemon({
      baseDir,
      port: 0,
      autoConnectHub: false,
      autoProbeHarnessesOnStart: false,
      harnessAdapters: new Map<HarnessId, HarnessAdapter>([["codex", codex1.adapter]]),
    });
    const discovery1 = await daemon1.start();
    daemon1.getStore().setEffectiveMachinePolicy({
      authorizationLevel: "auto-dispatch",
      mindMaxRuntimeMode: "auto-accept-edits",
    });
    let daemon1Stopped = false;
    cleanups.push(async () => {
      if (!daemon1Stopped) {
        await daemon1.shutdown({ drainTimeoutMs: 1_500 });
      }
    });

    const localAdapter1 = new LocalLoopbackAdapter({
      url: discovery1.wsUrl,
      token: discovery1.loopbackToken,
      handshake: { role: "client", capabilities: ["stream-mux"] },
    });
    const localConn1 = await localAdapter1.connect();
    const localMux1 = localConn1.createStreamMux({ heartbeat: { enabled: false } });

    const reg = projectRegisterResultSchema.parse(
      await localMux1.request(
        "project.register",
        { rootPath: repoDir, name: "Offline Repo", allowMainWorkspaceDispatch: true },
        { clientActionId: "act-reg-offline" },
      ),
    );
    const projectId = reg.project.projectId;

    // 1. Start a human active session (MUST survive Panic Stop!)
    const humanSess = sessionCreateResultSchema.parse(
      await localMux1.request(
        "session.create",
        {
          projectId,
          harnessId: "codex",
          title: "Human session",
          origin: "user",
          prompt: "[HOLD] human coding",
        },
        { clientActionId: "act-human-offline" },
      ),
    );
    await waitFor(() => codex1.activeRuns.has(humanSess.session.sessionId));

    // 2. Start a Mind active session + queue a second turn on it
    const mindSess = sessionCreateResultSchema.parse(
      await localMux1.request(
        "session.create",
        {
          projectId,
          harnessId: "codex",
          title: "Mind autonomous run",
          origin: "mind",
          sourceMindSessionId: "mind-offline-test",
          prompt: "[HOLD] mind autonomous coding",
          mindDispatch: {
            actor: "mind",
            mode: "auto_dispatch",
            sourceMindSessionId: "mind-offline-test",
            sourceMindTurnId: "turn-offline-1",
          },
        },
        { clientActionId: "act-mind-offline-1" },
      ),
    );
    await waitFor(() => codex1.activeRuns.has(mindSess.session.sessionId));

    await localMux1.request(
      "session.prompt",
      {
        sessionId: mindSess.session.sessionId,
        prompt: "Queued follow-up that must also be cancelled by panic",
        mindDispatch: {
          actor: "mind",
          mode: "auto_dispatch",
          sourceMindSessionId: "mind-offline-test",
          sourceMindTurnId: "turn-offline-1",
        },
      },
      { clientActionId: "act-mind-offline-queued" },
    );
    expect(daemon1.getStore().listQueuedTurns(mindSess.session.sessionId)).toHaveLength(1);

    // 3. Execute offline CLI `koto-machine panic` (ZERO Hub connection!)
    const triggerBuf = createBufferIo();
    const triggerCode = await runMachineCli(
      ["panic", "--base-dir", baseDir, "--reason", "offline_cli_emergency", "--json"],
      triggerBuf.io,
    );
    expect(triggerCode).toBe(0);
    const triggerOut = JSON.parse(triggerBuf.getStdout()) as {
      locked: boolean;
      daemonNotified: boolean;
      panicLockPath: string;
      interruptedSessionIds: string[];
      skippedHumanSessionIds: string[];
    };
    expect(triggerOut.locked).toBe(true);
    expect(triggerOut.daemonNotified).toBe(true);
    expect(triggerOut.interruptedSessionIds).toContain(mindSess.session.sessionId);
    expect(triggerOut.interruptedSessionIds).not.toContain(humanSess.session.sessionId);
    expect(triggerOut.skippedHumanSessionIds).toContain(humanSess.session.sessionId);

    // Verify panic.lock file permissions (0600) and content
    expect(existsSync(triggerOut.panicLockPath)).toBe(true);
    expect(statSync(triggerOut.panicLockPath).mode & 0o777).toBe(0o600);
    expect(readPanicLock(triggerOut.panicLockPath)?.reason).toBe("offline_cli_emergency");

    // Verify Mind session active & queued turns are cancelled while human session is STILL running!
    await waitFor(() => !codex1.activeRuns.has(mindSess.session.sessionId));
    expect(daemon1.getStore().listQueuedTurns(mindSess.session.sessionId)).toHaveLength(0);
    expect(codex1.activeRuns.has(humanSess.session.sessionId)).toBe(true);

    // Verify Machine state reports panicLocked=true & effectiveAuthorizationLevel="read-only"
    const stateWhileLocked = daemon1.getMachineState();
    expect(stateWhileLocked.panicLocked).toBe(true);
    expect(stateWhileLocked.effectiveAuthorizationLevel).toBe("read-only");

    // Verify new Mind writes AND policy loosening are rejected while locked
    await expect(
      localMux1.request(
        "session.prompt",
        {
          sessionId: mindSess.session.sessionId,
          prompt: "Blocked while panicked",
          mindDispatch: {
            actor: "mind",
            mode: "auto_dispatch",
            sourceMindSessionId: "mind-offline-test",
            sourceMindTurnId: "turn-offline-2",
          },
        },
        { clientActionId: "act-blocked-by-panic" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        isKotoTransportError(err) &&
        err.kotoError.code === "forbidden" &&
        err.kotoError.details?.reason === "panic_stop_active",
    );

    await expect(
      localMux1.request(
        "machine.policy.update",
        { authorizationLevel: "auto-dispatch" },
        { clientActionId: "act-policy-blocked-by-panic" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        isKotoTransportError(err) &&
        err.kotoError.code === "forbidden" &&
        err.kotoError.details?.reason === "panic_stop_active",
    );

    // Verify `koto-machine panic status --json`
    const statusBuf = createBufferIo();
    expect(
      await runMachineCli(["panic", "status", "--base-dir", baseDir, "--json"], statusBuf.io),
    ).toBe(0);
    const statusOut = JSON.parse(statusBuf.getStdout()) as {
      locked: boolean;
      daemonRunning: boolean;
    };
    expect(statusOut.locked).toBe(true);
    expect(statusOut.daemonRunning).toBe(true);

    // 4. Restart MachineDaemon — panic.lock MUST keep Machine locked to read-only!
    codex1.activeRuns.get(humanSess.session.sessionId)?.resolve("end_turn");
    localMux1.close();
    localConn1.close();
    await daemon1.shutdown({ drainTimeoutMs: 1_500 });
    daemon1Stopped = true;

    const codex2 = createControllableStubAdapter("codex");
    const daemon2 = new MachineDaemon({
      baseDir,
      port: 0,
      autoConnectHub: false,
      autoProbeHarnessesOnStart: false,
      harnessAdapters: new Map<HarnessId, HarnessAdapter>([["codex", codex2.adapter]]),
    });
    const discovery2 = await daemon2.start();
    cleanups.push(() => daemon2.shutdown({ drainTimeoutMs: 1_500 }).then(() => undefined));

    expect(daemon2.getMachineState().panicLocked).toBe(true);
    expect(daemon2.getMachineState().effectiveAuthorizationLevel).toBe("read-only");

    const localAdapter2 = new LocalLoopbackAdapter({
      url: discovery2.wsUrl,
      token: discovery2.loopbackToken,
      handshake: { role: "client", capabilities: ["stream-mux"] },
    });
    const localConn2 = await localAdapter2.connect();
    const localMux2 = localConn2.createStreamMux({ heartbeat: { enabled: false } });
    cleanups.push(() => {
      localMux2.close();
      localConn2.close();
    });

    // Mind write STILL blocked after restart!
    await expect(
      localMux2.request(
        "session.prompt",
        {
          sessionId: mindSess.session.sessionId,
          prompt: "Still blocked after restart",
          mindDispatch: {
            actor: "mind",
            mode: "auto_dispatch",
            sourceMindSessionId: "mind-offline-test",
            sourceMindTurnId: "turn-offline-3",
          },
        },
        { clientActionId: "act-blocked-after-restart" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        isKotoTransportError(err) &&
        err.kotoError.code === "forbidden" &&
        err.kotoError.details?.reason === "panic_stop_active",
    );

    // 5. Fail-closed test: corrupted panic.lock file MUST still enforce lock!
    writeFileSync(triggerOut.panicLockPath, "{corrupted-json", { mode: 0o600 });
    expect(daemon2.getMachineState().panicLocked).toBe(true);
    expect(daemon2.getMachineState().effectiveAuthorizationLevel).toBe("read-only");

    // 6. Explicit `koto-machine panic clear` removes panic.lock & unlocks Machine!
    const clearBuf = createBufferIo();
    expect(
      await runMachineCli(
        ["panic", "clear", "--base-dir", baseDir, "--reason", "verified_safe", "--json"],
        clearBuf.io,
      ),
    ).toBe(0);
    const clearOut = JSON.parse(clearBuf.getStdout()) as {
      locked: boolean;
      wasLocked: boolean;
      daemonNotified: boolean;
    };
    expect(clearOut.locked).toBe(false);
    expect(clearOut.wasLocked).toBe(true);
    expect(clearOut.daemonNotified).toBe(true);
    expect(existsSync(triggerOut.panicLockPath)).toBe(false);
    expect(daemon2.getMachineState().panicLocked).toBe(false);
    expect(daemon2.getMachineState().effectiveAuthorizationLevel).toBe("auto-dispatch");

    // Mind write now succeeds again!
    const unlockedPrompt = sessionPromptResultSchema.parse(
      await localMux2.request(
        "session.prompt",
        {
          sessionId: mindSess.session.sessionId,
          prompt: "Allowed after explicit clear",
          mindDispatch: {
            actor: "mind",
            mode: "auto_dispatch",
            sourceMindSessionId: "mind-offline-test",
            sourceMindTurnId: "turn-offline-4",
          },
        },
        { clientActionId: "act-allowed-after-clear" },
      ),
    );
    expect(unlockedPrompt.turn.turnId).toBeDefined();

    // Verify panic.status / panic.trigger / panic.clear RPCs directly on loopback too
    const rpcStatus = panicStatusResultSchema.parse(await localMux2.request("panic.status", {}));
    expect(rpcStatus.machines[0]?.active).toBe(false);

    const rpcTrig = panicTriggerResultSchema.parse(
      await localMux2.request(
        "panic.trigger",
        { reason: "rpc_panic_test" },
        { clientActionId: "act-rpc-panic-trig" },
      ),
    );
    expect(rpcTrig.panic.active).toBe(true);

    const rpcClr = panicClearResultSchema.parse(
      await localMux2.request(
        "panic.clear",
        { reason: "rpc_panic_clear" },
        { clientActionId: "act-rpc-panic-clr" },
      ),
    );
    expect(rpcClr.panic.active).toBe(false);

    // Verify full Machine append-only audit log hash chain & entries
    const auditEntries = readAllAuditEntries(join(baseDir, "userdata", "audit"));
    expect(auditEntries.some((e) => e.eventType === "panic.triggered")).toBe(true);
    expect(auditEntries.some((e) => e.eventType === "panic.session_interrupted")).toBe(true);
    expect(auditEntries.some((e) => e.eventType === "panic.cleared")).toBe(true);
  });

  it("writes durable panic.lock and append-only audit when `koto-machine panic` runs while daemon is stopped", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-machine-panic-stopped-"));
    const baseDir = join(root, "koto-home");
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));

    const trigBuf = createBufferIo();
    expect(
      await runMachineCli(
        ["panic", "--base-dir", baseDir, "--reason", "stopped_daemon_panic", "--json"],
        trigBuf.io,
      ),
    ).toBe(0);
    const trigOut = JSON.parse(trigBuf.getStdout()) as {
      locked: boolean;
      daemonNotified: boolean;
      panicLockPath: string;
    };
    expect(trigOut.locked).toBe(true);
    expect(trigOut.daemonNotified).toBe(false);
    expect(existsSync(trigOut.panicLockPath)).toBe(true);

    // Starting daemon afterwards boots locked in read-only!
    mkdirSync(join(baseDir, "userdata"), { recursive: true, mode: 0o700 });
    writeFileSync(
      join(baseDir, "userdata", "config.json"),
      JSON.stringify(
        {
          name: "Cold Boot Locked Box",
          localCeiling: "auto-dispatch",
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
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      autoConnectHub: false,
      autoProbeHarnessesOnStart: false,
    });
    await daemon.start();
    daemon.getStore().setEffectiveMachinePolicy({ authorizationLevel: "auto-dispatch" });
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 1_500 }).then(() => undefined));

    expect(daemon.getMachineState().panicLocked).toBe(true);
    expect(daemon.getMachineState().effectiveAuthorizationLevel).toBe("read-only");

    const auditEntries = readAllAuditEntries(join(baseDir, "userdata", "audit"));
    expect(
      auditEntries.some(
        (e) => e.eventType === "panic.triggered" && e.reason === "stopped_daemon_panic",
      ),
    ).toBe(true);
  });

  it("enforces remote Hub source isolation: overrides forged source:'machine_cli' to 'hub_rpc' and refuses remote panic.clear of local CLI panic.lock with policy.denied audit", async () => {
    const root = mkdtempSync(join(tmpdir(), "koto-machine-panic-adversarial-"));
    const baseDir = join(root, "koto-home");
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));

    mkdirSync(join(baseDir, "userdata"), { recursive: true, mode: 0o700 });
    writeFileSync(
      join(baseDir, "userdata", "config.json"),
      JSON.stringify(
        {
          name: "Adversarial Isolation Box",
          localCeiling: "auto-dispatch",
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

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      autoConnectHub: false,
      autoProbeHarnessesOnStart: false,
    });
    await daemon.start();
    daemon.getStore().setEffectiveMachinePolicy({ authorizationLevel: "auto-dispatch" });
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 1_500 }).then(() => undefined));

    const panicLockPath = join(baseDir, "userdata", "panic.lock");

    // Attach simulated remote Hub link (isLocal: false)
    const hubSide = new InMemoryFrameChannel();
    const machineSide = new InMemoryFrameChannel();
    hubSide.attachPeer(machineSide);
    machineSide.attachPeer(hubSide);
    const remoteMachineConn = createTransportConnection({
      adapterId: "wss-outbound",
      isLocal: false,
      channel: machineSide,
    });
    const remoteHubConn = createTransportConnection({
      adapterId: "wss-outbound",
      isLocal: false,
      channel: hubSide,
    });
    daemon.attachConnection(remoteMachineConn);
    const hubMux = remoteHubConn.createStreamMux({ heartbeat: { enabled: false } });
    cleanups.push(() => {
      hubMux.close();
      remoteHubConn.close();
      remoteMachineConn.close();
    });

    // 1. Remote Hub attempts to forge source: "machine_cli" on panic.trigger -> MUST be overridden to "hub_rpc" / "hub"!
    const forgedTrigger = panicTriggerResultSchema.parse(
      await hubMux.request(
        "panic.trigger",
        {
          scope: "machine",
          reason: "forged_cli_trigger",
          source: "machine_cli",
        },
        { clientActionId: "act-forged-trigger" },
      ),
    );
    expect(forgedTrigger.panic.active).toBe(true);
    expect(forgedTrigger.panic.source).toBe("hub_rpc");
    expect(forgedTrigger.panic.triggeredBy).toBe("hub");
    const diskHubLock = readPanicLock(panicLockPath);
    expect(diskHubLock?.source).toBe("hub_rpc");
    expect(diskHubLock?.triggeredBy).toBe("hub");

    // 2. Remote Hub clears its own hub_rpc lock even if it passes forged source: "machine_cli" -> enforced as "hub_rpc" / "hub"
    const hubCleared = panicClearResultSchema.parse(
      await hubMux.request(
        "panic.clear",
        {
          scope: "machine",
          reason: "hub_clear_own_lock",
          source: "machine_cli",
        },
        { clientActionId: "act-forged-clear-hub-lock" },
      ),
    );
    expect(hubCleared.panic.active).toBe(false);
    expect(hubCleared.panic.source).toBe("hub_rpc");
    expect(hubCleared.panic.clearedBy).toBe("hub");
    expect(existsSync(panicLockPath)).toBe(false);

    // 3. Local CLI sets a genuine source: "machine_cli" panic.lock
    const cliTrigBuf = createBufferIo();
    expect(
      await runMachineCli(
        ["panic", "--base-dir", baseDir, "--reason", "local_operator_lock", "--json"],
        cliTrigBuf.io,
      ),
    ).toBe(0);
    expect(readPanicLock(panicLockPath)?.source).toBe("machine_cli");
    expect(readPanicLock(panicLockPath)?.triggeredBy).toBe("cli");

    // 4. Compromised Hub attempts to overwrite local CLI lock via panic.trigger -> MUST preserve source: "machine_cli" on disk!
    await hubMux.request(
      "panic.trigger",
      {
        scope: "machine",
        reason: "attempt_downgrade_cli_lock",
        source: "hub_rpc",
      },
      { clientActionId: "act-attempt-downgrade-cli-lock" },
    );
    expect(readPanicLock(panicLockPath)?.source).toBe("machine_cli");

    // 5. Remote Hub attempts panic.clear (with forged source: "machine_cli") -> MUST be DENIED with forbidden!
    await expect(
      hubMux.request(
        "panic.clear",
        {
          scope: "machine",
          reason: "remote_attempt_clear_cli_lock",
          source: "machine_cli",
        },
        { clientActionId: "act-remote-clear-cli-denied" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        isKotoTransportError(err) &&
        err.kotoError.code === "forbidden" &&
        err.kotoError.details?.reason === "remote_cannot_clear_machine_cli_panic_lock",
    );

    // Lock MUST still exist on disk and Machine MUST remain locked read-only
    expect(existsSync(panicLockPath)).toBe(true);
    expect(readPanicLock(panicLockPath)?.source).toBe("machine_cli");
    expect(daemon.getMachineState().panicLocked).toBe(true);
    expect(daemon.getMachineState().effectiveAuthorizationLevel).toBe("read-only");

    // 6. Local CLI panic clear MUST still succeed!
    const cliClrBuf = createBufferIo();
    expect(
      await runMachineCli(
        ["panic", "clear", "--base-dir", baseDir, "--reason", "local_operator_clear", "--json"],
        cliClrBuf.io,
      ),
    ).toBe(0);
    expect(existsSync(panicLockPath)).toBe(false);
    expect(daemon.getMachineState().panicLocked).toBe(false);
    expect(daemon.getMachineState().effectiveAuthorizationLevel).toBe("auto-dispatch");

    // 7. Verify Machine append-only audit log recorded overridden source + policy.denied!
    const auditEntries = readAllAuditEntries(join(baseDir, "userdata", "audit"));
    const forgedTrigAudit = auditEntries.find(
      (e) => e.eventType === "panic.triggered" && e.reason === "forged_cli_trigger",
    );
    expect(forgedTrigAudit).toBeDefined();
    expect(forgedTrigAudit?.details?.source).toBe("hub_rpc");
    expect(forgedTrigAudit?.details?.triggeredBy).toBe("hub");

    const deniedClearAudit = auditEntries.find(
      (e) =>
        e.eventType === "policy.denied" &&
        e.method === "panic.clear" &&
        e.reason === "remote_cannot_clear_machine_cli_panic_lock",
    );
    expect(deniedClearAudit).toBeDefined();
    expect(deniedClearAudit?.outcome).toBe("denied");
  });
});
