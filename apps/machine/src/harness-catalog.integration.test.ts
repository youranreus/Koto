import { mkdirSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  type EventFrame,
  harnessCatalogGetResultSchema,
  harnessCatalogRefreshResultSchema,
  harnessCatalogUpdatedPayloadSchema,
  machineConfigGetResultSchema,
  machineConfigUpdateResultSchema,
  machineDirectorySnapshotSchema,
  type ProjectRegisterResult,
  sessionCreateResultSchema,
  sessionPromptResultSchema,
  sessionStrategyUpdatedPayloadSchema,
  sessionStrategyUpdateResultSchema,
} from "@koto/protocol";
import {
  createTransportConnection,
  EVENTS_CHANNEL,
  InMemoryFrameChannel,
  isKotoTransportError,
  LocalLoopbackAdapter,
  type StreamMux,
  sessionChannel,
  type TransportConnection,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { MachineDaemon } from "./daemon.ts";
import { AcpHarnessAdapter } from "./harness/acp-adapter.ts";
import type { HarnessAdapter, HarnessProbeResult } from "./harness/adapter.ts";
import { createFakeClaudeSdk } from "./harness/fake-claude-sdk.ts";

const currentDir = dirname(fileURLToPath(import.meta.url));
const FAKE_ACP_SERVER = resolve(currentDir, "harness/fake-acp-server.mjs");
const FAKE_CODEX_SERVER = resolve(currentDir, "harness/fake-codex-server.mjs");

async function waitFor<T>(
  predicate: () => T | undefined | false,
  timeoutMs = 8_000,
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

describe("Harness catalog probing, cache degradation, config RPC guardrails, and session model/thinking", () => {
  const cleanups: Array<() => unknown> = [];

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

  it("probes all three tracks, persists cache across daemon restarts, and degrades gracefully when a probe fails", async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "koto-catalog-cache-"));
    const baseDir = join(tmpRoot, "koto-home");
    cleanups.push(() => rmSync(tmpRoot, { recursive: true, force: true }));

    const fakeClaude = createFakeClaudeSdk();
    let failAgyProbe = false;
    const realAgy = new AcpHarnessAdapter({
      harnessId: "antigravity",
      command: process.execPath,
      args: [FAKE_ACP_SERVER],
    });
    const flakeyAgy: HarnessAdapter = {
      readSubscriptionUsage: async () => [{ id: "weekly", usedPercent: 57, privateData: "secret" }],
      harnessId: "antigravity",
      getDefaultCapabilities: () => realAgy.getDefaultCapabilities(),
      configureRuntime: (cfg) => realAgy.configureRuntime(cfg),
      probe: async (opts): Promise<HarnessProbeResult> => {
        if (failAgyProbe) {
          return {
            status: "error",
            statusMessage: "Simulated transient probe timeout",
            models: [],
            capabilities: realAgy.getDefaultCapabilities(),
          };
        }
        return realAgy.probe(opts);
      },
      createSession: (i) => realAgy.createSession(i),
      resumeSession: (i) => realAgy.resumeSession(i),
      prompt: (i, cb) => realAgy.prompt(i, cb),
      cancel: (s, hs) => realAgy.cancel(s, hs),
      updateSessionConfig: (i) => realAgy.updateSessionConfig(i),
      unloadSession: (s) => realAgy.unloadSession(s),
      isSessionLoaded: (s) => realAgy.isSessionLoaded(s),
      dispose: () => realAgy.dispose(),
    };

    const daemon1 = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({}),
      harnessAdapters: new Map<"antigravity" | "codex" | "claude" | "acp", HarnessAdapter>([
        ["antigravity", flakeyAgy],
      ]),
      codexOptions: { command: process.execPath, args: [FAKE_CODEX_SERVER] },
      claudeOptions: { queryFn: fakeClaude.queryFn },
    });
    const discovery1 = await daemon1.start();
    const { conn: conn1, mux: mux1 } = await connectClient(
      discovery1.wsUrl,
      discovery1.loopbackToken,
    );

    const machineEvents: EventFrame[] = [];
    mux1.onEvent((ev) => {
      if (ev.channel === EVENTS_CHANNEL) {
        machineEvents.push(ev);
      }
    });
    await mux1.subscribe({
      id: "sub-cat-1",
      channel: EVENTS_CHANNEL,
      epochId: discovery1.epochId,
      afterSeq: 0,
    });

    // Refresh catalog -> probes all tracks and persists 0600 cache file
    const refreshed = harnessCatalogRefreshResultSchema.parse(
      await mux1.request("harness.catalog.refresh", {}),
    );
    const agyEntry = refreshed.catalog.harnesses.find((h) => h.harnessId === "antigravity");
    const codexEntry = refreshed.catalog.harnesses.find((h) => h.harnessId === "codex");
    const claudeEntry = refreshed.catalog.harnesses.find((h) => h.harnessId === "claude");

    expect(agyEntry?.status).toBe("ready");
    expect(await mux1.request("harness.usage.read", { harnessId: "antigravity" })).toEqual({
      status: "ready",
      windows: [{ id: "weekly", usedPercent: 57 }],
      updatedAt: expect.any(Number),
    });
    expect(agyEntry?.models.map((m) => m.id)).toContain("gemini-4-neon");
    expect(codexEntry?.status).toBe("ready");
    expect(codexEntry?.models.map((m) => m.id)).toContain("gpt-6-luna");
    expect(claudeEntry?.status).toBe("ready");
    expect(claudeEntry?.models.map((m) => m.id)).toContain("claude-opus-4-6");

    expect(statSync(daemon1.paths.harnessCatalogCachePath).mode & 0o777).toBe(0o600);

    const catalogEvent = await waitFor(() =>
      machineEvents.find((e) => e.event === "harness.catalog.updated"),
    );
    expect(
      harnessCatalogUpdatedPayloadSchema.parse(catalogEvent.payload).catalog.harnesses.length,
    ).toBe(5);

    // Graceful degradation: transient failure preserves cached models while surfacing error status
    failAgyProbe = true;
    const degraded = harnessCatalogRefreshResultSchema.parse(
      await mux1.request("harness.catalog.refresh", { harnessIds: ["antigravity"] }),
    );
    const degradedAgy = degraded.catalog.harnesses.find((h) => h.harnessId === "antigravity");
    expect(degradedAgy?.status).toBe("error");
    expect(degradedAgy?.statusMessage).toContain("Simulated transient probe timeout");
    expect(degradedAgy?.fromCache).toBe(true);
    expect(degradedAgy?.models.map((m) => m.id)).toContain("gemini-4-neon");

    // Restore healthy probe and persist clean cache before restarting daemon
    failAgyProbe = false;
    await mux1.request("harness.catalog.refresh", { harnessIds: ["antigravity"] });

    await conn1.close();
    await daemon1.shutdown({ drainTimeoutMs: 2_000 });

    // Cold restart: directory snapshot & harness.catalog.get immediately serve cached catalog
    const daemon2 = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({}),
      acpOptions: { command: process.execPath, args: [FAKE_ACP_SERVER] },
      codexOptions: { command: process.execPath, args: [FAKE_CODEX_SERVER] },
      claudeOptions: { queryFn: fakeClaude.queryFn },
    });
    cleanups.push(() => daemon2.shutdown({ drainTimeoutMs: 2_000 }));
    const discovery2 = await daemon2.start();
    const { conn: conn2, mux: mux2 } = await connectClient(
      discovery2.wsUrl,
      discovery2.loopbackToken,
    );
    cleanups.push(() => conn2.close());

    const snap = machineDirectorySnapshotSchema.parse(
      await mux2.request("machine.directory.snapshot"),
    );
    expect(snap.harnessCatalog?.fromCache).toBe(true);
    expect(
      snap.harnessCatalog?.harnesses.find((h) => h.harnessId === "codex")?.models.map((m) => m.id),
    ).toContain("gpt-6-luna");

    const got = harnessCatalogGetResultSchema.parse(await mux2.request("harness.catalog.get", {}));
    expect(got.catalog.harnesses).toHaveLength(5);
  });

  it("enforces ADR-0005 security guardrails on machine.config.update while persisting harness config and blocking disabled harnesses", async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "koto-catalog-cfg-"));
    const baseDir = join(tmpRoot, "koto-home");
    const projectDir = join(tmpRoot, "repo");
    mkdirSync(projectDir, { recursive: true });
    cleanups.push(() => rmSync(tmpRoot, { recursive: true, force: true }));

    const fakeClaude = createFakeClaudeSdk();
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({}),
      acpOptions: { command: process.execPath, args: [FAKE_ACP_SERVER] },
      codexOptions: { command: process.execPath, args: [FAKE_CODEX_SERVER] },
      claudeOptions: { queryFn: fakeClaude.queryFn },
    });
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 2_000 }));

    const discovery = await daemon.start();
    const { conn, mux } = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    cleanups.push(() => conn.close());

    const reg = (await mux.request("project.register", {
      rootPath: projectDir,
      name: "GuardrailRepo",
    })) as ProjectRegisterResult;

    // Update harness config via loopback RPC -> allowed, persisted, and clientActionId idempotent
    const updatedCfg = machineConfigUpdateResultSchema.parse(
      await mux.request(
        "machine.config.update",
        {
          harnesses: [
            {
              harnessId: "codex",
              enabled: false,
              defaultModel: "gpt-6-luna",
              defaultThinkingLevel: "high",
            },
            {
              harnessId: "antigravity",
              enabled: true,
              defaultModel: "claude-opus-5-5",
              defaultThinkingLevel: "medium",
            },
          ],
        },
        { clientActionId: "act-cfg-update-1" },
      ),
    );
    expect(updatedCfg.config.harnesses?.find((h) => h.harnessId === "codex")?.enabled).toBe(false);

    // Replaying with the same clientActionId returns cached result idempotently
    const replayedCfg = machineConfigUpdateResultSchema.parse(
      await mux.request(
        "machine.config.update",
        {
          harnesses: [{ harnessId: "codex", enabled: true }],
        },
        { clientActionId: "act-cfg-update-1" },
      ),
    );
    expect(replayedCfg.config.harnesses?.find((h) => h.harnessId === "codex")?.enabled).toBe(false);

    // Changing cliPath clears stale probe metadata (status, resolvedCliPath, version, detectedDefaultModel, models)
    await mux.request("harness.catalog.refresh", { harnessIds: ["codex"] });
    const probedCodex = harnessCatalogGetResultSchema
      .parse(await mux.request("harness.catalog.get", { harnessIds: ["codex"] }))
      .catalog.harnesses.find((h) => h.harnessId === "codex");
    expect(probedCodex?.status).toBe("ready");
    expect(probedCodex?.resolvedCliPath).toBeTruthy();

    await mux.request(
      "machine.config.update",
      {
        harnesses: [{ harnessId: "codex", cliPath: "/nonexistent/custom-codex" }],
      },
      { clientActionId: "act-cfg-cli-change" },
    );
    const invalidatedCodex = harnessCatalogGetResultSchema
      .parse(await mux.request("harness.catalog.get", { harnessIds: ["codex"] }))
      .catalog.harnesses.find((h) => h.harnessId === "codex");
    expect(invalidatedCodex?.status).toBe("not_installed");
    expect(invalidatedCodex?.resolvedCliPath).toBeUndefined();
    expect(invalidatedCodex?.version).toBeUndefined();
    expect(invalidatedCodex?.detectedDefaultModel).toBeUndefined();
    expect(invalidatedCodex?.models).toEqual([]);

    const fetchedCfg = machineConfigGetResultSchema.parse(await mux.request("machine.config.get"));
    expect(
      fetchedCfg.config.harnesses?.find((h) => h.harnessId === "antigravity")?.defaultModel,
    ).toBe("claude-opus-5-5");

    // Disabled harness cannot create new Coding Sessions
    await expect(
      mux.request(
        "session.create",
        {
          projectId: reg.project.projectId,
          harnessId: "codex",
        },
        { clientActionId: "act-disabled-codex" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) =>
        isKotoTransportError(err) &&
        err.kotoError.code === "invalid_request" &&
        /disabled/i.test(err.kotoError.message),
    );

    const updated = await mux.request("machine.config.update", { maxRuntimeMode: "auto" });
    expect(updated).toMatchObject({ config: { maxRuntimeMode: "auto" } });

    // Non-local (remote Hub) connection is strictly forbidden from updating machine config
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
    const remoteMux = remoteClientConn.createStreamMux({ heartbeat: { enabled: false } });
    cleanups.push(() => remoteClientConn.close());
    await expect(
      remoteMux.request("machine.config.update", {
        harnesses: [{ harnessId: "codex", cliPath: "/tmp/evil-bin" }],
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // Creating a session with antigravity inherits configured defaultModel & defaultThinkingLevel
    const created = sessionCreateResultSchema.parse(
      await mux.request(
        "session.create",
        {
          projectId: reg.project.projectId,
          harnessId: "antigravity",
        },
        { clientActionId: "act-inherit-defaults" },
      ),
    );
    expect(created.session.model).toBe("claude-opus-5-5");
    expect(created.session.thinkingLevel).toBe("medium");
    expect(created.session.availableThinkingLevels?.map((t) => t.value)).toEqual([
      "low",
      "medium",
      "high",
    ]);
  });

  it("supports creating and live-switching model & thinkingLevel across ACP, Codex, and Claude while enforcing 1-Session-1-Harness", async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "koto-session-models-"));
    const baseDir = join(tmpRoot, "koto-home");
    const projectDir = join(tmpRoot, "repo");
    mkdirSync(projectDir, { recursive: true });
    cleanups.push(() => rmSync(tmpRoot, { recursive: true, force: true }));

    const fakeClaude = createFakeClaudeSdk();
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      shellCapturer: async () => ({}),
      acpOptions: { command: process.execPath, args: [FAKE_ACP_SERVER] },
      codexOptions: { command: process.execPath, args: [FAKE_CODEX_SERVER] },
      claudeOptions: { queryFn: fakeClaude.queryFn },
    });
    cleanups.push(() => daemon.shutdown({ drainTimeoutMs: 2_000 }));

    const discovery = await daemon.start();
    const { conn, mux } = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    cleanups.push(() => conn.close());

    await mux.request("harness.catalog.refresh", {});
    const reg = (await mux.request("project.register", {
      rootPath: projectDir,
      name: "ModelRepo",
    })) as ProjectRegisterResult;

    // 1. ACP: create with gemini-4-neon/xhigh -> live switch to claude-opus-5-5 refreshes availableThinkingLevels
    const acpCreated = sessionCreateResultSchema.parse(
      await mux.request(
        "session.create",
        {
          projectId: reg.project.projectId,
          harnessId: "antigravity",
          model: "gemini-4-neon",
          thinkingLevel: "xhigh",
        },
        { clientActionId: "act-acp-create" },
      ),
    );
    expect(acpCreated.session.model).toBe("gemini-4-neon");
    expect(acpCreated.session.thinkingLevel).toBe("xhigh");
    expect(acpCreated.session.availableThinkingLevels?.map((t) => t.value)).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
    ]);

    const acpEvents: EventFrame[] = [];
    mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(acpCreated.session.sessionId)) {
        acpEvents.push(ev);
      }
    });
    await mux.subscribe({
      id: "sub-acp-strat",
      channel: sessionChannel(acpCreated.session.sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    const acpSwitched = sessionStrategyUpdateResultSchema.parse(
      await mux.request(
        "session.strategy.update",
        {
          sessionId: acpCreated.session.sessionId,
          model: "claude-opus-5-5",
        },
        { clientActionId: "act-acp-switch" },
      ),
    );
    expect(acpSwitched.session.harnessId).toBe("antigravity");
    expect(acpSwitched.session.model).toBe("claude-opus-5-5");
    expect(acpSwitched.session.thinkingLevel).toBe("high");
    expect(acpSwitched.session.availableThinkingLevels?.map((t) => t.value)).toEqual([
      "low",
      "medium",
      "high",
    ]);

    const stratEv = await waitFor(() =>
      acpEvents.find(
        (e) =>
          e.event === "session.strategy.updated" &&
          (e.payload as { model?: string }).model === "claude-opus-5-5",
      ),
    );
    const parsedStrat = sessionStrategyUpdatedPayloadSchema.parse(stratEv.payload);
    expect(parsedStrat.availableThinkingLevels?.map((t) => t.value)).toEqual([
      "low",
      "medium",
      "high",
    ]);

    // ADR-0004: Attempting to switch harnessId on an existing session via session.strategy.update is rejected
    await expect(
      mux.request(
        "session.strategy.update",
        {
          sessionId: acpCreated.session.sessionId,
          harnessId: "codex",
        },
        { clientActionId: "act-acp-bad-harness" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "invalid_request",
    );

    // 2. Codex: create with xhigh on gpt-6-luna -> switch model to gpt-5.3-codex without thinkingLevel
    //    clamps thinkingLevel to "high" and propagates it to live adapter so next turn/start uses "high"
    const codexCreated = sessionCreateResultSchema.parse(
      await mux.request(
        "session.create",
        {
          projectId: reg.project.projectId,
          harnessId: "codex",
          model: "gpt-6-luna",
          fastMode: true,
          thinkingLevel: "xhigh",
        },
        { clientActionId: "act-codex-create" },
      ),
    );
    expect(codexCreated.session.fastMode).toBe(true);
    expect(codexCreated.session.model).toBe("gpt-6-luna");
    expect(codexCreated.session.thinkingLevel).toBe("xhigh");

    const codexClamped = sessionStrategyUpdateResultSchema.parse(
      await mux.request(
        "session.strategy.update",
        {
          sessionId: codexCreated.session.sessionId,
          model: "gpt-5.3-codex",
        },
        { clientActionId: "act-codex-clamp-switch" },
      ),
    );
    expect(codexClamped.session.fastMode).toBeFalsy();
    expect(codexClamped.session.model).toBe("gpt-5.3-codex");
    expect(codexClamped.session.thinkingLevel).toBe("high");

    const codexEvents: EventFrame[] = [];
    mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(codexCreated.session.sessionId)) {
        codexEvents.push(ev);
      }
    });
    await mux.subscribe({
      id: "sub-codex-model",
      channel: sessionChannel(codexCreated.session.sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });
    const codexClampPrompt = sessionPromptResultSchema.parse(
      await mux.request(
        "session.prompt",
        {
          sessionId: codexCreated.session.sessionId,
          prompt: "ECHO_MODEL_STATE",
        },
        { clientActionId: "act-codex-clamp-prompt" },
      ),
    );
    const codexClampMsg = await waitFor(() =>
      codexEvents.find(
        (e) =>
          e.event === "session.assistant_message" &&
          e.payload.turnId === codexClampPrompt.turn.turnId,
      ),
    );
    expect(JSON.parse(codexClampMsg.payload.text as string)).toEqual({
      threadModel: "gpt-6-luna",
      turnModel: "gpt-5.3-codex",
      turnEffort: "high",
    });
    await waitFor(() =>
      codexEvents.find(
        (e) =>
          e.event === "session.turn.completed" && e.payload.turnId === codexClampPrompt.turn.turnId,
      ),
    );

    const codexSwitched = sessionStrategyUpdateResultSchema.parse(
      await mux.request(
        "session.strategy.update",
        {
          sessionId: codexCreated.session.sessionId,
          model: "gpt-5.3-codex",
          thinkingLevel: "low",
        },
        { clientActionId: "act-codex-switch" },
      ),
    );
    expect(codexSwitched.session.model).toBe("gpt-5.3-codex");
    expect(codexSwitched.session.thinkingLevel).toBe("low");

    const codexPrompt = sessionPromptResultSchema.parse(
      await mux.request(
        "session.prompt",
        {
          sessionId: codexCreated.session.sessionId,
          prompt: "ECHO_MODEL_STATE",
        },
        { clientActionId: "act-codex-prompt" },
      ),
    );
    const codexMsg = await waitFor(() =>
      codexEvents.find(
        (e) =>
          e.event === "session.assistant_message" && e.payload.turnId === codexPrompt.turn.turnId,
      ),
    );
    expect(JSON.parse(codexMsg.payload.text as string)).toEqual({
      threadModel: "gpt-6-luna",
      turnModel: "gpt-5.3-codex",
      turnEffort: "low",
    });

    await waitFor(() =>
      codexEvents.find(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === codexPrompt.turn.turnId,
      ),
    );
    for (const fastMode of [true, false]) {
      const sessionId = codexCreated.session.sessionId;
      await mux.request(
        "session.strategy.update",
        { sessionId, model: "gpt-6-luna", fastMode },
        { clientActionId: `act-speed-${fastMode}` },
      );
      const { turn } = sessionPromptResultSchema.parse(
        await mux.request(
          "session.prompt",
          { sessionId, prompt: "ECHO_MODEL_STATE WITH_TIER" },
          { clientActionId: `act-speed-prompt-${fastMode}` },
        ),
      );
      expect(!!turn.fastMode).toBe(fastMode);
      const message = await waitFor(() =>
        codexEvents.find(
          (e) => e.event === "session.assistant_message" && e.payload.turnId === turn.turnId,
        ),
      );
      expect(JSON.parse(message.payload.text as string).serviceTier).toBe(
        fastMode ? "priority" : null,
      );
      await waitFor(() =>
        codexEvents.find(
          (e) => e.event === "session.turn.completed" && e.payload.turnId === turn.turnId,
        ),
      );
    }

    // 3. Claude: create & live switch model + effort -> reflected in setModel & applyFlagSettings
    const claudeCreated = sessionCreateResultSchema.parse(
      await mux.request(
        "session.create",
        {
          projectId: reg.project.projectId,
          harnessId: "claude",
          model: "claude-sonnet-4-5",
          thinkingLevel: "medium",
        },
        { clientActionId: "act-claude-create" },
      ),
    );
    expect(claudeCreated.session.model).toBe("claude-sonnet-4-5");
    expect(claudeCreated.session.thinkingLevel).toBe("medium");

    const claudeSwitched = sessionStrategyUpdateResultSchema.parse(
      await mux.request(
        "session.strategy.update",
        {
          sessionId: claudeCreated.session.sessionId,
          model: "claude-opus-4-6",
          thinkingLevel: "max",
        },
        { clientActionId: "act-claude-switch" },
      ),
    );
    expect(claudeSwitched.session.model).toBe("claude-opus-4-6");
    expect(claudeSwitched.session.thinkingLevel).toBe("max");
    expect(fakeClaude.modelHistory).toContain("claude-opus-4-6");
    expect(fakeClaude.appliedFlagSettingsHistory).toContainEqual({ effortLevel: "max" });
  });
});
