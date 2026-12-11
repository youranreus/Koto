import { describe, expect, it } from "vitest";
import {
  buildProtocolJsonSchema,
  MIND_ADMISSION_STATUSES,
  MIND_CONTEXT_REFERENCE_KINDS,
  MIND_SESSION_STATUSES,
  MIND_SIDECAR_STATUSES,
  mindContextReferenceInputSchema,
  mindMessageDeltaPayloadSchema,
  mindPinnedFocusItemSchema,
  mindPromptResolveUnknownParamsSchema,
  mindPromptResolveUnknownResultSchema,
  mindResolvedReferenceSchema,
  mindSessionCreateParamsSchema,
  mindSessionGetResultSchema,
  mindSessionPinAddParamsSchema,
  mindSessionPinAddResultSchema,
  mindSessionPinListParamsSchema,
  mindSessionPinListResultSchema,
  mindSessionPinRemoveParamsSchema,
  mindSessionPinRemoveResultSchema,
  mindSessionPinSetParamsSchema,
  mindSessionPinSetResultSchema,
  mindSessionPinsUpdatedPayloadSchema,
  mindSessionSchema,
  mindSessionSendParamsSchema,
  mindSessionSendResultSchema,
  mindSettingsGetResultSchema,
  mindSettingsUpdateParamsSchema,
  mindTurnCompletedPayloadSchema,
  mindTurnUnknownPayloadSchema,
} from "./index.ts";

