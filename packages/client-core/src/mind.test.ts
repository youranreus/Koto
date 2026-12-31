import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKotoError, KotoTransportError } from "@koto/transport";
import { expect, test } from "vitest";
import type { HubServices } from "./hub-services.ts";
import { MindClient } from "./mind.ts";

const now = "2026-12-23T08:00:00.000Z";
const mindSession = {
  sessionId: "mind-1",
  title: "助理",
  status: "idle" as const,
  messageCount: 0,
  linkedTaskIds: [] as string[],
  createdAt: now,
  updatedAt: now,
  pinnedFocus: [],
};

function makeHub(
  handler: (method: string, params: Record<string, unknown>, id?: string) => Promise<unknown>,
): HubServices {
  return {
    hubId: "hub-1",
    deviceId: "dev-1",
    epochId: "epoch-1",
    connected: true,
    request: (method, params, id) => handler(method, params as Record<string, unknown>, id),
    onEvent: () => () => {},
    onClose: () => () => {},
    subscribeMind: async () => () => {},
    uploadAttachment: async () => ({}),
  };
}

test("MindClient records errorCode on explicit send failure without auto-refilling draft and restores via editFailed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "koto-mind-edit-failed-"));
  try {
    const client = new MindClient(dir, "hub-1", "dev-1");
    await client.connect(
      makeHub(async (method) => {
        if (method === "mind.session.list")
          return { epochId: "epoch-1", hubSeq: 1, sessions: [mindSession] };
        if (method === "mind.session.get")
          return { epochId: "epoch-1", hubSeq: 1, session: mindSession, messages: [] };
        if (method === "mind.session.send") {
          throw new KotoTransportError(createKotoError("forbidden", "denied", false));
        }
        throw Error(`unexpected:${method}`);
      }),
    );

    client.saveDraft("请帮我整理周报");
    await expect(client.send()).rejects.toThrow("denied");

    const failedState = client.snapshot();
    expect(failedState.draft.text).toBe("");
    expect(failedState.pending).toBeUndefined();
    const failed = failedState.failed;
    if (!failed) throw Error("expected failed state");
    expect(failed).toMatchObject({
      errorCode: "forbidden",
      input: { text: "请帮我整理周报" },
    });

    client.editFailed(failed.clientActionId);
    const restored = client.snapshot();
    expect(restored.failed).toBeUndefined();
    expect(restored.draft.text).toBe("请帮我整理周报");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("MindClient keeps pending on timeout (unknown outcome) and only allows editFailed after reconcile", async () => {
  const dir = mkdtempSync(join(tmpdir(), "koto-mind-unknown-"));
  try {
    const client = new MindClient(dir, "hub-1", "dev-1");
    await client.connect(
      makeHub(async (method) => {
        if (method === "mind.session.list")
          return { epochId: "epoch-1", hubSeq: 1, sessions: [mindSession] };
        if (method === "mind.session.get")
          return { epochId: "epoch-1", hubSeq: 1, session: mindSession, messages: [] };
        if (method === "mind.session.send") {
          throw new KotoTransportError(createKotoError("timeout", "timed out", true));
        }
        if (method === "mind.session.receipt") {
          return {
            sessionId: "mind-1",
            clientActionId: client.snapshot().pending?.clientActionId,
            confirmed: false,
          };
        }
        throw Error(`unexpected:${method}`);
      }),
    );

    client.saveDraft("核对发布清单");
    await expect(client.send()).rejects.toThrow();

    const pendingId = client.snapshot().pending?.clientActionId;
    if (!pendingId) throw Error("expected pending clientActionId");
    expect(client.snapshot().failed).toBeUndefined();
    expect(client.snapshot().draft.text).toBe("");

    // Cannot edit unconfirmed pending send without explicit confirmation or reconcile
    expect(() => client.editFailed(pendingId)).toThrow("unresolved_message");

    await client.reconcile();
    expect(client.snapshot().checked).toBe(true);

    client.editFailed(pendingId);
    expect(client.snapshot().pending).toBeUndefined();
    expect(client.snapshot().draft.text).toBe("核对发布清单");

    // Re-send and timeout again: explicit confirmUnknown=true allows returning to draft before reconcile
    await expect(client.send()).rejects.toThrow();
    const secondPendingId = client.snapshot().pending?.clientActionId;
    if (!secondPendingId) throw Error("expected second pending clientActionId");
    expect(client.snapshot().checked).toBe(false);
    expect(() => client.editFailed(secondPendingId)).toThrow("unresolved_message");
    client.editFailed(secondPendingId, true);
    expect(client.snapshot().pending).toBeUndefined();
    expect(client.snapshot().draft.text).toBe("核对发布清单");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test.each([true, false])(
  "answering a Mind question (async=%s) retries with one action ID and keeps the ordinary draft",
  async (asyncQuestion) => {
    const dir = mkdtempSync(join(tmpdir(), "koto-mind-question-"));
    try {
      const client = new MindClient(dir, "hub-1", "dev-1");
      const ids: (string | undefined)[] = [];
      const target = {
        sessionId: "mind-1",
        turnId: "turn",
        requestId: asyncQuestion ? "async:q" : "clarify:q",
      };
      await client.connect(
        makeHub(async (method, params, id) => {
          if (method === "mind.session.list")
            return { epochId: "epoch-1", hubSeq: 1, sessions: [mindSession] };
          if (method === "mind.session.get")
            return {
              epochId: "epoch-1",
              hubSeq: 1,
              session: mindSession,
              messages: [],
              [asyncQuestion ? "messages" : "activeMessages"]: [
                {
                  messageId: "q",
                  sessionId: "mind-1",
                  role: "assistant",
                  text: "",
                  createdAt: now,
                  questionRequest: {
                    ...target,
                    kind: "elicitation",
                    status: ids.length === 2 ? "resolved" : "pending",
                    ...(ids.length === 2 && {
                      decision: "accept",
                      responsePayload: { a: "one", b: "喜欢" },
                      resolvedAt: "2026-12-23T15:40:00Z",
                    }),
                    title: "选择",
                    options: [],
                    createdAt: now,
                    requestedSchema: {
                      async: asyncQuestion,
                      questions: [
                        { id: "a", question: "选哪个？", options: [{ label: "甲", value: "one" }] },
                        { id: "b", question: "为什么？" },
                      ],
                    },
                  },
                },
              ],
            };
          if (method === "mind.session.send") {
            ids.push(id);
            expect(params.questionResponse).toEqual({
              requestId: asyncQuestion ? "async:q" : "clarify:q",
              decision: "accept",
              responsePayload: { a: "one", b: "喜欢" },
            });
            if (ids.length === 1) throw Error("timeout");
            return { sessionId: "mind-1", status: "queued" };
          }
          throw Error(method);
        }),
      );
      client.saveDraft("稍后发送");
      const answer = {
        ...target,
        decision: "accept" as const,
        answers: [
          { id: "a", selectedOptionId: "one" },
          { id: "b", text: "喜欢" },
        ],
      };
      await expect(client.answerQuestion(answer)).rejects.toThrow("timeout");
      await client.answerQuestion(answer);
      expect(ids[0]).toBeTruthy();
      expect(ids[1]).toBe(ids[0]);
      expect(client.snapshot().draft.text).toBe("稍后发送");
      expect(client.snapshot().messages[0]?.questionRequest?.status).toBe("resolved");
      const groups = client.snapshot().groups;
      expect(groups).toHaveLength(1);
      expect(groups[0]?.role).toBe(asyncQuestion ? "assistant" : "user");
      if (!asyncQuestion) {
        expect(groups[0]?.messages).toMatchObject([
          {
            role: "user",
            text: "选哪个？\n甲\n\n为什么？\n喜欢",
            createdAt: "2026-12-23T15:40:00Z",
          },
        ]);
      }
      await expect(client.answerQuestion(answer)).rejects.toThrow();
      expect(ids).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
);

test.for([false, true])(
  "offline assistant delivery stays pinned and is never repeated on receipt loss (lost=%s)",
  async (lost, { onTestFinished }) => {
    const dir = mkdtempSync(join(tmpdir(), "koto-mind-queue-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const sends: string[] = [];
    const hub = makeHub(async (method, params, id) => {
      if (method === "mind.session.list")
        return { epochId: "epoch-1", hubSeq: 1, sessions: [mindSession] };
      if (method === "mind.session.get")
        return { epochId: "epoch-1", hubSeq: 1, session: mindSession, messages: [] };
      if (method === "mind.session.send") {
        sends.push(id ?? "");
        if (lost) throw Error("lost ack");
        return { sessionId: "mind-1", status: "queued" };
      }
      if (method === "mind.session.receipt")
        return {
          sessionId: "mind-1",
          clientActionId: params.clientActionId,
          confirmed: true,
          status: "queued",
        };
      throw Error(method);
    });
    const client = new MindClient(dir, "hub-1", "dev-1");
    await client.connect(hub);
    client.disconnect();
    client.saveDraft("等你回来");
    client.queueMessage("binding-1");
    const id = client.snapshot().pending?.clientActionId;
    const resumed = new MindClient(dir, "hub-1", "dev-1");
    await resumed.connect(hub);
    await resumed.resumeMessage("binding-2", "mind-1");
    expect(sends).toEqual([]);
    const sending = resumed.resumeMessage("binding-1", "mind-1");
    expect(new MindClient(dir, "hub-1", "dev-1").snapshot().pending?.unsent).toBeDefined();
    if (lost) {
      await expect(sending).rejects.toThrow("lost ack");
      expect(resumed.snapshot().pending?.unsent).toBeUndefined();
      resumed.disconnect();
      const recovered = new MindClient(dir, "hub-1", "dev-1");
      await recovered.connect(hub);
      await recovered.resumeMessage("binding-1", "mind-1");
      expect(recovered.snapshot().pending).toBeUndefined();
    } else {
      await sending;
      expect(resumed.snapshot().pending).toBeUndefined();
    }
    expect(sends).toEqual([id]);
  },
);

test("the selected assistant history remains readable during a Hub outage and offline restart", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "koto-mind-offline-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const old = { ...mindSession, sessionId: "archive", title: "上周" };
  const hub = makeHub(async (method, params) => {
    if (method === "mind.session.list")
      return { epochId: "epoch-1", hubSeq: 1, sessions: [mindSession, old] };
    if (method === "mind.session.get")
      return params.sessionId === "archive"
        ? {
            session: old,
            messages: [
              {
                messageId: "1",
                sessionId: "archive",
                role: "user",
                text: "上周工作",
                createdAt: now,
              },
            ],
          }
        : { session: mindSession, messages: [] };
    throw Error(method);
  });
  const client = new MindClient(dir, "hub-1", "dev-1");
  await client.connect(hub);
  await client.selectSession("archive");
  client.disconnect();
  expect(client.snapshot().messages[0]?.text).toBe("上周工作");
  const next = new MindClient(dir, "hub-1", "dev-1");
  expect(next.snapshot().messages[0]?.text).toBe("上周工作");
  await next.selectSession("mind-1");
  await next.selectSession("archive");
  expect(next.snapshot().messages[0]?.text).toBe("上周工作");
});

test("a large primary assistant transcript keeps the newest messages in the offline cache", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "koto-mind-bounded-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const client = new MindClient(dir, "hub-1", "dev-1");
  const messages = Array.from({ length: 18 }, (_, i) => ({
    sessionId: "mind-1",
    messageId: String(i),
    role: "user",
    text: "x".repeat(512 * 1024),
    createdAt: now,
  }));
  await client.connect(
    makeHub(async (method) => {
      if (method === "mind.session.list")
        return { epochId: "epoch-1", hubSeq: 1, sessions: [mindSession] };
      if (method === "mind.session.get") return { session: mindSession, messages };
      throw Error(method);
    }),
  );
  expect(client.snapshot().messages).toHaveLength(18);
  client.disconnect();
  const next = new MindClient(dir, "hub-1", "dev-1");
  expect(next.snapshot().messages.at(-1)?.messageId).toBe("17");
  expect(next.historyBytes()).toBeLessThanOrEqual(8 * 1024 * 1024);
});

test("only submits supported approvals for the current request and waits for the connector", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "koto-mind-approve-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const client = new MindClient(dir, "hub-1", "dev-1");
  const session = { ...mindSession, status: "running" };
  const identity = { sessionId: session.sessionId, bindingId: "b", turnId: "t", requestId: "r" };
  const approval = {
    ...identity,
    messageId: "m",
    title: "读取目录",
    target: "src",
    command: "ls src",
    impact: "只读",
    status: "pending",
    choices: ["deny", "once"],
    createdAt: now,
    actionable: true,
  };
  const sent: unknown[] = [];
  await client.connect(
    makeHub(async (method, params) => {
      if (method === "mind.session.list")
        return { epochId: "epoch-1", hubSeq: 1, sessions: [session] };
      if (method === "mind.session.get")
        return {
          session,
          activeTurnId: "t",
          messages: [
            { ...identity, role: "assistant", messageId: "m", text: "", createdAt: now, approval },
          ],
        };
      if (method === "mind.approval.respond") {
        sent.push(params);
        approval.actionable = false;
        return { approval };
      }
      throw Error(method);
    }),
  );
  await expect(client.respond({ ...identity, decision: "always" })).rejects.toThrow();
  await client.respond({ ...identity, decision: "once" });
  expect(sent).toEqual([{ ...identity, decision: "once" }]);
  expect(client.snapshot().messages[0]?.approval).toMatchObject({
    actionable: false,
    status: "pending",
  });
});

test("queues by default, targets supplements and rejects a stale turn", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "koto-mind-steer-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const client = new MindClient(dir, "hub-1", "dev-1");
  const session = { ...mindSession, status: "running" };
  const sent: unknown[] = [];
  await client.connect(
    makeHub(async (method, params) => {
      if (method === "mind.session.list")
        return { epochId: "epoch-1", hubSeq: 1, sessions: [session] };
      if (method === "mind.session.get") return { session, activeTurnId: "t", messages: [] };
      if (method === "mind.session.send") {
        sent.push(params);
        return {
          sessionId: "mind-1",
          turnId: "t",
          status: params.mode === "steer" ? "steered" : "queued",
        };
      }
      throw Error(method);
    }),
  );
  client.saveDraft("next");
  await client.send();
  client.saveDraft("now");
  await expect(client.send("old")).rejects.toThrow();
  await client.send("t");
  expect(sent).toEqual([
    { sessionId: "mind-1", text: "next" },
    { sessionId: "mind-1", text: "now", mode: "steer", targetTurnId: "t" },
  ]);
});

test("the live timeline never repeats a saved segment or replaces it with a later delta", async ({
  onTestFinished,
}) => {
  const dir = mkdtempSync(join(tmpdir(), "koto-mind-segment-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const client = new MindClient(dir, "hub-1", "dev-1");
  const session = { ...mindSession, status: "running" };
  const segment = {
    sessionId: "mind-1",
    turnId: "t",
    role: "assistant",
    messageId: "first",
    text: "先看目录",
    status: "complete",
    createdAt: now,
  };
  const hub = makeHub(async (method) => {
    if (method === "mind.session.list")
      return { epochId: "epoch-1", hubSeq: 1, sessions: [session] };
    if (method === "mind.session.get") return { session, activeTurnId: "t", messages: [segment] };
    throw Error(method);
  });
  let emit: Parameters<HubServices["subscribeMind"]>[1] = () => {};
  hub.subscribeMind = async (_, fn) => {
    emit = fn;
    return () => {};
  };
  await client.connect(hub);
  emit({
    type: "ephemeral",
    channel: "session:mind-1",
    event: "mind.message.delta",
    payload: {
      sessionId: "mind-1",
      turnId: "t",
      delta: "已找到",
      timeline: [segment, { ...segment, messageId: "second", status: "streaming", text: "已找到" }],
    },
  });
  const snapshot = client.snapshot();
  expect(snapshot.messages.map((m) => m.text)).toEqual(["先看目录"]);
  expect(snapshot.stream?.text).toBe("已找到");
});
