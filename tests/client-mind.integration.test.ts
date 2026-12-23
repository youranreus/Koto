import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import { connectHub, enrollHub, MindClient } from "../packages/client-core/src/index.ts";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop();
});
async function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "mind-")));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const hub = new HubDaemon({
    dataDir: join(dir, "data"),
    host: "127.0.0.1",
    port: 0,
    hermesEnabled: true,
    hermesBin: process.execPath,
    hermesEnsureArgs: [
      resolve("apps/hub/src/hermes/test-helpers/fake-hermes-bin.mjs"),
      "gateway",
      "ensure",
      "--json",
    ],
    hermesHome: join(dir, "home"),
    hermesManagedDir: resolve("hermes/managed"),
    hermesGatewaySocketPath: join(dir, "gw.sock"),
  });
  await hub.start();
  cleanup.push(() => hub.shutdown({ drainTimeoutMs: 1000 }));
  const options = { allowInsecureLoopback: true };
  const auth = await enrollHub(
    hub.issueLocalEnrollCode({ role: "client" }).enrollUri,
    "test",
    options,
  );
  async function open() {
    const c = await connectHub(auth, options);
    cleanup.push(() => c.close());
    if (!c.services) throw Error("services absent");
    return c.services;
  }
  function create() {
    return new MindClient(join(dir, "profile"), auth.hubId, auth.deviceId);
  }
  return { open, create, dir, hub };
}
it("follows the primary session and replaces transient deltas with authoritative replies", async () => {
  const { create, open } = await setup();
  const mind = create();
  await mind.connect(await open());
  const chunks: string[] = [];
  mind.subscribe(() => {
    const text = mind.snapshot().stream?.text;
    if (text) chunks.push(text);
  });
  mind.saveDraft("你好");
  await mind.send();
  await vi.waitFor(() =>
    expect(mind.snapshot().messages.some((m) => m.role === "assistant")).toBe(true),
  );
  expect(chunks.length).toBeGreaterThan(0);
  expect(mind.snapshot().stream).toBeUndefined();
  expect(mind.snapshot().messages.filter((m) => m.role === "user")).toHaveLength(1);
  expect(mind.snapshot().groups).toHaveLength(2);
});
it("retains offline private copies and distinct references until an explicit retry succeeds", async () => {
  const { create, open } = await setup();
  let mind = create();
  mind.importBytes({
    filename: "offline.txt",
    bytes: Buffer.from("private"),
    mimeType: "text/plain",
    source: "upload",
  });
  mind.addReference({ uri: "@koto://kanban/item" });
  mind.addReference({ uri: "koto://kanban/item" });
  mind = create();
  expect(mind.snapshot().draft.references).toHaveLength(1);
  const hub = await open();
  await mind.connect(hub);
  const upload = vi.spyOn(hub, "uploadAttachment").mockRejectedValueOnce(Error("upload_failed"));
  await expect(mind.send()).rejects.toThrow();
  const failed = mind.snapshot().failed;
  if (!failed) throw Error("no failure");
  expect(failed.input.attachments).toHaveLength(1);
  mind.saveDraft("新稿");
  await mind.retry(failed.clientActionId);
  expect(mind.snapshot().draft.text).toBe("新稿");
  expect(upload).toHaveBeenCalledTimes(2);
  expect(mind.snapshot().messages[0]?.text).toContain("请结合引用的上下文查看附件。");
  expect(mind.snapshot().failed).toBeUndefined();
});
it("checks a lost acknowledgement under its device only and never resubmits on cold start", async () => {
  const { create, open, hub } = await setup();
  const mind = create(),
    service = await open();
  await mind.connect(service);
  const request = service.request.bind(service);
  const calls: string[] = [];
  vi.spyOn(service, "request").mockImplementation(async (method, params, id) => {
    const result = await request(method, params, id);
    if (method === "mind.session.send") {
      if (!id) throw Error("missing action ID");
      calls.push(id);
      mind.disconnect();
      throw Error("lost");
    }
    return result;
  });
  mind.addReference({ uri: "koto://kanban/source" });
  mind.saveDraft("only once");
  await expect(mind.send()).rejects.toThrow("lost");
  const pending = mind.snapshot().pending;
  if (!pending) throw Error("no pending");
  expect(pending.input.text).toBe("only once");
  const options = { allowInsecureLoopback: true };
  const other = await connectHub(
    await enrollHub(hub.issueLocalEnrollCode({ role: "client" }).enrollUri, "other", options),
    options,
  );
  cleanup.push(() => other.close());
  const query = { sessionId: pending.sessionId, clientActionId: pending.clientActionId };
  expect(await other.services?.request("mind.session.receipt", query)).toEqual({
    ...query,
    confirmed: false,
  });
  expect(await request("mind.session.receipt", query)).toEqual({
    ...query,
    confirmed: true,
    status: "streaming",
    turnId: expect.any(String),
  });
  const reopened = create();
  await reopened.connect(service);
  expect(reopened.snapshot().pending).toBeUndefined();
  expect(reopened.snapshot().messages[0]?.references).toEqual(["koto://kanban/source"]);
  expect(calls).toHaveLength(1);
  expect(reopened.snapshot().messages.filter((m) => m.role === "user")).toHaveLength(1);
});
it("adopts a primary created by another client before first send, stages only unpinned sources, and interrupts without rewriting", async () => {
  const { create, open } = await setup();
  const mind = create();
  const hub = await open();
  await mind.connect(hub);
  const peer = await open();
  const reference = { uri: "koto://kanban/item", label: "任务" };
  const first = (await peer.request(
    "mind.session.create",
    { pinnedFocus: [reference] },
    crypto.randomUUID(),
  )) as { session: { sessionId: string } };
  await vi.waitFor(() => expect(mind.snapshot().session?.sessionId).toBe(first.session.sessionId));
  mind.addReference(reference);
  expect(mind.snapshot().draft.references).toHaveLength(0);
  await mind.unpin(reference.uri);
  mind.addReference(reference);
  expect(mind.snapshot().draft.references).toHaveLength(1);
  await mind.pin(reference);
  expect(mind.snapshot().pinnedFocus).toHaveLength(1);
  expect(mind.snapshot().draft.references).toHaveLength(0);
  const calls = vi.spyOn(hub, "request");
  mind.saveDraft("[SLOW_TURN]");
  await mind.send();
  await vi.waitFor(() => expect(mind.snapshot().session?.status).toBe("running"));
  mind.saveDraft("never send this");
  await mind.interrupt();
  expect(mind.snapshot().draft.text).toBe("never send this");
  expect(calls.mock.calls.filter((c) => c[0] === "mind.session.send")).toHaveLength(1);
  expect(calls.mock.calls.filter((c) => c[0] === "mind.session.interrupt")).toHaveLength(1);
  expect(mind.snapshot().session?.status).toBe("idle");
});
it("does not post a late upload after invalidation or reuse another pairing", async () => {
  const { open, create } = await setup();
  const mind = create(),
    hub = await open();
  await mind.connect(hub);
  await expect(mind.connect({ ...hub, deviceId: "different" })).rejects.toThrow("wrong_hub");
  const upload = hub.uploadAttachment.bind(hub);
  vi.spyOn(hub, "uploadAttachment").mockImplementationOnce(async (input) => {
    const result = await upload(input);
    mind.invalidateUploads();
    mind.saveDraft("keep me");
    return result;
  });
  const request = vi.spyOn(hub, "request");
  mind.importBytes({
    filename: "only.txt",
    bytes: Buffer.from("only"),
    mimeType: "text/plain",
    source: "upload",
  });
  await expect(mind.send()).rejects.toThrow();
  expect(request.mock.calls.some((c) => c[0] === "mind.session.send")).toBe(false);
  const failed = mind.snapshot().failed;
  if (!failed) throw Error("missing failure");
  await mind.retry(failed.clientActionId);
  expect(mind.snapshot().draft.text).toBe("keep me");
  const message = mind.snapshot().messages[0];
  expect(message?.text).toBe("请查看附加的文件。");
  const sent = request.mock.calls.find(([method]) => method === "mind.session.send")?.[1];
  expect(sent?.attachmentIds).toEqual([expect.any(String)]);
  expect(message?.attachments).toEqual([
    {
      attachmentId: Array.isArray(sent?.attachmentIds) ? sent.attachmentIds[0] : undefined,
      filename: "only.txt",
      sizeBytes: 4,
      mimeType: "text/plain",
    },
  ]);
});
it("requires explicit recovery of the matching unknown admission without touching the next draft", async () => {
  const { create, open } = await setup();
  const mind = create();
  await mind.connect(await open());
  mind.saveDraft("[TRIGGER_UNKNOWN]");
  await mind.send();
  await vi.waitFor(() => expect(mind.snapshot().session?.unknownTurn).toBeDefined(), {
    timeout: 3000,
  });
  const turn = mind.snapshot().session?.unknownTurn;
  if (!turn) throw Error("expected unknown");
  mind.saveDraft("保留");
  await expect(mind.send()).rejects.toThrow();
  expect(mind.snapshot().draft.text).toBe("保留");
  await expect(mind.resolveUnknown("stale", turn.executionGeneration)).rejects.toThrow();
  await mind.resolveUnknown(turn.admissionId, turn.executionGeneration);
  expect(mind.snapshot().session?.unknownTurn).toBeUndefined();
  expect(mind.snapshot().draft.text).toBe("保留");
  expect(mind.snapshot().messages.filter((m) => m.role === "user")).toHaveLength(1);
});
it("leaves legacy unknown results untouched until confirmed resend and checks late receipts before retry", async () => {
  const { create, open } = await setup();
  const mind = create();
  const hub = await open();
  await mind.connect(hub);
  let legacy: "missing" | "boolean" | undefined = "missing";
  const request = hub.request.bind(hub);
  const spy = vi.spyOn(hub, "request").mockImplementation(async (method, params, id) => {
    if (method === "mind.session.receipt" && legacy) {
      if (legacy === "boolean") return { ...params, confirmed: true };
      return await request("unsupported", params);
    }
    const result = await request(method, params, id);
    if (method === "mind.session.send") throw Error("receipt lost");
    return result;
  });
  mind.addReference({ uri: "koto://kanban/example" });
  await expect(mind.send()).rejects.toThrow("receipt lost");
  const old = mind.snapshot().pending;
  if (!old) throw Error("expected pending");
  await expect(mind.retry(old.clientActionId, true)).rejects.toThrow("unresolved_message");
  await mind.reconcile();
  expect(mind.snapshot().checked).toBe(true);
  mind.saveDraft("new");
  await expect(mind.retry(old.clientActionId)).rejects.toThrow("unresolved_message");
  legacy = "boolean";
  await mind.reconcile();
  expect(mind.snapshot().pending).toEqual(old);
  legacy = undefined;
  await mind.retry(old.clientActionId, true);
  expect(spy.mock.calls.filter((c) => c[0] === "mind.session.send")).toHaveLength(1);
  expect(mind.snapshot().draft.text).toBe("new");
  expect(mind.snapshot().pending).toBeUndefined();
});

