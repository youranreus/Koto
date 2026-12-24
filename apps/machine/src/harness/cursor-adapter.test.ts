import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKModel } from "@cursor/sdk";
import {
  type EventFrame,
  sessionCreateResultSchema,
  sessionHandoffResultSchema,
  sessionPromptResultSchema,
  sessionSnapshotSchema,
  sessionStrategyUpdateResultSchema,
  type ToolCallSummary,
} from "@koto/protocol";
import { isKotoTransportError, LocalLoopbackAdapter, sessionChannel } from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { createDefaultMachineConfig, saveMachineConfig } from "../config.ts";
import { MachineDaemon } from "../daemon.ts";
import { ensureMachineDirectories, resolveMachinePaths } from "../paths.ts";
import type {
  HarnessContextCompactionUpdate,
  HarnessPlanUpdate,
  HarnessTelemetryUpdate,
  HarnessToolCallUpdate,
} from "./adapter.ts";
import { CursorHarnessAdapter, deriveCursorAgentPolicy } from "./cursor-adapter.ts";
import { createFakeClaudeSdk } from "./fake-claude-sdk.ts";
import { createFakeCursorSdk } from "./fake-cursor-sdk.ts";

// Valid 1x1 PNG bytes for image attachment encoding tests
const SAMPLE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function waitFor<T>(
  predicate: () => T | undefined | false,
  timeoutMs = 5_000,
  intervalMs = 20,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) return val;
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

