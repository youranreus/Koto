import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, describe, expect, it } from "vitest";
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

    // Wait for DesktopWorkspace to reconnect & see the interrupted turn event
    const interruptedView = await waitFor("interrupted turn after Machine restart", () => {
      const v = ws.currentView();
      return v.connected &&
        v.sessionId === agySessionId &&
        !v.turnActive &&
        v.rows.some((r) => r.eventKind === "turn_interrupted")
        ? v
        : false;
    });
    const interruptedRow = interruptedView.rows.find((r) => r.eventKind === "turn_interrupted");
    expect(interruptedRow?.errorMessage).toContain("restarted");

    // 5. Follow-up on unresumable context must FAIL EXPLICITLY with unresumable message (NEVER fake continuation)
    await ws.run({
      kind: "prompt",
      targetKey: must(interruptedView.targetKey, "unresumable.tk"),
      sessionId: agySessionId,
      prompt: "尝试继续原上下文",
    });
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
});
