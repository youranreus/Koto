import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  EventFrame,
  RuntimeRequest,
  SessionCreateResult,
  SessionGetResult,
  SessionPromptResult,
  SessionRuntimeRequestListResult,
  SessionRuntimeRequestRespondResult,
  SessionSnapshot,
  SessionStrategyUpdateResult,
} from "@koto/protocol";
import {
  EVENTS_CHANNEL,
  isKotoTransportError,
  LocalLoopbackAdapter,
  type StreamMux,
  sessionChannel,
  type TransportConnection,
} from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { createDefaultMachineConfig, saveMachineConfig } from "./config.ts";
import { MachineDaemon } from "./daemon.ts";

const FAKE_ACP_SCRIPT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "./harness/fake-acp-server.mjs",
);

const tempDirs: string[] = [];
const daemons: MachineDaemon[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function connectClient(
  url: string,
  token: string,
): Promise<{ conn: TransportConnection; mux: StreamMux }> {
  const adapter = new LocalLoopbackAdapter({ url, token });
  const conn = await adapter.connect();
  const mux = conn.createStreamMux();
  return { conn, mux };
}

async function waitFor(predicate: () => boolean, timeoutMs = 8_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) {
      return;
    }
    await new Promise((r) => setTimeout(r, 15));
  }
  throw new Error("Timed out waiting for condition");
}

