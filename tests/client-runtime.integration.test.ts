import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it } from "vitest";
import { MachineDaemon } from "../apps/machine/src/daemon.ts";
import type {
  HarnessAdapter,
  HarnessPermissionDecision,
  HarnessPermissionRequest,
} from "../apps/machine/src/harness/adapter.ts";
import { createDefaultCodexCapabilities } from "../apps/machine/src/harness/codex-adapter.ts";
import { buildStandardApprovalOptions } from "../apps/machine/src/harness/shared.ts";
import {
  connectLoopback,
  LocalClient,
  type LocalRecord,
} from "../packages/client-core/src/index.ts";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const fn of cleanup.splice(0)) await fn();
});

async function pending(request: Partial<HarnessPermissionRequest> = {}, codexServer = false) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "koto-runtime-")));
  const project = join(home, "project");
  mkdirSync(project);
  const file = join(project, "approved.txt");
  const prompts: string[] = [];
  const decisions: HarnessPermissionDecision[] = [];
  let cancelled = 0;
  const adapter: HarnessAdapter = {
    harnessId: "codex",
    getDefaultCapabilities: createDefaultCodexCapabilities,
    async createSession() {
      return {
        harnessId: "codex",
        harnessSessionId: "h",
        capabilities: createDefaultCodexCapabilities(),
      };
    },
    async resumeSession() {
      throw Error();
    },
    async prompt(input, callbacks) {
      prompts.push(input.prompt);
      if (!callbacks.onPermissionRequest) throw Error("missing permission callback");
      const response = await callbacks.onPermissionRequest({
        harnessSessionId: "h",
        kind: "permission",
        title: "Edit file",
        options: buildStandardApprovalOptions(),
        ...request,
      });
      decisions.push(response);
      if (response.outcome === "selected" && response.decision !== "decline")
        writeFileSync(file, input.prompt, { flag: "wx" });
      return { stopReason: "end_turn" };
    },
    async cancel() {
      cancelled++;
    },
    async unloadSession() {},
    isSessionLoaded() {
      return true;
    },
    async dispose() {},
  };
  const daemon = new MachineDaemon({
    baseDir: join(home, "service"),
    port: 0,
    shellCapturer: async () => ({}),
    autoProbeHarnessesOnStart: false,
    autoConnectHub: false,
    ...(codexServer
      ? {
          codexOptions: {
            command: process.execPath,
            args: [
              fileURLToPath(
                new URL("../apps/machine/src/harness/fake-codex-server.mjs", import.meta.url),
              ),
            ],
          },
        }
      : { harnessAdapters: new Map([[adapter.harnessId, adapter]]) }),
  });
  let record: LocalRecord | undefined;
  const client = new LocalClient({
    storage: {
      load: () => record,
      save: (next) => {
        record = next;
      },
    },
  });
  cleanup.push(async () => {
    client.disconnect();
    await daemon.shutdown({ drainTimeoutMs: 500 });
    rmSync(home, { recursive: true, force: true });
  });
  const discovery = await daemon.start();
  const connection = await connectLoopback(discovery);
  await client.connect(connection);
  await client.registerProject(project);
  const { sessionId } = await client.createSession({
    prompt: codexServer ? "MULTI_INPUT" : "edit once",
    harnessId: "codex",
    runtimeMode: "approval-required",
  });
  await expect.poll(() => client.snapshot().runtimeRequests.length).toBe(1);
  const entry = client.snapshot().runtimeRequests[0];
  if (!entry) throw Error("no request");
  const target = { sessionId, turnId: entry.turnId, requestId: entry.requestId };
  return {
    client,
    connection,
    discovery,
    target,
    decisions,
    prompts,
    file,
    cancelled: () => cancelled,
  };
}
it("sends only an offered permission to Machine, and rejects stale requests after acknowledgement", async () => {
  const { client, target, decisions, file, prompts } = await pending();
  await client.respondRuntime({ ...target, decision: "decline" });
  await expect.poll(() => decisions.length).toBe(1);
  expect(decisions[0]).toEqual({ outcome: "selected", optionId: "decline", decision: "decline" });
  expect(client.snapshot().runtimeRequests).toEqual([]);
  await expect(client.respondRuntime({ ...target, decision: "accept" })).rejects.toThrow();
  expect(prompts).toEqual(["edit once"]);
  expect(existsSync(file)).toBe(false);
});
it.each(["accept", "acceptForSession", "acceptAlways"] as const)(
  "authorizes only %s and performs one edit",
  async (decision) => {
    const { client, target, decisions, file, prompts } = await pending();
    await client.respondRuntime({ ...target, decision });
    await expect.poll(() => decisions.length).toBe(1);
    expect(decisions[0]).toEqual({ outcome: "selected", optionId: decision, decision });
    expect(readFileSync(file, "utf8")).toBe("edit once");
    expect(prompts).toEqual(["edit once"]);
  },
);
it("rejects unknown scope semantics and does not elevate to a stronger grant", async () => {
  const { client, target, decisions } = await pending({
    options: [
      { optionId: "future", kind: "allow_all", decision: "accept", name: "Unexpected" },
      { optionId: "always", kind: "allow_always", name: "Allow always" },
      { optionId: "deny", kind: "reject_once", name: "Deny" },
    ],
  });
  await expect(client.respondRuntime({ ...target, decision: "accept" })).rejects.toThrow();
  await expect(
    client.respondRuntime({ ...target, decision: "acceptForSession" }),
  ).rejects.toThrow();
  expect(decisions).toEqual([]);
  await client.respondRuntime({ ...target, decision: "decline" });
});
it("returns structured choices with a free-text note and rejects an invented option", async () => {
  const { client, target, decisions } = await pending({
    kind: "elicitation",
    options: [{ optionId: "staging", kind: "choice", name: "Staging" }],
    requestedSchema: {
      type: "object",
      properties: { env: { type: "string", enum: ["staging", "production"] } },
      required: ["env"],
    },
  });
  await expect(
    client.respondRuntime({ ...target, decision: "accept", selectedOptionId: "other" }),
  ).rejects.toThrow();
  await client.respondRuntime({
    ...target,
    decision: "accept",
    selectedOptionId: "staging",
    text: "  review only ",
  });
  await expect
    .poll(() => decisions[0])
    .toEqual({
      outcome: "elicitation_response",
      action: "accept",
      content: { env: "staging", text: "review only", selectedOptionId: "staging" },
    });
});
it("returns a typed free answer to a Codex question", async () => {
  const { client, target, decisions } = await pending({
    kind: "elicitation",
    options: [],
    requestedSchema: { type: "object", questions: [{ id: "mode", question: "choose mode" }] },
  });
  await client.respondRuntime({ ...target, decision: "accept", text: " safe " });
  await expect
    .poll(() => decisions[0])
    .toEqual({
      outcome: "elicitation_response",
      action: "accept",
      content: { mode: "safe", text: "safe" },
    });
});
it("cannot cancel a newer active turn from a stale cancellation intent", async () => {
  const { connection, target, client, file, cancelled } = await pending();
  const stale = { sessionId: target.sessionId, turnId: "previous-turn" };
  await expect(
    connection.request("session.cancel", stale, crypto.randomUUID()),
  ).resolves.toMatchObject({ cancelled: false });
  expect(cancelled()).toBe(0);
  expect(client.snapshot().runtimeRequests).toHaveLength(1);
  await client.respondRuntime({ ...target, decision: "decline" });
  expect(existsSync(file)).toBe(false);
});
it("stops the displayed turn without a replacement prompt or any file write", async () => {
  const { client, target, file, cancelled, prompts, decisions } = await pending();
  await expect(client.stopTurn({ sessionId: target.sessionId, turnId: "stale" })).rejects.toThrow();
  const stop = { sessionId: target.sessionId, turnId: target.turnId };
  await client.stopTurn(stop);
  await expect.poll(() => client.snapshot().session?.activeTurnId).toBeUndefined();
  expect(client.snapshot().runtimeRequests).toEqual([]);
  expect(cancelled()).toBe(1);
  expect(decisions).toEqual([{ outcome: "cancelled" }]);
  await expect(client.stopTurn(stop)).rejects.toThrow();
  expect(existsSync(file)).toBe(false);
  expect(prompts).toEqual(["edit once"]);
});
it("waits for authoritative resolution and rejects duplicate and losing responses", async () => {
  const { client, connection, target, file, decisions, discovery } = await pending();
  const started = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const request = connection.request;
  connection.request = async (method, params, id) => {
    if (method === "session.runtime_request.respond") {
      started.resolve();
      await resume.promise;
    }
    return request(method, params, id);
  };
  const other = await connectLoopback(discovery);
  try {
    const answer = { ...target, decision: "accept" } as const;
    const held = client.respondRuntime(answer);
    await started.promise;
    expect(client.snapshot().runtimeRequests).toHaveLength(1);
    expect(decisions).toEqual([]);
    await expect(client.respondRuntime(answer)).rejects.toThrow();
    await other.request(
      "session.runtime_request.respond",
      { sessionId: target.sessionId, requestId: target.requestId, decision: "decline" },
      crypto.randomUUID(),
    );
    await expect.poll(() => client.snapshot().runtimeRequests.length).toBe(0);
    resume.resolve();
    await expect(held).rejects.toMatchObject({ code: "already_resolved" });
    expect(decisions).toHaveLength(1);
    expect(existsSync(file)).toBe(false);
  } finally {
    resume.resolve();
    other.close();
  }
});
it("never queues offline responses and restores a pending request after a new handshake", async () => {
  const { client, discovery, target, decisions } = await pending();
  client.disconnect();
  await expect(client.respondRuntime({ ...target, decision: "accept" })).rejects.toThrow();
  await expect(
    client.stopTurn({ sessionId: target.sessionId, turnId: target.turnId }),
  ).rejects.toThrow();
  await client.connect(await connectLoopback(discovery));
  expect(client.snapshot().runtimeRequests).toHaveLength(1);
  expect(decisions).toEqual([]);
  await client.respondRuntime({ ...target, decision: "decline" });
});

