import { readFileSync } from "node:fs";
import {
  ephemeralFrameSchema,
  eventFrameSchema,
  helloAckFrameSchema,
  projectSchema,
  runtimeRequestDecisionSchema,
  sessionRuntimeRequestRespondParamsSchema,
  sessionSnapshotSchema,
  toolCallStatusSchema,
} from "@koto/protocol";
import { createInMemoryDuplexPair, performClientHandshake } from "@koto/transport";
import { expect, test } from "vitest";
import { z } from "zod";
import { LocalClient, type LocalConnection } from "./index.ts";

const vectors = z
  .object({
    machineDirectorySnapshots: z.array(
      z.object({ snapshot: z.object({ projects: z.array(projectSchema) }) }),
    ),
    sessionSnapshots: z.array(z.object({ name: z.string(), snapshot: sessionSnapshotSchema })),
    clientReplay: z.object({
      initial: z.string(),
      timedOutApproval: sessionRuntimeRequestRespondParamsSchema.extend({ turnId: z.string() }),
      incompatibleAck: helloAckFrameSchema,
      unknownDecision: z.string(),
      unknownDisplay: z.string(),
      fallback: sessionSnapshotSchema,
      forbidden: z.array(z.string()),
      frames: z.record(
        z.string(),
        z.discriminatedUnion("type", [eventFrameSchema, ephemeralFrameSchema]),
      ),
      steps: z
        .array(
          z.object({
            frame: z.string(),
            resync: z.boolean().optional(),
            expect: z.object({
              seq: z.number(),
              draft: z.string(),
              pending: z.number(),
              replies: z.array(z.string()),
            }),
          }),
        )
        .nonempty(),
    }),
  })
  .parse(
    JSON.parse(
      readFileSync(new URL("../../protocol/fixtures/golden-vectors.json", import.meta.url), "utf8"),
    ),
  );
const replay = vectors.clientReplay;

test("shared replay keeps only contiguous, authoritative session state", async () => {
  const initial = vectors.sessionSnapshots.find((entry) => entry.name === replay.initial)?.snapshot;
  if (!initial) throw Error("Missing initial snapshot");
  const { session, epochId } = initial;
  const project = vectors.machineDirectorySnapshots
    .flatMap(({ snapshot }) => snapshot.projects)
    .find((p) => p.projectId === session.projectId && p.machineId === session.machineId);
  if (!project) throw Error("Missing project");
  const requests: string[] = [];
  const subscriptions: (number | undefined)[] = [];
  let deliver: Parameters<LocalConnection["subscribe"]>[1] = () => {
    throw Error("not subscribed");
  };
  const client = new LocalClient({
    storage: {
      load: () => ({ version: 1, epochId, project, session }),
      save: () => {
        throw Error("Replay must not overwrite local selections");
      },
    },
  });
  let fallback = false;
  await client.connect({
    machineId: session.machineId,
    epochId,
    connected: true,
    request: async (method, params) => {
      requests.push(method);
      if (method === "session.runtime_request.respond") {
        expect(params).toEqual(
          sessionRuntimeRequestRespondParamsSchema.parse(replay.timedOutApproval),
        );
        throw Error("timeout");
      }
      return { epochId, machineSeq: 1, projects: [project] };
    },
    subscribe: async (id, receive, snapshot, afterSeq) => {
      expect(id).toBe(session.sessionId);
      subscriptions.push(afterSeq);
      deliver = receive;
      if (afterSeq === undefined) snapshot(initial);
      else if (fallback) snapshot(replay.fallback);
      return () => {};
    },
    onClose: () => () => {},
    close: () => {},
  });
  expect(subscriptions).toEqual([undefined]);
  const { sessionId, turnId, requestId, decision } = replay.timedOutApproval;
  await expect(client.respondRuntime({ sessionId, turnId, requestId, decision })).rejects.toThrow(
    "timeout",
  );
  expect(client.snapshot().runtimeRequests.map((r) => r.requestId)).toEqual([
    replay.timedOutApproval.requestId,
  ]);
  expect(requests.splice(0)).toEqual(["project.list", "session.runtime_request.respond"]);
  for (const [index, step] of replay.steps.entries()) {
    const count = subscriptions.length;
    const before = client.snapshot().session?.sessionSeq;
    fallback = step.frame === "fallback";
    if (fallback) {
      await client.refreshSession();
    } else {
      const frame = replay.frames[step.frame];
      if (!frame) throw Error("Missing replay frame");
      deliver(frame);
    }
    // Let the asynchronous subscription and its acknowledgement settle.
    await new Promise<void>((resolve) => setImmediate(resolve));
    const state = client.snapshot();
    const label = `${index}: ${step.frame}`;
    expect(
      {
        seq: state.session?.sessionSeq,
        draft: state.draft?.text ?? "",
        pending: state.runtimeRequests.length,
        replies: state.events
          .filter((e) => e.event === "session.assistant_message")
          .map((e) => e.payload.text),
      },
      label,
    ).toEqual(step.expect);
    expect(subscriptions.slice(count), label).toEqual(step.resync || fallback ? [before] : []);
  }
  expect(requests.filter((method) => replay.forbidden.includes(method))).toEqual([]);
  expect(requests).toEqual([]);
});

