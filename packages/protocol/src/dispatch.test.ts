import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  AUDIT_GENESIS_HASH,
  AUTO_DISPATCH_MAX_PER_MIND_TURN,
  auditEventTypeSchema,
  auditLogEntrySchema,
  authorizationLevelRank,
  buildProtocolJsonSchema,
  codingSessionSchema,
  computeAuditEntryHash,
  DISPATCH_EVENT_TYPES,
  DISPATCH_PROPOSAL_ACTIONS,
  DISPATCH_PROPOSAL_DEFAULT_TTL_MS,
  DISPATCH_PROPOSAL_DEFAULT_TTL_SECONDS,
  DISPATCH_PROPOSAL_STATUSES,
  dispatchPolicyUpdatedPayloadSchema,
  dispatchProposalCreatedPayloadSchema,
  dispatchProposalExpiredPayloadSchema,
  dispatchProposalGetParamsSchema,
  dispatchProposalGetResultSchema,
  dispatchProposalListParamsSchema,
  dispatchProposalListResultSchema,
  dispatchProposalResolvedPayloadSchema,
  dispatchProposalRespondParamsSchema,
  dispatchProposalRespondResultSchema,
  dispatchProposalSchema,
  HUB_EVENT_TYPES,
  hubDirectorySnapshotSchema,
  isAuthorizationLevelAtMost,
  isRuntimeModeAtMost,
  MACHINE_EVENT_TYPES,
  machinePolicyUpdateParamsSchema,
  machinePolicyUpdateResultSchema,
  minAuthorizationLevel,
  mindDispatchMetadataSchema,
  minRuntimeMode,
  panicClearedPayloadSchema,
  panicClearParamsSchema,
  panicClearResultSchema,
  panicLockStateSchema,
  panicStatusResultSchema,
  panicTriggeredPayloadSchema,
  panicTriggerParamsSchema,
  panicTriggerResultSchema,
  projectPolicyUpdateParamsSchema,
  projectPolicyUpdateResultSchema,
  runtimeModeRank,
  stableJsonForHash,
} from "./index.ts";

const srcDir = dirname(fileURLToPath(import.meta.url));
const fixturesPath = resolve(srcDir, "../fixtures/golden-vectors.json");