it.each(["decline", "reject_always", "reject_once"])(
  "uses the narrowest offered ACP refusal (%s)",
  async (kind) => {
    const { client, target, decisions } = await pending({
      options: [
        { optionId: "denyForever", kind: "reject_always", name: "Never" },
        ...(kind === "reject_always" ? [] : [{ optionId: "no", kind, name: "No" }]),
      ],
    });
    await client.respondRuntime({ ...target, decision: "decline" });
    await expect
      .poll(() => decisions[0])
      .toEqual({
        outcome: "selected",
        decision: "decline",
        optionId: kind === "reject_always" ? "denyForever" : "no",
      });
  },
);
it("round trips each answer and choice note through Machine and the Codex adapter", async () => {
  const { client, target } = await pending({}, true);
  const answer = { ...target, decision: "accept" as const };
  const env = { id: "env", selectedOptionId: "staging", text: "review only" };
  const reason = { id: "reason", text: "run tests" };
  for (const answers of [[env], [reason, reason], [{ ...env, selectedOptionId: "fake" }, reason]]) {
    await expect(client.respondRuntime({ ...answer, answers })).rejects.toThrow();
  }
  await client.respondRuntime({ ...answer, answers: [env, reason] });
  await expect
    .poll(
      () =>
        client.snapshot().events.find((event) => event.event === "session.assistant_message")
          ?.payload.text,
    )
    .toBe(
      JSON.stringify({
        env: { answers: ["staging", "review only"] },
        reason: { answers: ["run tests"] },
      }),
    );
});