describe("CursorHarnessAdapter core execution, streaming, permissions & recovery", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  function createAdapterWithFake(
    fakeOptions?: Parameters<typeof createFakeCursorSdk>[0],
    extraAdapterOptions?: Partial<ConstructorParameters<typeof CursorHarnessAdapter>[0]>,
  ) {
    const fake = createFakeCursorSdk(fakeOptions);
    const dir = makeTempDir("cursor-adapter-");
    const adapter = new CursorHarnessAdapter({
      authPath: join(dir, "cursor-auth.json"),
      store: fake.store,
      workerClient: fake.workerClient,
      ...extraAdapterOptions,
    });
    cleanups.push(() => adapter.dispose());
    return { adapter, fake, dir };
  }

  it("maps auto and full-access permissions strictly and rejects unsupported runtime modes", () => {
    expect(deriveCursorAgentPolicy("auto")).toEqual({
      autoReview: true,
      sandboxEnabled: true,
      settingSources: ["user", "team", "mdm", "plugins"],
    });
    expect(deriveCursorAgentPolicy("full-access")).toEqual({
      autoReview: false,
      sandboxEnabled: false,
      settingSources: ["user", "project", "team", "mdm", "plugins"],
    });
    expect(() => deriveCursorAgentPolicy("approval-required")).toThrow();
    expect(() => deriveCursorAgentPolicy("auto-accept-edits")).toThrow();
  });

  it("passes exact auto vs full-access options to worker and preserves storeCwd on resume", async () => {
    const { adapter, fake, dir } = createAdapterWithFake();

    const h1 = await adapter.createSession({
      sessionId: "s-auto",
      cwd: dir,
      runtimeMode: "auto",
      interactionMode: "default",
      model: "grok-code",
    });
    expect(fake.openCalls[0]?.options.local).toMatchObject({
      cwd: dir,
      autoReview: true,
      sandboxOptions: { enabled: true },
      settingSources: ["user", "team", "mdm", "plugins"],
    });
    expect(fake.openCalls[0]?.options.local?.settingSources).not.toContain("project");

    // Unload and resume from a different cwd -> storeCwd must stay the original dir!
    await adapter.unloadSession("s-auto");
    expect(adapter.isSessionLoaded("s-auto")).toBe(false);

    const movedCwd = makeTempDir("cursor-moved-");
    await adapter.resumeSession({
      sessionId: "s-auto",
      harnessSessionId: h1.harnessSessionId,
      cwd: movedCwd,
      runtimeMode: "auto",
      interactionMode: "default",
    });
    expect(fake.openCalls[1]).toMatchObject({
      operation: "resume",
      agentId: h1.harnessSessionId,
      storeCwd: dir,
    });

    await adapter.createSession({
      sessionId: "s-full",
      cwd: dir,
      runtimeMode: "full-access",
      interactionMode: "default",
    });
    expect(fake.openCalls[2]?.options.local).toMatchObject({
      autoReview: false,
      sandboxOptions: { enabled: false },
      settingSources: ["user", "project", "team", "mdm", "plugins"],
    });
  });

  it("surfaces clear Chinese error on Linux sandbox / AppArmor failure without disabling sandbox", async () => {
    const { adapter, fake, dir } = createAdapterWithFake(
      { failOpenWithSandboxError: true },
      { platform: "linux" },
    );

    await expect(
      adapter.createSession({
        sessionId: "s-sandbox-fail",
        cwd: dir,
        runtimeMode: "auto",
        interactionMode: "default",
      }),
    ).rejects.toThrow(/沙箱.*完全访问/);

    // Must NOT retry with sandbox disabled!
    expect(fake.openCalls).toHaveLength(0);
  });

  it("reclassifies non-zero shell exit codes as failed and synthesizes unified diffs for edit/write", async () => {
    const { adapter, dir } = createAdapterWithFake();
    const handle = await adapter.createSession({
      sessionId: "s-tools",
      cwd: dir,
      runtimeMode: "auto",
      interactionMode: "default",
    });

    const started: ToolCallSummary[] = [];
    const updates: HarnessToolCallUpdate[] = [];
    await adapter.prompt(
      {
        sessionId: "s-tools",
        harnessSessionId: handle.harnessSessionId,
        prompt: "SHELL_FAIL",
        runtimeMode: "auto",
        interactionMode: "default",
      },
      {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: (tc) => started.push(tc),
        onToolCallUpdate: (u) => updates.push(u),
      },
    );

    expect(started[0]).toMatchObject({
      toolCallId: "shell-fail-1",
      kind: "execute",
      status: "in_progress",
    });
    const shellDone = updates.find((u) => u.toolCallId === "shell-fail-1");
    expect(shellDone?.status).toBe("failed");

    updates.length = 0;
    started.length = 0;
    await adapter.prompt(
      {
        sessionId: "s-tools",
        harnessSessionId: handle.harnessSessionId,
        prompt: "EDIT_DIFF",
        runtimeMode: "auto",
        interactionMode: "default",
      },
      {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: (tc) => started.push(tc),
        onToolCallUpdate: (u) => updates.push(u),
      },
    );

    const editUpdate = updates.find((u) => u.toolCallId === "edit-1");
    expect(editUpdate?.status).toBe("completed");
    expect(editUpdate?.rawOutput).toMatchObject({
      diff: "@@ -1,1 +1,1 @@\n-old\n+new\n",
      linesAdded: 1,
      linesRemoved: 1,
    });
    const writeStart = started.find((t) => t.toolCallId === "write-1");
    const writeUpdate = updates.find((u) => u.toolCallId === "write-1");
    expect(writeStart ?? writeUpdate).toBeDefined();
    expect(JSON.stringify(writeUpdate?.rawOutput ?? writeStart?.rawOutput)).toContain(
      "+export const ok = true;",
    );
  });

  it("isolates task subagent updates via onChildEvent without polluting main text, thinking, or plan", async () => {
    const { adapter, dir } = createAdapterWithFake();
    const handle = await adapter.createSession({
      sessionId: "s-sub",
      cwd: dir,
      runtimeMode: "auto",
      interactionMode: "default",
    });

    const texts: string[] = [];
    const thinkings: string[] = [];
    const plans: HarnessPlanUpdate[] = [];
    const childEvents: Array<{ threadId: string; parentId: string; event: unknown }> = [];

    await adapter.prompt(
      {
        sessionId: "s-sub",
        harnessSessionId: handle.harnessSessionId,
        prompt: "SUBAGENT_TASK",
        runtimeMode: "auto",
        interactionMode: "default",
      },
      {
        onTextDelta: (d) => texts.push(d),
        onThinkingDelta: (d) => thinkings.push(d),
        onToolCall: () => {},
        onToolCallUpdate: () => {},
        onPlanUpdate: (p) => plans.push(p),
        onChildEvent: (threadId, parentId, event) =>
          childEvents.push({ threadId, parentId, event }),
      },
    );

    expect(texts.join("")).toBe("Main summary after subagent");
    expect(texts.join("")).not.toContain("subagent private reply");
    expect(thinkings.join("")).toBe("");
    expect(plans).toHaveLength(0);
    expect(childEvents.length).toBeGreaterThanOrEqual(3);
    expect(childEvents.every((c) => c.threadId === "task-1")).toBe(true);
    expect(childEvents.every((c) => c.parentId === handle.harnessSessionId)).toBe(true);
  });

  it("maps createPlan to onPlanUpdate and /compress to agent.summarize() with onContextCompaction", async () => {
    const { adapter, fake, dir } = createAdapterWithFake();
    const handle = await adapter.createSession({
      sessionId: "s-plan-comp",
      cwd: dir,
      runtimeMode: "auto",
      interactionMode: "default",
    });

    const plans: HarnessPlanUpdate[] = [];
    await adapter.prompt(
      {
        sessionId: "s-plan-comp",
        harnessSessionId: handle.harnessSessionId,
        prompt: "CREATE_PLAN",
        runtimeMode: "auto",
        interactionMode: "default",
      },
      {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onToolCallUpdate: () => {},
        onPlanUpdate: (p) => plans.push(p),
      },
    );
    expect(plans).toEqual([{ explanation: "# Plan\n1. Inspect\n2. Implement", steps: [] }]);

    const compactions: HarnessContextCompactionUpdate[] = [];
    const compressRes = await adapter.prompt(
      {
        sessionId: "s-plan-comp",
        harnessSessionId: handle.harnessSessionId,
        prompt: "/compress",
        runtimeMode: "auto",
        interactionMode: "default",
      },
      {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onToolCallUpdate: () => {},
        onContextCompaction: (u) => compactions.push(u),
      },
    );
    expect(compressRes.stopReason).toBe("end_turn");
    expect(fake.summarizeCalls).toHaveLength(1);
    expect(compactions).toEqual([
      { status: "running", trigger: "manual" },
      { status: "completed", trigger: "manual" },
    ]);
  });

  it("encodes image attachments as base64 SDKImage and notes non-image attachments, and emits token telemetry", async () => {
    const sdkModels: SDKModel[] = [
      {
        id: "grok-code",
        displayName: "Grok Code",
        parameters: [
          {
            id: "context",
            values: [{ value: "256k" }],
          },
        ],
        variants: [
          {
            displayName: "Default",
            isDefault: true,
            params: [{ id: "context", value: "256k" }],
          },
        ],
      },
    ];
    const { adapter, fake, dir } = createAdapterWithFake({
      contextUsage: { usedTokens: 4_000, maxTokens: 256_000 },
    });
    // Populate cached SDK models via probe mock
    const imgPath = join(dir, "shot.png");
    const txtPath = join(dir, "notes.txt");
    writeFileSync(imgPath, Buffer.from(SAMPLE_PNG_BASE64, "base64"));
    writeFileSync(txtPath, "hello notes", "utf8");

    const handle = await adapter.createSession({
      sessionId: "s-attach",
      cwd: dir,
      runtimeMode: "auto",
      interactionMode: "default",
      model: "grok-code",
    });

    const telemetries: HarnessTelemetryUpdate[] = [];
    await adapter.prompt(
      {
        sessionId: "s-attach",
        harnessSessionId: handle.harnessSessionId,
        prompt: "Inspect these",
        attachments: [
          {
            attachmentId: "att-img",
            filename: "shot.png",
            mimeType: "image/png",
            kind: "image",
            sizeBytes: Buffer.from(SAMPLE_PNG_BASE64, "base64").length,
            filePath: imgPath,
          },
          {
            attachmentId: "att-txt",
            filename: "notes.txt",
            mimeType: "text/plain",
            kind: "text",
            sizeBytes: 11,
            filePath: txtPath,
            textPreview: "hello notes",
          },
        ],
        runtimeMode: "auto",
        interactionMode: "default",
        model: "grok-code",
      },
      {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onToolCallUpdate: () => {},
        onTelemetryUpdate: (t) => telemetries.push(t),
      },
    );

    const sentMsg = fake.sendCalls[0]?.message;
    expect(typeof sentMsg).toBe("object");
    expect(sentMsg).toMatchObject({
      text: expect.stringContaining("notes.txt"),
      images: [{ data: SAMPLE_PNG_BASE64, mimeType: "image/png" }],
    });
    expect(telemetries).toHaveLength(1);
    expect(telemetries[0]?.tokenUsage).toMatchObject({
      inputTokens: 500,
      outputTokens: 120,
      cachedInputTokens: 80,
      contextTokens: 4_000,
      modelContextWindow: 256_000,
    });
    expect(sdkModels).toHaveLength(1);
  });

  it("rejects steerTurn with image attachments or non-delivered outcome", async () => {
    const { adapter, dir } = createAdapterWithFake();
    const handle = await adapter.createSession({
      sessionId: "s-steer",
      cwd: dir,
      runtimeMode: "auto",
      interactionMode: "default",
    });

    const imgPath = join(dir, "img.png");
    writeFileSync(imgPath, Buffer.from(SAMPLE_PNG_BASE64, "base64"));

    // 1. Image attachment in steerTurn must reject immediately
    await expect(
      adapter.steerTurn("s-steer", handle.harnessSessionId, "look at this", [
        {
          attachmentId: "att-1",
          filename: "img.png",
          mimeType: "image/png",
          kind: "image",
          sizeBytes: 68,
          filePath: imgPath,
        },
      ]),
    ).rejects.toThrow(/图片/);

    // 2. Non-delivered steer outcome must reject
    let toolStarted!: () => void;
    const toolReady = new Promise<void>((r) => {
      toolStarted = r;
    });
    const turnPromise = adapter.prompt(
      {
        sessionId: "s-steer",
        harnessSessionId: handle.harnessSessionId,
        prompt: "SLOW_STREAM STEER_DECLINE",
        runtimeMode: "auto",
        interactionMode: "default",
      },
      {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: () => toolStarted(),
        onToolCallUpdate: () => {},
      },
    );
    await toolReady;

    await expect(
      adapter.steerTurn("s-steer", handle.harnessSessionId, "steer me"),
    ).rejects.toThrow();
    await turnPromise;
  });

  it("handles repeated-answer loop cancellation, post-turn retry error suppression, uncheckpointed prompt recovery, and InlineMcpServersBlockedError retry", async () => {
    const { adapter, fake, dir } = createAdapterWithFake(
      {
        defaultCheckpointed: false,
        blockedMcpServers: ["koto"],
      },
      {
        resolveExtraMcpServers: async ({ blockedServers }) => {
          const all: Record<string, { type: "stdio"; command: string }> = {
            koto: { type: "stdio", command: "node" },
            allowed: { type: "stdio", command: "node" },
          };
          for (const b of blockedServers) delete all[b];
          return all;
        },
      },
    );

    const handle = await adapter.createSession({
      sessionId: "s-guards",
      cwd: dir,
      runtimeMode: "auto",
      interactionMode: "default",
    });

    // 1. InlineMcpServersBlockedError strips "koto" and retries automatically
    const texts1: string[] = [];
    const res1 = await adapter.prompt(
      {
        sessionId: "s-guards",
        harnessSessionId: handle.harnessSessionId,
        prompt: "POST_TURN_RETRY_ERROR",
        runtimeMode: "auto",
        interactionMode: "default",
      },
      {
        onTextDelta: (d) => texts1.push(d),
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onToolCallUpdate: () => {},
      },
    );
    // Post-turn retry error after turn-ended is suppressed -> end_turn
    expect(res1.stopReason).toBe("end_turn");
    expect(texts1.join("")).toBe("Delivered before disconnect");
    // Only the retried send succeeded (blocked server "koto" removed)
    expect(fake.sendCalls[0]?.options?.mcpServers).toEqual({
      allowed: { type: "stdio", command: "node" },
    });

    // 2. Repeated-answer retry loop cancels and finishes cleanly
    const texts2: string[] = [];
    const res2 = await adapter.prompt(
      {
        sessionId: "s-guards",
        harnessSessionId: handle.harnessSessionId,
        prompt: "REPEAT_LOOP",
        runtimeMode: "auto",
        interactionMode: "default",
      },
      {
        onTextDelta: (d) => texts2.push(d),
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onToolCallUpdate: () => {},
      },
    );
    expect(res2.stopReason).toBe("end_turn");
    expect(texts2.join("")).toBe("Final answer.");
    expect(fake.cancelCalls.length).toBeGreaterThanOrEqual(1);

    // 3. Uncheckpointed interrupted-prompt recovery: cancel before checkpoint, next turn prepends original request
    let startedCancelTurn!: () => void;
    const cancelTurnReady = new Promise<void>((r) => {
      startedCancelTurn = r;
    });
    const cancelledPromise = adapter.prompt(
      {
        sessionId: "s-guards",
        harnessSessionId: handle.harnessSessionId,
        prompt: "UNCHECKPOINTED_CANCEL original task",
        runtimeMode: "auto",
        interactionMode: "default",
      },
      {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: () => startedCancelTurn(),
        onToolCallUpdate: () => {},
      },
    );
    await cancelTurnReady;
    await adapter.cancel("s-guards", handle.harnessSessionId);
    const cancelledRes = await cancelledPromise;
    expect(cancelledRes.stopReason).toBe("cancelled");

    await adapter.prompt(
      {
        sessionId: "s-guards",
        harnessSessionId: handle.harnessSessionId,
        prompt: "follow up instructions",
        runtimeMode: "auto",
        interactionMode: "default",
      },
      {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onToolCallUpdate: () => {},
      },
    );
    const recoveredSend = fake.sendCalls.at(-1)?.message;
    const recoveredText = typeof recoveredSend === "string" ? recoveredSend : recoveredSend?.text;
    expect(recoveredText).toContain("UNCHECKPOINTED_CANCEL original task");
    expect(recoveredText).toContain("follow up instructions");
  });

  it("enforces Grok Build default auto, handoff convergence, mid-session lock, and lowered ceiling failure via MachineDaemon loopback RPC", async () => {
    const tmpRoot = makeTempDir("koto-cursor-daemon-");
    const baseDir = join(tmpRoot, "koto-home");
    const projectDir = join(tmpRoot, "demo-project");
    mkdirSync(projectDir, { recursive: true });

    const paths = resolveMachinePaths(baseDir);
    ensureMachineDirectories(paths);
    const cfg = createDefaultMachineConfig({
      name: "cursor-test-machine",
      maxRuntimeMode: "full-access",
    });
    saveMachineConfig(paths.configPath, cfg);

    const fakeCursor = createFakeCursorSdk();
    const fakeClaude = createFakeClaudeSdk();
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({}),
      autoProbeHarnessesOnStart: false,
      claudeOptions: { queryFn: fakeClaude.queryFn },
      cursorOptions: {
        store: fakeCursor.store,
        workerClient: fakeCursor.workerClient,
      },
    });
    const discovery = await daemon.start();
    const adapter = new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
    });
    const conn = await adapter.connect();
    const mux = conn.createStreamMux();
    cleanups.push(async () => {
      await conn.close();
      await daemon.shutdown({ drainTimeoutMs: 2_000 });
    });

    const projectRes = (await mux.request(
      "project.register",
      { rootPath: projectDir, name: "Demo" },
      { clientActionId: "reg-1" },
    )) as { project: { projectId: string } };
    const projectId = projectRes.project.projectId;

    // 1. Omitted runtimeMode defaults to "auto"
    const created = sessionCreateResultSchema.parse(
      await mux.request(
        "session.create",
        { projectId, harnessId: "cursor" },
        { clientActionId: "cur-create-1" },
      ),
    );
    expect(created.session.runtimeMode).toBe("auto");

    // 2. Handoff from Claude (approval-required) -> cursor converges to "auto"
    const claudeSession = sessionCreateResultSchema.parse(
      await mux.request(
        "session.create",
        { projectId, harnessId: "claude", runtimeMode: "approval-required" },
        { clientActionId: "cla-create-1" },
      ),
    );
    const handedOff = sessionHandoffResultSchema.parse(
      await mux.request(
        "session.handoff",
        {
          sourceSessionId: claudeSession.session.sessionId,
          targetHarnessId: "cursor",
          autoStartTurn: false,
        },
        { clientActionId: "cur-handoff-1" },
      ),
    );
    expect(handedOff.session.harnessId).toBe("cursor");
    expect(handedOff.session.runtimeMode).toBe("auto");

    // 3. Mid-session runtimeMode change is rejected, while model/thinkingLevel updates succeed
    await expect(
      mux.request(
        "session.strategy.update",
        { sessionId: created.session.sessionId, runtimeMode: "full-access" },
        { clientActionId: "cur-lock-1" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        isKotoTransportError(err) &&
        err.kotoError.code === "invalid_request" &&
        err.kotoError.message.includes("Grok Build 暂不支持中途切换执行权限"),
    );

    const updated = sessionStrategyUpdateResultSchema.parse(
      await mux.request(
        "session.strategy.update",
        { sessionId: created.session.sessionId, model: "grok-code", thinkingLevel: "high" },
        { clientActionId: "cur-model-1" },
      ),
    );
    expect(updated.session.model).toBe("grok-code");
    expect(updated.session.thinkingLevel).toBe("high");

    // 4. Lowering project ceiling below "auto" causes next turn on cursor to fail explicitly (no silent downgrade)
    await mux.request(
      "project.update",
      { projectId, maxRuntimeMode: "approval-required" },
      { clientActionId: "proj-tighten-1" },
    );

    // New cursor session with omitted runtimeMode under low ceiling must also fail
    await expect(
      mux.request(
        "session.create",
        { projectId, harnessId: "cursor" },
        { clientActionId: "cur-low-ceiling-create" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "invalid_request",
    );

    // Existing cursor session turn when ceiling tightened -> promptSession rejects with invalid_request or fails turn
    const events: EventFrame[] = [];
    mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(created.session.sessionId)) events.push(ev);
    });
    await mux.subscribe({
      id: "sub-cur-tight",
      channel: sessionChannel(created.session.sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    // Note: promptSession checks assertRuntimeModeAllowed immediately since session.runtimeMode ("auto") > ceiling ("approval-required")
    await expect(
      mux.request(
        "session.prompt",
        { sessionId: created.session.sessionId, prompt: "should not run" },
        { clientActionId: "cur-tight-prompt" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );
    expect(fakeCursor.sendCalls).toHaveLength(0);

    // Also test the queued-turn ceiling-tightening path: lift ceiling, start SLOW_STREAM, queue 2nd turn, then tighten ceiling!
    await mux.request(
      "project.update",
      { projectId, maxRuntimeMode: "full-access" },
      { clientActionId: "proj-lift-1" },
    );
    const slowPrompt = sessionPromptResultSchema.parse(
      await mux.request(
        "session.prompt",
        { sessionId: created.session.sessionId, prompt: "SLOW_STREAM first" },
        { clientActionId: "cur-slow-1" },
      ),
    );
    expect(slowPrompt.queued).toBe(false);
    const queuedPrompt = sessionPromptResultSchema.parse(
      await mux.request(
        "session.prompt",
        {
          sessionId: created.session.sessionId,
          prompt: "queued turn under tightened ceiling",
          deliveryMode: "queue",
        },
        { clientActionId: "cur-queued-2" },
      ),
    );
    expect(queuedPrompt.queued).toBe(true);

    // Tighten project ceiling while turn 2 is queued!
    await mux.request(
      "project.update",
      { projectId, maxRuntimeMode: "approval-required" },
      { clientActionId: "proj-tighten-2" },
    );

    await waitFor(() => events.find((e) => e.event === "session.turn.failed"));
    const snap = sessionSnapshotSchema.parse(
      await mux.request("session.snapshot", { sessionId: created.session.sessionId }),
    );
    expect(snap.session.status).toBe("failed");
    // Turn 2 must NEVER have been sent to Cursor worker!
    expect(fakeCursor.sendCalls).toHaveLength(1);
  });
});
