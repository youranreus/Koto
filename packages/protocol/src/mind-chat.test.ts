import { expect, it } from "vitest";
import {
  approvalSnapshotResponseSchema,
  mindApprovalRespondParamsSchema,
  mindConnectorFrameSchema,
  mindHubFrameSchema,
  mindMessageSchema,
  mindSessionSendParamsSchema,
  parseMindCommand,
} from "./index.ts";

const turn = { sessionId: "session", turnId: "turn" };
const event = { ...turn, eventId: "event" };
const request = { ...turn, requestId: "request" };
const detail = {
  title: "Read",
  target: "file",
  impact: "read only",
  command: "cat file",
  choices: ["once", "deny"],
};
const createdAt = "2026-12-31T00:00:00Z";
it("keeps the request identity and offered decisions through history and response", () => {
  const frame = { type: "approval", ...event, ...request, ...detail };
  expect(mindConnectorFrameSchema.parse(frame)).toEqual(frame);
  for (const choices of [[], ["once", "once"], ["all"]])
    expect(mindConnectorFrameSchema.safeParse({ ...frame, choices }).success).toBe(false);
  const identity = { bindingId: "binding", ...request };
  const approval = { ...identity, ...detail, createdAt, messageId: "message", status: "pending" };
  const message = {
    ...turn,
    createdAt,
    messageId: "message",
    role: "assistant",
    text: "",
    approval,
  };
  expect(mindMessageSchema.parse(message)).toEqual(message);
  expect(
    mindApprovalRespondParamsSchema.safeParse({ ...identity, turnId: "", decision: "once" })
      .success,
  ).toBe(false);
  const response = { type: "approvalDecision", ...request, decision: "once" };
  expect(mindHubFrameSchema.parse(response)).toEqual(response);
  expect(mindHubFrameSchema.safeParse({ ...response, decision: "all" }).success).toBe(false);
});

it("keeps read-only queries closed to arguments and distinguishes named skills", () => {
  for (const name of ["new", "compress", "usage", "status", "context"]) {
    expect(parseMindCommand(`/${name}`)).toEqual({ name });
    expect(parseMindCommand(`/${name} reset`)).toBeUndefined();
  }
  expect(parseMindCommand("/review-code src")).toEqual({
    name: "skill",
    skill: "review-code",
    args: "src",
  });
  for (const text of ["/approve", "/deny", "/usage\nreset", "//usage", "/skills install", "hello"])
    expect(parseMindCommand(text)).toBeUndefined();
  expect(
    mindHubFrameSchema.safeParse({
      type: "prompt",
      ...turn,
      text: "/usage reset",
      command: { name: "usage", args: "reset" },
    }).success,
  ).toBe(false);
});
it("distinguishes steered input from queued sends and segments from turn completion", () => {
  const input = { sessionId: "session", text: "urgent", mode: "steer", targetTurnId: "turn" };
  expect(mindSessionSendParamsSchema.parse(input)).toEqual(input);
  const segment = { type: "segment", ...event, text: "first" };
  expect(mindConnectorFrameSchema.parse(segment)).toEqual(segment);
});

it("retains the exact message in approval and question notification snapshots", () => {
  const mindMessage = { ...turn, createdAt, messageId: "message", role: "assistant", text: "" };
  for (const kind of ["mind_approval", "mind_question"]) {
    const snapshot = {
      kind,
      approvalId: "message",
      collapseId: "message",
      status: "pending",
      machineId: "binding",
      machineStatus: "online",
      machineOnline: true,
      epochId: "epoch",
      hubSeq: 1,
      fetchedAt: createdAt,
      mindMessage,
    };
    expect(approvalSnapshotResponseSchema.parse(snapshot)).toEqual(snapshot);
  }
});

it("preserves recovery identities and rejects contradictory approval outcomes", () => {
  const recovered = { type: "approvals", ...event, requestIds: ["a", "b"] };
  expect(mindConnectorFrameSchema.parse(recovered)).toEqual(recovered);
  const closed = {
    type: "approvalClosed",
    ...event,
    ...request,
    status: "approved",
    decision: "once",
  };
  expect(mindConnectorFrameSchema.parse(closed)).toEqual(closed);
  expect(mindConnectorFrameSchema.safeParse({ ...closed, decision: "deny" }).success).toBe(false);
  expect(mindConnectorFrameSchema.safeParse({ ...closed, status: "denied" }).success).toBe(false);
});
