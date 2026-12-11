import { describe, expect, it } from "vitest";
import {
  buildProtocolJsonSchema,
  codingSessionSchema,
  HARNESS_PROBE_STATUSES,
  harnessCatalogEntrySchema,
  harnessCatalogGetParamsSchema,
  harnessCatalogGetResultSchema,
  harnessCatalogRefreshParamsSchema,
  harnessCatalogRefreshResultSchema,
  harnessCatalogSnapshotSchema,
  harnessCatalogUpdatedPayloadSchema,
  harnessConfigPatchSchema,
  harnessConfigRecordSchema,
  harnessModelInfoSchema,
  harnessProbeStatusSchema,
  harnessThinkingOptionSchema,
  machineConfigUpdateParamsSchema,
  machineConfigViewSchema,
  machineDirectorySnapshotSchema,
  machineEventTypeSchema,
  PROTOCOL_VERSION,
  sessionCreateParamsSchema,
  sessionHandoffParamsSchema,
  sessionPromptParamsSchema,
  sessionStrategyUpdatedPayloadSchema,
  sessionStrategyUpdateParamsSchema,
  sessionTurnSchema,
} from "./index.ts";

describe("@koto/protocol Harness catalog, local config, and session model/thinking schemas", () => {
  it("validates harness probe status, model/thinking capability matrix, and catalog snapshot schemas", () => {
    expect(PROTOCOL_VERSION).toBe(1);
    expect(HARNESS_PROBE_STATUSES).toEqual([
      "ready",
      "not_installed",
      "not_authenticated",
      "error",
    ]);
    expect(harnessProbeStatusSchema.parse("ready")).toBe("ready");
    expect(harnessProbeStatusSchema.parse("not_authenticated")).toBe("not_authenticated");
    expect(() => harnessProbeStatusSchema.parse("offline")).toThrow();
    expect(machineEventTypeSchema.parse("harness.catalog.updated")).toBe("harness.catalog.updated");

    const thinkingOption = harnessThinkingOptionSchema.parse({
      value: "xhigh",
      label: "Extra",
      description: "Extra high reasoning depth",
    });
    expect(thinkingOption.value).toBe("xhigh");

    const model = harnessModelInfoSchema.parse({
      id: "gemini-4-neon",
      name: "Gemini 4 Neon",
      description: "Flagship reasoning model",
      isDefault: true,
      supportedThinkingLevels: [
        { value: "low", label: "Low" },
        { value: "medium", label: "Medium" },
        { value: "high", label: "High" },
        thinkingOption,
      ],
      defaultThinkingLevel: "high",
      supportsAdaptiveThinking: true,
    });
    expect(model.supportedThinkingLevels).toHaveLength(4);

    const entry = harnessCatalogEntrySchema.parse({
      harnessId: "antigravity",
      displayName: "Antigravity",
      enabled: true,
      status: "ready",
      resolvedCliPath: "/Users/dev/.local/bin/agy",
      version: "1.5.28",
      defaultModel: "gemini-4-neon",
      defaultThinkingLevel: "high",
      detectedDefaultModel: "gemini-4-neon",
      detectedDefaultThinkingLevel: "high",
      models: [model],
      capabilities: {
        resumeSession: true,
        loadSession: true,
        listSessions: true,
        cancelTurn: true,
        steerTurn: false,
        requestPermission: true,
        thinkingStream: true,
        planStream: true,
        diffStream: false,
        imageInput: true,
        embeddedContext: true,
        rewindCheckpoint: false,
      },
      probedAt: "2026-12-11T08:00:00.000Z",
      fromCache: false,
    });
    expect(entry.status).toBe("ready");

    const catalog = harnessCatalogSnapshotSchema.parse({
      harnesses: [entry],
      updatedAt: "2026-12-11T08:00:00.000Z",
      fromCache: false,
    });
    expect(catalog.harnesses).toHaveLength(1);

    expect(
      harnessCatalogGetParamsSchema.parse({ harnessIds: ["antigravity", "codex"] }).harnessIds,
    ).toEqual(["antigravity", "codex"]);
    expect(
      harnessCatalogGetResultSchema.parse({
        catalog,
        epochId: "epoch-1",
        machineSeq: 5,
      }).catalog.harnesses[0]?.harnessId,
    ).toBe("antigravity");

    expect(harnessCatalogRefreshParamsSchema.parse({}).harnessIds).toBeUndefined();
    expect(
      harnessCatalogRefreshResultSchema.parse({
        catalog,
        epochId: "epoch-1",
        machineSeq: 6,
      }).machineSeq,
    ).toBe(6);

    expect(harnessCatalogUpdatedPayloadSchema.parse({ catalog }).catalog.updatedAt).toBe(
      "2026-12-11T08:00:00.000Z",
    );

    const dirSnapshot = machineDirectorySnapshotSchema.parse({
      epochId: "epoch-1",
      machineSeq: 6,
      machine: {
        machineId: "machine-1",
        name: "Dev Mac",
        platform: "darwin",
        arch: "arm64",
        status: "online",
        epochId: "epoch-1",
        machineSeq: 6,
        localCeiling: "read-only",
        maxRuntimeMode: "approval-required",
        mindMaxRuntimeMode: "approval-required",
        allowRemoteTerminal: false,
        startedAt: "2026-12-11T08:00:00.000Z",
      },
      projects: [],
      harnessCatalog: catalog,
      generatedAt: "2026-12-11T08:00:00.000Z",
    });
    expect(dirSnapshot.harnessCatalog?.harnesses).toHaveLength(1);
  });

  it("validates local harness config view & update patches and session model/thinking extensions", () => {
    const record = harnessConfigRecordSchema.parse({
      harnessId: "codex",
      enabled: true,
      cliPath: "/usr/local/bin/codex",
      defaultModel: "gpt-6-luna",
      defaultThinkingLevel: "high",
    });
    expect(record.defaultModel).toBe("gpt-6-luna");

    const configView = machineConfigViewSchema.parse({
      name: "Dev Mac",
      localCeiling: "read-only",
      maxRuntimeMode: "approval-required",
      mindMaxRuntimeMode: "approval-required",
      allowRemoteTerminal: false,
      harnesses: [record],
    });
    expect(configView.harnesses?.[0]?.harnessId).toBe("codex");

    const patch = harnessConfigPatchSchema.parse({
      harnessId: "claude",
      enabled: false,
      cliPath: "",
      defaultModel: "claude-sonnet-4-5",
      defaultThinkingLevel: "medium",
    });
    expect(patch.enabled).toBe(false);

    const updateParams = machineConfigUpdateParamsSchema.parse({
      name: "Dev Mac",
      harnesses: [patch],
    });
    expect(updateParams.harnesses?.[0]?.harnessId).toBe("claude");

    const createParams = sessionCreateParamsSchema.parse({
      projectId: "proj-1",
      harnessId: "codex",
      model: "gpt-6-luna",
      thinkingLevel: "xhigh",
    });
    expect(createParams.model).toBe("gpt-6-luna");
    expect(createParams.thinkingLevel).toBe("xhigh");

    const handoffParams = sessionHandoffParamsSchema.parse({
      sourceSessionId: "sess-1",
      targetHarnessId: "claude",
      model: "claude-sonnet-4-5",
      thinkingLevel: "high",
    });
    expect(handoffParams.model).toBe("claude-sonnet-4-5");

    const promptParams = sessionPromptParamsSchema.parse({
      sessionId: "sess-1",
      prompt: "hello",
      model: "gpt-6-luna",
      thinkingLevel: "medium",
    });
    expect(promptParams.thinkingLevel).toBe("medium");

    const strategyParams = sessionStrategyUpdateParamsSchema.parse({
      sessionId: "sess-1",
      model: "claude-opus-5-5",
      thinkingLevel: "high",
    });
    expect(strategyParams.model).toBe("claude-opus-5-5");

    const strategyPayload = sessionStrategyUpdatedPayloadSchema.parse({
      sessionId: "sess-1",
      runtimeMode: "auto-accept-edits",
      interactionMode: "default",
      model: "claude-opus-5-5",
      thinkingLevel: "high",
      availableThinkingLevels: [
        { value: "low", label: "Low" },
        { value: "medium", label: "Medium" },
        { value: "high", label: "High" },
      ],
    });
    expect(strategyPayload.availableThinkingLevels).toHaveLength(3);

    const session = codingSessionSchema.parse({
      sessionId: "sess-1",
      projectId: "proj-1",
      machineId: "mach-1",
      harnessId: "antigravity",
      title: "Model test",
      cwd: "/tmp/repo",
      status: "idle",
      runtimeMode: "approval-required",
      interactionMode: "default",
      model: "gemini-4-neon",
      thinkingLevel: "high",
      availableThinkingLevels: [
        { value: "low", label: "Low" },
        { value: "high", label: "High" },
      ],
      origin: "user",
      capabilities: {
        resumeSession: true,
        loadSession: true,
        listSessions: true,
        cancelTurn: true,
        steerTurn: false,
        requestPermission: true,
        thinkingStream: true,
        planStream: true,
        diffStream: false,
        imageInput: true,
        embeddedContext: true,
        rewindCheckpoint: false,
      },
      sessionSeq: 1,
      queuedTurnCount: 0,
      pendingRuntimeRequestCount: 0,
      harnessLoaded: true,
      createdAt: "2026-12-11T08:00:00.000Z",
      updatedAt: "2026-12-11T08:00:00.000Z",
      lastActivityAt: "2026-12-11T08:00:00.000Z",
    });
    expect(session.model).toBe("gemini-4-neon");
    expect(session.availableThinkingLevels).toHaveLength(2);

    const turn = sessionTurnSchema.parse({
      turnId: "turn-1",
      sessionId: "sess-1",
      status: "completed",
      prompt: "hi",
      runtimeMode: "approval-required",
      interactionMode: "default",
      model: "gemini-4-neon",
      thinkingLevel: "high",
      createdAt: "2026-12-11T08:00:00.000Z",
    });
    expect(turn.thinkingLevel).toBe("high");

    const schema = buildProtocolJsonSchema();
    const defs = schema.$defs as Record<string, unknown>;
    for (const defName of [
      "HarnessProbeStatus",
      "HarnessThinkingOption",
      "HarnessModelInfo",
      "HarnessConfigRecord",
      "HarnessConfigPatch",
      "HarnessCatalogEntry",
      "HarnessCatalogSnapshot",
      "HarnessCatalogUpdatedPayload",
      "HarnessCatalogGetParams",
      "HarnessCatalogGetResult",
      "HarnessCatalogRefreshParams",
      "HarnessCatalogRefreshResult",
    ]) {
      expect(defs[defName], defName).toBeDefined();
    }
  });
});