describe("Mind cross-machine dispatch authorization & Dispatch Proposal protocol (#52)", () => {
  it("provides pure ordering & tightening helpers for AuthorizationLevel and RuntimeMode", () => {
    expect(authorizationLevelRank("context-only")).toBe(0);
    expect(authorizationLevelRank("read-only")).toBe(1);
    expect(authorizationLevelRank("approve-required")).toBe(2);
    expect(authorizationLevelRank("auto-dispatch")).toBe(3);

    expect(isAuthorizationLevelAtMost("read-only", "approve-required")).toBe(true);
    expect(isAuthorizationLevelAtMost("approve-required", "approve-required")).toBe(true);
    expect(isAuthorizationLevelAtMost("auto-dispatch", "approve-required")).toBe(false);
    expect(minAuthorizationLevel("auto-dispatch", "approve-required", undefined, "read-only")).toBe(
      "read-only",
    );

    expect(runtimeModeRank("approval-required")).toBe(0);
    expect(runtimeModeRank("auto-accept-edits")).toBe(1);
    expect(runtimeModeRank("auto")).toBe(2);
    expect(runtimeModeRank("full-access")).toBe(3);

    expect(isRuntimeModeAtMost("auto-accept-edits", "auto")).toBe(true);
    expect(isRuntimeModeAtMost("full-access", "auto")).toBe(false);
    expect(minRuntimeMode("full-access", "auto-accept-edits", undefined)).toBe("auto-accept-edits");
  });

  it("defines 15m TTL constants, all 5 proposal statuses, 4 write actions, and Hub/Machine event types", () => {
    expect(DISPATCH_PROPOSAL_DEFAULT_TTL_SECONDS).toBe(900);
    expect(DISPATCH_PROPOSAL_DEFAULT_TTL_MS).toBe(900_000);
    expect(DISPATCH_PROPOSAL_STATUSES).toEqual([
      "pending",
      "approved",
      "rejected",
      "expired",
      "cancelled",
    ]);
    expect(DISPATCH_PROPOSAL_ACTIONS).toEqual([
      "create_coding_session",
      "continue_coding_session",
      "handoff_coding_session",
      "interrupt_coding_session",
    ]);
    for (const ev of DISPATCH_EVENT_TYPES) {
      expect(HUB_EVENT_TYPES).toContain(ev);
    }
    expect(MACHINE_EVENT_TYPES).toContain("machine.policy.updated");
    expect(HUB_EVENT_TYPES).toContain("machine.policy.updated");
  });

  it("validates DispatchProposal, policy tightening RPCs, CAS respond RPCs, CodingSession Mind provenance, and AuditLogEntry", () => {
    const proposal = dispatchProposalSchema.parse({
      proposalId: "prop-001",
      status: "pending",
      action: "create_coding_session",
      sourceMindSessionId: "mind-sess-1",
      targetMachineId: "mac-work-01",
      targetMachineName: "Work MacBook",
      targetProjectId: "proj-koto",
      targetProjectName: "Koto",
      targetHarnessId: "codex",
      title: "Fix flaky backfill test",
      prompt: "Investigate and fix the flaky SQLite backfill test.",
      workspace: {
        target: "new_worktree",
        branch: "koto/fix-backfill",
        dirty: true,
        changedFilesCount: 2,
        createWorktree: {
          branch: "koto/fix-backfill",
          runSetupCommand: true,
        },
      },
      requestedRuntimeMode: "auto-accept-edits",
      requestedInteractionMode: "default",
      mindMaxRuntimeMode: "auto-accept-edits",
      ttlSeconds: 900,
      createdAt: "2026-12-12T04:00:00.000Z",
      expiresAt: "2026-12-12T04:15:00.000Z",
      updatedAt: "2026-12-12T04:00:00.000Z",
    });
    expect(proposal.sourceMindSessionId).toBe("mind-sess-1");
    expect(proposal.workspace.dirty).toBe(true);

    const listParams = dispatchProposalListParamsSchema.parse({
      status: "pending",
      machineId: "mac-work-01",
      limit: 50,
    });
    expect(listParams.status).toBe("pending");

    const listResult = dispatchProposalListResultSchema.parse({
      proposals: [proposal],
      pendingCount: 1,
      totalCount: 1,
      epochId: "hub-epoch-1",
      hubSeq: 42,
    });
    expect(listResult.pendingCount).toBe(1);

    const getParams = dispatchProposalGetParamsSchema.parse({ proposalId: "prop-001" });
    expect(getParams.proposalId).toBe("prop-001");

    const getResult = dispatchProposalGetResultSchema.parse({
      proposal,
      targetMachineStatus: "online",
      epochId: "hub-epoch-1",
      hubSeq: 42,
    });
    expect(getResult.targetMachineStatus).toBe("online");

    const respondParams = dispatchProposalRespondParamsSchema.parse({
      proposalId: "prop-001",
      decision: "approve",
      prompt: "Investigate and fix the flaky SQLite backfill test, then run pnpm test.",
      runtimeMode: "approval-required",
      interactionMode: "plan",
    });
    expect(respondParams.interactionMode).toBe("plan");

    const mindSessionCoding = codingSessionSchema.parse({
      sessionId: "sess-mind-01",
      projectId: "proj-koto",
      machineId: "mac-work-01",
      harnessId: "codex",
      title: "Fix flaky backfill test",
      cwd: "/Users/dev/.koto/worktrees/proj-koto/fix-backfill",
      branch: "koto/fix-backfill",
      status: "running",
      runtimeMode: "approval-required",
      interactionMode: "plan",
      origin: "mind",
      sourceMindSessionId: "mind-sess-1",
      sourceDispatchProposalId: "prop-001",
      capabilities: {
        resumeSession: true,
        loadSession: true,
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
      sessionSeq: 1,
      queuedTurnCount: 0,
      pendingRuntimeRequestCount: 0,
      harnessLoaded: true,
      createdAt: "2026-12-12T04:01:00.000Z",
      updatedAt: "2026-12-12T04:01:00.000Z",
      lastActivityAt: "2026-12-12T04:01:00.000Z",
    });
    expect(mindSessionCoding.origin).toBe("mind");
    expect(mindSessionCoding.sourceMindSessionId).toBe("mind-sess-1");
    expect(mindSessionCoding.sourceDispatchProposalId).toBe("prop-001");

    const respondResult = dispatchProposalRespondResultSchema.parse({
      proposal: {
        ...proposal,
        status: "approved",
        editedPrompt: respondParams.prompt,
        approvedRuntimeMode: "approval-required",
        approvedInteractionMode: "plan",
        resolvedAt: "2026-12-12T04:01:00.000Z",
        resolvedByDeviceId: "ios-client-1",
        resolvedByClientActionId: "act-approve-1",
        dispatchedSessionId: "sess-mind-01",
        updatedAt: "2026-12-12T04:01:00.000Z",
      },
      dispatched: true,
      session: mindSessionCoding,
      epochId: "hub-epoch-1",
      hubSeq: 43,
    });
    expect(respondResult.dispatched).toBe(true);

    const machPolicyParams = machinePolicyUpdateParamsSchema.parse({
      machineId: "mac-work-01",
      authorizationLevel: "read-only",
      mindMaxRuntimeMode: "approval-required",
    });
    expect(machPolicyParams.authorizationLevel).toBe("read-only");

    const machPolicyRes = machinePolicyUpdateResultSchema.parse({
      machineId: "mac-work-01",
      localCeiling: "approve-required",
      effectiveAuthorizationLevel: "read-only",
      mindMaxRuntimeMode: "auto-accept-edits",
      effectiveMindMaxRuntimeMode: "approval-required",
      epochId: "hub-epoch-1",
      seq: 44,
    });
    expect(machPolicyRes.effectiveAuthorizationLevel).toBe("read-only");

    const projPolicyParams = projectPolicyUpdateParamsSchema.parse({
      machineId: "mac-work-01",
      projectId: "proj-koto",
      authorizationLevel: "read-only",
      mindMaxRuntimeMode: "approval-required",
      allowMainWorkspaceDispatch: false,
    });
    expect(projPolicyParams.allowMainWorkspaceDispatch).toBe(false);

    const projPolicyRes = projectPolicyUpdateResultSchema.parse({
      machineId: "mac-work-01",
      projectId: "proj-koto",
      localCeiling: "approve-required",
      effectiveAuthorizationLevel: "read-only",
      effectiveMindMaxRuntimeMode: "approval-required",
      project: {
        projectId: "proj-koto",
        machineId: "mac-work-01",
        rootPath: "/Users/dev/koto",
        name: "Koto",
        authorizationLevel: "read-only",
        mindMaxRuntimeMode: "approval-required",
        allowMainWorkspaceDispatch: false,
        createdAt: "2026-12-12T00:00:00.000Z",
        updatedAt: "2026-12-12T04:02:00.000Z",
      },
      epochId: "hub-epoch-1",
      seq: 45,
    });
    expect(projPolicyRes.project.authorizationLevel).toBe("read-only");

    const dispatchMeta = mindDispatchMetadataSchema.parse({
      actor: "mind",
      mode: "approved_proposal",
      sourceMindSessionId: "mind-sess-1",
      sourceDispatchProposalId: "prop-001",
      approvedByDeviceId: "ios-client-1",
      approvedAt: "2026-12-12T04:01:00.000Z",
    });
    expect(dispatchMeta.mode).toBe("approved_proposal");

    const auditEntry = auditLogEntrySchema.parse({
      seq: 1,
      side: "machine",
      eventType: "dispatch.denied",
      outcome: "denied",
      timestamp: "2026-12-12T04:02:00.000Z",
      machineId: "mac-work-01",
      projectId: "proj-koto",
      method: "session.create",
      actor: "mind",
      sourceMindSessionId: "mind-sess-1",
      reason: "localCeiling_read_only",
      prevHash: "0".repeat(64),
      entryHash: "a".repeat(64),
    });
    expect(auditEntry.side).toBe("machine");

    // Verify event payload schemas and HubDirectorySnapshot pendingDispatchProposals
    expect(dispatchProposalCreatedPayloadSchema.parse({ proposal }).proposal.proposalId).toBe(
      "prop-001",
    );
    expect(dispatchProposalResolvedPayloadSchema.parse({ proposal }).proposal.proposalId).toBe(
      "prop-001",
    );
    expect(dispatchProposalExpiredPayloadSchema.parse({ proposal }).proposal.proposalId).toBe(
      "prop-001",
    );
    expect(
      dispatchPolicyUpdatedPayloadSchema.parse({
        machineId: "mac-work-01",
        projectId: "proj-koto",
        localCeiling: "approve-required",
        effectiveAuthorizationLevel: "read-only",
        effectiveMindMaxRuntimeMode: "approval-required",
        updatedAt: "2026-12-12T04:02:00.000Z",
      }).effectiveAuthorizationLevel,
    ).toBe("read-only");

    const dirSnap = hubDirectorySnapshotSchema.parse({
      epochId: "hub-epoch-1",
      hubSeq: 45,
      hub: {
        hubId: "hub-1",
        status: "ok",
        epochId: "hub-epoch-1",
        hubSeq: 45,
        protocolVersion: 1,
        connectedMachineCount: 1,
        connectedClientCount: 1,
        startedAt: "2026-12-12T00:00:00.000Z",
      },
      machines: [],
      projects: [],
      pendingDispatchProposals: [proposal],
      generatedAt: "2026-12-12T04:02:00.000Z",
    });
    expect(dirSnap.pendingDispatchProposals).toHaveLength(1);
  });

  it("exports all Dispatch Proposal and policy schemas in deterministic JSON Schema and round-trips golden vectors", () => {
    const schema = buildProtocolJsonSchema();
    expect(schema.$defs).toMatchObject({
      DispatchProposalStatus: expect.any(Object),
      DispatchProposalAction: expect.any(Object),
      DispatchProposalDecision: expect.any(Object),
      DispatchWorkspaceTarget: expect.any(Object),
      DispatchAuthorizationMode: expect.any(Object),
      DispatchEventType: expect.any(Object),
      RpcActorKind: expect.any(Object),
      MindDispatchMetadata: expect.any(Object),
      DispatchProposalWorkspace: expect.any(Object),
      DispatchProposal: expect.any(Object),
      DispatchProposalListParams: expect.any(Object),
      DispatchProposalListResult: expect.any(Object),
      DispatchProposalGetParams: expect.any(Object),
      DispatchProposalGetResult: expect.any(Object),
      DispatchProposalRespondParams: expect.any(Object),
      DispatchProposalRespondResult: expect.any(Object),
      MachinePolicyUpdateParams: expect.any(Object),
      MachinePolicyUpdateResult: expect.any(Object),
      ProjectPolicyUpdateParams: expect.any(Object),
      ProjectPolicyUpdateResult: expect.any(Object),
      DispatchProposalCreatedPayload: expect.any(Object),
      DispatchProposalResolvedPayload: expect.any(Object),
      DispatchProposalExpiredPayload: expect.any(Object),
      DispatchPolicyUpdatedPayload: expect.any(Object),
      AuditLogEntry: expect.any(Object),
    });
    expect(schema.$defs).not.toHaveProperty("DispatchProposalUpdatedPayload");

    const vectors = JSON.parse(readFileSync(fixturesPath, "utf8")) as {
      dispatchVectors?: {
        proposal: unknown;
        handoffProposal: unknown;
        interruptProposal: unknown;
        respondParams: unknown;
        respondResult: unknown;
        machinePolicyUpdateParams: unknown;
        projectPolicyUpdateResult: unknown;
        mindCodingSession: unknown;
      };
    };
    expect(vectors.dispatchVectors).toBeDefined();
    if (!vectors.dispatchVectors) {
      throw new Error("Missing dispatchVectors in golden-vectors.json");
    }

    expect(
      JSON.parse(JSON.stringify(dispatchProposalSchema.parse(vectors.dispatchVectors.proposal))),
    ).toEqual(vectors.dispatchVectors.proposal);
    const parsedHandoff = dispatchProposalSchema.parse(vectors.dispatchVectors.handoffProposal);
    expect(parsedHandoff.autoStartTurn).toBe(false);
    expect(JSON.parse(JSON.stringify(parsedHandoff))).toEqual(
      vectors.dispatchVectors.handoffProposal,
    );
    const parsedInterrupt = dispatchProposalSchema.parse(vectors.dispatchVectors.interruptProposal);
    expect(parsedInterrupt.turnId).toBe("turn-active-01");
    expect(JSON.parse(JSON.stringify(parsedInterrupt))).toEqual(
      vectors.dispatchVectors.interruptProposal,
    );
    expect(
      JSON.parse(
        JSON.stringify(
          dispatchProposalRespondParamsSchema.parse(vectors.dispatchVectors.respondParams),
        ),
      ),
    ).toEqual(vectors.dispatchVectors.respondParams);
    expect(
      JSON.parse(
        JSON.stringify(
          dispatchProposalRespondResultSchema.parse(vectors.dispatchVectors.respondResult),
        ),
      ),
    ).toEqual(vectors.dispatchVectors.respondResult);
    expect(
      JSON.parse(
        JSON.stringify(
          machinePolicyUpdateParamsSchema.parse(vectors.dispatchVectors.machinePolicyUpdateParams),
        ),
      ),
    ).toEqual(vectors.dispatchVectors.machinePolicyUpdateParams);
    expect(
      JSON.parse(
        JSON.stringify(
          projectPolicyUpdateResultSchema.parse(vectors.dispatchVectors.projectPolicyUpdateResult),
        ),
      ),
    ).toEqual(vectors.dispatchVectors.projectPolicyUpdateResult);
    expect(
      JSON.parse(
        JSON.stringify(codingSessionSchema.parse(vectors.dispatchVectors.mindCodingSession)),
      ),
    ).toEqual(vectors.dispatchVectors.mindCodingSession);
  });

  it("computes deterministic zero-I/O audit entry hashes identical to node:crypto SHA-256", () => {
    const entryA = {
      seq: 1,
      side: "hub" as const,
      eventType: "dispatch.proposal.approved" as const,
      outcome: "approved" as const,
      timestamp: "2026-12-12T04:01:00.000Z",
      machineId: "mac-work-01",
      projectId: "proj-koto",
      proposalId: "prop-001",
      sourceMindSessionId: "mind-sess-1",
      actor: "mind" as const,
      reason: "approved by user 中文测试 🚀",
      details: { z: 1, a: ["beta", { d: true, c: null }] },
      prevHash: AUDIT_GENESIS_HASH,
    };
    const entryB = {
      prevHash: AUDIT_GENESIS_HASH,
      details: { a: ["beta", { c: null, d: true }], z: 1 },
      reason: "approved by user 中文测试 🚀",
      actor: "mind" as const,
      sourceMindSessionId: "mind-sess-1",
      proposalId: "prop-001",
      projectId: "proj-koto",
      machineId: "mac-work-01",
      timestamp: "2026-12-12T04:01:00.000Z",
      outcome: "approved" as const,
      eventType: "dispatch.proposal.approved" as const,
      side: "hub" as const,
      seq: 1,
    };

    expect(stableJsonForHash(entryA)).toBe(stableJsonForHash(entryB));
    const expected = createHash("sha256").update(stableJsonForHash(entryA), "utf8").digest("hex");
    expect(computeAuditEntryHash(entryA)).toBe(expected);
    expect(computeAuditEntryHash(entryB)).toBe(expected);
  });

  it("validates Panic Stop golden vectors, constants, and Hub/Machine panic event types (#53)", () => {
    expect(AUTO_DISPATCH_MAX_PER_MIND_TURN).toBe(3);
    expect(DISPATCH_EVENT_TYPES).toContain("panic.triggered");
    expect(DISPATCH_EVENT_TYPES).toContain("panic.cleared");
    expect(HUB_EVENT_TYPES).toContain("panic.triggered");
    expect(HUB_EVENT_TYPES).toContain("panic.cleared");
    expect(MACHINE_EVENT_TYPES).toContain("panic.triggered");
    expect(MACHINE_EVENT_TYPES).toContain("panic.cleared");
    expect(auditEventTypeSchema.parse("panic.triggered")).toBe("panic.triggered");
    expect(auditEventTypeSchema.parse("panic.cleared")).toBe("panic.cleared");
    expect(auditEventTypeSchema.parse("panic.session_interrupted")).toBe(
      "panic.session_interrupted",
    );
    expect(auditEventTypeSchema.parse("dispatch.guardrail.downgraded")).toBe(
      "dispatch.guardrail.downgraded",
    );
    expect(auditEventTypeSchema.parse("dispatch.proposal.cancelled")).toBe(
      "dispatch.proposal.cancelled",
    );

    const parsedMeta = mindDispatchMetadataSchema.parse({
      actor: "mind",
      mode: "auto_dispatch",
      sourceMindSessionId: "mind-s1",
      sourceMindTurnId: "mind-turn-1",
    });
    expect(parsedMeta.sourceMindTurnId).toBe("mind-turn-1");

    const vectorsPath = resolve(srcDir, "../fixtures/golden-vectors.json");
    const vectors = JSON.parse(readFileSync(vectorsPath, "utf8")) as {
      panicVectors?: {
        triggerParams: unknown;
        triggerResult: unknown;
        statusResult: unknown;
        clearResult: unknown;
        triggeredPayload: unknown;
        clearedPayload: unknown;
      };
    };
    expect(vectors.panicVectors).toBeDefined();
    if (!vectors.panicVectors) {
      throw new Error("Missing panicVectors in golden-vectors.json");
    }

    expect(
      JSON.parse(
        JSON.stringify(panicTriggerParamsSchema.parse(vectors.panicVectors.triggerParams)),
      ),
    ).toEqual(vectors.panicVectors.triggerParams);
    expect(
      JSON.parse(
        JSON.stringify(panicTriggerResultSchema.parse(vectors.panicVectors.triggerResult)),
      ),
    ).toEqual(vectors.panicVectors.triggerResult);
    expect(
      JSON.parse(JSON.stringify(panicStatusResultSchema.parse(vectors.panicVectors.statusResult))),
    ).toEqual(vectors.panicVectors.statusResult);
    expect(
      JSON.parse(JSON.stringify(panicClearResultSchema.parse(vectors.panicVectors.clearResult))),
    ).toEqual(vectors.panicVectors.clearResult);
    expect(
      JSON.parse(
        JSON.stringify(panicTriggeredPayloadSchema.parse(vectors.panicVectors.triggeredPayload)),
      ),
    ).toEqual(vectors.panicVectors.triggeredPayload);
    expect(
      JSON.parse(
        JSON.stringify(panicClearedPayloadSchema.parse(vectors.panicVectors.clearedPayload)),
      ),
    ).toEqual(vectors.panicVectors.clearedPayload);
    expect(panicLockStateSchema.parse({ active: false, scope: "global" }).active).toBe(false);
    expect(panicClearParamsSchema.parse({ scope: "machine", machineId: "mac-1" }).scope).toBe(
      "machine",
    );
  });
});
