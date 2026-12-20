import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
import { decodeSource } from "../src/file-access.ts";
import { defaultLayout } from "../src/layout.ts";
import { DesktopProfile } from "../src/profile.ts";
import { DesktopWorkspace } from "../src/workspace.ts";
import {
  connectDevMachine,
  ensureIsolatedWorkspace,
  prepareDevInstanceDirectories,
  resetDevInstance,
  resolveDevInstanceConfig,
} from "./dev-instance.ts";
import { type DevMachineHandle, parseDevMachineArgs, startDevMachine } from "./dev-machine.ts";

const tempDirs: string[] = [];
const handles: DevMachineHandle[] = [];
const workspaces: DesktopWorkspace[] = [];

function makeTempDir(prefix: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

const noopCipher = {
  isEncryptionAvailable: () => false,
  encryptString: () => {
    throw Error("unexpected_encrypt");
  },
  decryptString: () => {
    throw Error("unexpected_decrypt");
  },
};

function must<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw Error(`Missing expected ${label}`);
  return value;
}

async function waitFor<T>(
  label: string,
  check: () => T | undefined | false,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = check();
    if (value) return value;
    await delay(25);
  }
  throw Error(`Timed out waiting for ${label}`);
}

afterEach(async () => {
  while (workspaces.length > 0) {
    workspaces.pop()?.close();
  }
  while (handles.length > 0) {
    await handles.pop()?.stop();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("parseDevMachineArgs", () => {
  it("defaults to test harness mode and default instance, and accepts explicit real harness", () => {
    expect(parseDevMachineArgs([], {})).toMatchObject({
      instance: "default",
      harnessMode: "test",
      port: 0,
    });
    expect(
      parseDevMachineArgs(["--instance=exp-1", "--harness=real", "--port=41234"], {}),
    ).toMatchObject({
      instance: "exp-1",
      harnessMode: "real",
      port: 41234,
    });
    expect(() => parseDevMachineArgs(["--harness=unknown"], {})).toThrow();
  });
});

describe("isolated dev Machine + DesktopWorkspace integration", () => {
  it("runs project/session/approval/files/diff/terminal, persists across restarts, and isolates reset between two instances", async () => {
    const base = makeTempDir("koto-m3-e2e-");
    const configA = resolveDevInstanceConfig({ instance: "alpha", instancesBaseDir: base }, {});
    const configB = resolveDevInstanceConfig({ instance: "beta", instancesBaseDir: base }, {});

    prepareDevInstanceDirectories(configA);
    prepareDevInstanceDirectories(configB);
    ensureIsolatedWorkspace(configA.workspaceDir);
    ensureIsolatedWorkspace(configB.workspaceDir);

    // 1. Start two independent isolated CLI Machines.
    const machineA = await startDevMachine(configA, { port: 0 });
    handles.push(machineA);
    const machineB = await startDevMachine(configB, { port: 0 });
    handles.push(machineB);

    expect(machineA.discovery.managedBy).toBe("cli");
    expect(machineB.discovery.managedBy).toBe("cli");
    expect(machineA.discovery.machineId).not.toBe(machineB.discovery.machineId);

    const terminalDecoder = new TextDecoder();
    const terminalOutput: string[] = [];
    function openWorkspace(cfg: typeof configA) {
      const profile = new DesktopProfile(join(cfg.desktopUserDataDir, "connections"), noopCipher);
      if (!profile.current.mode) {
        profile.save({ ...profile.current, mode: "cli" });
      }
      const ws = new DesktopWorkspace(
        cfg.desktopUserDataDir,
        profile,
        {
          terminalData(frame) {
            terminalOutput.push(terminalDecoder.decode(frame.data, { stream: true }));
          },
          async connect(mode, action, _offer, isCurrent) {
            const { connection } = await connectDevMachine(cfg, mode, action, isCurrent);
            return connection;
          },
          open: async () => {
            throw Error("Hub must not be required in M3 dev mode");
          },
          enroll: async () => {
            throw Error("Hub enroll not used");
          },
          pick: async () => cfg.workspaceDir,
          confirm: () => false,
          clipboard: () => "",
        },
        () => {},
      );
      ws.start();
      workspaces.push(ws);
      return ws;
    }

    // 2. Connect DesktopWorkspace A and B to their respective isolated Machines.
    const wsA = openWorkspace(configA);
    const wsB = openWorkspace(configB);

    await waitFor("wsA connected", () => {
      const v = wsA.currentView();
      return v.connected && v.harnesses.some((h) => h.id === "codex" && !h.unavailable) ? v : false;
    });
    await waitFor("wsB connected", () => wsB.currentView().connected);

    // Finish setup & add project on both A and B.
    const keyA = must(wsA.currentView().targetKey, "keyA");
    await wsA.run({ kind: "finishSetup", targetKey: keyA });
    await wsA.run({ kind: "pick", targetKey: keyA });
    await wsA.settings({ kind: "editor", editor: "cursor", targetKey: keyA });

    const keyB = must(wsB.currentView().targetKey, "keyB");
    await wsB.run({ kind: "finishSetup", targetKey: keyB });
    await wsB.run({ kind: "pick", targetKey: keyB });

    const viewA1 = await waitFor("project A registered", () => {
      const v = wsA.currentView();
      return v.projects.length === 1 ? v : false;
    });
    const projectA = must(viewA1.projects[0], "projectA");
    const targetKeyA1 = must(viewA1.targetKey, "viewA1.targetKey");
    expect(realpathSync(projectA.path)).toBe(realpathSync(configA.workspaceDir));

    // 3. Send first message triggering approval in test harness, then approve it.
    await wsA.run({
      kind: "draft",
      targetKey: targetKeyA1,
      projectId: projectA.id,
      prompt: "请审批后更新开发记录",
      harnessId: "codex",
      model: "dev-test-model",
      runtimeMode: "approval-required",
    });
    await wsA.run({
      kind: "send",
      targetKey: targetKeyA1,
      projectId: projectA.id,
      harnessId: "codex",
      model: "dev-test-model",
      prompt: "请审批后更新开发记录",
    });

    const pendingApproval = await waitFor("approval request", () => {
      const v = wsA.currentView();
      const req = v.requests?.find((r) => r.kind === "permission");
      return req ? { view: v, req } : false;
    });

    await wsA.run({
      kind: "answer",
      targetKey: must(pendingApproval.view.targetKey, "pendingApproval.targetKey"),
      sessionId: pendingApproval.req.sessionId,
      turnId: pendingApproval.req.turnId,
      requestId: pendingApproval.req.requestId,
      decision: "accept",
    });

    const completedTurn = await waitFor("approved turn completed", () => {
      const v = wsA.currentView();
      const assistant = v.rows.find(
        (row) => row.kind === "assistant" && row.text.includes("已按审批完成写入"),
      );
      return !v.turnActive && assistant && v.workbench ? v : false;
    });

    const sessionIdA = must(completedTurn.sessionId, "sessionIdA");
    const workbenchA = must(completedTurn.workbench, "workbenchA");
    const scopeA = workbenchA.scope;
    const completedKey = must(completedTurn.targetKey, "completedTurn.targetKey");
    expect(realpathSync(must(completedTurn.session, "sessionA").cwd)).toBe(
      realpathSync(configA.workspaceDir),
    );

    // Verify real file was written EXACTLY ONCE in isolated workspace A (and NOT in B).
    const devNotePath = join(configA.workspaceDir, "src", "demo.ts");
    const devNoteA = readFileSync(devNotePath, "utf8");
    expect(devNoteA.match(/请审批后更新开发记录/g)).toHaveLength(1);
    expect(readFileSync(join(configB.workspaceDir, "src", "demo.ts"), "utf8")).not.toContain(
      "请审批后更新开发记录",
    );
    expect(pendingApproval.req.toolCall).toMatchObject({ kind: "edit" });
    expect(completedTurn.strategy?.settled).toBe(false);

    // 4. Verify real file read through DesktopWorkspace.files().
    const fileRead = await wsA.files({
      kind: "read",
      readId: "read-1",
      targetKey: completedKey,
      scope: scopeA,
      sessionId: sessionIdA,
      path: "src/demo.ts",
    });
    expect(fileRead.kind).toBe("read");
    if (fileRead.kind === "read" && fileRead.document.kind === "text") {
      expect(fileRead.document.text).toContain("请审批后更新开发记录");
    }

    // 5. Verify real Git Diff through DesktopWorkspace.diff().
    const diffSummary = await wsA.diff({
      kind: "summary",
      targetKey: completedKey,
      scope: scopeA,
      sessionId: sessionIdA,
    });
    expect(diffSummary.kind).toBe("summary");
    if (diffSummary.kind === "summary") {
      expect(diffSummary.summary.files.some((f) => f.path === "src/demo.ts")).toBe(true);
    }

    // 6. Verify real User Terminal execution in isolated project cwd.
    await wsA.terminal({
      kind: "open",
      targetKey: completedKey,
      scope: scopeA,
      sessionId: sessionIdA,
    });
    const termId = await waitFor("terminal opened", () => wsA.currentView().terminals?.activeId);
    await wsA.terminal({
      kind: "input",
      targetKey: completedKey,
      scope: scopeA,
      sessionId: sessionIdA,
      id: termId,
      data: "pwd\n",
    });
    await waitFor("terminal pwd output", () => {
      const joined = terminalOutput.join("");
      return joined.includes(realpathSync(configA.workspaceDir)) ? joined : false;
    });
    await wsA.terminal({
      kind: "close",
      targetKey: completedKey,
      scope: scopeA,
      sessionId: sessionIdA,
      id: termId,
    });

    // 7. Save workbench layout and unsent follow-up draft before restart.
    await wsA.run({
      kind: "layout",
      targetKey: completedKey,
      scope: scopeA,
      layout: {
        ...workbenchA.layout,
        right: { size: 520, mode: "split" },
        pinned: ["diff"],
        selected: "diff",
      },
    });
    await wsA.run({
      kind: "draft",
      targetKey: completedKey,
      projectId: projectA.id,
      sessionId: sessionIdA,
      prompt: "重启后待发送草稿",
    });

    // 8. Verify reset refuses while Machine A is running.
    await expect(resetDevInstance(configA)).rejects.toThrow(/仍在运行/);

    // 9. Restart BOTH DesktopWorkspace A and Machine A; verify full persistence and resume.
    wsA.close();
    await machineA.stop();
    handles.splice(handles.indexOf(machineA), 1);

    // While Machine A is stopped, connecting to A must fail and NEVER fall back to B or daily.
    await expect(connectDevMachine(configA, "cli", "connect")).rejects.toThrow(
      /未发现开发后台服务.*不会回退到日常实例/,
    );

    const restartedA = await startDevMachine(configA, { port: 0 });
    handles.push(restartedA);
    const wsARestarted = openWorkspace(configA);

    const restored = await waitFor("wsA restored after restart", () => {
      const v = wsARestarted.currentView();
      return v.connected && v.projects.length === 1 && v.sessionId === sessionIdA && v.workbench
        ? v
        : false;
    });
    expect(restored.needsSetup).toBe(false);
    expect(restored.editor).toBe("cursor");
    expect(restored.strategy?.runtimeMode).toBe("approval-required");
    expect(restored.composer?.prompt).toBe("重启后待发送草稿");
    expect(restored.workbench?.layout.right.mode).toBe("split");
    expect(restored.workbench?.layout.selected).toBe("diff");

    // Follow-up prompt after restart exercises resumeSession and preserves approval-required mode.
    await wsARestarted.run({
      kind: "prompt",
      targetKey: must(restored.targetKey, "restored.targetKey"),
      sessionId: sessionIdA,
      prompt: "重启后继续追问",
    });
    const followupApproval = await waitFor("followup approval after restart", () => {
      const v = wsARestarted.currentView();
      const req = v.requests?.find((r) => r.kind === "permission");
      return req ? { view: v, req } : false;
    });
    await wsARestarted.run({
      kind: "answer",
      targetKey: must(followupApproval.view.targetKey, "followupApproval.targetKey"),
      sessionId: followupApproval.req.sessionId,
      turnId: followupApproval.req.turnId,
      requestId: followupApproval.req.requestId,
      decision: "accept",
    });
    await waitFor("followup completed after restart", () => {
      const v = wsARestarted.currentView();
      return !v.turnActive &&
        v.rows.some((r) => r.kind === "assistant" && r.text.includes("重启后继续追问"))
        ? v
        : false;
    });

    // 10. Explicitly reset instance A; verify A returns to fresh state while B is completely unaffected.
    wsARestarted.close();
    await restartedA.stop();
    handles.splice(handles.indexOf(restartedA), 1);

    const resetResult = await resetDevInstance(configA);
    expect(resetResult.instance).toBe("alpha");
    expect(existsSync(configA.desktopUserDataDir)).toBe(false);
    expect(existsSync(configA.machineBaseDir)).toBe(false);

    // Instance B must still be connected and keep its registered project and setup state!
    const viewB = wsB.currentView();
    const projectB = must(viewB.projects[0], "projectB");
    const targetKeyB = must(viewB.targetKey, "viewB.targetKey");
    expect(viewB.connected).toBe(true);
    expect(viewB.needsSetup).toBe(false);
    expect(viewB.projects).toHaveLength(1);
    expect(realpathSync(projectB.path)).toBe(realpathSync(configB.workspaceDir));

    // 11. Verify approval decline path on instance B leaves isolated project file unchanged.
    const demoBeforeB = readFileSync(join(configB.workspaceDir, "src", "demo.ts"), "utf8");
    await wsB.run({
      kind: "draft",
      targetKey: targetKeyB,
      projectId: projectB.id,
      prompt: "请审批后写入（本次将拒绝）",
      harnessId: "codex",
      model: "dev-test-model",
      runtimeMode: "approval-required",
    });
    await wsB.run({
      kind: "send",
      targetKey: targetKeyB,
      projectId: projectB.id,
      harnessId: "codex",
      model: "dev-test-model",
      prompt: "请审批后写入（本次将拒绝）",
    });
    const pendingDecline = await waitFor("decline approval request", () => {
      const v = wsB.currentView();
      const req = v.requests?.find((r) => r.kind === "permission");
      return req ? { view: v, req } : false;
    });
    await wsB.run({
      kind: "answer",
      targetKey: must(pendingDecline.view.targetKey, "pendingDecline.targetKey"),
      sessionId: pendingDecline.req.sessionId,
      turnId: pendingDecline.req.turnId,
      requestId: pendingDecline.req.requestId,
      decision: "decline",
    });
    const declinedView = await waitFor("declined turn completed", () => {
      const v = wsB.currentView();
      return !v.turnActive &&
        v.rows.some((r) => r.kind === "assistant" && r.text.includes("已收到拒绝决定"))
        ? v
        : false;
    });
    expect(readFileSync(join(configB.workspaceDir, "src", "demo.ts"), "utf8")).toBe(demoBeforeB);
    expect(declinedView.strategy?.settled).toBe(false);

    // 12. Verify stopping an active turn while awaiting approval cancels cleanly, keeps file untouched, and leaves session open for follow-up.
    const sessionIdB = must(declinedView.sessionId, "sessionIdB");
    const targetKeyB2 = must(declinedView.targetKey, "targetKeyB2");
    await wsB.run({
      kind: "prompt",
      targetKey: targetKeyB2,
      sessionId: sessionIdB,
      prompt: "请审批后写入（本次将停止）",
    });
    const pendingStop = await waitFor("stoppable turn awaiting approval", () => {
      const v = wsB.currentView();
      return v.stopTarget && v.requests?.length ? v : false;
    });
    await wsB.run({
      kind: "stop",
      targetKey: must(pendingStop.targetKey, "pendingStop.targetKey"),
      ...must(pendingStop.stopTarget, "pendingStop.stopTarget"),
    });
    const stoppedView = await waitFor("stopped turn settled cleanly", () => {
      const v = wsB.currentView();
      return !v.turnActive && !v.requests?.length ? v : false;
    });
    expect(readFileSync(join(configB.workspaceDir, "src", "demo.ts"), "utf8")).toBe(demoBeforeB);
    expect(stoppedView.strategy?.settled).toBe(false);
    expect(stoppedView.rows.some((r) => r.eventKind === "turn_cancelled")).toBe(true);
  }, 30_000);

  it("supports multi-harness sessions (claude/antigravity/acp), non-active rename/delete, mid-turn Machine restart interruption, and explicit unresumable failure", async () => {
    const base = makeTempDir("koto-m3-multi-");
    const cfg = resolveDevInstanceConfig({ instance: "multi", instancesBaseDir: base }, {});
    prepareDevInstanceDirectories(cfg);
    ensureIsolatedWorkspace(cfg.workspaceDir);

    const machine = await startDevMachine(cfg, { port: 0 });
    handles.push(machine);

    function openWs() {
      const profile = new DesktopProfile(join(cfg.desktopUserDataDir, "connections"), noopCipher);
      if (!profile.current.mode) profile.save({ ...profile.current, mode: "cli" });
      const ws = new DesktopWorkspace(
        cfg.desktopUserDataDir,
        profile,
        {
          terminalData() {},
          async connect(mode, action, _offer, isCurrent) {
            const { connection } = await connectDevMachine(cfg, mode, action, isCurrent);
            return connection;
          },
          open: async () => {
            throw Error("Hub not used");
          },
          enroll: async () => {
            throw Error("Hub not used");
          },
          pick: async () => cfg.workspaceDir,
          confirm: () => false,
          clipboard: () => "",
        },
        () => {},
      );
      ws.start();
      workspaces.push(ws);
      return ws;
    }

    const ws = openWs();
    const readyView = await waitFor("all 4 harnesses ready", () => {
      const v = ws.currentView();
      const ids = v.harnesses.filter((h) => !h.unavailable && h.models.length > 0).map((h) => h.id);
      return v.connected &&
        ids.includes("codex") &&
        ids.includes("claude") &&
        ids.includes("antigravity") &&
        ids.includes("acp")
        ? v
        : false;
    });

    const tk0 = must(readyView.targetKey, "tk0");
    await ws.run({ kind: "finishSetup", targetKey: tk0 });
    await ws.run({ kind: "pick", targetKey: tk0 });
    const projView = await waitFor("project registered", () => {
      const v = ws.currentView();
      return v.projects.length === 1 ? v : false;
    });
    const project = must(projView.projects[0], "project");
    const tk = must(projView.targetKey, "tk");

    // 1. Create a Claude session
    await ws.run({
      kind: "draft",
      targetKey: tk,
      projectId: project.id,
      prompt: "Claude 测试回合",
      harnessId: "claude",
      model: "dev-claude-model",
      runtimeMode: "full-access",
    });
    await ws.run({
      kind: "send",
      targetKey: tk,
      projectId: project.id,
      harnessId: "claude",
      model: "dev-claude-model",
      prompt: "Claude 测试回合",
    });
    const claudeDone = await waitFor("claude session finished", () => {
      const v = ws.currentView();
      return v.sessionId && !v.turnActive && v.strategy?.harnessId === "claude" ? v : false;
    });
    const claudeSessionId = must(claudeDone.sessionId, "claudeSessionId");
    expect(claudeDone.tokenUsage?.contextTokens).toBeGreaterThan(0);

    // Save an unsent draft on Claude session before creating an Antigravity session
    await ws.run({
      kind: "draft",
      targetKey: must(claudeDone.targetKey, "claudeDone.targetKey"),
      projectId: project.id,
      sessionId: claudeSessionId,
      prompt: "Claude 专属未发草稿",
    });

    // 2. Create an Antigravity session in the same project
    await ws.run({
      kind: "newSession",
      targetKey: must(ws.currentView().targetKey, "newSession.tk"),
      projectId: project.id,
    });
    const draftTk = must(ws.currentView().targetKey, "draftTk");
    await ws.run({
      kind: "draft",
      targetKey: draftTk,
      projectId: project.id,
      prompt: "Antigravity 需审批回合",
      harnessId: "antigravity",
      model: "dev-antigravity-model",
      runtimeMode: "approval-required",
    });
    await ws.run({
      kind: "send",
      targetKey: draftTk,
      projectId: project.id,
      harnessId: "antigravity",
      model: "dev-antigravity-model",
      prompt: "Antigravity 需审批回合",
    });
    const agyWaiting = await waitFor("antigravity awaiting approval", () => {
      const v = ws.currentView();
      return v.sessionId && v.strategy?.harnessId === "antigravity" && v.requests?.length
        ? v
        : false;
    });
    const agySessionId = must(agyWaiting.sessionId, "agySessionId");

    // 3. Rename & delete non-active Claude session while Antigravity is active
    await ws.run({
      kind: "renameSession",
      targetKey: must(agyWaiting.targetKey, "rename.tk"),
      projectId: project.id,
      sessionId: claudeSessionId,
      title: "重命名后的 Claude 会话",
    });
    const renamedRow = await waitFor("claude renamed in directory", () =>
      ws
        .currentView()
        .directory?.items.find(
          (i) => i.sessionId === claudeSessionId && i.title === "重命名后的 Claude 会话",
        ),
    );
    expect(renamedRow.tool).toBe("Claude");

    // Switch back to Claude to verify its isolated draft survived, then switch back to Antigravity
    await ws.run({
      kind: "openProject",
      targetKey: must(ws.currentView().targetKey, "openClaude.tk"),
      machineId: must(ws.currentView().machineId, "machineId"),
      projectId: project.id,
      sessionId: claudeSessionId,
    });
    const claudeRestored = await waitFor("claude draft restored", () => {
      const v = ws.currentView();
      return v.sessionId === claudeSessionId && v.detail === "ready" ? v : false;
    });
    expect(claudeRestored.composer?.prompt).toBe("Claude 专属未发草稿");

    // Switch back to Antigravity (still awaiting approval!) and delete non-active Claude session
    await ws.run({
      kind: "openProject",
      targetKey: must(ws.currentView().targetKey, "openAgy.tk"),
      machineId: must(ws.currentView().machineId, "machineId"),
      projectId: project.id,
      sessionId: agySessionId,
    });
    await waitFor("antigravity active again", () => {
      const v = ws.currentView();
      return v.sessionId === agySessionId && v.detail === "ready" ? v : false;
    });
    await ws.run({
      kind: "deleteSession",
      targetKey: must(ws.currentView().targetKey, "deleteClaude.tk"),
      projectId: project.id,
      sessionId: claudeSessionId,
      confirmed: true,
    });
    await waitFor("claude removed from directory", () =>
      Boolean(ws.currentView().directory?.items.every((i) => i.sessionId !== claudeSessionId)),
    );
    // Project workspace must remain intact on disk after delete
    expect(existsSync(join(cfg.workspaceDir, "src", "demo.ts"))).toBe(true);

    // 4. Independent Machine restart while Antigravity turn is awaiting approval -> marks interrupted!
    const storedAgy = machine.daemon.getStore().getSession(agySessionId);
    const agyHarnessSessionId = must(storedAgy?.harnessSessionId, "agyHarnessSessionId");
    await machine.stop();
    handles.splice(handles.indexOf(machine), 1);

    // Restart Machine with an Antigravity adapter that refuses resuming the old harnessSessionId
    const { MachineDaemon } = await import("../../machine/src/daemon.ts");
    const { createDevTestHarnessAdapter } = await import("./dev-test-harness.ts");
    const restartedDaemon = new MachineDaemon({
      baseDir: cfg.machineBaseDir,
      managedBy: "cli",
      port: 0,
      autoConnectHub: false,
      autoProbeHarnessesOnStart: false,
      streamThrottleMaxBytes: 1,
      harnessAdapters: new Map([
        [
          "antigravity",
          createDevTestHarnessAdapter({
            harnessId: "antigravity",
            rejectResumeIds: new Set([agyHarnessSessionId]),
          }),
        ],
      ]),
    });
    const restartedDiscovery = await restartedDaemon.start();
    await restartedDaemon.getHarnessCatalogManager().refreshCatalog(["antigravity"]);
    handles.push({
      config: cfg,
      daemon: restartedDaemon,
      discovery: restartedDiscovery,
      logger: machine.logger,
      async stop() {
        await restartedDaemon.shutdown({ drainTimeoutMs: 1500, reason: "test_stop" });
      },
    });

    // Replay can expose the interruption while the subscription is still loading.
    // Match the composer readiness gate before sending the follow-up.
    const interruptedView = await waitFor("interrupted turn after Machine restart", () => {
      const v = ws.currentView();
      return v.connected &&
        v.detail === "ready" &&
        v.sessionId === agySessionId &&
        !v.turnActive &&
        v.rows.some((r) => r.eventKind === "turn_interrupted")
        ? v
        : false;
    });
    const interruptedRow = interruptedView.rows.find((r) => r.eventKind === "turn_interrupted");
    expect(interruptedRow?.errorMessage).toContain("restarted");

    // 5. Follow-up on unresumable context must FAIL EXPLICITLY with unresumable message (NEVER fake continuation)
    const followUp = await ws.run({
      kind: "prompt",
      targetKey: must(interruptedView.targetKey, "unresumable.tk"),
      sessionId: agySessionId,
      prompt: "尝试继续原上下文",
    });
    expect(followUp.error).toBeUndefined();
    const unresumableView = await waitFor("unresumable turn_failed", () => {
      const v = ws.currentView();
      return !v.turnActive && v.rows.some((r) => r.eventKind === "turn_failed") ? v : false;
    });
    const failedRow = unresumableView.rows.find((r) => r.eventKind === "turn_failed");
    expect(failedRow?.errorMessage).toContain("无法恢复原智能体上下文");
    expect(
      unresumableView.rows.some(
        (r) => r.kind === "assistant" && r.text.includes("尝试继续原上下文"),
      ),
    ).toBe(false);
  }, 30_000);

  it("supports M4 non-Git/Worktree lifecycle, directory completion, mid-turn steer/queue/edit/pull-back, next-turn model/thinking, permission ceiling, and cross-harness handoff", async () => {
    const base = makeTempDir("koto-m4-e2e-");
    const nonGitDir = makeTempDir("koto-m4-nongit-");
    writeFileSync(join(nonGitDir, "notes.md"), "# Plain Folder\n", "utf8");

    const cfg = resolveDevInstanceConfig({ instance: "m4", instancesBaseDir: base }, {});
    prepareDevInstanceDirectories(cfg);
    ensureIsolatedWorkspace(cfg.workspaceDir);
    mkdirSync(join(cfg.workspaceDir, "docs"), { recursive: true });
    writeFileSync(join(cfg.workspaceDir, "docs", "guide.md"), "# Guide\n", "utf8");

    const machine = await startDevMachine(cfg, { port: 0 });
    handles.push(machine);

    let nextPickDir = nonGitDir;
    const profile = new DesktopProfile(join(cfg.desktopUserDataDir, "connections"), noopCipher);
    profile.save({ ...profile.current, mode: "cli" });
    const ws = new DesktopWorkspace(
      cfg.desktopUserDataDir,
      profile,
      {
        terminalData() {},
        async connect(mode, action, _offer, isCurrent) {
          const { connection } = await connectDevMachine(cfg, mode, action, isCurrent);
          return connection;
        },
        open: async () => {
          throw Error("Hub not used");
        },
        enroll: async () => {
          throw Error("Hub not used");
        },
        pick: async () => nextPickDir,
        confirm: () => false,
        clipboard: () => "",
      },
      () => {},
    );
    ws.start();
    workspaces.push(ws);

    const connectedView = await waitFor("m4 machine connected", () => {
      const v = ws.currentView();
      return v.connected &&
        v.harnesses.some((h) => h.id === "codex" && !h.unavailable) &&
        v.harnesses.some((h) => h.id === "claude" && !h.unavailable)
        ? v
        : false;
    });

    // 1. Register non-Git project and verify default main directory works normally.
    await ws.run({ kind: "finishSetup", targetKey: must(connectedView.targetKey, "tk0") });
    await ws.run({ kind: "pick", targetKey: must(ws.currentView().targetKey, "tk-nongit") });
    const nonGitView = await waitFor("non-Git project registered", () => {
      const v = ws.currentView();
      return v.projects.length === 1 && v.workspaceOptions?.projectId === v.projects[0]?.id
        ? v
        : false;
    });
    const nonGitProject = must(nonGitView.projects[0], "nonGitProject");
    expect(nonGitView.workspaceOptions?.git).toBe(false);
    expect(realpathSync(must(nonGitView.workspaceOptions?.path, "nonGit path"))).toBe(
      realpathSync(nonGitDir),
    );

    await ws.run({
      kind: "draft",
      targetKey: must(nonGitView.targetKey, "nonGit-draft.tk"),
      projectId: nonGitProject.id,
      prompt: "非 Git 目录测试",
      harnessId: "codex",
      model: "dev-test-model",
      runtimeMode: "full-access",
    });
    await ws.run({
      kind: "send",
      targetKey: must(nonGitView.targetKey, "nonGit.tk"),
      projectId: nonGitProject.id,
      harnessId: "codex",
      model: "dev-test-model",
      prompt: "非 Git 目录测试",
    });
    const nonGitDone = await waitFor("non-Git session done", () => {
      const v = ws.currentView();
      return v.sessionId && !v.turnActive && v.session ? v : false;
    });
    expect(realpathSync(must(nonGitDone.session, "nonGit session").cwd)).toBe(
      realpathSync(nonGitDir),
    );

    // 2. Register Git project and verify @ directory & file completion.
    nextPickDir = cfg.workspaceDir;
    await ws.run({ kind: "pick", targetKey: must(ws.currentView().targetKey, "tk-git") });
    const gitProjView = await waitFor("git project registered", () => {
      const v = ws.currentView();
      const gitProject = v.projects.find(
        (p) => realpathSync(p.path) === realpathSync(cfg.workspaceDir),
      );
      return gitProject && v.projectId === gitProject.id && v.workspaceOptions?.git ? v : false;
    });
    const gitProject = must(
      gitProjView.projects.find((p) => realpathSync(p.path) === realpathSync(cfg.workspaceDir)),
      "gitProject",
    );
    expect(gitProjView.workspaceOptions?.git).toBe(true);
    expect(gitProjView.workspaceOptions?.localBranches?.length).toBeGreaterThan(0);
    const baseBranch = must(gitProjView.workspaceOptions?.currentBranch, "baseBranch");

    const fileCompletions = await ws.complete({
      kind: "file",
      query: "",
      targetKey: must(gitProjView.targetKey, "complete.tk"),
      projectId: gitProject.id,
    });
    expect(fileCompletions.some((c) => c.kind === "directory" && c.path === "src")).toBe(true);
    expect(fileCompletions.some((c) => c.kind === "directory" && c.path === "docs")).toBe(true);
    expect(fileCompletions.some((c) => c.kind === "file" && c.path === "src/demo.ts")).toBe(true);

    // 3. Create a new Worktree from baseBranch, verify real cwd, reuse it in another session, then remove it.
    await ws.run({
      kind: "draft",
      targetKey: must(ws.currentView().targetKey, "wt-draft.tk"),
      projectId: gitProject.id,
      prompt: "在新建 Worktree 中执行",
      harnessId: "codex",
      model: "dev-test-model",
      runtimeMode: "approval-required",
      createWorktree: {
        branch: "feat/m4-worktree",
        createBranch: true,
        baseBranch,
      },
    });
    await ws.run({
      kind: "send",
      targetKey: must(ws.currentView().targetKey, "wt-send.tk"),
      projectId: gitProject.id,
      harnessId: "codex",
      model: "dev-test-model",
      prompt: "在新建 Worktree 中执行",
    });
    const wtApproval = await waitFor("worktree turn awaiting approval", () => {
      const v = ws.currentView();
      const req = v.requests?.find((r) => r.kind === "permission");
      return req && v.session ? { view: v, req } : false;
    });
    const wtSessionId = must(wtApproval.view.sessionId, "wtSessionId");
    const wtCwd = realpathSync(must(wtApproval.view.session, "wtSession").cwd);
    expect(wtCwd).not.toBe(realpathSync(cfg.workspaceDir));
    expect(existsSync(wtCwd)).toBe(true);

    // 4. While turn is active (awaiting approval), verify explicit queue, editQueued, cancelQueued (pull back to draft), and steer!
    const activeTk = must(wtApproval.view.targetKey, "activeTk");
    await ws.run({
      kind: "prompt",
      targetKey: activeTk,
      sessionId: wtSessionId,
      prompt: "待发排队一",
      deliveryMode: "queue",
    });
    await ws.run({
      kind: "prompt",
      targetKey: activeTk,
      sessionId: wtSessionId,
      prompt: "待发排队二",
      deliveryMode: "queue",
    });
    const queuedView = await waitFor("2 turns queued", () => {
      const v = ws.currentView();
      return v.queuedTurns?.length === 2 ? v : false;
    });
    const firstQueued = must(queuedView.queuedTurns?.[0], "firstQueued");
    const secondQueued = must(queuedView.queuedTurns?.[1], "secondQueued");
    expect(firstQueued.prompt).toBe("待发排队一");
    expect(secondQueued.prompt).toBe("待发排队二");
    // Unstarted queued turns must NOT appear as completed/active transcript bubbles yet.
    expect(queuedView.rows.some((r) => r.kind === "user" && r.text === "待发排队一")).toBe(false);

    // Edit first queued turn
    await ws.run({
      kind: "editQueued",
      targetKey: must(queuedView.targetKey, "editQueued.tk"),
      projectId: gitProject.id,
      sessionId: wtSessionId,
      turnId: firstQueued.turnId,
      prompt: "编辑后的待发一",
    });
    await waitFor("first queued turn edited", () =>
      ws
        .currentView()
        .queuedTurns?.some((t) => t.turnId === firstQueued.turnId && t.prompt === "编辑后的待发一"),
    );

    // Pull second queued turn back into draft
    await ws.run({
      kind: "cancelQueued",
      targetKey: must(ws.currentView().targetKey, "cancelQueued.tk"),
      projectId: gitProject.id,
      sessionId: wtSessionId,
      turnId: secondQueued.turnId,
      returnToDraft: true,
    });
    const pulledBackView = await waitFor("second queued turn pulled back to draft", () => {
      const v = ws.currentView();
      return v.queuedTurns?.length === 1 && v.composer?.prompt === "待发排队二" ? v : false;
    });
    expect(pulledBackView.queuedTurns?.[0]?.prompt).toBe("编辑后的待发一");

    // Steer the active turn in place (must NOT add to queuedTurns)
    await ws.run({
      kind: "prompt",
      targetKey: must(pulledBackView.targetKey, "steer.tk"),
      sessionId: wtSessionId,
      prompt: "顺便补充日志检查",
      deliveryMode: "steer",
    });
    await waitFor("steer reflected in active turn", () => {
      const v = ws.currentView();
      return v.rows.some((r) => r.kind === "assistant" && r.text.includes("顺便补充日志检查"))
        ? v
        : false;
    });
    expect(ws.currentView().queuedTurns).toHaveLength(1);

    // Approve active turn -> active turn finishes with steer, then queued turn "编辑后的待发一" starts automatically!
    await ws.run({
      kind: "answer",
      targetKey: must(ws.currentView().targetKey, "answer1.tk"),
      sessionId: wtApproval.req.sessionId,
      turnId: wtApproval.req.turnId,
      requestId: wtApproval.req.requestId,
      decision: "accept",
    });
    const queuedTurnApproval = await waitFor("queued turn started and awaiting approval", () => {
      const v = ws.currentView();
      const req = v.requests?.find(
        (r) => r.kind === "permission" && r.turnId === firstQueued.turnId,
      );
      return req ? { view: v, req } : false;
    });
    await ws.run({
      kind: "answer",
      targetKey: must(queuedTurnApproval.view.targetKey, "answer2.tk"),
      sessionId: queuedTurnApproval.req.sessionId,
      turnId: queuedTurnApproval.req.turnId,
      requestId: queuedTurnApproval.req.requestId,
      decision: "accept",
    });
    const bothDoneView = await waitFor("edited queued turn completed", () => {
      const v = ws.currentView();
      return !v.turnActive &&
        (v.queuedTurns?.length ?? 0) === 0 &&
        v.rows.some((r) => r.kind === "assistant" && r.text.includes("编辑后的待发一"))
        ? v
        : false;
    });
    expect(bothDoneView.rows.some((r) => r.kind === "user" && r.text === "编辑后的待发一")).toBe(
      true,
    );
    expect(bothDoneView.rows.some((r) => r.kind === "user" && r.text === "待发排队二")).toBe(false);

    // 5. Model & thinking level change takes effect on next turn + backend maxRuntimeMode ceiling enforced.
    await ws.run({
      kind: "strategy",
      targetKey: must(bothDoneView.targetKey, "strategy.tk"),
      projectId: gitProject.id,
      sessionId: wtSessionId,
      model: "dev-test-model-pro",
      thinkingLevel: "high",
      runtimeMode: "full-access",
    });
    await ws.run({
      kind: "prompt",
      targetKey: must(ws.currentView().targetKey, "nextTurn.tk"),
      sessionId: wtSessionId,
      prompt: "验证模型与思考深度生效",
    });
    const nextTurnDone = await waitFor("next turn reflected new model & thinkingLevel", () => {
      const v = ws.currentView();
      return !v.turnActive &&
        v.rows.some(
          (r) =>
            r.kind === "assistant" &&
            r.text.includes("模型：dev-test-model-pro") &&
            r.text.includes("思考深度：high"),
        )
        ? v
        : false;
    });
    expect(nextTurnDone.strategy?.model).toBe("dev-test-model-pro");
    expect(nextTurnDone.strategy?.thinkingLevel).toBe("high");

    // Enforce machine maxRuntimeMode ceiling ("approval-required") via real local RPC and verify UI receives ceiling.
    const adminConn = await connectDevMachine(cfg, "cli", "connect");
    try {
      await adminConn.connection.request("machine.config.update", {
        maxRuntimeMode: "approval-required",
      });
    } finally {
      adminConn.connection.close();
    }
    await ws.run({
      kind: "workspaceOptions",
      targetKey: must(ws.currentView().targetKey, "reloadCeiling.tk"),
      projectId: gitProject.id,
    });
    const ceilingView = await waitFor("maxRuntimeMode ceiling projected", () => {
      const v = ws.currentView();
      return v.maxRuntimeMode === "approval-required" ? v : false;
    });
    expect(ceilingView.maxRuntimeMode).toBe("approval-required");

    // 6. Preview & execute cross-harness Handoff (codex -> claude) and verify lineage + untouched original session.
    await ws.run({
      kind: "previewHandoff",
      targetKey: must(ws.currentView().targetKey, "previewHandoff.tk"),
      projectId: gitProject.id,
      sessionId: wtSessionId,
      targetHarnessId: "claude",
    });
    const previewedView = await waitFor("handoff preview ready", () => {
      const v = ws.currentView();
      return v.handoffPreview?.sourceSessionId === wtSessionId ? v : false;
    });
    expect(previewedView.handoffPreview?.brief.renderedPrompt.length).toBeGreaterThan(20);
    expect(previewedView.handoffPreview?.brief.recentTranscript.length).toBeGreaterThan(0);

    await ws.run({
      kind: "handoffSession",
      targetKey: must(previewedView.targetKey, "handoff.tk"),
      projectId: gitProject.id,
      sessionId: wtSessionId,
      targetHarnessId: "claude",
      model: "dev-claude-model",
      runtimeMode: "approval-required",
    });
    const handoffDoneView = await waitFor("handoff session opened", () => {
      const v = ws.currentView();
      return v.sessionId &&
        v.sessionId !== wtSessionId &&
        v.strategy?.harnessId === "claude" &&
        v.session?.handoffFromSessionId === wtSessionId
        ? v
        : false;
    });
    const claudeHandoffId = must(handoffDoneView.sessionId, "claudeHandoffId");
    expect(handoffDoneView.session?.handoffSource?.sessionId).toBe(wtSessionId);
    expect(handoffDoneView.session?.handoffBrief).toBeTruthy();

    // Jump back to original Codex session and confirm its history is completely preserved.
    await ws.run({
      kind: "openProject",
      targetKey: must(handoffDoneView.targetKey, "jumpOrigin.tk"),
      machineId: must(handoffDoneView.machineId, "machineId"),
      projectId: gitProject.id,
      sessionId: wtSessionId,
    });
    const originRestored = await waitFor("original session restored untouched", () => {
      const v = ws.currentView();
      return v.sessionId === wtSessionId && v.detail === "ready" ? v : false;
    });
    expect(originRestored.strategy?.harnessId).toBe("codex");
    expect(
      originRestored.rows.some(
        (r) => r.kind === "assistant" && r.text.includes("验证模型与思考深度生效"),
      ),
    ).toBe(true);
    expect(originRestored.directory?.items.some((i) => i.sessionId === claudeHandoffId)).toBe(true);

    // 7. Remove the created Worktree via dedicated removeWorktree intent (dirty worktree requires force: true).
    const wtListView = await ws.run({
      kind: "workspaceOptions",
      targetKey: must(originRestored.targetKey, "wtList.tk"),
      projectId: gitProject.id,
    });
    const createdWt = must(
      wtListView.workspaceOptions?.worktrees.find((w) => realpathSync(w.path) === wtCwd),
      "createdWt",
    );
    // Worktree has modified src/demo.ts so non-force removal should report error without deleting directory.
    const dirtyRemoveView = await ws.run({
      kind: "removeWorktree",
      targetKey: must(wtListView.targetKey, "rmWtDirty.tk"),
      projectId: gitProject.id,
      worktreeId: createdWt.id,
      confirmed: true,
      force: false,
    });
    expect(dirtyRemoveView.error).toBeTruthy();
    expect(existsSync(wtCwd)).toBe(true);

    // Force removal removes the worktree from disk and workspaceOptions.
    const forceRemoveView = await ws.run({
      kind: "removeWorktree",
      targetKey: must(ws.currentView().targetKey, "rmWtForce.tk"),
      projectId: gitProject.id,
      worktreeId: createdWt.id,
      confirmed: true,
      force: true,
    });
    expect(forceRemoveView.error).toBeUndefined();
    expect(existsSync(wtCwd)).toBe(false);
    expect(forceRemoveView.workspaceOptions?.worktrees.some((w) => w.id === createdWt.id)).toBe(
      false,
    );
  }, 45_000);

  it("supports M5 coding workbench: chunked large files, case-sensitive search, Git diff/branch-compare/guards/actions, multi-PTY recovery, and cross-session layout persistence", async () => {
    const base = makeTempDir("koto-m5-workbench-");
    const cfg = resolveDevInstanceConfig({ instance: "m5-wb", instancesBaseDir: base }, {});
    prepareDevInstanceDirectories(cfg);
    ensureIsolatedWorkspace(cfg.workspaceDir);

    const repoDir = realpathSync(cfg.workspaceDir);
    const git = (...args: string[]) =>
      execFileSync("git", args, {
        cwd: repoDir,
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Koto M5",
          GIT_AUTHOR_EMAIL: "m5@koto.test",
          GIT_COMMITTER_NAME: "Koto M5",
          GIT_COMMITTER_EMAIL: "m5@koto.test",
        },
      });

    // Seed real files: 950-line file (>926), >64 KiB single line, >2.1 MiB text, SVG, PDF, case-sensitive search target
    mkdirSync(join(repoDir, "src"), { recursive: true });
    mkdirSync(join(repoDir, "assets"), { recursive: true });
    writeFileSync(join(repoDir, "src", "app.ts"), "export const version = 1;\n");
    writeFileSync(
      join(repoDir, "src", "lines-950.txt"),
      `${Array.from({ length: 950 }, (_, i) => `line-${i + 1}: payload`).join("\n")}\n`,
    );
    const longLineText = `${"L".repeat(66 * 1024)}\nsecond-line\n`;
    writeFileSync(join(repoDir, "src", "long-line.txt"), longLineText);
    const hugeChunk = `${"H".repeat(1023)}\n`;
    const hugeText = hugeChunk.repeat(2200); // ~2.25 MiB
    writeFileSync(join(repoDir, "src", "huge-2m.txt"), hugeText);
    writeFileSync(
      join(repoDir, "src", "CaseCheck.ts"),
      "export const NeedleUpper = 1;\nexport const needlelower = 2;\n",
    );
    writeFileSync(
      join(repoDir, "assets", "icon.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/></svg>\n',
    );
    writeFileSync(
      join(repoDir, "assets", "sample.pdf"),
      "%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF\n",
    );
    git("add", ".");
    git("commit", "-m", "seed M5 workbench fixtures");
    const defaultBranch = git("rev-parse", "--abbrev-ref", "HEAD").trim();

    // Create a second branch with a committed diff for read-only branch comparison
    git("checkout", "-b", "feat/m5-compare");
    writeFileSync(
      join(repoDir, "src", "app.ts"),
      "export const version = 2;\nexport const feature = true;\n",
    );
    git("add", "src/app.ts");
    git("commit", "-m", "feature branch change");

    const machine = await startDevMachine(cfg);
    handles.push(machine);

    const terminalOutputs = new Map<string, string>();
    const openWorkspace = () => {
      const profile = new DesktopProfile(join(cfg.desktopUserDataDir, "connections"), noopCipher);
      profile.save({ ...profile.current, mode: "cli" });
      const ws = new DesktopWorkspace(
        cfg.desktopUserDataDir,
        profile,
        {
          terminalData(frame) {
            const prev = terminalOutputs.get(frame.id) ?? "";
            terminalOutputs.set(frame.id, prev + Buffer.from(frame.data).toString("utf8"));
          },
          connect: async (mode, action, offer, isCurrent) => {
            offer(false);
            const { connection } = await connectDevMachine(cfg, mode, action, isCurrent);
            return connection;
          },
          open: async () => {
            throw Error("no_hub");
          },
          enroll: async () => {
            throw Error("no_hub");
          },
          copyLink: async () => {},
          clipboard: () => "",
          confirm: () => false,
          pick: async () => repoDir,
          attachment: async () => undefined,
        },
        () => {},
      );
      workspaces.push(ws);
      ws.start();
      return ws;
    };

    const ws1 = openWorkspace();
    const connectedView = await waitFor("ws1 connected", () => {
      const v = ws1.currentView();
      return v.connected && v.targetKey ? v : false;
    });
    await ws1.run({ kind: "finishSetup", targetKey: must(connectedView.targetKey, "tk0") });
    await ws1.run({ kind: "pick", targetKey: must(ws1.currentView().targetKey, "tk-pick") });
    const readyView = await waitFor("repo project registered", () => {
      const v = ws1.currentView();
      return v.projects.some((p) => realpathSync(p.path) === repoDir) ? v : false;
    });
    const project = must(
      readyView.projects.find((p) => realpathSync(p.path) === repoDir),
      "m5 repo project",
    );

    // Start coding session in repoDir
    await ws1.run({
      kind: "draft",
      targetKey: must(readyView.targetKey, "tk1-draft"),
      projectId: project.id,
      harnessId: "codex",
      model: "dev-test-model",
      runtimeMode: "full-access",
      prompt: "M5 工作台初始化",
    });
    await ws1.run({
      kind: "send",
      targetKey: must(readyView.targetKey, "tk1"),
      projectId: project.id,
      harnessId: "codex",
      model: "dev-test-model",
      prompt: "M5 工作台初始化",
    });
    const sessionView = await waitFor("session ready with workbench", () => {
      const v = ws1.currentView();
      return v.sessionId && v.workbench?.scope && v.detail === "ready" && !v.turnActive ? v : false;
    });
    const target = {
      targetKey: must(sessionView.targetKey, "tk"),
      sessionId: must(sessionView.sessionId, "sid"),
      scope: must(sessionView.workbench?.scope, "scope"),
    };

    // 1. Files: list, case-sensitive search, 950 lines, >64 KiB line, >2 MiB chunked UTF-8, SVG, PDF
    const listed = await ws1.files({ ...target, kind: "list", path: "src" });
    expect(listed.kind).toBe("list");
    if (listed.kind === "list") {
      expect(listed.entries.map((e) => e.name)).toContain("huge-2m.txt");
    }

    const searchUpper = await ws1.files({
      ...target,
      kind: "search",
      query: "NeedleUpper",
      mode: "text",
    });
    expect(searchUpper.kind).toBe("search");
    if (searchUpper.kind === "search") {
      expect(searchUpper.matches.some((m) => m.path === "src/CaseCheck.ts" && m.line === 1)).toBe(
        true,
      );
      expect(searchUpper.matches.some((m) => m.line === 2)).toBe(false);
    }

    const read950 = await ws1.files({
      ...target,
      kind: "read",
      readId: "r-950",
      path: "src/lines-950.txt",
    });
    expect(read950.kind).toBe("read");
    if (read950.kind === "read" && read950.document.kind === "text") {
      expect(read950.document.text).toContain("line-926: payload");
      expect(read950.document.text).toContain("line-950: payload");
    }

    const readLong = await ws1.files({
      ...target,
      kind: "read",
      readId: "r-long",
      path: "src/long-line.txt",
    });
    expect(readLong.kind).toBe("read");
    if (readLong.kind === "read" && readLong.document.kind === "text") {
      expect(readLong.document.text.length).toBe(longLineText.length);
    }

    const readHuge = await ws1.files({
      ...target,
      kind: "read",
      readId: "r-huge",
      path: "src/huge-2m.txt",
    });
    expect(readHuge.kind).toBe("read");
    if (readHuge.kind === "read") {
      expect(readHuge.document.kind).toBe("utf8");
      if (readHuge.document.kind === "utf8") {
        const previewRes = ws1.previews.serve(
          new Request(readHuge.document.url, { method: "GET" }),
        );
        const decoded = await decodeSource(readHuge.document, previewRes);
        expect(decoded.kind).toBe("text");
        if (decoded.kind === "text") {
          expect(decoded.text.length).toBe(hugeText.length);
        }
      }
    }

    const readPdf = await ws1.files({
      ...target,
      kind: "read",
      readId: "r-pdf",
      path: "assets/sample.pdf",
    });
    expect(readPdf.kind).toBe("read");
    if (readPdf.kind === "read") {
      expect(readPdf.document.kind).toBe("pdf");
      if (readPdf.document.kind === "pdf") {
        expect(readPdf.document.mime).toBe("application/pdf");
      }
    }

    const readSvg = await ws1.files({
      ...target,
      kind: "read",
      readId: "r-svg",
      path: "assets/icon.svg",
    });
    expect(readSvg.kind).toBe("read");
    if (readSvg.kind === "read" && readSvg.document.kind === "text") {
      expect(readSvg.document.text).toContain("<svg");
    }

    // 2. Git Diff: read-only branch compare write block, stale-version guard, stage/unstage/discard/commit, >2 MiB patch
    const compareRes = await ws1.diff({
      ...target,
      kind: "summary",
      baseRef: `refs/heads/${defaultBranch}`,
    });
    expect(compareRes.kind).toBe("summary");
    if (compareRes.kind === "summary") {
      expect(compareRes.summary.baseRef).toBe(`refs/heads/${defaultBranch}`);
      expect(compareRes.summary.files.some((f) => f.path === "src/app.ts")).toBe(true);
      // Read-only branch compare must refuse writes!
      await expect(
        ws1.diff({
          ...target,
          kind: "file",
          reviewId: compareRes.reviewId,
          path: "src/app.ts",
          action: "stage",
        }),
      ).rejects.toThrow("此视图仅供阅读");
      await ws1.diff({ ...target, kind: "close", reviewId: compareRes.reviewId });
    }

    // Mutate working tree (src/app.ts + untracked + >2 MiB diff file)
    writeFileSync(
      join(repoDir, "src", "app.ts"),
      "export const version = 3;\nexport const feature = true;\n",
    );
    writeFileSync(join(repoDir, "src", "untracked.ts"), "export const extra = 42;\n");

    const sum1 = await ws1.diff({ ...target, kind: "summary" });
    expect(sum1.kind).toBe("summary");
    if (sum1.kind !== "summary") throw Error("expected summary");
    expect(sum1.summary.files.some((f) => f.path === "src/app.ts")).toBe(true);
    expect(sum1.summary.files.some((f) => f.path === "src/untracked.ts")).toBe(true);

    // Fetch patch with full context
    const patchRes = await ws1.diff({
      ...target,
      kind: "patch",
      reviewId: sum1.reviewId,
      path: "src/app.ts",
      range: "all",
      context: true,
    });
    expect(patchRes.kind).toBe("patch");
    if (patchRes.kind === "patch") {
      expect(patchRes.patch.patch).toContain("version = 3");
    }

    // Stale-version guard: modify src/app.ts on disk before discard -> must reject!
    writeFileSync(
      join(repoDir, "src", "app.ts"),
      "export const version = 4;\nexport const feature = true;\n",
    );
    const staleDiscard = await ws1.diff({
      ...target,
      kind: "file",
      reviewId: sum1.reviewId,
      path: "src/app.ts",
      action: "discard",
      confirmed: true,
    });
    expect(staleDiscard.kind).toBe("error");
    expect(readFileSync(join(repoDir, "src", "app.ts"), "utf8")).toContain("version = 4");

    // Fresh summary -> stage -> unstage -> discard -> verify real git status & disk content
    const sum2 = await ws1.diff({ ...target, kind: "summary" });
    if (sum2.kind !== "summary") throw Error("expected sum2");
    const staged = await ws1.diff({
      ...target,
      kind: "file",
      reviewId: sum2.reviewId,
      path: "src/app.ts",
      action: "stage",
    });
    expect(staged.kind).toBe("closed");
    expect(git("status", "--porcelain")).toContain("M  src/app.ts");

    const sum3 = await ws1.diff({ ...target, kind: "summary" });
    if (sum3.kind !== "summary") throw Error("expected sum3");
    const unstaged = await ws1.diff({
      ...target,
      kind: "file",
      reviewId: sum3.reviewId,
      path: "src/app.ts",
      action: "unstage",
    });
    expect(unstaged.kind).toBe("closed");
    expect(git("status", "--porcelain")).toContain(" M src/app.ts");

    const sum4 = await ws1.diff({ ...target, kind: "summary" });
    if (sum4.kind !== "summary") throw Error("expected sum4");
    const discarded = await ws1.diff({
      ...target,
      kind: "file",
      reviewId: sum4.reviewId,
      path: "src/app.ts",
      action: "discard",
      confirmed: true,
    });
    expect(discarded.kind).toBe("closed");
    expect(readFileSync(join(repoDir, "src", "app.ts"), "utf8")).toContain("version = 2");

    // Commit untracked file and verify git log
    const sum5 = await ws1.diff({ ...target, kind: "summary" });
    if (sum5.kind !== "summary") throw Error("expected sum5");
    const committed = await ws1.diff({
      ...target,
      kind: "commit",
      reviewId: sum5.reviewId,
      message: "M5 workbench real commit",
      stageAll: true,
      push: false,
      confirmed: true,
    });
    expect(committed.kind).toBe("closed");
    expect(git("log", "-1", "--pretty=%s").trim()).toBe("M5 workbench real commit");

    // 3. Multi-Terminal: open 2 real PTYs, verify real cwd & independent output, persist layout, restart workspace & recover!
    const allow = () => true;
    await ws1.terminal({ ...target, kind: "open" }, allow);
    const term1View = await waitFor("first PTY live", () => {
      const v = ws1.currentView();
      return v.terminals &&
        v.terminals.items.length === 1 &&
        v.terminals.items[0]?.status === "live"
        ? v
        : false;
    });
    const pty1 = must(term1View.terminals?.items[0]?.id, "pty1");

    await ws1.terminal({ ...target, kind: "open" }, allow);
    const term2View = await waitFor("second PTY live", () => {
      const v = ws1.currentView();
      return v.terminals &&
        v.terminals.items.length === 2 &&
        v.terminals.items.every((item) => item.status === "live")
        ? v
        : false;
    });
    const pty2 = must(term2View.terminals?.items.find((item) => item.id !== pty1)?.id, "pty2");

    await ws1.terminal({ ...target, kind: "select", id: pty1 }, allow);
    await ws1.terminal(
      { ...target, kind: "input", id: pty1, data: "pwd && echo KOTO_PTY_ONE_OK\r" },
      allow,
    );
    await waitFor("pty1 cwd and output", () => {
      const out = terminalOutputs.get(pty1) ?? "";
      return out.includes("KOTO_PTY_ONE_OK") && out.includes(repoDir) ? out : false;
    });

    await ws1.terminal({ ...target, kind: "select", id: pty2 }, allow);
    await ws1.terminal(
      { ...target, kind: "input", id: pty2, data: "echo KOTO_PTY_TWO_OK\r" },
      allow,
    );
    await waitFor("pty2 independent output", () => {
      const out = terminalOutputs.get(pty2) ?? "";
      return out.includes("KOTO_PTY_TWO_OK") ? out : false;
    });
    expect(terminalOutputs.get(pty1) ?? "").not.toContain("KOTO_PTY_TWO_OK");

    // Persist workbench layout (pinned file reading position + diff review progress + both terminal tabs + width 540)
    const fileTabId = "file:m5-tab-1";
    const savedLayout = {
      ...defaultLayout(),
      right: { mode: "split" as const, size: 540 },
      pinned: [fileTabId, "diff", `terminal:${pty1}`, `terminal:${pty2}`],
      selected: fileTabId,
      files: [{ id: fileTabId, history: [{ path: "src/lines-950.txt", line: 420 }], index: 0 }],
      review: {
        branch: "feat/m5-compare",
        baseRef: "",
        state: {
          scope: "all" as const,
          split: true,
          layoutMode: "auto" as const,
          pendingOnly: false,
          reviewed: [{ path: "src/app.ts", scope: "all" as const, version: "v-hash-1" }],
        },
      },
    };
    await ws1.run({ kind: "layout", ...target, layout: savedLayout });

    // Simulate Electron restart (close ws1, keep Machine alive, open ws2)
    ws1.close();
    const ws2 = openWorkspace();
    const recoveredView = await waitFor("ws2 recovered session, layout & both PTYs", () => {
      const v = ws2.currentView();
      return v.connected &&
        v.sessionId === target.sessionId &&
        v.workbench?.scope === target.scope &&
        v.workbench.layout.right.size === 540 &&
        v.terminals &&
        v.terminals.items.length === 2 &&
        v.terminals.items.every((item) => item.status === "live")
        ? v
        : false;
    });
    expect(recoveredView.workbench?.layout.pinned).toEqual(savedLayout.pinned);
    expect(recoveredView.workbench?.layout.files?.[0]?.history[0]?.line).toBe(420);
    expect(recoveredView.workbench?.layout.review?.state.reviewed).toHaveLength(1);
    // Reconnected to exact same PTY instances without creating new ones
    expect(recoveredView.terminals?.items.map((i) => i.id).sort()).toEqual([pty1, pty2].sort());

    // Settle session releases terminals cleanly per #113
    await ws2.run({
      kind: "settleSession",
      targetKey: must(recoveredView.targetKey, "settle.tk"),
      projectId: project.id,
      sessionId: target.sessionId,
    });
    await waitFor("settled session released terminals", () => {
      const v = ws2.currentView();
      return v.strategy?.settled && !v.terminals ? v : false;
    });
  }, 45_000);
});