afterEach(async () => {
  while (daemons.length > 0) {
    const d = daemons.pop();
    if (d !== undefined) {
      await d.shutdown({ drainTimeoutMs: 2_000 });
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("Runtime Request suspension, atomic CAS approval, and policy ceiling (#25)", () => {
  it("suspends on ACP permission & elicitation requests, enforces clientActionId, and resumes on accept/decline", async () => {
    const baseDir = makeTempDir("koto-rr-basic-daemon-");
    const projectDir = makeTempDir("koto-rr-basic-proj-");

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      acpOptions: { command: process.execPath, args: [FAKE_ACP_SCRIPT] },
      shellCapturer: async () => ({}),
    });
    daemons.push(daemon);
    const discovery = await daemon.start();
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const reg = (await client.mux.request("project.register", {
      rootPath: projectDir,
      name: "RR Basic",
    })) as { project: { projectId: string } };

    const created = (await client.mux.request(
      "session.create",
      { projectId: reg.project.projectId },
      { clientActionId: "rr-basic-create-1" },
    )) as SessionCreateResult;
    const sessionId = created.session.sessionId;

    const machineEvents: EventFrame[] = [];
    const sessionEvents: EventFrame[] = [];
    client.mux.onEvent((ev) => {
      if (ev.channel === EVENTS_CHANNEL) {
        machineEvents.push(ev);
      } else if (ev.channel === sessionChannel(sessionId)) {
        sessionEvents.push(ev);
      }
    });

    await client.mux.subscribe({
      id: "sub-events",
      channel: EVENTS_CHANNEL,
      epochId: discovery.epochId,
      afterSeq: 0,
    });
    await client.mux.subscribe({
      id: "sub-sess",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    // 1. Trigger permission request and approve with `accept`
    const turn1 = (await client.mux.request(
      "session.prompt",
      { sessionId, prompt: "PERMISSION" },
      { clientActionId: "rr-basic-prompt-1" },
    )) as SessionPromptResult;

    await waitFor(() =>
      sessionEvents.some(
        (e) =>
          e.event === "session.runtime_request.created" && e.payload.turnId === turn1.turn.turnId,
      ),
    );
    await waitFor(() =>
      machineEvents.some(
        (e) =>
          e.event === "session.updated" &&
          (e.payload.session as { status: string; pendingRuntimeRequestCount: number }).status ===
            "awaiting_approval" &&
          (e.payload.session as { pendingRuntimeRequestCount: number })
            .pendingRuntimeRequestCount === 1,
      ),
    );

    const createdEv1 = sessionEvents.find(
      (e) =>
        e.event === "session.runtime_request.created" && e.payload.turnId === turn1.turn.turnId,
    );
    const req1 = createdEv1?.payload.request as RuntimeRequest;
    expect(req1.kind).toBe("permission");
    expect(req1.status).toBe("pending");
    expect(req1.toolCall?.toolCallId).toBe("perm-tool-1");

    // Missing clientActionId must be rejected
    await expect(
      client.mux.request("session.runtime_request.respond", {
        sessionId,
        requestId: req1.requestId,
        decision: "accept",
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "invalid_request",
    );

    const respondRes1 = (await client.mux.request(
      "session.runtime_request.respond",
      {
        sessionId,
        requestId: req1.requestId,
        decision: "accept",
      },
      { clientActionId: "rr-basic-accept-1" },
    )) as SessionRuntimeRequestRespondResult;
    expect(respondRes1.request.status).toBe("resolved");
    expect(respondRes1.request.decision).toBe("accept");
    expect(respondRes1.request.selectedOptionId).toBe("allow_once");

    // Same clientActionId retry is 24h idempotent
    const retryRes1 = (await client.mux.request(
      "session.runtime_request.respond",
      {
        sessionId,
        requestId: req1.requestId,
        decision: "accept",
      },
      { clientActionId: "rr-basic-accept-1" },
    )) as SessionRuntimeRequestRespondResult;
    expect(retryRes1.request.requestId).toBe(req1.requestId);
    expect(retryRes1.sessionSeq).toBe(respondRes1.sessionSeq);

    await waitFor(() =>
      sessionEvents.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === turn1.turn.turnId,
      ),
    );
    const msg1 = sessionEvents.find(
      (e) => e.event === "session.assistant_message" && e.payload.turnId === turn1.turn.turnId,
    );
    expect(msg1?.payload.text).toBe("PERMISSION_OUTCOME=selected:allow_once");

    // 2. Trigger permission request and reject with `decline`
    const turn2 = (await client.mux.request(
      "session.prompt",
      { sessionId, prompt: "PERMISSION" },
      { clientActionId: "rr-basic-prompt-2" },
    )) as SessionPromptResult;

    await waitFor(() =>
      sessionEvents.some(
        (e) =>
          e.event === "session.runtime_request.created" && e.payload.turnId === turn2.turn.turnId,
      ),
    );
    const req2 = sessionEvents.find(
      (e) =>
        e.event === "session.runtime_request.created" && e.payload.turnId === turn2.turn.turnId,
    )?.payload.request as RuntimeRequest;

    await client.mux.request(
      "session.runtime_request.respond",
      {
        sessionId,
        requestId: req2.requestId,
        decision: "decline",
      },
      { clientActionId: "rr-basic-decline-2" },
    );

    await waitFor(() =>
      sessionEvents.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === turn2.turn.turnId,
      ),
    );
    const msg2 = sessionEvents.find(
      (e) => e.event === "session.assistant_message" && e.payload.turnId === turn2.turn.turnId,
    );
    expect(msg2?.payload.text).toBe("PERMISSION_OUTCOME=selected:reject_once");

    // 3. Trigger structured `elicitation` request and respond with structured payload
    const turn3 = (await client.mux.request(
      "session.prompt",
      { sessionId, prompt: "ELICITATION" },
      { clientActionId: "rr-basic-prompt-3" },
    )) as SessionPromptResult;

    await waitFor(() =>
      sessionEvents.some(
        (e) =>
          e.event === "session.runtime_request.created" && e.payload.turnId === turn3.turn.turnId,
      ),
    );
    const req3 = sessionEvents.find(
      (e) =>
        e.event === "session.runtime_request.created" && e.payload.turnId === turn3.turn.turnId,
    )?.payload.request as RuntimeRequest;
    expect(req3.kind).toBe("elicitation");
    expect(req3.title).toBe("Choose deployment target");
    expect(req3.requestedSchema).toBeDefined();

    await client.mux.request(
      "session.runtime_request.respond",
      {
        sessionId,
        requestId: req3.requestId,
        decision: "accept",
        selectedOptionId: "staging",
        responsePayload: { env: "staging" },
      },
      { clientActionId: "rr-basic-elicit-3" },
    );

    await waitFor(() =>
      sessionEvents.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === turn3.turn.turnId,
      ),
    );
    const msg3 = sessionEvents.find(
      (e) => e.event === "session.assistant_message" && e.payload.turnId === turn3.turn.turnId,
    );
    expect(msg3?.payload.text).toBe(
      `ELICITATION_OUTCOME=${JSON.stringify({ action: "accept", content: { env: "staging" } })}`,
    );

    await client.conn.close();
  });

  it("honors acceptForSession within the same session and persists acceptAlways across sessions", async () => {
    const baseDir = makeTempDir("koto-rr-policy-daemon-");
    const projectDir = makeTempDir("koto-rr-policy-proj-");

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      acpOptions: { command: process.execPath, args: [FAKE_ACP_SCRIPT] },
      shellCapturer: async () => ({}),
    });
    daemons.push(daemon);
    const discovery = await daemon.start();
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const reg = (await client.mux.request("project.register", {
      rootPath: projectDir,
      name: "RR Policy",
    })) as { project: { projectId: string } };

    // Session A: PERMISSION_TWICE -> first approved with acceptForSession -> second auto-approved
    const sessA = (
      (await client.mux.request(
        "session.create",
        { projectId: reg.project.projectId },
        { clientActionId: "pol-create-a" },
      )) as SessionCreateResult
    ).session.sessionId;

    const eventsA: EventFrame[] = [];
    client.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessA)) {
        eventsA.push(ev);
      }
    });
    await client.mux.subscribe({
      id: "sub-a",
      channel: sessionChannel(sessA),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    const turnA = (await client.mux.request(
      "session.prompt",
      { sessionId: sessA, prompt: "PERMISSION_TWICE" },
      { clientActionId: "pol-prompt-a" },
    )) as SessionPromptResult;

    await waitFor(() => eventsA.some((e) => e.event === "session.runtime_request.created"));
    const reqA = eventsA.find((e) => e.event === "session.runtime_request.created")?.payload
      .request as RuntimeRequest;

    await client.mux.request(
      "session.runtime_request.respond",
      {
        sessionId: sessA,
        requestId: reqA.requestId,
        decision: "acceptForSession",
      },
      { clientActionId: "pol-accept-sess-a" },
    );

    await waitFor(() =>
      eventsA.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === turnA.turn.turnId,
      ),
    );

    // Only ONE runtime_request.created should have been emitted for the two identical permission calls
    const createdEventsA = eventsA.filter((e) => e.event === "session.runtime_request.created");
    expect(createdEventsA).toHaveLength(1);

    const msgA = eventsA.find(
      (e) => e.event === "session.assistant_message" && e.payload.turnId === turnA.turn.turnId,
    );
    expect(msgA?.payload.text).toBe(
      "PERMISSION_1=selected:allow_once;PERMISSION_2=selected:allow_once",
    );

    // Session B: acceptForSession does NOT leak into new session -> suspends -> approve with acceptAlways
    const sessB = (
      (await client.mux.request(
        "session.create",
        { projectId: reg.project.projectId },
        { clientActionId: "pol-create-b" },
      )) as SessionCreateResult
    ).session.sessionId;

    const eventsB: EventFrame[] = [];
    client.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessB)) {
        eventsB.push(ev);
      }
    });
    await client.mux.subscribe({
      id: "sub-b",
      channel: sessionChannel(sessB),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    const turnB = (await client.mux.request(
      "session.prompt",
      { sessionId: sessB, prompt: "PERMISSION" },
      { clientActionId: "pol-prompt-b" },
    )) as SessionPromptResult;

    await waitFor(() => eventsB.some((e) => e.event === "session.runtime_request.created"));
    const reqB = eventsB.find((e) => e.event === "session.runtime_request.created")?.payload
      .request as RuntimeRequest;

    await client.mux.request(
      "session.runtime_request.respond",
      {
        sessionId: sessB,
        requestId: reqB.requestId,
        decision: "acceptAlways",
      },
      { clientActionId: "pol-accept-always-b" },
    );

    await waitFor(() =>
      eventsB.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === turnB.turn.turnId,
      ),
    );
    const msgB = eventsB.find(
      (e) => e.event === "session.assistant_message" && e.payload.turnId === turnB.turn.turnId,
    );
    expect(msgB?.payload.text).toBe("PERMISSION_OUTCOME=selected:allow_always");

    // Session C: acceptAlways persists across sessions -> auto-approved with 0 Runtime Requests!
    const sessC = (
      (await client.mux.request(
        "session.create",
        { projectId: reg.project.projectId },
        { clientActionId: "pol-create-c" },
      )) as SessionCreateResult
    ).session.sessionId;

    const eventsC: EventFrame[] = [];
    client.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessC)) {
        eventsC.push(ev);
      }
    });
    await client.mux.subscribe({
      id: "sub-c",
      channel: sessionChannel(sessC),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    const turnC = (await client.mux.request(
      "session.prompt",
      { sessionId: sessC, prompt: "PERMISSION" },
      { clientActionId: "pol-prompt-c" },
    )) as SessionPromptResult;

    await waitFor(() =>
      eventsC.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === turnC.turn.turnId,
      ),
    );
    expect(eventsC.filter((e) => e.event === "session.runtime_request.created")).toHaveLength(0);
    const msgC = eventsC.find(
      (e) => e.event === "session.assistant_message" && e.payload.turnId === turnC.turn.turnId,
    );
    expect(msgC?.payload.text).toBe("PERMISSION_OUTCOME=selected:allow_always");

    await client.conn.close();
  });

  it("enforces Machine and Project maxRuntimeMode hard ceilings (tighten-only, never loosen) across create, prompt, and strategy update", async () => {
    const baseDir = makeTempDir("koto-ceiling-daemon-");
    const projectDir1 = makeTempDir("koto-ceiling-proj-1-");
    const projectDir2 = makeTempDir("koto-ceiling-proj-2-");
    const userdataDir = join(baseDir, "userdata");
    mkdirSync(userdataDir, { recursive: true, mode: 0o700 });
    saveMachineConfig(
      join(userdataDir, "config.json"),
      createDefaultMachineConfig({
        maxRuntimeMode: "auto",
        mindMaxRuntimeMode: "auto-accept-edits",
      }),
    );

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      acpOptions: { command: process.execPath, args: [FAKE_ACP_SCRIPT] },
      shellCapturer: async () => ({}),
    });
    daemons.push(daemon);
    const discovery = await daemon.start();
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    // Project cannot loosen beyond machine.maxRuntimeMode ("auto")
    await expect(
      client.mux.request("project.register", {
        rootPath: projectDir1,
        maxRuntimeMode: "full-access",
      }),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // Project P1 tightens to "auto-accept-edits"
    const p1 = (await client.mux.request("project.register", {
      rootPath: projectDir1,
      name: "Tightened Project",
      maxRuntimeMode: "auto-accept-edits",
    })) as { project: { projectId: string; maxRuntimeMode?: string } };
    expect(p1.project.maxRuntimeMode).toBe("auto-accept-edits");

    // project.update cannot loosen beyond machine ceiling
    await expect(
      client.mux.request(
        "project.update",
        { projectId: p1.project.projectId, maxRuntimeMode: "full-access" },
        { clientActionId: "ceil-upd-1" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // session.create above project ceiling ("auto" > "auto-accept-edits") -> forbidden
    await expect(
      client.mux.request(
        "session.create",
        { projectId: p1.project.projectId, runtimeMode: "auto" },
        { clientActionId: "ceil-sess-forbidden" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // session.create within project ceiling succeeds
    const created = (await client.mux.request(
      "session.create",
      {
        projectId: p1.project.projectId,
        runtimeMode: "approval-required",
        interactionMode: "default",
      },
      { clientActionId: "ceil-sess-ok" },
    )) as SessionCreateResult;
    const sessionId = created.session.sessionId;

    // session.strategy.update within ceiling succeeds
    const stratOk = (await client.mux.request(
      "session.strategy.update",
      {
        sessionId,
        runtimeMode: "auto-accept-edits",
        interactionMode: "plan",
      },
      { clientActionId: "ceil-strat-ok" },
    )) as SessionStrategyUpdateResult;
    expect(stratOk.session.runtimeMode).toBe("auto-accept-edits");
    expect(stratOk.session.interactionMode).toBe("default");

    // session.strategy.update above project ceiling -> forbidden, mode unchanged
    await expect(
      client.mux.request(
        "session.strategy.update",
        { sessionId, runtimeMode: "auto" },
        { clientActionId: "ceil-strat-forbidden" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // session.prompt above project ceiling -> forbidden
    await expect(
      client.mux.request(
        "session.prompt",
        { sessionId, prompt: "hello", runtimeMode: "auto" },
        { clientActionId: "ceil-prompt-forbidden" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    // Verify stored session runtimeMode was NOT loosened
    const fetched = (await client.mux.request("session.get", {
      sessionId,
    })) as SessionGetResult;
    expect(fetched.session.runtimeMode).toBe("auto-accept-edits");

    // Project P2 tightens to "approval-required" -> mind session respects min(machine, project, mind)
    const p2 = (await client.mux.request("project.register", {
      rootPath: projectDir2,
      name: "Strict Project",
      maxRuntimeMode: "approval-required",
    })) as { project: { projectId: string } };

    await expect(
      client.mux.request(
        "session.create",
        {
          projectId: p2.project.projectId,
          origin: "mind",
          runtimeMode: "auto-accept-edits",
        },
        { clientActionId: "ceil-mind-forbidden" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );

    await client.conn.close();
  });

  it("enforces atomic CAS (First-Response-Wins) under concurrent dual-client approvals and broadcasts dismissal to all subscribers", async () => {
    const baseDir = makeTempDir("koto-cas-daemon-");
    const projectDir = makeTempDir("koto-cas-proj-");

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      acpOptions: { command: process.execPath, args: [FAKE_ACP_SCRIPT] },
      shellCapturer: async () => ({}),
    });
    daemons.push(daemon);
    const discovery = await daemon.start();

    const clientA = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    const clientB = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const reg = (await clientA.mux.request("project.register", {
      rootPath: projectDir,
      name: "CAS Project",
    })) as { project: { projectId: string } };

    const created = (await clientA.mux.request(
      "session.create",
      { projectId: reg.project.projectId },
      { clientActionId: "cas-create-1" },
    )) as SessionCreateResult;
    const sessionId = created.session.sessionId;

    const eventsA: EventFrame[] = [];
    const eventsB: EventFrame[] = [];
    clientA.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        eventsA.push(ev);
      }
    });
    clientB.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        eventsB.push(ev);
      }
    });

    await clientA.mux.subscribe({
      id: "sub-cas-a",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });
    await clientB.mux.subscribe({
      id: "sub-cas-b",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    const turn = (await clientA.mux.request(
      "session.prompt",
      { sessionId, prompt: "PERMISSION" },
      { clientActionId: "cas-prompt-1" },
    )) as SessionPromptResult;

    await waitFor(
      () =>
        eventsA.some((e) => e.event === "session.runtime_request.created") &&
        eventsB.some((e) => e.event === "session.runtime_request.created"),
    );

    const req = eventsA.find((e) => e.event === "session.runtime_request.created")?.payload
      .request as RuntimeRequest;

    // Concurrent race from two different clients with distinct clientActionIds
    const [resA, resB] = await Promise.allSettled([
      clientA.mux.request(
        "session.runtime_request.respond",
        { sessionId, requestId: req.requestId, decision: "accept" },
        { clientActionId: "cas-client-a" },
      ),
      clientB.mux.request(
        "session.runtime_request.respond",
        { sessionId, requestId: req.requestId, decision: "decline" },
        { clientActionId: "cas-client-b" },
      ),
    ]);

    const fulfilled = [resA, resB].filter((r) => r.status === "fulfilled");
    const rejected = [resA, resB].filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const loserErr = (rejected[0] as PromiseRejectedResult).reason;
    expect(isKotoTransportError(loserErr)).toBe(true);
    if (isKotoTransportError(loserErr)) {
      expect(loserErr.kotoError.code).toBe("already_resolved");
    }

    const winnerResult = (
      fulfilled[0] as PromiseFulfilledResult<SessionRuntimeRequestRespondResult>
    ).value;
    const winningDecision = winnerResult.request.decision;

    // Both clients must receive the single authoritative `session.runtime_request.resolved` event
    await waitFor(
      () =>
        eventsA.some((e) => e.event === "session.runtime_request.resolved") &&
        eventsB.some((e) => e.event === "session.runtime_request.resolved"),
    );
    expect(eventsA.filter((e) => e.event === "session.runtime_request.resolved")).toHaveLength(1);
    expect(eventsB.filter((e) => e.event === "session.runtime_request.resolved")).toHaveLength(1);

    const resolvedOnB = eventsB.find((e) => e.event === "session.runtime_request.resolved")?.payload
      .request as RuntimeRequest;
    expect(resolvedOnB.decision).toBe(winningDecision);

    // Late arrival with another clientActionId also receives already_resolved
    await expect(
      clientB.mux.request(
        "session.runtime_request.respond",
        { sessionId, requestId: req.requestId, decision: "decline" },
        { clientActionId: "cas-client-b-late" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "already_resolved",
    );

    // Late arrival with an invalid selectedOptionId on an already-resolved Runtime Request must still return already_resolved (not invalid_request)
    await expect(
      clientB.mux.request(
        "session.runtime_request.respond",
        {
          sessionId,
          requestId: req.requestId,
          decision: "accept",
          selectedOptionId: "nonexistent_option_id",
        },
        { clientActionId: "cas-client-b-late-invalid-option" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "already_resolved",
    );

    await waitFor(() =>
      eventsA.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === turn.turn.turnId,
      ),
    );
    const msg = eventsA.find(
      (e) => e.event === "session.assistant_message" && e.payload.turnId === turn.turn.turnId,
    );
    const expectedOutcome =
      winningDecision === "accept" ? "selected:allow_once" : "selected:reject_once";
    expect(msg?.payload.text).toBe(`PERMISSION_OUTCOME=${expectedOutcome}`);

    await clientA.conn.close();
    await clientB.conn.close();
  });

  it("recovers pending Runtime Requests across disconnect/reconnect via snapshot and list RPC", async () => {
    const baseDir = makeTempDir("koto-reconn-rr-daemon-");
    const projectDir = makeTempDir("koto-reconn-rr-proj-");

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      acpOptions: { command: process.execPath, args: [FAKE_ACP_SCRIPT] },
      shellCapturer: async () => ({}),
    });
    daemons.push(daemon);
    const discovery = await daemon.start();

    const client1 = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    const reg = (await client1.mux.request("project.register", {
      rootPath: projectDir,
      name: "Reconnect RR",
    })) as { project: { projectId: string } };

    const created = (await client1.mux.request(
      "session.create",
      { projectId: reg.project.projectId },
      { clientActionId: "reconn-create-1" },
    )) as SessionCreateResult;
    const sessionId = created.session.sessionId;

    const events1: EventFrame[] = [];
    client1.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        events1.push(ev);
      }
    });
    await client1.mux.subscribe({
      id: "sub-reconn-1",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    const turn = (await client1.mux.request(
      "session.prompt",
      { sessionId, prompt: "PERMISSION" },
      { clientActionId: "reconn-prompt-1" },
    )) as SessionPromptResult;

    await waitFor(() => events1.some((e) => e.event === "session.runtime_request.created"));

    // Client 1 disconnects while Runtime Request is pending
    await client1.conn.close();

    // Client 2 reconnects fresh and inspects snapshot, session.get, and runtime_request.list
    const client2 = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    const snapshot = (await client2.mux.request("session.snapshot", {
      sessionId,
    })) as SessionSnapshot;
    expect(snapshot.session.status).toBe("awaiting_approval");
    expect(snapshot.session.pendingRuntimeRequestCount).toBe(1);
    expect(snapshot.pendingRuntimeRequests).toHaveLength(1);
    const pendingReq = snapshot.pendingRuntimeRequests[0];
    if (pendingReq === undefined) {
      throw new Error("Expected a pending Runtime Request in snapshot");
    }
    expect(pendingReq.status).toBe("pending");

    const listRes = (await client2.mux.request("session.runtime_request.list", {
      sessionId,
      status: "pending",
    })) as SessionRuntimeRequestListResult;
    expect(listRes.requests.map((r) => r.requestId)).toEqual([pendingReq.requestId]);

    const events2: EventFrame[] = [];
    client2.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        events2.push(ev);
      }
    });
    await client2.mux.subscribe({
      id: "sub-reconn-2",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: snapshot.sessionSeq,
    });

    // Client 2 approves the recovered pending Runtime Request
    await client2.mux.request(
      "session.runtime_request.respond",
      {
        sessionId,
        requestId: pendingReq.requestId,
        decision: "accept",
      },
      { clientActionId: "reconn-accept-1" },
    );

    await waitFor(() =>
      events2.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === turn.turn.turnId,
      ),
    );
    const msg = events2.find(
      (e) => e.event === "session.assistant_message" && e.payload.turnId === turn.turn.turnId,
    );
    expect(msg?.payload.text).toBe("PERMISSION_OUTCOME=selected:allow_once");

    await client2.conn.close();
  });

  it("cleanly cancels pending Runtime Requests on session.cancel and subprocess crash with zero ghost requests", async () => {
    const baseDir = makeTempDir("koto-cleanup-rr-daemon-");
    const projectDir = makeTempDir("koto-cleanup-rr-proj-");

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      acpOptions: { command: process.execPath, args: [FAKE_ACP_SCRIPT] },
      shellCapturer: async () => ({}),
    });
    daemons.push(daemon);
    const discovery = await daemon.start();
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const reg = (await client.mux.request("project.register", {
      rootPath: projectDir,
      name: "Cleanup RR",
    })) as { project: { projectId: string } };

    // Case A: session.cancel while Runtime Request is pending
    const sessA = (
      (await client.mux.request(
        "session.create",
        { projectId: reg.project.projectId },
        { clientActionId: "clean-create-a" },
      )) as SessionCreateResult
    ).session.sessionId;

    const eventsA: EventFrame[] = [];
    client.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessA)) {
        eventsA.push(ev);
      }
    });
    await client.mux.subscribe({
      id: "sub-clean-a",
      channel: sessionChannel(sessA),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    await client.mux.request(
      "session.prompt",
      { sessionId: sessA, prompt: "PERMISSION" },
      { clientActionId: "clean-prompt-a" },
    );
    await waitFor(() => eventsA.some((e) => e.event === "session.runtime_request.created"));
    const reqA = eventsA.find((e) => e.event === "session.runtime_request.created")?.payload
      .request as RuntimeRequest;

    await client.mux.request(
      "session.cancel",
      { sessionId: sessA },
      { clientActionId: "clean-cancel-a" },
    );

    await waitFor(() => eventsA.some((e) => e.event === "session.runtime_request.resolved"));
    await waitFor(() =>
      eventsA.some(
        (e) => e.event === "session.turn.cancelled" || e.event === "session.turn.completed",
      ),
    );

    const resolvedA = eventsA.find((e) => e.event === "session.runtime_request.resolved")?.payload
      .request as RuntimeRequest;
    expect(resolvedA.status).toBe("cancelled");
    expect(resolvedA.resolutionReason).toBe("turn_cancelled");

    const snapA = (await client.mux.request("session.snapshot", {
      sessionId: sessA,
    })) as SessionSnapshot;
    expect(snapA.pendingRuntimeRequests).toHaveLength(0);
    expect(snapA.session.pendingRuntimeRequestCount).toBe(0);

    await expect(
      client.mux.request(
        "session.runtime_request.respond",
        { sessionId: sessA, requestId: reqA.requestId, decision: "accept" },
        { clientActionId: "clean-late-respond-a" },
      ),
    ).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "already_resolved",
    );

    // Case B: Subprocess crash while Runtime Request is pending
    const sessB = (
      (await client.mux.request(
        "session.create",
        { projectId: reg.project.projectId },
        { clientActionId: "clean-create-b" },
      )) as SessionCreateResult
    ).session.sessionId;

    const eventsB: EventFrame[] = [];
    client.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessB)) {
        eventsB.push(ev);
      }
    });
    await client.mux.subscribe({
      id: "sub-clean-b",
      channel: sessionChannel(sessB),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    await client.mux.request(
      "session.prompt",
      { sessionId: sessB, prompt: "CRASH_DURING_PERMISSION" },
      { clientActionId: "clean-prompt-b" },
    );

    await waitFor(() => eventsB.some((e) => e.event === "session.turn.interrupted"));
    await waitFor(() => eventsB.some((e) => e.event === "session.runtime_request.resolved"));

    const resolvedB = eventsB.find((e) => e.event === "session.runtime_request.resolved")?.payload
      .request as RuntimeRequest;
    expect(resolvedB.status).toBe("cancelled");
    expect(resolvedB.resolutionReason).toBe("harness_crashed");

    const snapB = (await client.mux.request("session.snapshot", {
      sessionId: sessB,
    })) as SessionSnapshot;
    expect(snapB.pendingRuntimeRequests).toHaveLength(0);
    expect(snapB.session.pendingRuntimeRequestCount).toBe(0);
    expect(snapB.session.status).toBe("interrupted");

    await client.conn.close();
  });

  it("clamps already-queued turn runtimeMode when project.update tightens maxRuntimeMode before dispatch", async () => {
    const baseDir = makeTempDir("koto-queue-ceil-daemon-");
    const projectDir = makeTempDir("koto-queue-ceil-proj-");
    const userdataDir = join(baseDir, "userdata");
    mkdirSync(userdataDir, { recursive: true, mode: 0o700 });
    saveMachineConfig(
      join(userdataDir, "config.json"),
      createDefaultMachineConfig({ maxRuntimeMode: "auto" }),
    );

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      acpOptions: { command: process.execPath, args: [FAKE_ACP_SCRIPT] },
      shellCapturer: async () => ({}),
    });
    daemons.push(daemon);
    const discovery = await daemon.start();
    const client = await connectClient(discovery.wsUrl, discovery.loopbackToken);

    const reg = (await client.mux.request("project.register", {
      rootPath: projectDir,
      name: "Queue Ceiling Project",
      maxRuntimeMode: "auto",
    })) as { project: { projectId: string } };

    const created = (await client.mux.request(
      "session.create",
      { projectId: reg.project.projectId, runtimeMode: "auto" },
      { clientActionId: "qceil-create-1" },
    )) as SessionCreateResult;
    const sessionId = created.session.sessionId;

    const events: EventFrame[] = [];
    client.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        events.push(ev);
      }
    });
    await client.mux.subscribe({
      id: "sub-qceil",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    // Turn 1 suspends on PERMISSION so Turn 2 stays deterministically queued
    const turn1 = (await client.mux.request(
      "session.prompt",
      { sessionId, prompt: "PERMISSION", runtimeMode: "auto" },
      { clientActionId: "qceil-prompt-1" },
    )) as SessionPromptResult;
    expect(turn1.queued).toBe(false);

    await waitFor(() =>
      events.some(
        (e) =>
          e.event === "session.runtime_request.created" && e.payload.turnId === turn1.turn.turnId,
      ),
    );
    const req1 = events.find(
      (e) =>
        e.event === "session.runtime_request.created" && e.payload.turnId === turn1.turn.turnId,
    )?.payload.request as RuntimeRequest;

    // Queue Turn 2 with runtimeMode: "auto" (allowed at enqueue time)
    const turn2 = (await client.mux.request(
      "session.prompt",
      { sessionId, prompt: "ECHO_META", runtimeMode: "auto" },
      { clientActionId: "qceil-prompt-2" },
    )) as SessionPromptResult;
    expect(turn2.queued).toBe(true);
    expect(turn2.turn.runtimeMode).toBe("auto");

    const turn3 = (await client.mux.request(
      "session.prompt",
      { sessionId, prompt: "ECHO_META", interactionMode: "plan", runtimeMode: "auto-accept-edits" },
      { clientActionId: "qceil-prompt-3" },
    )) as SessionPromptResult;
    expect(turn3.queued).toBe(true);
    await client.mux.request(
      "session.strategy.update",
      { sessionId, interactionMode: "default", runtimeMode: "approval-required" },
      { clientActionId: "qceil-change-next" },
    );

    // Tighten project.maxRuntimeMode to "approval-required" while Turn 2 is queued
    await client.mux.request(
      "project.update",
      { projectId: reg.project.projectId, maxRuntimeMode: "approval-required" },
      { clientActionId: "qceil-proj-tighten" },
    );

    // Unblock Turn 1 so Turn 2 is dequeued and dispatched to the Harness
    await client.mux.request(
      "session.runtime_request.respond",
      { sessionId, requestId: req1.requestId, decision: "accept" },
      { clientActionId: "qceil-accept-1" },
    );

    await waitFor(() =>
      events.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === turn2.turn.turnId,
      ),
    );

    const msg2 = events.find(
      (e) => e.event === "session.assistant_message" && e.payload.turnId === turn2.turn.turnId,
    );
    expect(msg2).toBeDefined();
    const meta = JSON.parse(String(msg2?.payload.text)) as {
      promptMeta: { runtimeMode: string } | null;
    };
    expect(meta.promptMeta).toMatchObject({
      runtimeMode: "approval-required",
      interactionMode: "default",
    });
    await waitFor(() =>
      events.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === turn3.turn.turnId,
      ),
    );
    const msg3 = events.find(
      (e) => e.event === "session.assistant_message" && e.payload.turnId === turn3.turn.turnId,
    );
    expect(JSON.parse(String(msg3?.payload.text)).promptMeta).toMatchObject({
      runtimeMode: "approval-required",
      interactionMode: "default",
    });

    const fetched = (await client.mux.request("session.get", {
      sessionId,
    })) as SessionGetResult;
    expect(fetched.session.runtimeMode).toBe("approval-required");

    await client.conn.close();
  });

  it("completes full M1 loop: create session -> stream -> request_permission suspend & approve -> persist -> disconnect & reconnect replay with zero lost events", async () => {
    const baseDir = makeTempDir("koto-m1-e2e-daemon-");
    const projectDir = makeTempDir("koto-m1-e2e-proj-");

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      acpOptions: { command: process.execPath, args: [FAKE_ACP_SCRIPT] },
      shellCapturer: async () => ({}),
    });
    daemons.push(daemon);
    const discovery = await daemon.start();

    const client1 = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    const reg = (await client1.mux.request("project.register", {
      rootPath: projectDir,
      name: "M1LoopProject",
    })) as { project: { projectId: string } };

    const created = (await client1.mux.request(
      "session.create",
      {
        projectId: reg.project.projectId,
        harnessId: "acp",
        title: "M1 Full Acceptance Loop",
      },
      { clientActionId: "m1-e2e-create" },
    )) as SessionCreateResult;
    const sessionId = created.session.sessionId;

    const eventsBeforeDisconnect: EventFrame[] = [];
    const ephemeralsBeforeDisconnect: Array<{ event: string }> = [];
    client1.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        eventsBeforeDisconnect.push(ev);
      }
    });
    client1.mux.onEphemeral((ep) => {
      if (ep.channel === sessionChannel(sessionId)) {
        ephemeralsBeforeDisconnect.push({ event: ep.event });
      }
    });
    await client1.mux.subscribe({
      id: "sub-m1-e2e-1",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    // Trigger turn that suspends on session/request_permission
    const promptRes = (await client1.mux.request(
      "session.prompt",
      { sessionId, prompt: "PERMISSION" },
      { clientActionId: "m1-e2e-prompt" },
    )) as SessionPromptResult;

    await waitFor(() =>
      eventsBeforeDisconnect.some(
        (e) =>
          e.event === "session.runtime_request.created" &&
          e.payload.turnId === promptRes.turn.turnId,
      ),
    );

    const createdReqEvent = eventsBeforeDisconnect.find(
      (e) =>
        e.event === "session.runtime_request.created" && e.payload.turnId === promptRes.turn.turnId,
    );
    const runtimeReq = createdReqEvent?.payload.request as RuntimeRequest;
    expect(runtimeReq.status).toBe("pending");

    // Record seq cursor right at suspension and simulate disconnect BEFORE approval completes
    const seqAtSuspend = Math.max(...eventsBeforeDisconnect.map((e) => e.seq));

    // Approve the pending Runtime Request
    await client1.mux.request(
      "session.runtime_request.respond",
      { sessionId, requestId: runtimeReq.requestId, decision: "accept" },
      { clientActionId: "m1-e2e-approve" },
    );

    // Wait for completion on client1, then verify streaming ephemerals before closing connection
    await waitFor(() =>
      eventsBeforeDisconnect.some(
        (e) => e.event === "session.turn.completed" && e.payload.turnId === promptRes.turn.turnId,
      ),
    );
    const streamingDeltaEvents = new Set([
      "turn.text_delta",
      "turn.thinking_delta",
      "turn.tool_call_delta",
    ]);
    expect(ephemeralsBeforeDisconnect.some((ep) => streamingDeltaEvents.has(ep.event))).toBe(true);
    const allSeqsFromClient1 = eventsBeforeDisconnect.map((e) => e.seq);
    const finalSeq = Math.max(...allSeqsFromClient1);
    await client1.conn.close();

    // Simulate a reconnecting client resuming from seqAtSuspend (as if disconnected during approval)
    const client2 = await connectClient(discovery.wsUrl, discovery.loopbackToken);
    const replayedAfterSuspend: EventFrame[] = [];
    client2.mux.onEvent((ev) => {
      if (ev.channel === sessionChannel(sessionId)) {
        replayedAfterSuspend.push(ev);
      }
    });
    await client2.mux.subscribe({
      id: "sub-m1-e2e-2",
      channel: sessionChannel(sessionId),
      epochId: discovery.epochId,
      afterSeq: seqAtSuspend,
    });

    await waitFor(() => replayedAfterSuspend.some((e) => e.seq === finalSeq));

    // Verify contiguous replay with zero lost frames and zero duplicates
    const expectedTailSeqs = allSeqsFromClient1.filter((s) => s > seqAtSuspend);
    expect(replayedAfterSuspend.map((e) => e.seq)).toEqual(expectedTailSeqs);
    expect(replayedAfterSuspend.some((e) => e.event === "session.runtime_request.resolved")).toBe(
      true,
    );
    expect(replayedAfterSuspend.some((e) => e.event === "session.assistant_message")).toBe(true);
    expect(replayedAfterSuspend.some((e) => e.event === "session.turn.completed")).toBe(true);

    // Verify persisted snapshot has zero ghost pending requests
    const snap = (await client2.mux.request("session.snapshot", {
      sessionId,
    })) as SessionSnapshot;
    expect(snap.pendingRuntimeRequests).toHaveLength(0);
    expect(snap.session.status).toBe("idle");
    expect(snap.session.pendingRuntimeRequestCount).toBe(0);
    expect(snap.sessionSeq).toBe(finalSeq);

    await client2.conn.close();
  });
});

