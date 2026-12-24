import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildProtocolJsonSchema,
  codingSessionSchema,
  HARNESS_AUTH_SOURCES,
  HARNESS_AUTH_STATUSES,
  HARNESS_IDS,
  HARNESS_PROBE_STATUSES,
  harnessAuthCancelParamsSchema,
  harnessAuthCancelResultSchema,
  harnessAuthLogoutParamsSchema,
  harnessAuthLogoutResultSchema,
  harnessAuthPollParamsSchema,
  harnessAuthPollResultSchema,
  harnessAuthSourceSchema,
  harnessAuthStartParamsSchema,
  harnessAuthStartResultSchema,
  harnessAuthStatusSchema,
  harnessCatalogEntrySchema,
  harnessCatalogGetParamsSchema,
  harnessCatalogGetResultSchema,
  harnessCatalogRefreshParamsSchema,
  harnessCatalogRefreshResultSchema,
  harnessCatalogSnapshotSchema,
  harnessCatalogUpdatedPayloadSchema,
  harnessConfigPatchSchema,
  harnessConfigRecordSchema,
  harnessIdSchema,
  harnessModelInfoSchema,
  harnessProbeStatusSchema,
  harnessSkillEntrySchema,
  harnessSkillScopeSchema,
  harnessSkillsListParamsSchema,
  harnessSkillsListResultSchema,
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
      displayName: "我的 Codex",
      cliPath: "/usr/local/bin/codex",
      homeDir: "~/.codex-work",
      env: { OPENAI_BASE_URL: "https://example.test/v1" },
      defaultModel: "gpt-6-luna",
      defaultThinkingLevel: "high",
      hiddenModels: ["gpt-6-mini"],
      customModels: [{ id: "gpt-custom-1", name: "自定义模型" }],
    });
    expect(record.defaultModel).toBe("gpt-6-luna");
    expect(record.displayName).toBe("我的 Codex");
    expect(record.homeDir).toBe("~/.codex-work");
    expect(record.env).toEqual({ OPENAI_BASE_URL: "https://example.test/v1" });
    expect(record.hiddenModels).toEqual(["gpt-6-mini"]);
    expect(record.customModels).toEqual([{ id: "gpt-custom-1", name: "自定义模型" }]);

    const catalogEntry = harnessCatalogEntrySchema.parse({
      harnessId: "codex",
      displayName: "我的 Codex",
      customDisplayName: "我的 Codex",
      enabled: true,
      status: "ready",
      version: "0.178.0",
      homeDir: "~/.codex-work",
      detectedHomeDir: "/Users/dev/.codex",
      account: {
        email: "dev@example.com",
        plan: "ChatGPT Pro 100",
        authType: "chatgpt",
      },
      hiddenModels: ["gpt-6-mini"],
      customModels: [{ id: "gpt-custom-1", name: "自定义模型" }],
      models: [],
      capabilities: {
        resumeSession: true,
        loadSession: false,
        listSessions: true,
        cancelTurn: true,
        steerTurn: true,
        requestPermission: true,
        thinkingStream: true,
        planStream: true,
        diffStream: true,
        imageInput: true,
        embeddedContext: true,
        rewindCheckpoint: false,
      },
    });
    expect(catalogEntry.account?.email).toBe("dev@example.com");
    expect(catalogEntry.account?.plan).toBe("ChatGPT Pro 100");
    expect(catalogEntry.detectedHomeDir).toBe("/Users/dev/.codex");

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

  it("validates harness.skills.list params, entries, result, and schema registration", () => {
    expect(harnessSkillScopeSchema.parse("project")).toBe("project");
    expect(harnessSkillScopeSchema.parse("user")).toBe("user");
    expect(() => harnessSkillScopeSchema.parse("workspace")).toThrow();

    const skill = harnessSkillEntrySchema.parse({
      name: "code-review",
      description: "Review changes against standards and spec",
      scope: "project",
      path: "/repo/.agents/skills/code-review/SKILL.md",
      userInvocationOnly: false,
    });
    expect(skill.name).toBe("code-review");
    expect(skill.userInvocationOnly).toBe(false);

    expect(
      harnessSkillEntrySchema.safeParse({
        name: "",
        description: "",
        scope: "user",
        path: "/Users/dev/.claude/skills/tdd/SKILL.md",
        userInvocationOnly: true,
      }).success,
    ).toBe(false);
    expect(
      harnessSkillEntrySchema.safeParse({
        name: "tdd",
        description: "",
        scope: "user",
        path: "",
        userInvocationOnly: true,
      }).success,
    ).toBe(false);

    const params = harnessSkillsListParamsSchema.parse({
      harnessId: "codex",
      cwd: "/Users/dev/Koto",
      forceRefresh: true,
    });
    expect(params.forceRefresh).toBe(true);
    expect(
      harnessSkillsListParamsSchema.parse({
        harnessId: "claude",
        cwd: "/Users/dev/Koto",
      }).forceRefresh,
    ).toBeUndefined();
    expect(
      harnessSkillsListParamsSchema.safeParse({
        harnessId: "codex",
        cwd: "",
      }).success,
    ).toBe(false);
    expect(
      harnessSkillsListParamsSchema.safeParse({
        harnessId: "unknown-harness",
        cwd: "/Users/dev/Koto",
      }).success,
    ).toBe(false);

    const result = harnessSkillsListResultSchema.parse({
      harnessId: "codex",
      cwd: "/Users/dev/Koto",
      skills: [skill],
      refreshedAt: "2026-12-13T17:20:00.000Z",
    });
    expect(result.skills).toHaveLength(1);
    expect(
      harnessSkillsListResultSchema.safeParse({
        harnessId: "codex",
        cwd: "/Users/dev/Koto",
        skills: [],
        refreshedAt: "",
      }).success,
    ).toBe(false);

    const schema = buildProtocolJsonSchema();
    const defs = schema.$defs as Record<string, unknown>;
    for (const defName of [
      "HarnessSkillScope",
      "HarnessSkillEntry",
      "HarnessSkillsListParams",
      "HarnessSkillsListResult",
    ]) {
      expect(defs[defName], defName).toBeDefined();
    }
  });

  it("validates cursor harnessId, capability runtime mode constraints, authSource, and harness.auth.* RPC schemas", () => {
    expect(HARNESS_IDS).toContain("cursor");
    expect(harnessIdSchema.parse("cursor")).toBe("cursor");
    expect(HARNESS_AUTH_SOURCES).toEqual(["api_key", "oauth", "cli"]);
    expect(harnessAuthSourceSchema.parse("api_key")).toBe("api_key");
    expect(harnessAuthSourceSchema.parse("oauth")).toBe("oauth");
    expect(HARNESS_AUTH_STATUSES).toEqual(["pending", "completed", "failed", "cancelled"]);
    expect(harnessAuthStatusSchema.parse("pending")).toBe("pending");

    const entry = harnessCatalogEntrySchema.parse({
      harnessId: "cursor",
      displayName: "Grok Build",
      enabled: true,
      status: "ready",
      version: "1.7.0",
      authSource: "oauth",
      account: {
        email: "dev@example.com",
        authType: "oauth",
      },
      models: [
        {
          id: "grok-code",
          name: "Grok Code",
          isDefault: true,
          supportedThinkingLevels: [
            { value: "low", label: "Low" },
            { value: "high", label: "High" },
          ],
          defaultThinkingLevel: "high",
        },
      ],
      capabilities: {
        resumeSession: true,
        loadSession: true,
        listSessions: false,
        cancelTurn: true,
        steerTurn: true,
        requestPermission: false,
        thinkingStream: true,
        planStream: true,
        diffStream: false,
        imageInput: true,
        embeddedContext: true,
        rewindCheckpoint: false,
        availableModes: ["auto", "full-access"],
        supportedRuntimeModes: ["auto", "full-access"],
        canSwitchRuntimeMode: false,
        requiresCliPath: false,
      },
    });
    expect(entry.authSource).toBe("oauth");
    expect(entry.capabilities.supportedRuntimeModes).toEqual(["auto", "full-access"]);
    expect(entry.capabilities.canSwitchRuntimeMode).toBe(false);
    expect(entry.capabilities.requiresCliPath).toBe(false);

    expect(harnessAuthStartParamsSchema.parse({ harnessId: "cursor" })).toEqual({
      harnessId: "cursor",
    });
    expect(
      harnessAuthStartResultSchema.parse({
        loginId: "login-1",
        status: "pending",
        authorizationUrl: "https://cursor.com/loginDeepControl?challenge=abc",
      }),
    ).toMatchObject({
      loginId: "login-1",
      status: "pending",
    });
    expect(harnessAuthPollParamsSchema.parse({ harnessId: "cursor", loginId: "login-1" })).toEqual({
      harnessId: "cursor",
      loginId: "login-1",
    });
    expect(
      harnessAuthPollResultSchema.parse({
        loginId: "login-1",
        status: "completed",
        account: { email: "dev@example.com", authType: "oauth" },
      }),
    ).toMatchObject({
      status: "completed",
    });
    expect(
      harnessAuthCancelParamsSchema.parse({ harnessId: "cursor", loginId: "login-1" }),
    ).toEqual({
      harnessId: "cursor",
      loginId: "login-1",
    });
    expect(harnessAuthCancelResultSchema.parse({ cancelled: true })).toEqual({ cancelled: true });
    expect(harnessAuthLogoutParamsSchema.parse({ harnessId: "cursor" })).toEqual({
      harnessId: "cursor",
    });
    expect(harnessAuthLogoutResultSchema.parse({ loggedOut: true })).toEqual({ loggedOut: true });

    const fixturesPath = resolve(
      dirname(fileURLToPath(import.meta.url)),
      "../fixtures/golden-vectors.json",
    );
    const vectors = JSON.parse(readFileSync(fixturesPath, "utf8")) as {
      harnessAuthVectors: {
        cursorCatalogEntry: unknown;
        authStartParams: unknown;
        authStartResult: unknown;
        authPollParams: unknown;
        authPollResult: unknown;
        authCancelParams: unknown;
        authCancelResult: unknown;
        authLogoutParams: unknown;
        authLogoutResult: unknown;
      };
    };
    expect(harnessCatalogEntrySchema.parse(vectors.harnessAuthVectors.cursorCatalogEntry)).toEqual(
      vectors.harnessAuthVectors.cursorCatalogEntry,
    );
    expect(harnessAuthStartParamsSchema.parse(vectors.harnessAuthVectors.authStartParams)).toEqual(
      vectors.harnessAuthVectors.authStartParams,
    );
    expect(harnessAuthStartResultSchema.parse(vectors.harnessAuthVectors.authStartResult)).toEqual(
      vectors.harnessAuthVectors.authStartResult,
    );
    expect(harnessAuthPollParamsSchema.parse(vectors.harnessAuthVectors.authPollParams)).toEqual(
      vectors.harnessAuthVectors.authPollParams,
    );
    expect(harnessAuthPollResultSchema.parse(vectors.harnessAuthVectors.authPollResult)).toEqual(
      vectors.harnessAuthVectors.authPollResult,
    );
    expect(
      harnessAuthCancelParamsSchema.parse(vectors.harnessAuthVectors.authCancelParams),
    ).toEqual(vectors.harnessAuthVectors.authCancelParams);
    expect(
      harnessAuthCancelResultSchema.parse(vectors.harnessAuthVectors.authCancelResult),
    ).toEqual(vectors.harnessAuthVectors.authCancelResult);
    expect(
      harnessAuthLogoutParamsSchema.parse(vectors.harnessAuthVectors.authLogoutParams),
    ).toEqual(vectors.harnessAuthVectors.authLogoutParams);
    expect(
      harnessAuthLogoutResultSchema.parse(vectors.harnessAuthVectors.authLogoutResult),
    ).toEqual(vectors.harnessAuthVectors.authLogoutResult);

    const schema = buildProtocolJsonSchema();
    const defs = schema.$defs as Record<string, unknown>;
    for (const defName of [
      "HarnessAuthSource",
      "HarnessAuthStatus",
      "HarnessAuthStartParams",
      "HarnessAuthStartResult",
      "HarnessAuthPollParams",
      "HarnessAuthPollResult",
      "HarnessAuthCancelParams",
      "HarnessAuthCancelResult",
      "HarnessAuthLogoutParams",
      "HarnessAuthLogoutResult",
    ]) {
      expect(defs[defName], defName).toBeDefined();
    }
  });
});