it.each([
  ["error", false],
  ["unknown", false],
  ["error", true],
  ["unknown", true],
] as const)(
  "retains the full message after a submission returns %s (lost response: %s)",
  async (status, lost) => {
    const { create, open } = await setup();
    const service = await open();
    let mind = create();
    await mind.connect(service);
    const request = service.request.bind(service);
    let attempts = 0;
    vi.spyOn(service, "request").mockImplementation(async (method, params, id) => {
      if (method !== "mind.session.send" || ++attempts > 1) return request(method, params, id);
      const response = await request(
        method,
        { ...params, text: `[SUBMIT_${status.toUpperCase()}]` },
        id,
      );
      if (lost) throw Error("lost");
      return response;
    });
    mind.importBytes({
      filename: "original.txt",
      bytes: Buffer.from("hello"),
      mimeType: "text/plain",
      source: "upload",
    });
    mind.addReference({ uri: "koto://kanban/item" });
    mind.saveDraft("original");
    const original = mind.snapshot().draft;
    if (lost) await expect(mind.send()).rejects.toThrow("lost");
    else await mind.send();
    const field = status === "error" ? "failed" : "pending";
    if (!lost) expect(mind.snapshot()[field]?.input).toEqual(original);
    mind.saveDraft("new");
    mind.disconnect();
    mind = create();
    await mind.connect(service);
    const operation = mind.snapshot()[field];
    expect(operation?.input).toEqual(original);
    if (!operation) throw Error("operation lost");
    expect(
      await request("mind.session.receipt", {
        sessionId: operation.sessionId,
        clientActionId: operation.clientActionId,
      }),
    ).toMatchObject({ confirmed: false });
    if (field === "pending")
      await expect(mind.retry(operation.clientActionId)).rejects.toThrow("unresolved_message");
    expect(attempts).toBe(1);
    await mind.retry(operation.clientActionId, field === "pending");
    expect(attempts).toBe(2);
    expect(mind.snapshot().draft.text).toBe("new");
    expect(mind.snapshot().messages[0]?.attachments[0]?.filename).toBe("original.txt");
    expect(mind.snapshot().messages[0]?.references).toEqual(["koto://kanban/item"]);
  },
);