async function questionSession(prompt: string, harnessId = "codex") {
  const baseDir = makeTempDir("koto-question-");
  const projectDir = makeTempDir("koto-project-");
  async function start() {
    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      acpOptions: { command: process.execPath, args: [FAKE_ACP_SCRIPT] },
      codexOptions: {
        command: process.execPath,
        args: [resolve(dirname(FAKE_ACP_SCRIPT), "fake-codex-server.mjs")],
      },
      shellCapturer: async () => ({}),
    });
    daemons.push(daemon);
    const d = await daemon.start();
    const connect = () => connectClient(d.wsUrl, d.loopbackToken);
    return { daemon, d, connect, client: await connect() };
  }
  const machine = await start();
  const { client, d } = machine;
  const { project } = (await client.mux.request("project.register", {
    rootPath: projectDir,
    name: "Question",
  })) as { project: { projectId: string } };
  const {
    session: { sessionId },
  } = (await client.mux.request(
    "session.create",
    { projectId: project.projectId, harnessId },
    { clientActionId: "create" },
  )) as SessionCreateResult;
  const events: EventFrame[] = [];
  client.mux.onEvent((e) => {
    events.push(e);
  });
  await client.mux.subscribe({
    id: "question",
    channel: sessionChannel(sessionId),
    epochId: d.epochId,
    afterSeq: 0,
  });
  await client.mux.request("session.prompt", { sessionId, prompt }, { clientActionId: "prompt" });
  return { ...machine, start, sessionId, events };
}