it("delivers multi-select values and custom answers by question id, omitting optional blanks", async () => {
  const { client, target, decisions } = await pending({
    kind: "elicitation",
    options: [],
    requestedSchema: {
      questions: [
        {
          id: "tools",
          question: "工具",
          multiSelect: true,
          allowCustom: false,
          options: [
            { label: "甲", value: "a" },
            { label: "乙", value: "b" },
          ],
        },
        { id: "why", question: "原因" },
        { id: "note", question: "备注", required: false },
      ],
    },
  });
  const answer = { ...target, decision: "accept" as const };
  const tools = { id: "tools", selectedOptionIds: ["a", "b"] };
  await expect(client.respondRuntime({ ...answer, answers: [tools] })).rejects.toThrow();
  await client.respondRuntime({ ...answer, answers: [tools, { id: "why", text: " 42 " }] });
  await expect
    .poll(() => decisions[0])
    .toMatchObject({ content: { tools: ["a", "b"], why: "42" } });
});

it("accepts an empty group when every question is optional", async () => {
  const { client, target, decisions } = await pending({
    kind: "elicitation",
    options: [],
    requestedSchema: { questions: [{ id: "note", question: "备注", required: false }] },
  });
  await client.respondRuntime({ ...target, decision: "accept", answers: [] });
  await expect.poll(() => decisions[0]).toMatchObject({ action: "accept", content: {} });
});