it("reopens ordered Mind rows and preserves an interrupted partial reply", async () => {
  const { create, open } = await setup();
  const mind = create();
  await mind.connect(await open());
  mind.saveDraft("[ORDERED_MIND]");
  await mind.send();
  const rows = (c: MindClient) => c.snapshot().groups.flatMap((g) => g.messages.map((m) => m.text));
  await vi.waitFor(() => expect(rows(mind)).toEqual(["[ORDERED_MIND]", "适配", "B"]));
  await vi.waitFor(() => expect(rows(mind)).toEqual(["[ORDERED_MIND]", "适配器", "B", "总结"]), {
    timeout: 3000,
  });
  await vi.waitFor(() => expect(mind.snapshot().session?.status).toBe("idle"));
  mind.saveDraft("[SLOW_TURN] partial");
  await mind.send();
  await vi.waitFor(() => expect(mind.snapshot().stream?.text).toBe("部分"));
  await mind.interrupt();
  mind.disconnect();
  const reopened = create();
  await reopened.connect(await open());
  expect(rows(reopened)).toEqual([
    "[ORDERED_MIND]",
    "适配器",
    "B",
    "总结",
    "[SLOW_TURN] partial",
    "部分",
  ]);
});

it("助理发送图文列表时按正文位置使用上传后的附件 ID", async () => {
  const { open, create } = await setup();
  const mind = create(),
    hub = await open();
  await mind.connect(hub);
  const request = vi.spyOn(hub, "request");
  mind.importBytes({
    filename: "only.txt",
    bytes: Buffer.from("only"),
    mimeType: "text/plain",
    source: "upload",
  });
  const local = mind.snapshot().draft.attachments[0]?.id;
  mind.saveDraft(`1. 前[only.txt](#att-${local})后`);
  await mind.send();
  const sent = request.mock.calls.find(([method]) => method === "mind.session.send")?.[1];
  expect(sent?.text).toBe(
    `1. 前[only.txt](koto-attachment://file/${Array.isArray(sent?.attachmentIds) && sent.attachmentIds[0]})后`,
  );
});