it("keeps one Codex question after completion and restart and sends one follow-up across clients", async () => {
  const { daemon, start, events, sessionId, client } = await questionSession("ASYNC_QUESTION");
  await waitFor(() => events.some((e) => e.event === "session.turn.completed"));
  expect(events.filter((e) => e.event === "session.runtime_request.created")).toHaveLength(1);
  await client.conn.close();
  await daemon.shutdown({ drainTimeoutMs: 2000 });
  daemons.pop();
  const { client: a, connect } = await start();
  const b = await connect();
  const snapshot = async (mux: StreamMux) =>
    (await mux.request("session.snapshot", { sessionId })) as SessionSnapshot;
  const before = await snapshot(a.mux);
  expect(before.pendingRuntimeRequests).toHaveLength(1);
  const req = before.pendingRuntimeRequests[0];
  if (!req) throw new Error("Missing question");
  expect(req.requestedSchema?.questions).toMatchObject([
    { id: "previous" },
    { id: "env", options: [{ value: "test" }, { value: "preview" }, { value: "prod" }] },
  ]);
  const answer = (mux: StreamMux, clientActionId: string, env: string) =>
    mux.request(
      "session.runtime_request.respond",
      { sessionId, requestId: req.requestId, decision: "accept", responsePayload: { env } },
      { clientActionId },
    );
  await expect(answer(a.mux, "invalid", "unknown")).rejects.toBeDefined();
  const results = await Promise.allSettled([
    answer(a.mux, "a", "test"),
    answer(b.mux, "b", "prod"),
  ]);
  expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
  const first = results[0]?.status === "fulfilled";
  const retry = await answer(b.mux, first ? "a" : "b", first ? "test" : "prod");
  expect(results[first ? 0 : 1]).toMatchObject({ value: retry });
  const after = await snapshot(b.mux);
  expect(after.pendingRuntimeRequests).toEqual([]);
  const messages = after.recentEvents.filter((e) => e.event === "session.user_message");
  expect(messages).toHaveLength(2);
  expect(messages[1]?.payload.text).toBe(
    `第 2 题 · 服务端：部署到哪里？\n${first ? "测试" : "生产"}`,
  );
});