test("strict wire schemas reject unknown tool status and approval decisions", () => {
  expect(toolCallStatusSchema.safeParse(replay.unknownDisplay).success).toBe(false);
  expect(runtimeRequestDecisionSchema.safeParse(replay.unknownDecision).success).toBe(false);
});

test("a mismatched major closes the connection without issuing an RPC", async () => {
  const { left, right } = createInMemoryDuplexPair();
  const frames: string[] = [];
  right.onFrame((frame) => {
    if (frame.kind !== "text") throw Error("Expected hello");
    frames.push(JSON.parse(frame.data).type);
    void right.send({ kind: "text", data: JSON.stringify(replay.incompatibleAck) });
  });
  await expect(
    performClientHandshake(left, { role: "client", capabilities: [] }),
  ).rejects.toMatchObject({ code: "protocol_incompatible", retryable: false });
  expect(left.state).toBe("closed");
  expect(frames).toEqual(["hello"]);
});

test("a pending asynchronous question survives turn changes until the other client answers", async () => {
  const initial = vectors.sessionSnapshots.find((entry) => entry.name === replay.initial)?.snapshot;
  if (!initial) throw Error("missing snapshot");
  const { session, epochId } = initial;
  const project = vectors.machineDirectorySnapshots
    .flatMap((entry) => entry.snapshot.projects)
    .find((p) => p.projectId === session.projectId && p.machineId === session.machineId);
  if (!project) throw Error("missing project");
  const client = new LocalClient({
    storage: { load: () => ({ version: 1, epochId, project, session }), save: () => {} },
  });
  let deliver: Parameters<LocalConnection["subscribe"]>[1] = () => {
    throw Error("not subscribed");
  };
  await client.connect({
    machineId: session.machineId,
    epochId,
    connected: true,
    request: async () => ({ epochId, machineSeq: 1, projects: [project] }),
    subscribe: async (_id, receive, snapshot) => {
      deliver = receive;
      snapshot(initial);
      return () => {};
    },
    onClose: () => () => {},
    close: () => {},
  });
  const resolved = eventFrameSchema.parse(replay.frames.resolved);
  const question = {
    sessionId: session.sessionId,
    turnId: replay.timedOutApproval.turnId,
    requestId: "question-1",
    kind: "elicitation",
    title: "选择",
    options: [],
    createdAt: resolved.timestamp,
    requestedSchema: { async: true, questions: [{ id: "day", question: "哪天？" }] },
  };
  deliver({
    ...resolved,
    event: "session.runtime_request.created",
    payload: { ...resolved.payload, request: { ...question, status: "pending" } },
  });
  for (const name of ["thinking", "reply", "ended", "nextTurn"])
    deliver(eventFrameSchema.parse(replay.frames[name]));
  expect(client.snapshot().runtimeRequests.map((r) => r.requestId)).toEqual(["question-1"]);
  deliver({
    ...resolved,
    seq: 10,
    payload: {
      ...resolved.payload,
      request: {
        ...question,
        status: "resolved",
        decision: "accept",
        responsePayload: { day: "今天" },
      },
    },
  });
  expect(client.snapshot().runtimeRequests).toEqual([]);
  expect(client.snapshot().session?.status).toBe("running");
});
