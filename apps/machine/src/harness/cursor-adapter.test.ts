import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKModel } from "@cursor/sdk";
import {
  type EventFrame,
  harnessSkillsListResultSchema,
  type RuntimeRequest,
  sessionCreateResultSchema,
  sessionHandoffResultSchema,
  sessionPromptResultSchema,
  sessionSnapshotSchema,
  sessionStrategyUpdateResultSchema,
  sessionUserMessagePayloadSchema,
  subscriptionUsageSchema,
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

  it("keeps automatic model stream statistics after Grok Build cancels a run", async () => {
    const { adapter, dir } = createAdapterWithFake();
    const input = { sessionId: "speed", runtimeMode: "auto", interactionMode: "default" } as const;
    const handle = await adapter.createSession({ ...input, cwd: dir, model: "auto" });
    const updates: HarnessTelemetryUpdate[] = [];
    await adapter.prompt(
      { ...input, harnessSessionId: handle.harnessSessionId, prompt: "SPEED_SAMPLE" },
      {
        onTextDelta() {},
        onThinkingDelta() {},
        onToolCall() {},
        onToolCallUpdate() {},
        onTelemetryUpdate: (update) => updates.push(update),
      },
    );
    expect(updates.at(-1)).toMatchObject({
      generationSpeedFinal: true,
      generationSpeed: { estimated: true, outputTokens: 2 },
    });
  });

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

  it("delivers Koto Runtime Context & Project Instructions incrementally, defers on leading slash/skill commands, and resends on resume or compaction", async () => {
    const { adapter, fake, dir } = createAdapterWithFake();
    const handle = await adapter.createSession({
      sessionId: "s-ctx",
      cwd: dir,
      runtimeMode: "auto",
      interactionMode: "default",
    });

    const noopCallbacks = {
      onTextDelta: () => {},
      onThinkingDelta: () => {},
      onToolCall: () => {},
      onToolCallUpdate: () => {},
    };
    const send = (
      prompt: string,
      dynamic = "<koto_runtime>v1</koto_runtime>",
      projectInstructions?: string,
    ) =>
      adapter.prompt(
        {
          sessionId: "s-ctx",
          harnessSessionId: handle.harnessSessionId,
          prompt,
          runtimeMode: "auto",
          interactionMode: "default",
          runtimeContext: {
            stable: "<koto_context>host</koto_context>",
            dynamic,
            ...(projectInstructions !== undefined ? { projectInstructions } : {}),
          },
        },
        noopCallbacks,
      );

    // 1. Slash command & leading $skill defer runtime context
    await send("/help");
    expect(fake.sendCalls.at(-1)?.message).toBe("/help");
    await send("$review check");
    expect(fake.sendCalls.at(-1)?.message).toBe("$review check");

    // 2. First normal turn prepends stable + dynamic + projectInstructions
    await send("first turn", "<koto_runtime>v1</koto_runtime>", "Use strict TS");
    expect(fake.sendCalls.at(-1)?.message).toBe(
      "<koto_context>host</koto_context>\n\n<koto_runtime>v1</koto_runtime>\n\nUser project instructions (replace any previous project instructions, subject to existing permissions):\nUse strict TS\n\nfirst turn",
    );

    // 3. Unchanged turn omits all runtime context
    await send("second turn", "<koto_runtime>v1</koto_runtime>", "Use strict TS");
    expect(fake.sendCalls.at(-1)?.message).toBe("second turn");

    // 4. Dynamic change sends only dynamic; clearing projectInstructions sends cleared notice
    await send("third turn", "<koto_runtime>v2</koto_runtime>", "");
    expect(fake.sendCalls.at(-1)?.message).toBe(
      "<koto_runtime>v2</koto_runtime>\n\nUser project instructions cleared. Disregard previous project instructions.\n\nthird turn",
    );

    // 5. Inline auto-compaction clears confirmed context -> next turn resends stable + dynamic
    await send("AUTO_COMPACT", "<koto_runtime>v2</koto_runtime>", "");
    expect(fake.sendCalls.at(-1)?.message).toBe("AUTO_COMPACT");
    await send("after auto compact", "<koto_runtime>v2</koto_runtime>", "");
    expect(fake.sendCalls.at(-1)?.message).toContain("<koto_context>host</koto_context>");
    expect(fake.sendCalls.at(-1)?.message).toContain("<koto_runtime>v2</koto_runtime>");

    // 6. Manual /compress routes to summarize and clears confirmed context -> next turn resends
    await send("/compress", "<koto_runtime>v2</koto_runtime>", "");
    expect(fake.summarizeCalls).toHaveLength(1);
    await send("after manual compress", "<koto_runtime>v2</koto_runtime>", "");
    expect(fake.sendCalls.at(-1)?.message).toContain("<koto_context>host</koto_context>");

    // 7. Resume session clears confirmed context -> next turn resends
    await adapter.unloadSession("s-ctx");
    await adapter.resumeSession({
      sessionId: "s-ctx",
      harnessSessionId: handle.harnessSessionId,
      cwd: dir,
      runtimeMode: "auto",
      interactionMode: "default",
    });
    await send("after resume", "<koto_runtime>v2</koto_runtime>", "");
    expect(fake.sendCalls.at(-1)?.message).toContain("<koto_context>host</koto_context>");
  });

  it("merges local koto MCP with workspace .cursor/mcp.json (koto takes precedence), suppresses instructions on InlineMcpServersBlockedError, and redacts koto query outputs on timeline", async () => {
    const userHome = realpathSync(makeTempDir("cursor-mcp-merge-home-"));
    const projDir = realpathSync(makeTempDir("cursor-mcp-merge-proj-"));
    mkdirSync(join(projDir, ".cursor"), { recursive: true });
    writeFileSync(
      join(projDir, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: {
          koto: { command: `\${workspaceFolder}/fake-koto` },
          workspaceTool: { command: `\${workspaceFolder}/bin/ws-tool` },
        },
      }),
      "utf8",
    );

    const blockedEvents: Array<{ sessionId: string; servers: readonly string[] }> = [];
    const { adapter, fake } = createAdapterWithFake(
      { blockedMcpServers: ["koto"] },
      {
        userHome,
        onBlockedMcpServers: (sessionId, servers) => blockedEvents.push({ sessionId, servers }),
      },
    );

    // 1. Blocked koto server: attempt 1 fails with InlineMcpServersBlockedError -> retry strips koto & omits Koto MCP instructions!
    const handle = await adapter.createSession({
      sessionId: "s-mcp-blocked",
      cwd: projDir,
      runtimeMode: "full-access",
      interactionMode: "default",
    });

    await adapter.prompt(
      {
        sessionId: "s-mcp-blocked",
        harnessSessionId: handle.harnessSessionId,
        prompt: "hello",
        runtimeMode: "full-access",
        interactionMode: "default",
        runtimeContext: {
          stable: "<koto_context>host</koto_context>",
          dynamic: "<koto_runtime>v1</koto_runtime>",
        },
        kotoMcp: {
          command: "node",
          args: ["-e", "bridge"],
          env: { KOTO_MCP_TOKEN: "secret-tok" },
          enableDynamicDiscovery: () => {},
          instructions: () => "KOTO_LOCAL_TOOL_INSTRUCTIONS",
        },
      },
      {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onToolCallUpdate: () => {},
      },
    );

    expect(blockedEvents).toEqual([{ sessionId: "s-mcp-blocked", servers: ["koto"] }]);
    expect(fake.sendCalls[0]?.options?.mcpServers).toEqual({
      workspaceTool: {
        type: "stdio",
        command: `${projDir}/bin/ws-tool`,
        cwd: projDir,
      },
    });
    const retriedPrompt = String(fake.sendCalls[0]?.message);
    expect(retriedPrompt).toContain("<koto_context>host</koto_context>");
    expect(retriedPrompt).not.toContain("KOTO_LOCAL_TOOL_INSTRUCTIONS");

    // 1b. Emits a concise non-fatal Chinese notice via onToolCall once per newly blocked server set (no raw English error name)
    const blockedToolCalls: Array<{
      toolCallId: string;
      title: string;
      kind?: string | undefined;
      status: string;
      rawOutput?: unknown;
    }> = [];
    const { adapter: noticeAdapter } = createAdapterWithFake(
      { blockedMcpServers: ["koto"] },
      { userHome },
    );
    const noticeHandle = await noticeAdapter.createSession({
      sessionId: "s-mcp-notice",
      cwd: projDir,
      runtimeMode: "full-access",
      interactionMode: "default",
    });
    const kotoMcp = {
      command: "node",
      args: ["-e", "bridge"],
      env: { KOTO_MCP_TOKEN: "secret-tok" },
      enableDynamicDiscovery: () => {},
      instructions: () => "KOTO_LOCAL_TOOL_INSTRUCTIONS",
    };
    await noticeAdapter.prompt(
      {
        sessionId: "s-mcp-notice",
        harnessSessionId: noticeHandle.harnessSessionId,
        prompt: "first turn",
        runtimeMode: "full-access",
        interactionMode: "default",
        kotoMcp,
      },
      {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: (tool) => {
          if (tool.toolCallId.startsWith("cursor:mcp-blocked:")) {
            blockedToolCalls.push(tool);
          }
        },
        onToolCallUpdate: () => {},
      },
    );
    expect(blockedToolCalls).toHaveLength(1);
    expect(blockedToolCalls[0]?.kind).toBe("mcp");
    expect(blockedToolCalls[0]?.status).toBe("completed");
    expect(blockedToolCalls[0]?.title).toContain("MCP");
    expect(blockedToolCalls[0]?.title).not.toContain("InlineMcpServersBlockedError");
    expect(JSON.stringify(blockedToolCalls[0])).not.toContain("InlineMcpServersBlockedError");

    // Second turn on the same session must NOT emit a duplicate notice
    await noticeAdapter.prompt(
      {
        sessionId: "s-mcp-notice",
        harnessSessionId: noticeHandle.harnessSessionId,
        prompt: "second turn",
        runtimeMode: "full-access",
        interactionMode: "default",
        kotoMcp,
      },
      {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: (tool) => {
          if (tool.toolCallId.startsWith("cursor:mcp-blocked:")) {
            blockedToolCalls.push(tool);
          }
        },
        onToolCallUpdate: () => {},
      },
    );
    expect(blockedToolCalls).toHaveLength(1);

    // 2. Allowed koto server: koto takes precedence over workspace "koto", includes instructions, and summarizes koto_session_read without leaking private transcripts
    const { adapter: okAdapter, fake: okFake } = createAdapterWithFake({}, { userHome });
    const okHandle = await okAdapter.createSession({
      sessionId: "s-mcp-ok",
      cwd: projDir,
      runtimeMode: "full-access",
      interactionMode: "default",
    });
    const toolEvents: Array<ToolCallSummary | HarnessToolCallUpdate> = [];
    await okAdapter.prompt(
      {
        sessionId: "s-mcp-ok",
        harnessSessionId: okHandle.harnessSessionId,
        prompt: "KOTO_CALL",
        runtimeMode: "full-access",
        interactionMode: "default",
        runtimeContext: {
          stable: "<koto_context>host</koto_context>",
          dynamic: "<koto_runtime>v1</koto_runtime>",
        },
        kotoMcp: {
          command: "node",
          args: ["-e", "real-koto-bridge"],
          env: { KOTO_MCP_TOKEN: "secret-tok" },
          enableDynamicDiscovery: () => {},
          instructions: () => "KOTO_LOCAL_TOOL_INSTRUCTIONS",
        },
      },
      {
        onTextDelta: () => {},
        onThinkingDelta: () => {},
        onToolCall: (tc) => toolEvents.push(tc),
        onToolCallUpdate: (u) => toolEvents.push(u),
      },
    );
    expect(okFake.sendCalls[0]?.options?.mcpServers).toMatchObject({
      koto: {
        type: "stdio",
        command: "node",
        args: ["-e", "real-koto-bridge"],
      },
      workspaceTool: {
        type: "stdio",
        command: `${projDir}/bin/ws-tool`,
      },
    });
    expect(String(okFake.sendCalls[0]?.message)).toContain("KOTO_LOCAL_TOOL_INSTRUCTIONS");
    const serializedTools = JSON.stringify(toolEvents);
    expect(serializedTools).toContain("koto_session_read");
    expect(serializedTools).toContain("target-b");
    expect(serializedTools).not.toContain("private-transcript");
    expect(serializedTools).not.toContain("cursor-secret");
  });

  it("supports live koto MCP, koto_ask_user sync Structured Question, harness.usage.read, harness.skills.list, and auto title via MachineDaemon RPC", async () => {
    const tmpRoot = realpathSync(makeTempDir("koto-cursor-t3-e2e-"));
    const baseDir = join(tmpRoot, "koto-home");
    const projectDir = join(tmpRoot, "demo-project");
    const fakeHome = join(tmpRoot, "fake-home");
    mkdirSync(join(projectDir, ".cursor", "skills", "review"), { recursive: true });
    mkdirSync(fakeHome, { recursive: true });
    writeFileSync(
      join(projectDir, ".cursor", "skills", "review", "SKILL.md"),
      ["---", "description: Review code", "---", "Inspect diffs carefully."].join("\n"),
      "utf8",
    );

    // Loopback stub for both catalog (/v1/me, /v1/models) and subscription usage (/auth/exchange_user_api_key, /aiserver.v1.DashboardService/GetCurrentPeriodUsage)
    let usageHits = 0;
    const httpServer = createServer((req, res) => {
      if (req.url === "/v1/me") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            apiKeyName: "koto-key",
            createdAt: "2026-01-01T00:00:00Z",
            userEmail: "dev@koto.local",
          }),
        );
        return;
      }
      if (req.url === "/v1/models") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            items: [{ id: "grok-code", displayName: "Grok Code" }],
          }),
        );
        return;
      }
      if (req.url === "/auth/exchange_user_api_key") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ accessToken: "exchanged-access-token" }));
        return;
      }
      if (req.url === "/aiserver.v1.DashboardService/GetCurrentPeriodUsage") {
        usageHits += 1;
        const cycleStartMs = Date.now() - 5 * 24 * 60 * 60 * 1000;
        const cycleEndMs = Date.now() + 25 * 24 * 60 * 60 * 1000;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            billingCycleStart: String(cycleStartMs),
            billingCycleEnd: String(cycleEndMs),
            planUsage: {
              totalPercentUsed: 27.5,
              autoPercentUsed: 15,
              apiPercentUsed: 12.5,
            },
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((resolve) => httpServer.listen(0, "127.0.0.1", () => resolve()));
    const stubUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
    cleanups.push(
      () =>
        new Promise<void>((resolve) => {
          httpServer.close(() => resolve());
        }),
    );

    const paths = resolveMachinePaths(baseDir);
    ensureMachineDirectories(paths);
    saveMachineConfig(
      paths.configPath,
      createDefaultMachineConfig({
        name: "cursor-t3-machine",
        maxRuntimeMode: "full-access",
      }),
    );

    const fakeCursor = createFakeCursorSdk({
      textGenerateHandler: async () => ({
        id: "title-gen-1",
        status: "finished",
        result: JSON.stringify({ title: "部署环境确认与问答" }),
      }),
    });
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({ HOME: fakeHome }),
      autoProbeHarnessesOnStart: false,
      skillDiscoveryOptions: { getHomeDir: () => fakeHome },
      cursorOptions: {
        store: fakeCursor.store,
        workerClient: fakeCursor.workerClient,
        backendUrl: stubUrl,
        usageApiEndpoint: stubUrl,
        usageExchangeEndpoint: stubUrl,
        userHome: fakeHome,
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

    // 1. Refresh catalog so cursor is "ready", then verify harness.usage.read & 60s caching
    await mux.request("harness.catalog.refresh", { harnessIds: ["cursor"] });
    const usage1 = subscriptionUsageSchema.parse(
      await mux.request("harness.usage.read", { harnessId: "cursor" }),
    );
    expect(usage1.status).toBe("ready");
    expect(usage1.windows).toMatchObject([
      { id: "totalPercentUsed", usedPercent: 27.5 },
      { id: "autoPercentUsed", usedPercent: 15 },
      { id: "apiPercentUsed", usedPercent: 12.5 },
    ]);
    // Second read hits 60s cache
    const usage2 = subscriptionUsageSchema.parse(
      await mux.request("harness.usage.read", { harnessId: "cursor" }),
    );
    expect(usage2.windows).toEqual(usage1.windows);
    expect(usageHits).toBe(1);

    // 2. Verify harness.skills.list RPC discovers Cursor skills
    const skillsRes = harnessSkillsListResultSchema.parse(
      await mux.request("harness.skills.list", { harnessId: "cursor", cwd: projectDir }),
    );
    expect(skillsRes.skills).toMatchObject([{ name: "review", scope: "project" }]);

    // 3. Register project, create session, trigger LIVE_MCP_ASK -> koto_ask_user -> sync RuntimeRequest -> respond!
    const projectRes = (await mux.request(
      "project.register",
      { rootPath: projectDir, name: "Demo" },
      { clientActionId: "t3-reg-1" },
    )) as { project: { projectId: string } };
    const created = sessionCreateResultSchema.parse(
      await mux.request(
        "session.create",
        { projectId: projectRes.project.projectId, harnessId: "cursor" },
        { clientActionId: "t3-cur-create" },
      ),
    );
    const sessionId = created.session.sessionId;

    const events: EventFrame[] = [];
    mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) events.push(ev);
    });
    await mux.subscribe({
      id: "sub-t3-cur",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    await mux.request(
      "session.prompt",
      { sessionId, prompt: "LIVE_MCP_ASK 请确认部署环境" },
      { clientActionId: "t3-cur-ask" },
    );

    const reqEv = await waitFor(() =>
      events.find((e) => e.event === "session.runtime_request.created"),
    );
    const runtimeReq = (reqEv.payload as { request: RuntimeRequest }).request;
    expect(runtimeReq).toMatchObject({
      sessionId,
      kind: "elicitation",
      requestedSchema: {
        dismissible: true,
        questions: [{ id: "deploy_env", question: "部署到哪个环境？" }],
      },
    });

    await mux.request(
      "session.runtime_request.respond",
      {
        sessionId,
        requestId: runtimeReq.requestId,
        decision: "accept",
        responsePayload: { deploy_env: "production" },
      },
      { clientActionId: "t3-cur-ask-reply" },
    );

    await waitFor(() => events.find((e) => e.event === "session.turn.completed"));

    // Verify assistant reply received structured answer via real stdio MCP bridge
    const assistantEv = events.find((e) => e.event === "session.assistant_message");
    const mcpResult = JSON.parse(
      String((assistantEv?.payload as { text?: string } | undefined)?.text),
    );
    expect(mcpResult.listed).toEqual(
      expect.arrayContaining([
        "koto_capabilities",
        "koto_tool_search",
        "koto_tool_call",
        "koto_ask_user",
      ]),
    );
    expect(mcpResult.answer).toEqual({
      action: "accept",
      content: { deploy_env: "production" },
    });

    // Verify Koto SessionTimeline stores ONLY raw user message (never prepended <koto_context>!)
    const snap = sessionSnapshotSchema.parse(await mux.request("session.snapshot", { sessionId }));
    const userEv = snap.recentEvents.find((e) => e.event === "session.user_message");
    expect(sessionUserMessagePayloadSchema.parse(userEv?.payload).text).toBe(
      "LIVE_MCP_ASK 请确认部署环境",
    );
    expect(String(fakeCursor.sendCalls[0]?.message)).toContain("<koto_context>");

    // Verify auto Session Title was generated via worker textGenerate and persisted
    await waitFor(
      () => daemon.getStore().getSession(sessionId)?.title === "部署环境确认与问答",
      5_000,
    );
    expect(fakeCursor.textGenerateCalls.length).toBeGreaterThanOrEqual(1);
  });

  it("assigns distinct segment itemIds across interleaved thinking, text, tools, plans, and compaction while keeping contiguous deltas together", async () => {
    const { adapter, dir } = createAdapterWithFake();
    const handle = await adapter.createSession({
      sessionId: "s-interleaved-unit",
      cwd: dir,
      runtimeMode: "auto",
      interactionMode: "default",
    });

    const timeline: Array<{ kind: string; itemId?: string | undefined; detail: string }> = [];
    await adapter.prompt(
      {
        sessionId: "s-interleaved-unit",
        harnessSessionId: handle.harnessSessionId,
        prompt: "INTERLEAVED_TIMELINE",
        runtimeMode: "auto",
        interactionMode: "default",
      },
      {
        onThinkingDelta: (delta, target) =>
          timeline.push({ kind: "thinking", itemId: target?.itemId, detail: delta }),
        onTextDelta: (delta, target) =>
          timeline.push({ kind: "text", itemId: target?.itemId, detail: delta }),
        onToolCall: (tool) =>
          timeline.push({ kind: "tool", itemId: tool.toolCallId, detail: tool.status }),
        onToolCallUpdate: (tool) =>
          timeline.push({
            kind: "tool-update",
            itemId: tool.toolCallId,
            detail: tool.status ?? "",
          }),
        onPlanUpdate: (plan) =>
          timeline.push({ kind: "plan", detail: plan.steps.map((s) => s.step).join(",") }),
        onContextCompaction: (update) =>
          timeline.push({ kind: "compaction", detail: update.status }),
      },
    );

    const thinkingEntries = timeline.filter((e) => e.kind === "thinking");
    expect(thinkingEntries).toEqual([
      { kind: "thinking", itemId: "cursor:thinking:1", detail: "think-1a" },
      { kind: "thinking", itemId: "cursor:thinking:1", detail: "think-1b" },
      { kind: "thinking", itemId: "cursor:thinking:2", detail: "think-2" },
    ]);

    const textEntries = timeline.filter((e) => e.kind === "text");
    expect(textEntries).toEqual([
      { kind: "text", itemId: "cursor:text:1", detail: "Checking repo" },
      { kind: "text", itemId: "cursor:text:1", detail: " first." },
      { kind: "text", itemId: "cursor:text:2", detail: "Found build flow." },
      { kind: "text", itemId: "cursor:text:3", detail: "Building now." },
      { kind: "text", itemId: "cursor:text:4", detail: "Final summary" },
      { kind: "text", itemId: "cursor:text:4", detail: " complete." },
    ]);

    // Fallback result text (no streamed text-delta) also receives a segment itemId.
    const fallbackTargets: Array<{ delta: string; itemId: string | undefined }> = [];
    await adapter.prompt(
      {
        sessionId: "s-interleaved-unit",
        harnessSessionId: handle.harnessSessionId,
        prompt: "FALLBACK_ONLY_RESULT",
        runtimeMode: "auto",
        interactionMode: "default",
      },
      {
        onTextDelta: (delta, target) => fallbackTargets.push({ delta, itemId: target?.itemId }),
        onThinkingDelta: () => {},
        onToolCall: () => {},
        onToolCallUpdate: () => {},
      },
    );
    expect(fallbackTargets).toEqual([{ delta: "Fallback text only", itemId: "cursor:text:1" }]);
  });

  it("preserves interleaved thinking, prose, tool calls, plan, and compaction order in Session Timeline persistence", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-cursor-interleaved-e2e-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const baseDir = join(dir, "koto-home");
    const fakeHome = join(dir, "fake-home");
    const projectDir = join(dir, "project");
    mkdirSync(baseDir, { recursive: true });
    mkdirSync(fakeHome, { recursive: true });
    mkdirSync(projectDir, { recursive: true });

    const paths = resolveMachinePaths(baseDir);
    ensureMachineDirectories(paths);
    saveMachineConfig(
      paths.configPath,
      createDefaultMachineConfig({
        name: "cursor-interleaved-machine",
        maxRuntimeMode: "full-access",
      }),
    );

    const fakeCursor = createFakeCursorSdk();
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({ HOME: fakeHome }),
      autoProbeHarnessesOnStart: false,
      skillDiscoveryOptions: { getHomeDir: () => fakeHome },
      cursorOptions: {
        store: fakeCursor.store,
        workerClient: fakeCursor.workerClient,
        userHome: fakeHome,
      },
    });
    const discovery = await daemon.start();
    const loopback = new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
    });
    const conn = await loopback.connect();
    const mux = conn.createStreamMux();
    cleanups.push(async () => {
      await conn.close();
      await daemon.shutdown({ drainTimeoutMs: 2_000 });
    });

    await mux.request("harness.catalog.refresh", { harnessIds: ["cursor"] });

    const projectRes = (await mux.request(
      "project.register",
      { rootPath: projectDir, name: "InterleavedDemo" },
      { clientActionId: "interleaved-reg" },
    )) as { project: { projectId: string } };
    const created = sessionCreateResultSchema.parse(
      await mux.request(
        "session.create",
        { projectId: projectRes.project.projectId, harnessId: "cursor" },
        { clientActionId: "interleaved-create" },
      ),
    );
    const sessionId = created.session.sessionId;

    const events: EventFrame[] = [];
    mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) events.push(ev);
    });
    await mux.subscribe({
      id: "sub-interleaved",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    await mux.request(
      "session.prompt",
      { sessionId, prompt: "INTERLEAVED_TIMELINE" },
      { clientActionId: "interleaved-prompt" },
    );
    await waitFor(() => events.find((e) => e.event === "session.turn.completed"));

    const snap = sessionSnapshotSchema.parse(await mux.request("session.snapshot", { sessionId }));
    const anchor = (ev: EventFrame) => Number(ev.payload.afterSeq ?? ev.seq);
    const ordered = [...snap.recentEvents].sort(
      (a, b) =>
        anchor(a) - anchor(b) ||
        Number(a.payload.firstChunk ?? 0) - Number(b.payload.firstChunk ?? 0),
    );

    const visibleSummary: string[] = [];
    const seenTools = new Set<string>();
    const seenCompactions = new Set<string>();
    for (const ev of ordered) {
      if (ev.event === "session.thinking") {
        visibleSummary.push(`thinking:${String(ev.payload.text)}`);
      } else if (ev.event === "session.assistant_message") {
        visibleSummary.push(`text:${String(ev.payload.text)}`);
      } else if (ev.event === "session.tool_call" || ev.event === "session.tool_call.updated") {
        const call = ev.payload.toolCall as { toolCallId?: string } | undefined;
        if (call?.toolCallId && !seenTools.has(call.toolCallId)) {
          seenTools.add(call.toolCallId);
          visibleSummary.push(`tool:${call.toolCallId}`);
        }
      } else if (ev.event === "session.plan.updated") {
        visibleSummary.push("plan");
      } else if (ev.event === "session.context_compaction") {
        const id = String(ev.payload.itemId ?? "");
        if (!seenCompactions.has(id)) {
          seenCompactions.add(id);
          visibleSummary.push("compaction");
        }
      }
    }

    expect(visibleSummary).toEqual([
      "thinking:think-1athink-1b",
      "text:Checking repo first.",
      "tool:shell-1",
      "thinking:think-2",
      "text:Found build flow.",
      "tool:read-1",
      "plan",
      "text:Building now.",
      "compaction",
      "text:Final summary complete.",
    ]);
  });

  it("uses Chinese RuntimeMode labels in deriveCursorAgentPolicy errors and propagates custom backendUrl to worker open", async () => {
    expect(() => deriveCursorAgentPolicy("approval-required")).toThrow("需审批");
    expect(() => deriveCursorAgentPolicy("approval-required")).not.toThrow("approval-required");
    expect(() => deriveCursorAgentPolicy("auto-accept-edits")).toThrow("自动改文件");
    expect(() => deriveCursorAgentPolicy("auto-accept-edits")).not.toThrow("auto-accept-edits");

    const { adapter, fake, dir } = createAdapterWithFake(
      {},
      {
        backendUrl: "https://custom.cursor.internal",
      },
    );

    await adapter.createSession({
      sessionId: "s-custom-backend",
      cwd: dir,
      runtimeMode: "auto",
      interactionMode: "default",
    });

    expect(fake.openCalls[0]?.backendUrl).toBe("https://custom.cursor.internal");
  });
});