it("resumes synchronous Codex questions with independent answers and explicit constraints", async () => {
  const { client, events, sessionId } = await questionSession("MULTI_INPUT");
  await waitFor(() => events.some((e) => e.event === "session.runtime_request.created"));
  const req = events.find((e) => e.event === "session.runtime_request.created")?.payload
    .request as RuntimeRequest;
  expect(req.requestedSchema).toMatchObject({
    questions: [
      { id: "env", required: true, options: [{ value: "staging" }, { value: "production" }] },
      { id: "reason", allowCustom: true },
    ],
  });
  const answer = (responsePayload: Record<string, string>, clientActionId: string) =>
    client.mux.request(
      "session.runtime_request.respond",
      { sessionId, requestId: req.requestId, decision: "accept", responsePayload },
      { clientActionId },
    );
  await expect(answer({ env: "production" }, "partial")).rejects.toBeDefined();
  await answer({ env: "production", reason: "发布" }, "submit");
  await waitFor(() => events.some((e) => e.event === "session.turn.completed"));
  expect(events.find((e) => e.event === "session.assistant_message")?.payload.text).toBe(
    '{"env":{"answers":["production"]},"reason":{"answers":["发布"]}}',
  );
});

it("binds fallback MCP questions to the calling session and returns multiple values", async () => {
  const { client, events, sessionId } = await questionSession("MCP_ASK", "antigravity");
  await waitFor(() =>
    events.some(
      (e) => e.event === "session.runtime_request.created" || e.event === "session.turn.completed",
    ),
  );
  const req = events.find((e) => e.event === "session.runtime_request.created")?.payload
    .request as RuntimeRequest;
  expect(req).toMatchObject({
    sessionId,
    kind: "elicitation",
    requestedSchema: { dismissible: true, questions: [{ id: "items" }] },
  });
  await client.mux.request(
    "session.runtime_request.respond",
    {
      sessionId,
      requestId: req.requestId,
      decision: "accept",
      responsePayload: { items: ["web", "api"] },
    },
    { clientActionId: "mcp-answer" },
  );
  await waitFor(() => events.some((e) => e.event === "session.turn.completed"));
  expect(events.find((e) => e.event === "session.assistant_message")?.payload.text).toBe(
    '{"listed":true,"rejected":true,"duplicate":true,"response":{"action":"accept","content":{"items":["web","api"]}}}',
  );
});