it("keeps the accepted user message visible before history persists it and deduplicates once synced", async () => {
  const { open, create } = await setup();
  const mind = create();
  const hub = await open();
  await mind.connect(hub);
  const rawRequest = hub.request.bind(hub);
  let hideNewUserInHistory = true;
  vi.spyOn(hub, "request").mockImplementation(async (method, params, id) => {
    const result = await rawRequest(method, params, id);
    if (method === "mind.session.get" && hideNewUserInHistory) {
      const typed = result as { messages?: { role?: string }[]; [key: string]: unknown };
      return {
        ...typed,
        messages: (typed.messages ?? []).filter((m) => m.role !== "user"),
      };
    }
    return result;
  });

  mind.saveDraft("请帮我查一下");
  await mind.send();
  expect(mind.snapshot().pending).toBeUndefined();
  expect(
    mind
      .snapshot()
      .messages.filter((m) => m.role === "user")
      .map((m) => m.text),
  ).toEqual(["请帮我查一下"]);
  expect(mind.snapshot().groups[0]?.role).toBe("user");

  hideNewUserInHistory = false;
  await mind.refresh();
  expect(
    mind
      .snapshot()
      .messages.filter((m) => m.role === "user")
      .map((m) => m.text),
  ).toEqual(["请帮我查一下"]);
});