describe("mind protocol schemas", () => {
  it("validates MindSession, MindUnknownTurn, and prompt.resolve_unknown contracts", () => {
    const unknownTurn = {
      sessionId: "mind-sess-1",
      admissionId: "adm-42",
      executionGeneration: 3,
      sequence: 7,
      authorityEpoch: 2,
      reason: "gateway restarted while turn was in flight",
      detectedAt: "2026-04-01T12:00:00.000Z",
    };

    const session = mindSessionSchema.parse({
      sessionId: "mind-sess-1",
      title: "Architecture review",
      status: "unknown_turn",
      messageCount: 4,
      model: "claude-sonnet-4-6",
      provider: "anthropic",
      reasoningEffort: "high",
      unknownTurn,
      linkedTaskIds: ["task-101"],
      createdAt: "2026-04-01T11:00:00.000Z",
      updatedAt: "2026-04-01T12:00:00.000Z",
    });

    expect(session.status).toBe("unknown_turn");
    expect(session.unknownTurn?.admissionId).toBe("adm-42");

    const resolveParams = mindPromptResolveUnknownParamsSchema.parse({
      sessionId: "mind-sess-1",
      admissionId: "adm-42",
      executionGeneration: 3,
    });
    expect(resolveParams.executionGeneration).toBe(3);

    const resolveResult = mindPromptResolveUnknownResultSchema.parse({
      sessionId: "mind-sess-1",
      admissionId: "adm-42",
      executionGeneration: 3,
      status: "terminal",
      outcome: "resolved_unknown",
      authorityEpoch: 2,
      sequence: 7,
    });
    expect(resolveResult.status).toBe("terminal");

    expect(
      mindPromptResolveUnknownParamsSchema.safeParse({
        sessionId: "mind-sess-1",
        admissionId: "adm-42",
        executionGeneration: -1,
      }).success,
    ).toBe(false);
  });

  it("validates MindSession detail, streaming deltas, turn completion, and unknown turn payloads", () => {
    const detail = mindSessionGetResultSchema.parse({
      session: {
        sessionId: "mind-sess-2",
        title: "Daily planning",
        status: "idle",
        messageCount: 2,
        linkedTaskIds: [],
        createdAt: "2026-04-01T10:00:00.000Z",
        updatedAt: "2026-04-01T10:05:00.000Z",
      },
      messages: [
        {
          messageId: "msg-1",
          sessionId: "mind-sess-2",
          role: "user",
          text: "Summarize open tasks",
          createdAt: "2026-04-01T10:00:00.000Z",
        },
        {
          messageId: "msg-2",
          sessionId: "mind-sess-2",
          role: "assistant",
          text: "Here are your open tasks.",
          reasoning: "Checked primary Kanban board",
          status: "complete",
          turnId: "turn-1",
          createdAt: "2026-04-01T10:00:05.000Z",
        },
      ],
    });
    expect(detail.messages).toHaveLength(2);

    const delta = mindMessageDeltaPayloadSchema.parse({
      sessionId: "mind-sess-2",
      turnId: "turn-2",
      delta: "Hello ",
      segment: 0,
      offset: 0,
    });
    expect(delta.delta).toBe("Hello ");

    const completed = mindTurnCompletedPayloadSchema.parse({
      sessionId: "mind-sess-2",
      turnId: "turn-2",
      status: "complete",
      text: "Hello world",
    });
    expect(completed.status).toBe("complete");

    const unknownEv = mindTurnUnknownPayloadSchema.parse({
      unknownTurn: {
        sessionId: "mind-sess-2",
        admissionId: "adm-9",
        executionGeneration: 1,
      },
    });
    expect(unknownEv.unknownTurn.admissionId).toBe("adm-9");
  });

  it("validates redacted MindSettings and MindSettingsUpdate contracts", () => {
    const getResult = mindSettingsGetResultSchema.parse({
      settings: {
        model: "claude-sonnet-4-6",
        provider: "anthropic",
        reasoningEffort: "medium",
        apiKeyConfigured: true,
        apiKeyMasked: "sk-a****9876",
        apiKeySource: "user",
        providerKeys: [
          {
            provider: "anthropic",
            configured: true,
            maskedKey: "sk-a****9876",
            source: "user",
          },
        ],
        soulMarkdown: "# Mind Soul\nBe concise.",
        managedProfile: "default",
        managedLockedKeys: ["platforms.*", "webapp", "dashboard", "kanban.auto_decompose"],
        updatedAt: "2026-04-01T12:00:00.000Z",
      },
      sidecar: {
        status: "ready",
        pid: 4242,
        instanceId: "inst-abc",
        profileId: "/data/hermes",
        restartCount: 0,
      },
    });
    expect(getResult.settings.apiKeyMasked).toBe("sk-a****9876");
    expect(getResult.sidecar.status).toBe("ready");

    const updateParams = mindSettingsUpdateParamsSchema.parse({
      model: "gpt-5.4",
      provider: "openai",
      apiKey: "sk-live-secret-key",
      soulMarkdown: "# Updated Soul",
    });
    expect(updateParams.provider).toBe("openai");

    expect(mindSessionCreateParamsSchema.parse({}).title).toBeUndefined();
    expect(MIND_SESSION_STATUSES).toContain("unknown_turn");
    expect(MIND_ADMISSION_STATUSES).toContain("unknown_outcome");
    expect(MIND_SIDECAR_STATUSES).toContain("restarting");
  });

  it("validates @koto:// message references and session-level pin focus RPCs", () => {
    expect(MIND_CONTEXT_REFERENCE_KINDS).toEqual(["machine", "project", "session", "kanban"]);

    const refInput = mindContextReferenceInputSchema.parse({
      uri: "koto://machine/mac-1/project/proj-1/session/sess-1",
      label: "WAL Fix",
    });
    expect(refInput.label).toBe("WAL Fix");

    const sendParams = mindSessionSendParamsSchema.parse({
      sessionId: "mind-sess-1",
      text: "Check @koto://session/sess-1 progress",
      references: [refInput],
    });
    expect(sendParams.references).toHaveLength(1);

    const resolvedRef = mindResolvedReferenceSchema.parse({
      uri: "koto://session/sess-1",
      canonicalUri: "koto://machine/mac-1/project/proj-1/session/sess-1",
      kind: "session",
      resolved: true,
      source: "message_inline",
      title: "WAL Fix",
      status: "running",
      summary: "Updated checkpoint interval",
    });
    const sendResult = mindSessionSendResultSchema.parse({
      sessionId: "mind-sess-1",
      status: "streaming",
      resolvedReferences: [resolvedRef],
    });
    expect(sendResult.resolvedReferences?.[0]?.canonicalUri).toBe(
      "koto://machine/mac-1/project/proj-1/session/sess-1",
    );

    const pinItem = mindPinnedFocusItemSchema.parse({
      uri: "koto://machine/mac-1/project/proj-1",
      kind: "project",
      label: "Koto",
      machineId: "mac-1",
      projectId: "proj-1",
      pinnedAt: "2026-04-01T12:00:00.000Z",
    });

    expect(mindSessionPinListParamsSchema.parse({ sessionId: "mind-sess-1" }).sessionId).toBe(
      "mind-sess-1",
    );
    expect(
      mindSessionPinListResultSchema.parse({
        sessionId: "mind-sess-1",
        pinnedFocus: [pinItem],
        epochId: "epoch-1",
        hubSeq: 5,
      }).pinnedFocus,
    ).toHaveLength(1);

    expect(
      mindSessionPinAddParamsSchema.parse({
        sessionId: "mind-sess-1",
        uri: "koto://project/proj-1",
        label: "Koto",
      }).uri,
    ).toBe("koto://project/proj-1");
    expect(
      mindSessionPinAddResultSchema.parse({
        sessionId: "mind-sess-1",
        pinned: pinItem,
        pinnedFocus: [pinItem],
        epochId: "epoch-1",
        hubSeq: 6,
      }).pinned.kind,
    ).toBe("project");

    expect(
      mindSessionPinRemoveParamsSchema.parse({
        sessionId: "mind-sess-1",
        uri: "koto://machine/mac-1/project/proj-1",
      }).uri,
    ).toBe("koto://machine/mac-1/project/proj-1");
    expect(
      mindSessionPinRemoveResultSchema.parse({
        sessionId: "mind-sess-1",
        uri: "koto://machine/mac-1/project/proj-1",
        removed: true,
        pinnedFocus: [],
        epochId: "epoch-1",
        hubSeq: 7,
      }).removed,
    ).toBe(true);

    expect(
      mindSessionPinSetParamsSchema.parse({
        sessionId: "mind-sess-1",
        items: [{ uri: "koto://kanban/task-1" }],
      }).items,
    ).toHaveLength(1);
    expect(
      mindSessionPinSetResultSchema.parse({
        sessionId: "mind-sess-1",
        pinnedFocus: [pinItem],
        epochId: "epoch-1",
        hubSeq: 8,
      }).hubSeq,
    ).toBe(8);

    expect(
      mindSessionPinsUpdatedPayloadSchema.parse({
        sessionId: "mind-sess-1",
        pinnedFocus: [pinItem],
        updatedAt: "2026-04-01T12:00:00.000Z",
      }).pinnedFocus,
    ).toHaveLength(1);
  });

  it("registers all Mind definitions in exported protocol JSON schema", () => {
    const schema = buildProtocolJsonSchema();
    const defs = schema.$defs as Record<string, unknown>;
    expect(defs.MindSession).toBeDefined();
    expect(defs.MindPromptResolveUnknownParams).toBeDefined();
    expect(defs.MindSettings).toBeDefined();
    expect(defs.MindSidecarHealth).toBeDefined();
    expect(defs.MindPinnedFocusItem).toBeDefined();
    expect(defs.MindSessionPinAddParams).toBeDefined();
    expect(defs.MindSessionPinSetParams).toBeDefined();
    expect(defs.MindResolvedReference).toBeDefined();
  });
});