it("withdraws a disconnected MCP call before its turn finishes", async () => {
  const { events } = await questionSession("MCP_ASK_CANCEL", "antigravity");
  await waitFor(() => events.some((e) => e.event === "session.runtime_request.resolved"));
  expect(
    events.find((e) => e.event === "session.runtime_request.resolved")?.payload.request,
  ).toMatchObject({ status: "cancelled", resolutionReason: "call_cancelled" });
  expect(events.some((e) => e.event === "session.turn.completed")).toBe(false);
});

it("routes Codex async titles and string choices into the active turn while preserving plain lists", async () => {
  const { events, client, sessionId } = await questionSession("NATIVE_ASYNC");
  await waitFor(() =>
    events.some(
      (e) => e.event === "session.runtime_request.created" || e.event === "session.turn.completed",
    ),
  );
  const req = events.find((e) => e.event === "session.runtime_request.created")?.payload
    .request as RuntimeRequest;
  expect(req?.requestedSchema?.questions).toMatchObject([
    {
      id: "0",
      question: "哪种颜色？",
      options: [{ value: "红" }, { value: "蓝" }, { value: "绿" }],
    },
  ]);
  await client.mux.request(
    "session.runtime_request.respond",
    { sessionId, requestId: req.requestId, decision: "accept", responsePayload: { "0": "蓝" } },
    { clientActionId: "live" },
  );
  await waitFor(() => events.some((e) => e.event === "session.turn.completed"));
  expect(events.filter((e) => e.event === "session.runtime_request.created")).toHaveLength(1);
  expect(
    events.filter((e) => e.event === "session.assistant_message").map((e) => e.payload.text),
  ).toEqual(["建议：\n1. 开发\n2. 测试", JSON.stringify(["哪种颜色？\n蓝"])]);
});

it("withdraws native requests when Codex resolves them externally", async () => {
  const { events } = await questionSession("WITHDRAW_INPUT");
  await waitFor(() => events.some((e) => e.event === "session.runtime_request.resolved"));
  expect(
    events.find((e) => e.event === "session.runtime_request.resolved")?.payload.request,
  ).toMatchObject({ status: "cancelled", resolutionReason: "call_cancelled" });
});
