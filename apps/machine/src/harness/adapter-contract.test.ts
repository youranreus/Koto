import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type EventFrame,
  type HarnessId,
  type RuntimeMode,
  sessionCancelResultSchema,
  sessionCreateResultSchema,
  sessionDiffUpdatedPayloadSchema,
  sessionPlanUpdatedPayloadSchema,
  sessionPromptResultSchema,
  sessionRuntimeRequestCreatedPayloadSchema,
  sessionRuntimeRequestRespondResultSchema,
  sessionSnapshotSchema,
  sessionStrategyUpdateResultSchema,
  sessionTelemetryUpdatedPayloadSchema,
  sessionUserMessagePayloadSchema,
} from "@koto/protocol";
import {
  LocalLoopbackAdapter,
  type StreamMux,
  sessionChannel,
  type TransportConnection,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { saveMachineConfig } from "../config.ts";
import { MachineDaemon } from "../daemon.ts";
import { sanitizeAcpSpawnEnv } from "./acp-adapter.ts";
import type { HarnessAdapter } from "./adapter.ts";
import {
  ClaudeHarnessAdapter,
  createDefaultClaudeCapabilities,
  deriveClaudePermissionPolicy,
  mapDecisionToClaudePermissionResult,
} from "./claude-adapter.ts";
import { CodexHarnessAdapter, DEFAULT_CODEX_ARGS, deriveCodexPolicy } from "./codex-adapter.ts";
import { createFakeClaudeSdk } from "./fake-claude-sdk.ts";
import { createFakeCursorSdk } from "./fake-cursor-sdk.ts";
import { parseUnifiedDiffSummary } from "./unified-diff.ts";

const currentDir = dirname(fileURLToPath(import.meta.url));
const FAKE_ACP_SERVER = resolve(currentDir, "fake-acp-server.mjs");
const FAKE_CODEX_SERVER = resolve(currentDir, "fake-codex-server.mjs");

async function waitFor<T>(
  predicate: () => T | undefined | false,
  timeoutMs = 8000,
  intervalMs = 20,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = predicate();
    if (val) {
      return val;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

interface ContractTarget {
  readonly name: string;
  readonly harnessId: HarnessId;
  readonly supportsSteerTurn: boolean;
  readonly requestPermission: boolean;
  readonly canSwitchRuntimeMode: boolean;
  readonly supportedRuntimeModes: readonly RuntimeMode[];
}

const CONTRACT_TARGETS: readonly ContractTarget[] = [
  {
    name: "AcpHarnessAdapter (Fake ACP)",
    harnessId: "antigravity",
    supportsSteerTurn: false,
    requestPermission: true,
    canSwitchRuntimeMode: true,
    supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
  },
  {
    name: "CodexHarnessAdapter (Fake Codex app-server)",
    harnessId: "codex",
    supportsSteerTurn: true,
    requestPermission: true,
    canSwitchRuntimeMode: true,
    supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
  },
  {
    name: "ClaudeHarnessAdapter (Fake Claude Agent SDK)",
    harnessId: "claude",
    supportsSteerTurn: false,
    requestPermission: true,
    canSwitchRuntimeMode: true,
    supportedRuntimeModes: ["approval-required", "auto-accept-edits", "auto", "full-access"],
  },
  {
    name: "CursorHarnessAdapter (Fake Cursor SDK)",
    harnessId: "cursor",
    supportsSteerTurn: true,
    requestPermission: false,
    canSwitchRuntimeMode: false,
    supportedRuntimeModes: ["auto", "full-access"],
  },
];

describe("Cross-adapter HarnessAdapter contract conformance suite", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
  });

  async function connectClient(
    url: string,
    token: string,
  ): Promise<{ conn: TransportConnection; mux: StreamMux }> {
    const adapter = new LocalLoopbackAdapter({ url, token });
    const conn = await adapter.connect();
    const mux = conn.createStreamMux();
    return { conn, mux };
  }

  async function bootTestEnv(
    opts: {
      maxRuntimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
      mindMaxRuntimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
      projectMaxRuntimeMode?: "approval-required" | "auto-accept-edits" | "auto" | "full-access";
      idleUnloadMs?: number;
      summarizeError?: string;
      codexCompact?: "interrupt" | "stall";
    } = {},
  ) {
    const tmpRoot = mkdtempSync(join(tmpdir(), "koto-contract-"));
    const baseDir = join(tmpRoot, "koto-home");
    const projectDir = join(tmpRoot, "demo-project");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(projectDir, { recursive: true });
    const fakeClaude = createFakeClaudeSdk();
    const fakeCursor = createFakeCursorSdk(
      opts.summarizeError ? { summarizeError: opts.summarizeError } : {},
    );

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({}),
      sessionIdleUnloadMs: opts.idleUnloadMs ?? 60_000,
      streamThrottleIntervalMs: 10,
      acpOptions: {
        command: process.execPath,
        args: [FAKE_ACP_SERVER],
      },
      codexOptions: {
        command: process.execPath,
        ...(opts.codexCompact === "stall" ? { initTimeoutMs: 1500 } : {}),
        args: [FAKE_CODEX_SERVER, ...(opts.codexCompact ? [`--${opts.codexCompact}-compact`] : [])],
      },
      claudeOptions: {
        queryFn: fakeClaude.queryFn,
      },
      cursorOptions: {
        store: fakeCursor.store,
        workerClient: fakeCursor.workerClient,
      },
    });

    if (opts.maxRuntimeMode !== undefined || opts.mindMaxRuntimeMode !== undefined) {
      const { ensureMachineDirectories, resolveMachinePaths } = await import("../paths.ts");
      const { createDefaultMachineConfig } = await import("../config.ts");
      const paths = resolveMachinePaths(baseDir);
      ensureMachineDirectories(paths);
      const cfg = createDefaultMachineConfig({ name: "test-machine" });
      saveMachineConfig(paths.configPath, {
        ...cfg,
        ...(opts.maxRuntimeMode !== undefined ? { maxRuntimeMode: opts.maxRuntimeMode } : {}),
        ...(opts.mindMaxRuntimeMode !== undefined
          ? { mindMaxRuntimeMode: opts.mindMaxRuntimeMode }
          : {}),
      });
    }

    const discovery = await daemon.start();
    const { conn, mux } = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    cleanups.push(async () => {
      await conn.close();
      await daemon.shutdown({ drainTimeoutMs: 2_000 });
      rmSync(tmpRoot, { recursive: true, force: true });
    });

    const projectRes = (await mux.request(
      "project.register",
      {
        rootPath: projectDir,
        name: "Demo Project",
        ...(opts.projectMaxRuntimeMode !== undefined
          ? { maxRuntimeMode: opts.projectMaxRuntimeMode }
          : {}),
      },
      { clientActionId: `reg-${Date.now()}` },
    )) as { project: { projectId: string } };

    return {
      daemon,
      baseDir,
      discovery,
      fakeClaude,
      fakeCursor,
      mux,
      projectId: projectRes.project.projectId,
      subscribeSession: (sessionId: string) =>
        mux.subscribe({
          id: `sub-${sessionId}`,
          channel: sessionChannel(sessionId),
          epochId: discovery.epochId,
          afterSeq: 0,
        }),
    };
  }

  describe.each(CONTRACT_TARGETS)("$name", (target) => {
    it("retains distinct native plan revisions and explicit clears, ignoring child and missing data", async () => {
      const { mux, projectId, subscribeSession } = await bootTestEnv();
      const {
        session: { sessionId },
      } = sessionCreateResultSchema.parse(
        await mux.request(
          "session.create",
          { projectId, harnessId: target.harnessId },
          { clientActionId: "plan-create" },
        ),
      );
      const frames: EventFrame[] = [];
      mux.onEvent((e) => {
        if (e.channel === sessionChannel(sessionId)) frames.push(e);
      });
      await subscribeSession(sessionId);
      await mux.request(
        "session.prompt",
        { sessionId, prompt: "PLAN_NATIVE" },
        { clientActionId: "plan-prompt" },
      );
      await waitFor(() => frames.find((e) => e.event === "session.turn.completed"));
      const plans = frames
        .filter((e) => e.event === "session.plan.updated")
        .map((e) => sessionPlanUpdatedPayloadSchema.parse(e.payload));
      expect(plans.map((p) => p.steps)).toEqual([
        ...(target.harnessId === "antigravity" ? [[{ step: "整理", status: "in_progress" }]] : []),
        [{ step: "检查", status: "pending" }],
        [],
      ]);
      expect(plans[0]?.itemId).not.toBe(plans[1]?.itemId);
    });

    it("runs session lifecycle, streaming normalization, idle unload, and transparent resume", async () => {
      const { daemon, mux, projectId, subscribeSession } = await bootTestEnv();

      const createRaw = await mux.request(
        "session.create",
        {
          projectId,
          harnessId: target.harnessId,
          title: `Contract ${target.harnessId}`,
        },
        { clientActionId: `create-${target.harnessId}-1` },
      );
      const created = sessionCreateResultSchema.parse(createRaw);
      expect(created.session.harnessId).toBe(target.harnessId);
      expect(created.session.status).toBe("idle");
      expect(created.session.harnessLoaded).toBe(true);
      expect(created.session.capabilities.steerTurn).toBe(target.supportsSteerTurn);

      const sessionId = created.session.sessionId;
      const sessionEvents: EventFrame[] = [];
      mux.onEvent((ev) => {
        if (ev.channel === sessionChannel(sessionId)) {
          sessionEvents.push(ev);
        }
      });
      await subscribeSession(sessionId);

      const p1Raw = await mux.request(
        "session.prompt",
        { sessionId, prompt: "Hello contract" },
        { clientActionId: `prompt-${target.harnessId}-1` },
      );
      const p1 = sessionPromptResultSchema.parse(p1Raw);
      expect(p1.queued).toBe(false);

      await waitFor(() => sessionEvents.find((e) => e.event === "session.turn.completed"));
      expect(sessionEvents.some((e) => e.event === "session.thinking")).toBe(true);
      expect(sessionEvents.some((e) => e.event === "session.tool_call")).toBe(true);
      const assistantEv = sessionEvents.find((e) => e.event === "session.assistant_message");
      expect(assistantEv?.payload.text).toBe("Reply: Hello contract");

      // Unload idle session & verify transparent resume on next prompt
      const unloaded = await daemon
        .getSessionManager()
        .unloadIdleSession(sessionId, "idle_timeout");
      expect(unloaded).toBe(true);
      await waitFor(() => sessionEvents.find((e) => e.event === "session.harness.unloaded"));

      const p2Raw = await mux.request(
        "session.prompt",
        { sessionId, prompt: "After unload" },
        { clientActionId: `prompt-${target.harnessId}-2` },
      );
      sessionPromptResultSchema.parse(p2Raw);

      await waitFor(
        () => sessionEvents.filter((e) => e.event === "session.turn.completed").length >= 2,
      );
      expect(sessionEvents.some((e) => e.event === "session.harness.resumed")).toBe(true);
      const secondAssistant = sessionEvents
        .filter((e) => e.event === "session.assistant_message")
        .at(-1);
      expect(secondAssistant?.payload.text).toBe("[resumed] Reply: After unload");
    });

    it("uses default interaction and enforces the maxRuntimeMode hard ceiling", async () => {
      if (!target.canSwitchRuntimeMode) {
        const { mux, projectId } = await bootTestEnv({
          maxRuntimeMode: "full-access",
          projectMaxRuntimeMode: "auto",
        });

        // Attempt to exceed project ceiling ("auto") must be forbidden
        await expect(
          mux.request(
            "session.create",
            {
              projectId,
              harnessId: target.harnessId,
              runtimeMode: "full-access",
            },
            { clientActionId: `create-forbidden-${target.harnessId}` },
          ),
        ).rejects.toMatchObject({ code: "forbidden" });

        // Unsupported mode ("approval-required") must be rejected
        await expect(
          mux.request(
            "session.create",
            {
              projectId,
              harnessId: target.harnessId,
              runtimeMode: "approval-required",
            },
            { clientActionId: `create-unsupported-${target.harnessId}` },
          ),
        ).rejects.toMatchObject({ code: "invalid_request" });

        // Creating within ceiling succeeds at "auto"
        const created = sessionCreateResultSchema.parse(
          await mux.request(
            "session.create",
            {
              projectId,
              harnessId: target.harnessId,
              runtimeMode: "auto",
              interactionMode: "default",
            },
            { clientActionId: `create-ok-${target.harnessId}` },
          ),
        );
        expect(created.session.capabilities.canSwitchRuntimeMode).toBe(false);
        expect(created.session.capabilities.supportedRuntimeModes).toEqual(
          target.supportedRuntimeModes,
        );

        const updatedStrategy = sessionStrategyUpdateResultSchema.parse(
          await mux.request(
            "session.strategy.update",
            {
              sessionId: created.session.sessionId,
              interactionMode: "plan",
            },
            { clientActionId: `strat-plan-${target.harnessId}` },
          ),
        );
        expect(updatedStrategy.session.runtimeMode).toBe("auto");
        expect(updatedStrategy.session.interactionMode).toBe("default");

        // Mid-session runtimeMode switch must be rejected
        await expect(
          mux.request(
            "session.strategy.update",
            {
              sessionId: created.session.sessionId,
              runtimeMode: "full-access",
            },
            { clientActionId: `strat-exceed-${target.harnessId}` },
          ),
        ).rejects.toMatchObject({ code: "invalid_request" });
        return;
      }

      const { mux, projectId } = await bootTestEnv({
        maxRuntimeMode: "auto-accept-edits",
        projectMaxRuntimeMode: "approval-required",
      });

      // Attempt to exceed project ceiling ("approval-required") must be forbidden
      await expect(
        mux.request(
          "session.create",
          {
            projectId,
            harnessId: target.harnessId,
            runtimeMode: "auto-accept-edits",
          },
          { clientActionId: `create-forbidden-${target.harnessId}` },
        ),
      ).rejects.toMatchObject({ code: "forbidden" });

      // Creating within ceiling succeeds, and InteractionMode can toggle independently
      const created = sessionCreateResultSchema.parse(
        await mux.request(
          "session.create",
          {
            projectId,
            harnessId: target.harnessId,
            runtimeMode: "approval-required",
            interactionMode: "default",
          },
          { clientActionId: `create-ok-${target.harnessId}` },
        ),
      );

      const updatedStrategy = sessionStrategyUpdateResultSchema.parse(
        await mux.request(
          "session.strategy.update",
          {
            sessionId: created.session.sessionId,
            interactionMode: "plan",
          },
          { clientActionId: `strat-plan-${target.harnessId}` },
        ),
      );
      expect(updatedStrategy.session.runtimeMode).toBe("approval-required");
      expect(updatedStrategy.session.interactionMode).toBe("default");

      await expect(
        mux.request(
          "session.strategy.update",
          {
            sessionId: created.session.sessionId,
            runtimeMode: "full-access",
          },
          { clientActionId: `strat-exceed-${target.harnessId}` },
        ),
      ).rejects.toMatchObject({ code: "forbidden" });
    });

    it("suspends on Runtime Request and enforces atomic CAS across concurrent clients", async () => {
      const { discovery, mux, projectId, subscribeSession } = await bootTestEnv();

      const { conn: conn2, mux: mux2 } = await connectClient(
        discovery.wsUrl,
        discovery.loopbackToken,
      );
      cleanups.push(async () => {
        await conn2.close();
      });

      const created = sessionCreateResultSchema.parse(
        await mux.request(
          "session.create",
          { projectId, harnessId: target.harnessId },
          { clientActionId: `create-cas-${target.harnessId}` },
        ),
      );
      expect(created.session.capabilities.requestPermission).toBe(target.requestPermission);
      if (!target.requestPermission) {
        return;
      }
      const sessionId = created.session.sessionId;
      const sessionEvents: EventFrame[] = [];
      mux.onEvent((ev) => {
        if (ev.channel === sessionChannel(sessionId)) {
          sessionEvents.push(ev);
        }
      });
      await subscribeSession(sessionId);

      await mux.request(
        "session.prompt",
        { sessionId, prompt: "PERMISSION please" },
        { clientActionId: `prompt-perm-${target.harnessId}` },
      );

      const createdEv = await waitFor(() =>
        sessionEvents.find((e) => e.event === "session.runtime_request.created"),
      );
      const reqPayload = sessionRuntimeRequestCreatedPayloadSchema.parse(createdEv.payload);

      // Concurrent CAS race between two clients
      const [r1, r2] = await Promise.allSettled([
        mux.request(
          "session.runtime_request.respond",
          {
            sessionId,
            requestId: reqPayload.request.requestId,
            decision: "accept",
          },
          { clientActionId: `cas-win-${target.harnessId}` },
        ),
        mux2.request(
          "session.runtime_request.respond",
          {
            sessionId,
            requestId: reqPayload.request.requestId,
            decision: "decline",
          },
          { clientActionId: `cas-lose-${target.harnessId}` },
        ),
      ]);

      const fulfilled = [r1, r2].filter((r) => r.status === "fulfilled");
      const rejected = [r1, r2].filter((r) => r.status === "rejected");
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({
        code: "already_resolved",
      });

      const resolved = sessionRuntimeRequestRespondResultSchema.parse(
        (fulfilled[0] as PromiseFulfilledResult<unknown>).value,
      );
      expect(resolved.request.status).toBe("resolved");

      await waitFor(() => sessionEvents.find((e) => e.event === "session.turn.completed"));

      // Verify acceptForSession reuses rule on PERMISSION_TWICE without second prompt
      sessionEvents.length = 0;
      await mux.request(
        "session.prompt",
        { sessionId, prompt: "PERMISSION_TWICE please" },
        { clientActionId: `prompt-perm-twice-${target.harnessId}` },
      );
      const firstReqEv = await waitFor(() =>
        sessionEvents.find((e) => e.event === "session.runtime_request.created"),
      );
      const firstReq = sessionRuntimeRequestCreatedPayloadSchema.parse(firstReqEv.payload);
      await mux.request(
        "session.runtime_request.respond",
        {
          sessionId,
          requestId: firstReq.request.requestId,
          decision: "acceptForSession",
        },
        { clientActionId: `cas-session-rule-${target.harnessId}` },
      );
      await waitFor(() => sessionEvents.find((e) => e.event === "session.turn.completed"));
      const createdRequests = sessionEvents.filter(
        (e) => e.event === "session.runtime_request.created",
      );
      expect(createdRequests).toHaveLength(1);
    });

    it("handles active-turn input via native steerTurn or queue degradation per capabilities", async () => {
      const { mux, projectId, subscribeSession } = await bootTestEnv();

      const created = sessionCreateResultSchema.parse(
        await mux.request(
          "session.create",
          { projectId, harnessId: target.harnessId },
          { clientActionId: `create-steer-${target.harnessId}` },
        ),
      );
      const sessionId = created.session.sessionId;
      const sessionEvents: EventFrame[] = [];
      mux.onEvent((ev) => {
        if (ev.channel === sessionChannel(sessionId)) {
          sessionEvents.push(ev);
        }
      });
      await subscribeSession(sessionId);

      const first = sessionPromptResultSchema.parse(
        await mux.request(
          "session.prompt",
          { sessionId, prompt: "SLOW_STREAM initial" },
          { clientActionId: `slow-1-${target.harnessId}` },
        ),
      );
      expect(first.queued).toBe(false);

      // Wait until the turn is actively streaming
      await waitFor(() => sessionEvents.find((e) => e.event === "session.tool_call"));

      // Send mid-turn input
      const midTurn = sessionPromptResultSchema.parse(
        await mux.request(
          "session.prompt",
          { sessionId, prompt: "Adjust direction now" },
          { clientActionId: `mid-turn-${target.harnessId}` },
        ),
      );

      if (target.supportsSteerTurn) {
        // Codex: steered in place without queueing a second turn
        expect(midTurn.queued).toBe(false);
        expect(midTurn.steered).toBe(true);
        expect(midTurn.turn.turnId).toBe(first.turn.turnId);

        const steeredUserEv = await waitFor(() =>
          sessionEvents.find(
            (e) => e.event === "session.user_message" && e.payload.steered === true,
          ),
        );
        const parsedUser = sessionUserMessagePayloadSchema.parse(steeredUserEv.payload);
        expect(parsedUser.text).toBe("Adjust direction now");
        expect(parsedUser.steered).toBe(true);

        await waitFor(() => sessionEvents.find((e) => e.event === "session.turn.completed"));
        const assistantMsgs = sessionEvents.filter((e) => e.event === "session.assistant_message");
        expect(assistantMsgs).toHaveLength(1);
        expect(String(assistantMsgs[0]?.payload.text)).toContain("[steered: Adjust direction now]");
      } else {
        // ACP: degrades to "queue for next turn"
        expect(midTurn.queued).toBe(true);
        expect(midTurn.steered).toBeUndefined();
        expect(midTurn.turn.turnId).not.toBe(first.turn.turnId);

        await waitFor(
          () => sessionEvents.filter((e) => e.event === "session.turn.completed").length >= 2,
        );
        const assistantMsgs = sessionEvents.filter((e) => e.event === "session.assistant_message");
        expect(assistantMsgs).toHaveLength(2);
        expect(assistantMsgs[1]?.payload.text).toBe("Reply: Adjust direction now");
      }
    });

    it("lands in interrupted on crash and failed on turn error without silent replay", async () => {
      const { mux, projectId, subscribeSession } = await bootTestEnv();

      // 1. Crash -> interrupted
      const crashSession = sessionCreateResultSchema.parse(
        await mux.request(
          "session.create",
          { projectId, harnessId: target.harnessId },
          { clientActionId: `create-crash-${target.harnessId}` },
        ),
      );
      const crashEvents: EventFrame[] = [];
      mux.onEvent((ev) => {
        if (ev.channel === sessionChannel(crashSession.session.sessionId)) {
          crashEvents.push(ev);
        }
      });
      await subscribeSession(crashSession.session.sessionId);

      await mux.request(
        "session.prompt",
        { sessionId: crashSession.session.sessionId, prompt: "CRASH_NOW" },
        { clientActionId: `prompt-crash-${target.harnessId}` },
      );

      await waitFor(() => crashEvents.find((e) => e.event === "session.turn.interrupted"));
      const crashSnap = sessionSnapshotSchema.parse(
        await mux.request("session.snapshot", { sessionId: crashSession.session.sessionId }),
      );
      expect(crashSnap.session.status).toBe("interrupted");
      expect(crashSnap.session.harnessLoaded).toBe(false);
      // Verify no silent replay occurred
      expect(crashEvents.filter((e) => e.event === "session.turn.started")).toHaveLength(1);

      // 2. Turn failure -> failed
      const failSession = sessionCreateResultSchema.parse(
        await mux.request(
          "session.create",
          { projectId, harnessId: target.harnessId },
          { clientActionId: `create-fail-${target.harnessId}` },
        ),
      );
      const failEvents: EventFrame[] = [];
      mux.onEvent((ev) => {
        if (ev.channel === sessionChannel(failSession.session.sessionId)) {
          failEvents.push(ev);
        }
      });
      await subscribeSession(failSession.session.sessionId);

      await mux.request(
        "session.prompt",
        { sessionId: failSession.session.sessionId, prompt: "FAIL_TURN" },
        { clientActionId: `prompt-fail-${target.harnessId}` },
      );

      await waitFor(() => failEvents.find((e) => e.event === "session.turn.failed"));
      const failSnap = sessionSnapshotSchema.parse(
        await mux.request("session.snapshot", { sessionId: failSession.session.sessionId }),
      );
      expect(failSnap.session.status).toBe("failed");
      expect(failEvents.filter((e) => e.event === "session.turn.started")).toHaveLength(1);
    });
  });

  describe("runtime context", () => {
    const options = {
      sessionId: "runtime",
      cwd: process.cwd(),
      runtimeMode: "approval-required",
      interactionMode: "default",
      runtimeContext: { stable: "host", dynamic: "branch" },
    } as const;
    const callbacks = {
      onTextDelta() {},
      onThinkingDelta() {},
      onToolCall() {},
      onToolCallUpdate() {},
    };

    async function codex(...args: string[]) {
      const adapter = new CodexHarnessAdapter({
        command: process.execPath,
        args: [FAKE_CODEX_SERVER, ...args],
      });
      cleanups.push(async () => {
        await adapter.dispose();
      });
      const { harnessSessionId } = await adapter.createSession(options);
      return async (prompt = "ECHO_RUNTIME", dynamic = "branch", projectInstructions?: string) => {
        let output = "";
        await adapter.prompt(
          {
            ...options,
            harnessSessionId,
            prompt,
            runtimeContext: {
              stable: "host",
              dynamic,
              ...(projectInstructions === undefined ? {} : { projectInstructions }),
            },
          },
          {
            ...callbacks,
            onTextDelta(delta) {
              output += delta;
            },
          },
        );
        return JSON.parse(output);
      };
    }

    it("replaces project instructions in Codex additional context", async () => {
      const send = await codex();
      const first = await send(undefined, undefined, "  project  ");
      expect(first.additionalContext["koto.project"].value).toContain("  project  ");
      expect((await send(undefined, undefined, "  project  ")).additionalContext).toBeUndefined();
      expect(
        (await send(undefined, undefined, "")).additionalContext["koto.project"].value,
      ).toContain("cleared");
    });

    it("defers legacy text blocks for commands and refreshes after compaction", async () => {
      const send = await codex("--legacy");
      expect((await send("/ECHO_RUNTIME")).input).toHaveLength(1);
      const first = await send();
      expect(first.additionalContext).toBeUndefined();
      expect(first.input.map((block: { text: string }) => block.text)).toEqual([
        "ECHO_RUNTIME",
        "host",
        "branch",
      ]);
      expect((await send("ECHO_RUNTIME COMPACT")).input).toHaveLength(1);
      expect((await send()).input).toHaveLength(3);
      expect((await send("ECHO_RUNTIME", "new")).input).toHaveLength(2);
    });

    it("falls back only on explicit invalid additionalContext and propagates uncertain failures", async () => {
      const send = await codex();
      await expect(send("FAIL_TURN_START")).rejects.toThrow("Simulated turn/start failure");
      expect((await send("ECHO_RUNTIME REJECT_CONTEXT")).input).toHaveLength(3);
      expect((await send()).input).toHaveLength(1);
    });

    it("appends to the Claude preset once per process and refreshes only dynamic input", async () => {
      const sdk = createFakeClaudeSdk();
      const adapter = new ClaudeHarnessAdapter({ queryFn: sdk.queryFn });
      cleanups.push(async () => {
        await adapter.dispose();
      });
      adapter.configureRuntime({ cliArgs: ["--append-system-prompt", "personal", "--verbose"] });
      const { harnessSessionId } = await adapter.createSession(options);
      const send = (prompt: string, dynamic = "branch", projectInstructions?: string) =>
        adapter.prompt(
          {
            ...options,
            harnessSessionId,
            prompt,
            runtimeContext: {
              stable: "host",
              dynamic,
              ...(projectInstructions === undefined ? {} : { projectInstructions }),
            },
          },
          callbacks,
        );
      await send("/help");
      await send("start");
      await send("COMPACT");
      await send("again");
      await expect(send("FAIL_TURN", "other")).rejects.toThrow("Simulated");
      await send("retry");
      await send("changed", "next");
      await adapter.resumeSession({ ...options, harnessSessionId });
      await send("restored", "next");
      await send("instructions", "next", "  project  ");
      await send("repeat", "next", "  project  ");
      await send("clear", "next", "");
      expect(sdk.capturedOptions).toHaveLength(2);
      for (const config of sdk.capturedOptions) {
        expect(config.systemPrompt).toEqual({
          type: "preset",
          preset: "claude_code",
          append: "personal\n\nhost",
        });
        expect(config.extraArgs).toEqual({ verbose: null });
      }
      expect(sdk.receivedPrompts).toEqual([
        "/help",
        "start\nbranch",
        "COMPACT",
        "again\nbranch",
        "FAIL_TURN\nother",
        "retry\nbranch",
        "changed\nnext",
        "restored\nnext",
        expect.stringContaining("  project  "),
        "repeat",
        expect.stringContaining("cleared"),
      ]);
    });

    it("keeps Codex user input separate and replaces the complete context map on change", async () => {
      const send = await codex();
      const first = await send();
      expect(first.input).toEqual([{ type: "text", text: "ECHO_RUNTIME", text_elements: [] }]);
      expect(first.additionalContext).toEqual({
        "koto.host": { kind: "application", value: "host" },
        "koto.session": { kind: "application", value: "branch" },
      });
      expect((await send()).additionalContext).toBeUndefined();
      await expect(send("FAIL_TURN", "next")).rejects.toThrow("Simulated");
      expect((await send()).additionalContext).toEqual(first.additionalContext);
      expect((await send("ECHO_RUNTIME", "next")).additionalContext).toMatchObject({
        "koto.host": { value: "host" },
        "koto.session": { value: "next" },
      });
    });
  });

  describe("manual compaction", () => {
    async function observeSession(
      harnessId: HarnessId,
      options?: Parameters<typeof bootTestEnv>[0],
    ) {
      const { mux, projectId, subscribeSession, fakeCursor } = await bootTestEnv(options);
      const {
        session: { sessionId },
      } = sessionCreateResultSchema.parse(
        await mux.request("session.create", { projectId, harnessId }, { clientActionId: "create" }),
      );
      const events: EventFrame[] = [];
      mux.onEvent((e) => {
        if (e.channel === sessionChannel(sessionId)) events.push(e);
      });
      await subscribeSession(sessionId);
      return { mux, sessionId, events, fakeCursor };
    }

    it("does not fall back to a prompt on adapters that only report compaction events", async () => {
      const { mux, projectId } = await bootTestEnv();
      const { session } = sessionCreateResultSchema.parse(
        await mux.request(
          "session.create",
          { projectId, harnessId: "claude" },
          { clientActionId: "create" },
        ),
      );
      expect(session.capabilities.compactContext).toBeFalsy();
      const { sessionId } = session;
      await expect(
        mux.request("session.compact", { sessionId }, { clientActionId: "compact" }),
      ).rejects.toMatchObject({ code: "invalid_request" });
      expect(await mux.request("session.get", { sessionId })).toMatchObject({
        session: { sessionSeq: session.sessionSeq, status: "idle" },
        queuedTurns: [],
      });
    });
    it("rejects a compact request after the session became busy without steering, interrupting or queuing", async () => {
      const { mux, sessionId, events } = await observeSession("codex");
      await mux.request(
        "session.prompt",
        { sessionId, prompt: "SLOW_STREAM initial" },
        { clientActionId: "initial" },
      );
      await expect(
        mux.request("session.compact", { sessionId }, { clientActionId: "compact" }),
      ).rejects.toMatchObject({ code: "conflict" });
      await waitFor(() => events.find((e) => e.event === "session.turn.completed"));
      expect(
        events.filter((e) =>
          ["session.turn.queued", "session.context_compaction", "session.turn.cancelled"].includes(
            e.event,
          ),
        ),
      ).toEqual([]);
      expect(events.filter((e) => e.event === "session.user_message")).toHaveLength(1);
    });

    it("fails instead of leaving an acknowledged compact request running without a native turn", async () => {
      const { mux, sessionId, events } = await observeSession("codex", { codexCompact: "stall" });
      await mux.request("session.compact", { sessionId }, { clientActionId: "compact" });
      await waitFor(() => events.find((e) => e.event === "session.turn.failed"), 3000);
      expect(
        events.filter((e) => e.event === "session.context_compaction").map((e) => e.payload.status),
      ).toEqual(["running", "failed"]);
    });

    it("ignores stale completions and reports interruption of the bound Codex turn", async () => {
      const { mux, sessionId, events } = await observeSession("codex", {
        codexCompact: "interrupt",
      });
      await mux.request("session.compact", { sessionId }, { clientActionId: "compact" });
      await waitFor(() =>
        events.find(
          (e) => e.event === "session.context_compaction" && e.payload.status !== "running",
        ),
      );
      expect(
        events.filter((e) => e.event === "session.context_compaction").map((e) => e.payload.status),
      ).toEqual(["running", "interrupted"]);
    });

    it("restores native capability on existing Codex sessions after upgrade", async () => {
      const { mux, projectId, daemon, baseDir } = await bootTestEnv();
      const { session } = sessionCreateResultSchema.parse(
        await mux.request(
          "session.create",
          { projectId, harnessId: "codex" },
          { clientActionId: "create" },
        ),
      );
      const { sessionId, capabilities } = session;
      delete capabilities.compactContext;
      daemon.getStore().updateSession(sessionId, { capabilities });
      await daemon.shutdown();
      const restarted = new MachineDaemon({
        baseDir,
        port: 0,
        shellCapturer: async () => ({}),
        codexOptions: { command: process.execPath, args: [FAKE_CODEX_SERVER] },
      });
      const discovery = await restarted.start();
      const reader = await connectClient(discovery.wsUrl, discovery.loopbackToken);
      try {
        expect(await reader.mux.request("session.get", { sessionId })).toMatchObject({
          session: { capabilities: { compactContext: true } },
        });
        expect(
          await reader.mux.request(
            "session.compact",
            { sessionId },
            { clientActionId: "new-compact" },
          ),
        ).toEqual({ accepted: true });
      } finally {
        await reader.conn.close();
        await restarted.shutdown();
      }
    });

    it("captures context usage before and after a native compact turn, including late usage", async () => {
      const { mux, sessionId, events } = await observeSession("codex");
      await mux.request(
        "session.prompt",
        { sessionId, prompt: "RICH_EVENTS" },
        { clientActionId: "rich" },
      );
      await waitFor(() => events.find((e) => e.event === "session.turn.completed"));
      await mux.request("session.compact", { sessionId }, { clientActionId: "compact" });
      await waitFor(() => events.filter((e) => e.event === "session.turn.completed").length === 2);
      const items = events
        .filter((e) => e.event === "session.context_compaction")
        .map((e) => e.payload);
      expect(items.at(-1)).toMatchObject({
        status: "completed",
        beforeTokens: 3400,
        afterTokens: 720,
      });
    });

    it("settles a failed Grok Build summary on the original running item", async () => {
      const { mux, sessionId, events } = await observeSession("cursor", {
        summarizeError: "failure",
      });
      await mux.request("session.compact", { sessionId }, { clientActionId: "compact" });
      await waitFor(() => events.find((e) => e.event === "session.turn.failed"));
      const items = events
        .filter((e) => e.event === "session.context_compaction")
        .map((e) => e.payload);
      expect(items.map((i) => i.status)).toEqual(["running", "failed"]);
      expect(items[1]?.itemId).toBe(items[0]?.itemId);
    });

    it("invokes Grok Build summarize directly without sending text", async () => {
      const { mux, sessionId, events, fakeCursor } = await observeSession("cursor");
      await mux.request("session.compact", { sessionId }, { clientActionId: "compact" });
      await waitFor(() => events.find((e) => e.event === "session.turn.completed"));
      expect(fakeCursor.summarizeCalls).toHaveLength(1);
      expect(fakeCursor.sendCalls).toHaveLength(0);
      expect(
        events.filter((e) => e.event === "session.context_compaction").map((e) => e.payload.status),
      ).toEqual(["running", "completed"]);
    });

    it("keeps one Codex timeline item across duplicate notifications and replay without a user message", async () => {
      const { mux, projectId, discovery } = await bootTestEnv();
      const { session } = sessionCreateResultSchema.parse(
        await mux.request(
          "session.create",
          { projectId, harnessId: "codex" },
          { clientActionId: "create" },
        ),
      );
      const { sessionId } = session;
      const action = { clientActionId: "compact" };
      expect(await mux.request("session.compact", { sessionId }, action)).toEqual({
        accepted: true,
      });
      expect(session.capabilities.compactContext).toBe(true);
      expect(await mux.request("session.compact", { sessionId }, action)).toEqual({
        accepted: true,
      });
      const reader = await connectClient(discovery.wsUrl, discovery.loopbackToken);
      try {
        const events: EventFrame[] = [];
        reader.mux.onEvent((ev) => {
          if (ev.channel === sessionChannel(sessionId)) events.push(ev);
        });
        await reader.mux.subscribe({
          id: "replay",
          channel: sessionChannel(sessionId),
          epochId: discovery.epochId,
          afterSeq: 0,
        });
        await waitFor(() => events.find((e) => e.event === "session.turn.completed"));
        const items = events
          .filter((e) => e.event === "session.context_compaction")
          .map((e) => e.payload);
        expect(items.map((i) => i.status)).toEqual(["running", "completed"]);
        expect(items[0]).toMatchObject({ trigger: "manual" });
        expect(items[1]).toMatchObject({ trigger: "manual", itemId: items[0]?.itemId });
        expect(
          events.some(
            (e) => e.event === "session.user_message" || e.event === "session.turn.queued",
          ),
        ).toBe(false);
      } finally {
        await reader.conn.close();
      }
    });
  });

  describe("CodexHarnessAdapter native rich events & approval policies", () => {
    it("streams turn/plan/updated, turn/diff/updated, and token/quota telemetry as normalized session events", async () => {
      const { mux, projectId, subscribeSession } = await bootTestEnv();

      await mux.request("harness.catalog.refresh", { harnessIds: ["codex"] });
      const created = sessionCreateResultSchema.parse(
        await mux.request(
          "session.create",
          { projectId, harnessId: "codex" },
          { clientActionId: "create-codex-rich" },
        ),
      );
      const sessionId = created.session.sessionId;
      const sessionEvents: EventFrame[] = [];
      mux.onEvent((ev) => {
        if (ev.channel === sessionChannel(sessionId)) {
          sessionEvents.push(ev);
        }
      });
      await subscribeSession(sessionId);

      await mux.request(
        "session.prompt",
        { sessionId, prompt: "RICH_EVENTS" },
        { clientActionId: "prompt-codex-rich" },
      );

      await waitFor(() => sessionEvents.find((e) => e.event === "session.turn.completed"));

      const plans = sessionEvents.filter((e) => e.event === "session.plan.updated");
      expect(
        plans.map((e) => sessionPlanUpdatedPayloadSchema.parse(e.payload).explanation),
      ).toEqual(["early", "Executing Codex plan"]);
      const planEv = plans.at(-1);
      expect(planEv).toBeDefined();
      const plan = sessionPlanUpdatedPayloadSchema.parse(planEv?.payload);
      expect(plan.explanation).toBe("Executing Codex plan");
      expect(plan.steps).toEqual([
        { step: "Inspect codebase", status: "completed" },
        { step: "Implement adapter", status: "in_progress" },
        { step: "Run tests", status: "pending" },
      ]);

      const diffEv = sessionEvents.find((e) => e.event === "session.diff.updated");
      expect(diffEv).toBeDefined();
      const diff = sessionDiffUpdatedPayloadSchema.parse(diffEv?.payload);
      expect(diff.diffHash).toMatch(/^[0-9a-f]{64}$/);
      expect(diff.files).toEqual([
        { path: "src/codex.ts", status: "added", additions: 2, deletions: 0 },
        { path: "src/app.ts", status: "modified", additions: 1, deletions: 1 },
      ]);
      expect(diff.totalAdditions).toBe(3);
      expect(diff.totalDeletions).toBe(1);

      const telemetryEvs = sessionEvents.filter((e) => e.event === "session.telemetry.updated");
      expect(telemetryEvs.length).toBeGreaterThanOrEqual(2);
      const parsedTelemetry = telemetryEvs.map((e) =>
        sessionTelemetryUpdatedPayloadSchema.parse(e.payload),
      );
      const tokenEvent = parsedTelemetry.find((t) => t.tokenUsage !== undefined);
      expect(tokenEvent?.tokenUsage).toMatchObject({
        scope: "session",
        totalTokens: 5400,
        sessionTokens: 5400,
        turnTokens: 5400,
      });
      expect(tokenEvent?.tokenUsage?.contextTokens).toBe(3400);
      expect(tokenEvent?.tokenUsage?.modelContextWindow).toBe(200000);

      const quotaEvent = parsedTelemetry.find((t) => t.quota !== undefined);
      expect(quotaEvent?.quota?.limitId).toBe("codex-pro");
      expect(quotaEvent?.quota?.primary?.usedPercent).toBe(18.5);
      expect(
        await mux.request("harness.usage.read", { harnessId: "codex", cacheOnly: true }),
      ).toMatchObject({
        status: "ready",
        windows: expect.arrayContaining([expect.objectContaining({ usedPercent: 18.5 })]),
      });
    });

    it("auto-accepts fileChange approvals in auto-accept-edits mode and suspends in approval-required", async () => {
      const { mux, projectId, subscribeSession } = await bootTestEnv({
        maxRuntimeMode: "auto-accept-edits",
      });

      const autoEditSession = sessionCreateResultSchema.parse(
        await mux.request(
          "session.create",
          {
            projectId,
            harnessId: "codex",
            runtimeMode: "auto-accept-edits",
          },
          { clientActionId: "create-codex-auto-edit" },
        ),
      );
      const events: EventFrame[] = [];
      mux.onEvent((ev) => {
        if (ev.channel === sessionChannel(autoEditSession.session.sessionId)) {
          events.push(ev);
        }
      });
      await subscribeSession(autoEditSession.session.sessionId);

      await mux.request(
        "session.prompt",
        { sessionId: autoEditSession.session.sessionId, prompt: "FILE_APPROVAL" },
        { clientActionId: "prompt-codex-file-auto" },
      );

      await waitFor(() => events.find((e) => e.event === "session.turn.completed"));
      expect(events.some((e) => e.event === "session.runtime_request.created")).toBe(false);
      const assistant = events.find((e) => e.event === "session.assistant_message");
      expect(assistant?.payload.text).toBe("FILE_APPROVAL=accept");

      const { sessionId } = autoEditSession.session;
      await mux.request(
        "session.strategy.update",
        { sessionId, runtimeMode: "approval-required" },
        { clientActionId: "strat-codex-approval" },
      );
      events.length = 0;
      await mux.request(
        "session.prompt",
        { sessionId, prompt: "FILE_APPROVAL" },
        { clientActionId: "prompt-codex-file-decline" },
      );
      const pending = await waitFor(() =>
        events.find((e) => e.event === "session.runtime_request.created"),
      );
      const { request } = sessionRuntimeRequestCreatedPayloadSchema.parse(pending.payload);
      expect(events.some((e) => e.event === "session.turn.completed")).toBe(false);
      await mux.request(
        "session.runtime_request.respond",
        { sessionId, requestId: request.requestId, decision: "decline" },
        { clientActionId: "resp-codex-decline" },
      );
      await waitFor(() => events.find((e) => e.event === "session.turn.completed"));
      expect(events.find((e) => e.event === "session.assistant_message")?.payload.text).toBe(
        "FILE_APPROVAL=decline",
      );
    });

    it("parses unified diffs deterministically with rename and delete support", () => {
      const sample = [
        "diff --git a/old.ts b/new.ts",
        "rename from old.ts",
        "rename to new.ts",
        "--- a/old.ts",
        "+++ b/new.ts",
        "@@ -1 +1 @@",
        "-old",
        "+new",
        "diff --git a/removed.ts b/removed.ts",
        "deleted file mode 100644",
        "--- a/removed.ts",
        "+++ /dev/null",
        "@@ -1,2 +0,0 @@",
        "-line1",
        "-line2",
      ].join("\n");

      const summary = parseUnifiedDiffSummary(sample);
      expect(summary.files).toEqual([
        { path: "new.ts", previousPath: "old.ts", status: "renamed", additions: 1, deletions: 1 },
        { path: "removed.ts", status: "deleted", additions: 0, deletions: 2 },
      ]);
      expect(summary.totalAdditions).toBe(1);
      expect(summary.totalDeletions).toBe(3);
      expect(summary.diffHash).toBe(parseUnifiedDiffSummary(sample).diffHash);
    });

    it("uses valid default CLI args without --stdio", () => {
      expect(DEFAULT_CODEX_ARGS).toEqual(["app-server"]);
      expect(DEFAULT_CODEX_ARGS).not.toContain("--stdio");
    });

    it("enforces a read-only sandbox for approval-required and for plans even under full-access", () => {
      const planFullAccess = deriveCodexPolicy("full-access", "plan", "/repo");
      expect(planFullAccess).toEqual({
        approvalPolicy: "on-request",
        sandboxMode: "read-only",
        sandboxPolicy: { type: "readOnly", networkAccess: false },
      });

      const defaultFullAccess = deriveCodexPolicy("full-access", "default", "/repo");
      expect(defaultFullAccess).toEqual({
        approvalPolicy: "never",
        sandboxMode: "danger-full-access",
        sandboxPolicy: { type: "dangerFullAccess" },
      });

      const defaultApproval = deriveCodexPolicy("approval-required", "default", "/repo");
      expect(defaultApproval).toEqual({
        approvalPolicy: "on-request",
        sandboxMode: "read-only",
        sandboxPolicy: { type: "readOnly", networkAccess: false },
      });

      expect(deriveCodexPolicy("auto-accept-edits", "default", "/repo")).toEqual({
        approvalPolicy: "on-request",
        sandboxMode: "workspace-write",
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: ["/repo"],
          networkAccess: false,
          excludeTmpdirEnvVar: false,
          excludeSlashTmp: false,
        },
      });
    });

    it("awaits in-flight turn/start (and resumeSession) when steering immediately", async () => {
      const { daemon, mux, projectId, subscribeSession } = await bootTestEnv();

      const created = sessionCreateResultSchema.parse(
        await mux.request(
          "session.create",
          { projectId, harnessId: "codex" },
          { clientActionId: "create-codex-steer-race" },
        ),
      );
      const sessionId = created.session.sessionId;
      const sessionEvents: EventFrame[] = [];
      mux.onEvent((ev) => {
        if (ev.channel === sessionChannel(sessionId)) {
          sessionEvents.push(ev);
        }
      });
      await subscribeSession(sessionId);

      // Unload session first so the first prompt also has to run resumeSession before turn/start
      const unloaded = await daemon
        .getSessionManager()
        .unloadIdleSession(sessionId, "idle_timeout");
      expect(unloaded).toBe(true);

      // Send first prompt (triggers resumeSession + delayed turn/start + SLOW_STREAM)
      const first = sessionPromptResultSchema.parse(
        await mux.request(
          "session.prompt",
          { sessionId, prompt: "DELAY_TURN_START SLOW_STREAM initial" },
          { clientActionId: "prompt-codex-race-1" },
        ),
      );
      expect(first.queued).toBe(false);

      // Immediately send a second prompt while resumeSession & turn/start are still in flight
      const midTurn = sessionPromptResultSchema.parse(
        await mux.request(
          "session.prompt",
          {
            sessionId,
            prompt: "Early steer during startup",
            deliveryMode: "steer",
            expectedTurnId: first.turn.turnId,
          },
          { clientActionId: "prompt-codex-race-2" },
        ),
      );
      expect(midTurn.queued).toBe(false);
      expect(midTurn.steered).toBe(true);
      expect(midTurn.turn.turnId).toBe(first.turn.turnId);

      await waitFor(() => sessionEvents.find((e) => e.event === "session.turn.completed"));
      const assistantMsgs = sessionEvents.filter((e) => e.event === "session.assistant_message");
      expect(assistantMsgs).toHaveLength(1);
      expect(String(assistantMsgs[0]?.payload.text)).toContain(
        "[steered: Early steer during startup]",
      );
    });

    it("fails steerTurn cleanly if in-flight turn/start fails", async () => {
      const adapter = new CodexHarnessAdapter({
        command: process.execPath,
        args: [FAKE_CODEX_SERVER],
      });
      cleanups.push(async () => {
        await adapter.dispose();
      });

      const handle = await adapter.createSession({
        sessionId: "sess-fail-start",
        cwd: process.cwd(),
        runtimeMode: "approval-required",
        interactionMode: "default",
      });

      const promptPromise = adapter.prompt(
        {
          sessionId: "sess-fail-start",
          harnessSessionId: handle.harnessSessionId,
          prompt: "FAIL_TURN_START",
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        {
          onTextDelta: () => {},
          onThinkingDelta: () => {},
          onToolCall: () => {},
          onToolCallUpdate: () => {},
        },
      );

      // Immediately attempt to steer while turn/start is in flight
      const steerPromise = adapter.steerTurn(
        "sess-fail-start",
        handle.harnessSessionId,
        "Should fail cleanly",
      );

      await expect(promptPromise).rejects.toThrow("Simulated turn/start failure");
      await expect(steerPromise).rejects.toThrow("No active Codex turn to steer");
    });
  });

  describe("ClaudeHarnessAdapter native SDK integration, interrupt, policy & capabilities", () => {
    it("restores successful Claude task results across turns and clears completed plans only on next start", async () => {
      const { mux, projectId, subscribeSession } = await bootTestEnv();
      const {
        session: { sessionId },
      } = sessionCreateResultSchema.parse(
        await mux.request(
          "session.create",
          { projectId, harnessId: "claude" },
          { clientActionId: "create-plan" },
        ),
      );
      const frames: EventFrame[] = [];
      mux.onEvent((e) => {
        if (e.channel === sessionChannel(sessionId)) frames.push(e);
      });
      await subscribeSession(sessionId);
      async function prompt(prompt: string) {
        frames.length = 0;
        await mux.request("session.prompt", { sessionId, prompt }, { clientActionId: prompt });
        await waitFor(() => frames.find((e) => e.event === "session.turn.completed"));
        return sessionSnapshotSchema.parse(await mux.request("session.snapshot", { sessionId }))
          .plan?.steps;
      }
      expect(await prompt("TASK_CREATE")).toMatchObject([{ step: "开发", status: "pending" }]);
      expect(await prompt("TASK_LIST")).toMatchObject([{ step: "编写", status: "in_progress" }]);
      expect(await prompt("TASK_UPDATE")).toMatchObject([{ step: "编写", status: "completed" }]);
      expect(await prompt("next")).toBeUndefined();
    });

    it("declares accurate v1.0 Claude capabilities without external CLI session scanning or steerTurn", () => {
      const caps = createDefaultClaudeCapabilities();
      expect(caps).toEqual({
        resumeSession: true,
        loadSession: false,
        listSessions: false,
        cancelTurn: true,
        steerTurn: false,
        requestPermission: true,
        thinkingStream: true,
        planStream: true,
        diffStream: false,
        imageInput: true,
        embeddedContext: true,
        rewindCheckpoint: false,
      });

      const adapter: HarnessAdapter = new ClaudeHarnessAdapter({
        queryFn: createFakeClaudeSdk().queryFn,
      });
      expect(adapter.steerTurn).toBeUndefined();
      expect(adapter.listSessions).toBeUndefined();
    });

    it("enforces orthogonal Claude permissionMode mapping with plan overriding full-access", () => {
      expect(deriveClaudePermissionPolicy("full-access", "plan")).toEqual({
        permissionMode: "plan",
        allowDangerouslySkipPermissions: false,
      });
      expect(deriveClaudePermissionPolicy("approval-required", "default")).toEqual({
        permissionMode: "default",
        allowDangerouslySkipPermissions: false,
      });
      expect(deriveClaudePermissionPolicy("auto-accept-edits", "default")).toEqual({
        permissionMode: "acceptEdits",
        allowDangerouslySkipPermissions: false,
      });
      expect(deriveClaudePermissionPolicy("auto", "default")).toEqual({
        permissionMode: "auto",
        allowDangerouslySkipPermissions: false,
      });
      expect(deriveClaudePermissionPolicy("full-access", "default")).toEqual({
        permissionMode: "bypassPermissions",
        allowDangerouslySkipPermissions: true,
      });
    });

    it("cancels an active Claude turn promptly via Query.interrupt()", async () => {
      const { fakeClaude, mux, projectId, subscribeSession } = await bootTestEnv();

      const created = sessionCreateResultSchema.parse(
        await mux.request(
          "session.create",
          { projectId, harnessId: "claude" },
          { clientActionId: "create-claude-cancel" },
        ),
      );
      const sessionId = created.session.sessionId;
      const sessionEvents: EventFrame[] = [];
      mux.onEvent((ev) => {
        if (ev.channel === sessionChannel(sessionId)) {
          sessionEvents.push(ev);
        }
      });
      await subscribeSession(sessionId);

      await mux.request(
        "session.prompt",
        { sessionId, prompt: "SLOW_STREAM cancel me" },
        { clientActionId: "prompt-claude-cancel" },
      );

      await waitFor(() => sessionEvents.find((e) => e.event === "session.tool_call"));

      const cancelRes = sessionCancelResultSchema.parse(
        await mux.request(
          "session.cancel",
          { sessionId },
          { clientActionId: "cancel-claude-turn" },
        ),
      );
      expect(cancelRes.cancelled).toBe(true);

      await waitFor(() => sessionEvents.find((e) => e.event === "session.turn.cancelled"));
      expect(fakeClaude.interruptCalls.length).toBeGreaterThanOrEqual(1);
    });

    it("enforces mindMaxRuntimeMode ceiling and maps acceptEdits/decline cleanly", async () => {
      const { mux, projectId, subscribeSession } = await bootTestEnv({
        maxRuntimeMode: "auto-accept-edits",
        mindMaxRuntimeMode: "approval-required",
      });

      // Mind-origin session exceeding mindMaxRuntimeMode must be forbidden
      await expect(
        mux.request(
          "session.create",
          {
            projectId,
            harnessId: "claude",
            origin: "mind",
            runtimeMode: "auto-accept-edits",
          },
          { clientActionId: "create-claude-mind-forbidden" },
        ),
      ).rejects.toMatchObject({ code: "forbidden" });

      // User-origin session with auto-accept-edits auto-approves FILE_APPROVAL
      const autoEditSession = sessionCreateResultSchema.parse(
        await mux.request(
          "session.create",
          {
            projectId,
            harnessId: "claude",
            runtimeMode: "auto-accept-edits",
          },
          { clientActionId: "create-claude-auto-edit" },
        ),
      );
      const events: EventFrame[] = [];
      mux.onEvent((ev) => {
        if (ev.channel === sessionChannel(autoEditSession.session.sessionId)) {
          events.push(ev);
        }
      });
      await subscribeSession(autoEditSession.session.sessionId);

      await mux.request(
        "session.prompt",
        { sessionId: autoEditSession.session.sessionId, prompt: "FILE_APPROVAL" },
        { clientActionId: "prompt-claude-file-auto" },
      );

      await waitFor(() => events.find((e) => e.event === "session.turn.completed"));
      expect(events.some((e) => e.event === "session.runtime_request.created")).toBe(false);
      const assistant = events.find((e) => e.event === "session.assistant_message");
      expect(assistant?.payload.text).toBe("FILE_APPROVAL=allow");

      // Switching strategy to approval-required triggers canUseTool -> Runtime Request -> decline
      await mux.request(
        "session.strategy.update",
        {
          sessionId: autoEditSession.session.sessionId,
          runtimeMode: "approval-required",
        },
        { clientActionId: "strat-claude-approval" },
      );
      events.length = 0;

      await mux.request(
        "session.prompt",
        { sessionId: autoEditSession.session.sessionId, prompt: "FILE_APPROVAL" },
        { clientActionId: "prompt-claude-file-decline" },
      );
      const reqEv = await waitFor(() =>
        events.find((e) => e.event === "session.runtime_request.created"),
      );
      const req = sessionRuntimeRequestCreatedPayloadSchema.parse(reqEv.payload);
      await mux.request(
        "session.runtime_request.respond",
        {
          sessionId: autoEditSession.session.sessionId,
          requestId: req.request.requestId,
          decision: "decline",
        },
        { clientActionId: "resp-claude-decline" },
      );
      await waitFor(() => events.find((e) => e.event === "session.turn.completed"));
      const declinedAssistant = events.find((e) => e.event === "session.assistant_message");
      expect(declinedAssistant?.payload.text).toBe("FILE_APPROVAL=deny");
    });

    it("recycles session via resume when setPermissionMode throws, mismatches, or upgrades to bypassPermissions", async () => {
      // 1. setPermissionMode throws on tightening full-access -> approval-required
      const refusingSdk = createFakeClaudeSdk({
        onSetPermissionMode: () => {
          throw new Error("Dynamic permissionMode change refused");
        },
      });
      const refusingAdapter = new ClaudeHarnessAdapter({ queryFn: refusingSdk.queryFn });
      cleanups.push(async () => {
        await refusingAdapter.dispose();
      });

      const handle1 = await refusingAdapter.createSession({
        sessionId: "sess-refuse-tighten",
        cwd: process.cwd(),
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      expect(refusingSdk.capturedOptions).toHaveLength(1);
      expect(refusingSdk.capturedOptions[0]?.permissionMode).toBe("bypassPermissions");
      expect(refusingSdk.capturedOptions[0]?.allowDangerouslySkipPermissions).toBe(true);

      let permissionRequested = false;
      const text1: string[] = [];
      await refusingAdapter.prompt(
        {
          sessionId: "sess-refuse-tighten",
          harnessSessionId: handle1.harnessSessionId,
          prompt: "FILE_APPROVAL",
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        {
          onTextDelta: (d) => text1.push(d),
          onThinkingDelta: () => {},
          onToolCall: () => {},
          onToolCallUpdate: () => {},
          onPermissionRequest: async () => {
            permissionRequested = true;
            return { outcome: "selected", optionId: "decline", decision: "decline" };
          },
        },
      );
      expect(refusingSdk.capturedOptions).toHaveLength(2);
      expect(refusingSdk.capturedOptions[1]?.resume).toBe(handle1.harnessSessionId);
      expect(refusingSdk.capturedOptions[1]?.permissionMode).toBe("default");
      expect(refusingSdk.capturedOptions[1]?.allowDangerouslySkipPermissions).toBeUndefined();
      expect(permissionRequested).toBe(true);
      expect(text1.join("")).toBe("FILE_APPROVAL=deny");

      // 2. setPermissionMode resolves to a mismatched effective mode (full-access -> plan)
      const mismatchSdk = createFakeClaudeSdk({
        onSetPermissionMode: (_requested, current) => ({ mode: current }),
      });
      const mismatchAdapter = new ClaudeHarnessAdapter({ queryFn: mismatchSdk.queryFn });
      cleanups.push(async () => {
        await mismatchAdapter.dispose();
      });

      const handle2 = await mismatchAdapter.createSession({
        sessionId: "sess-mismatch-plan",
        cwd: process.cwd(),
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      await mismatchAdapter.prompt(
        {
          sessionId: "sess-mismatch-plan",
          harnessSessionId: handle2.harnessSessionId,
          prompt: "Hello in plan mode",
          runtimeMode: "full-access",
          interactionMode: "plan",
        },
        {
          onTextDelta: () => {},
          onThinkingDelta: () => {},
          onToolCall: () => {},
          onToolCallUpdate: () => {},
        },
      );
      expect(mismatchSdk.capturedOptions).toHaveLength(2);
      expect(mismatchSdk.capturedOptions[1]?.resume).toBe(handle2.harnessSessionId);
      expect(mismatchSdk.capturedOptions[1]?.permissionMode).toBe("plan");
      expect(mismatchSdk.capturedOptions[1]?.allowDangerouslySkipPermissions).toBeUndefined();

      // 3. Upgrade approval-required -> full-access recycles with allowDangerouslySkipPermissions
      const upgradeSdk = createFakeClaudeSdk();
      const upgradeAdapter = new ClaudeHarnessAdapter({ queryFn: upgradeSdk.queryFn });
      cleanups.push(async () => {
        await upgradeAdapter.dispose();
      });

      const handle3 = await upgradeAdapter.createSession({
        sessionId: "sess-upgrade-bypass",
        cwd: process.cwd(),
        runtimeMode: "approval-required",
        interactionMode: "default",
      });
      expect(upgradeSdk.capturedOptions[0]?.allowDangerouslySkipPermissions).toBeUndefined();

      const text3: string[] = [];
      await upgradeAdapter.prompt(
        {
          sessionId: "sess-upgrade-bypass",
          harnessSessionId: handle3.harnessSessionId,
          prompt: "FILE_APPROVAL",
          runtimeMode: "full-access",
          interactionMode: "default",
        },
        {
          onTextDelta: (d) => text3.push(d),
          onThinkingDelta: () => {},
          onToolCall: () => {},
          onToolCallUpdate: () => {},
        },
      );
      expect(upgradeSdk.capturedOptions).toHaveLength(2);
      expect(upgradeSdk.capturedOptions[1]?.resume).toBe(handle3.harnessSessionId);
      expect(upgradeSdk.capturedOptions[1]?.permissionMode).toBe("bypassPermissions");
      expect(upgradeSdk.capturedOptions[1]?.allowDangerouslySkipPermissions).toBe(true);
      expect(text3.join("")).toBe("FILE_APPROVAL=allow");

      // 4. Reopen failure rejects prompt instead of continuing under stale mode
      let callCount = 0;
      const baseSdk = createFakeClaudeSdk({
        onSetPermissionMode: () => {
          throw new Error("Refused");
        },
      });
      const failingReopenAdapter = new ClaudeHarnessAdapter({
        queryFn: (params) => {
          callCount += 1;
          if (callCount > 1) {
            throw new Error("Failed to spawn resumed CLI");
          }
          return baseSdk.queryFn(params);
        },
      });
      cleanups.push(async () => {
        await failingReopenAdapter.dispose();
      });

      const handle4 = await failingReopenAdapter.createSession({
        sessionId: "sess-reopen-fail",
        cwd: process.cwd(),
        runtimeMode: "full-access",
        interactionMode: "default",
      });
      await expect(
        failingReopenAdapter.prompt(
          {
            sessionId: "sess-reopen-fail",
            harnessSessionId: handle4.harnessSessionId,
            prompt: "Should fail",
            runtimeMode: "approval-required",
            interactionMode: "default",
          },
          {
            onTextDelta: () => {},
            onThinkingDelta: () => {},
            onToolCall: () => {},
            onToolCallUpdate: () => {},
          },
        ),
      ).rejects.toThrow("Failed to spawn resumed CLI");
    });

    it("scopes acceptForSession suggestions to destination 'session' while preserving acceptAlways destinations", () => {
      const suggestions = [
        {
          type: "addRules" as const,
          rules: [{ toolName: "Bash", ruleContent: "echo hi" }],
          behavior: "allow" as const,
          destination: "userSettings" as const,
        },
        {
          type: "addDirectories" as const,
          directories: ["/tmp/work"],
          destination: "projectSettings" as const,
        },
        {
          type: "setMode" as const,
          mode: "acceptEdits" as const,
          destination: "localSettings" as const,
        },
      ];

      const sessionResult = mapDecisionToClaudePermissionResult(
        { outcome: "selected", optionId: "acceptForSession", decision: "acceptForSession" },
        { command: "echo hi" },
        suggestions,
        "tool-use-1",
      );
      expect(sessionResult).toEqual({
        behavior: "allow",
        updatedInput: { command: "echo hi" },
        updatedPermissions: [
          { ...suggestions[0], destination: "session" },
          { ...suggestions[1], destination: "session" },
          { ...suggestions[2], destination: "session" },
        ],
        toolUseID: "tool-use-1",
      });

      const alwaysResult = mapDecisionToClaudePermissionResult(
        { outcome: "selected", optionId: "acceptAlways", decision: "acceptAlways" },
        { command: "echo hi" },
        suggestions,
        "tool-use-2",
      );
      expect(alwaysResult).toEqual({
        behavior: "allow",
        updatedInput: { command: "echo hi" },
        updatedPermissions: suggestions,
        toolUseID: "tool-use-2",
      });
    });

    it("emits all text and thinking blocks from non-streamed multi-block assistant messages", async () => {
      const fakeSdk = createFakeClaudeSdk();
      const adapter = new ClaudeHarnessAdapter({ queryFn: fakeSdk.queryFn });
      cleanups.push(async () => {
        await adapter.dispose();
      });

      const handle = await adapter.createSession({
        sessionId: "sess-multi-block",
        cwd: process.cwd(),
        runtimeMode: "approval-required",
        interactionMode: "default",
      });

      const textChunks: string[] = [];
      const thinkingChunks: string[] = [];
      await adapter.prompt(
        {
          sessionId: "sess-multi-block",
          harnessSessionId: handle.harnessSessionId,
          prompt: "MULTI_BLOCK_ASSISTANT",
          runtimeMode: "approval-required",
          interactionMode: "default",
        },
        {
          onTextDelta: (d) => textChunks.push(d),
          onThinkingDelta: (d) => thinkingChunks.push(d),
          onToolCall: () => {},
          onToolCallUpdate: () => {},
        },
      );

      expect(thinkingChunks).toEqual(["Step 1. ", "Step 2."]);
      expect(textChunks).toEqual(["Part A. ", "Part B."]);
    });
  });

  describe("sanitizeAcpSpawnEnv", () => {
    it("strips nested host-harness env vars while preserving normal vars and real SSH_CONNECTION", () => {
      const sanitized = sanitizeAcpSpawnEnv({
        PATH: "/usr/local/bin:/usr/bin",
        HOME: "/Users/alice",
        HTTP_PROXY: "http://127.0.0.1:7890",
        AGY_CLI_FORCE_FILE_TOKEN_STORAGE: "1",
        AGY_ACP_FORCE_FILE_STORAGE: "true",
        GEMINI_HOME: "/tmp/nested-gemini",
        ANTIGRAVITY_API_URL: "http://127.0.0.1:9999",
        ANTIGRAVITY_SESSION_ID: "sess-nested",
        SSH_CONNECTION: "127.0.0.1 0 127.0.0.1 0",
      });

      expect(sanitized).toEqual({
        PATH: "/usr/local/bin:/usr/bin",
        HOME: "/Users/alice",
        HTTP_PROXY: "http://127.0.0.1:7890",
      });

      const withRealSsh = sanitizeAcpSpawnEnv({
        PATH: "/usr/bin",
        SSH_CONNECTION: "192.168.1.20 51234 192.168.1.10 22",
      });
      expect(withRealSsh).toEqual({
        PATH: "/usr/bin",
        SSH_CONNECTION: "192.168.1.20 51234 192.168.1.10 22",
      });
    });
  });
});
