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
import { afterEach, expect, it, vi } from "vitest";
import { MachineDaemon } from "../apps/machine/src/daemon.ts";
import type { HarnessAdapter } from "../apps/machine/src/harness/adapter.ts";
import { createDefaultCodexCapabilities } from "../apps/machine/src/harness/codex-adapter.ts";
import { AttachmentVault } from "../packages/client-core/src/attachments.ts";
import {
  connectLoopback,
  FileLocalStorage,
  LocalClient,
  type LocalConnection,
  type LocalRecord,
  preflightLocalStop,
  requestLocalStop,
} from "../packages/client-core/src/index.ts";
import { uploadPastes } from "../packages/client-core/src/pastes.ts";
import { createKotoError, KotoTransportError } from "../packages/transport/src/index.ts";

async function startMachine(adapter?: HarnessAdapter) {
  const baseDir = realpathSync(mkdtempSync(join(tmpdir(), "koto-test-client-")));
  const project = join(baseDir, "repo");
  mkdirSync(project);
  const daemon = new MachineDaemon({
    baseDir: join(baseDir, "machine"),
    port: 0,
    shellCapturer: async () => ({}),
    autoProbeHarnessesOnStart: false,
    autoConnectHub: false,
    streamThrottleMaxBytes: 1,
    ...(adapter ? { harnessAdapters: new Map([[adapter.harnessId, adapter]]) } : {}),
  });
  cleanup.push(async () => {
    await daemon.shutdown({ drainTimeoutMs: 1000 });
    rmSync(baseDir, { recursive: true, force: true });
  });
  return {
    daemon,
    project,
    stateFile: join(baseDir, "desktop-state.json"),
    discovery: await daemon.start(),
  };
}

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0)) await stop();
});

it("requires canonical local discovery and agrees on protocol, epoch and live Machine identity", async () => {
  const { discovery } = await startMachine();
  for (const invalid of [
    { host: "localhost" },
    { wsUrl: `${discovery.wsUrl}?channel=other` },
    { wsUrl: discovery.wsUrl.replace("127.0.0.1", "127.1") },
    { port: discovery.port + 1 },
    { machineId: "wrong-machine" },
    { startedAt: "2021-01-01T00:00:00.000Z" },
    { epochId: "expired-epoch" },
    { loopbackToken: "invalid" },
    { protocolVersion: discovery.protocolVersion + 1 },
  ]) {
    await expect(connectLoopback({ ...discovery, ...invalid })).rejects.toThrow();
  }
  const connection = await connectLoopback(discovery);
  try {
    expect(connection).toMatchObject({
      machineId: discovery.machineId,
      epochId: discovery.epochId,
      connected: true,
    });
    expect(await connection.request("project.list", {})).toMatchObject({ projects: [] });
  } finally {
    connection.close();
  }
  expect(connection.connected).toBe(false);
  await expect(connection.request("project.list", {})).rejects.toThrow();
});

it("rejects a missing session instead of reporting a usable subscription", async () => {
  const { discovery } = await startMachine();
  const connection = await connectLoopback(discovery);
  try {
    await expect(
      connection.subscribe(
        "missing",
        () => {},
        () => {},
      ),
    ).rejects.toMatchObject({ code: "not_found" });
  } finally {
    connection.close();
  }
});

async function checkSubscriptionReplacement(
  observer: LocalConnection,
  sessionId: string,
  proceed: () => void,
) {
  const stale: string[] = [];
  const observed: string[] = [];
  try {
    await expect(
      observer.subscribe(
        sessionId,
        (frame) => stale.push(frame.event),
        () => {
          throw new Error("unusable snapshot");
        },
      ),
    ).rejects.toThrow("unusable snapshot");
    const off = await observer.subscribe(
      sessionId,
      (frame) => stale.push(frame.event),
      () => {},
    );
    await observer.subscribe(
      sessionId,
      (frame) => observed.push(frame.event),
      () => {},
    );
    off();
    proceed();
    await expect.poll(() => observed).toContain("turn.text_delta");
    expect(stale).toEqual([]);
  } finally {
    observer.close();
  }
}

it("runs one first turn through Machine, records a real edit and reopens without resending", async () => {
  const proceed = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  let cwd = "";
  let prompts = 0;
  let savedBeforeCreate: string | undefined;
  const adapter: HarnessAdapter = {
    harnessId: "codex",
    getDefaultCapabilities: createDefaultCodexCapabilities,
    async createSession(input) {
      savedBeforeCreate = storage.load()?.pending?.clientActionId;
      cwd = input.cwd;
      return {
        harnessId: "codex",
        harnessSessionId: "fixture",
        capabilities: createDefaultCodexCapabilities(),
      };
    },
    async resumeSession() {
      throw new Error("unexpected Harness resume");
    },
    async prompt(input, callbacks) {
      prompts++;
      await proceed.promise;
      if (cwd !== project) throw new Error("Unexpected project directory");
      callbacks.onTextDelta("writing");
      callbacks.onToolCall({ toolCallId: "edit", title: "write file", status: "completed" });
      writeFileSync(join(cwd, "result.txt"), input.prompt, { flag: "wx" });
      await finish.promise;
      callbacks.onTextDelta(" done");
      return { stopReason: "end_turn" };
    },
    async cancel() {
      finish.resolve();
    },
    async unloadSession() {},
    isSessionLoaded() {
      return cwd.length > 0;
    },
    async dispose() {},
  };
  const { project, discovery, stateFile } = await startMachine(adapter);
  const storage = {
    load: (): LocalRecord | undefined =>
      existsSync(stateFile) ? JSON.parse(readFileSync(stateFile, "utf8")) : undefined,
    save: (next: LocalRecord) => writeFileSync(stateFile, JSON.stringify(next), { mode: 0o600 }),
  };
  const client = new LocalClient({ storage });
  try {
    await client.connect(await connectLoopback(discovery));
    const registered = await client.registerProject(project);
    expect(registered.rootPath).toBe(project);
    const session = await client.createSession({ prompt: "edit only here", harnessId: "codex" });
    expect(session.cwd).toBe(project);
    expect(savedBeforeCreate).toBeTruthy();
    expect(storage.load()?.pending).toBeUndefined();
    await checkSubscriptionReplacement(
      await connectLoopback(discovery),
      session.sessionId,
      proceed.resolve,
    );
    expect(client.snapshot().detail).toBe("ready");
    expect(client.snapshot().events.some((e) => e.event === "session.user_message")).toBe(true);
    await expect.poll(() => client.snapshot().draft?.text).toBe("writing");
    await expect
      .poll(() => client.snapshot().events.some((e) => e.event === "session.tool_call"))
      .toBe(true);
    expect(readFileSync(join(project, "result.txt"), "utf8")).toBe("edit only here");
    const baseline = client.snapshot().session?.sessionSeq;
    expect(baseline).toBeDefined();
    client.disconnect();
    finish.resolve();
    const replay = await connectLoopback(discovery);
    const cursors: (number | undefined)[] = [];
    let snapshots = 0;
    await client.connect({
      ...replay,
      subscribe: async (id, frame, snapshot, afterSeq) => {
        cursors.push(afterSeq);
        return replay.subscribe(
          id,
          frame,
          (value) => {
            snapshots++;
            snapshot(value);
          },
          afterSeq,
        );
      },
    });
    expect(cursors).toEqual([baseline]);
    expect(snapshots).toBe(0);
    await expect.poll(() => client.snapshot().events.at(-1)?.event).toBe("session.turn.completed");
    expect(client.snapshot().draft).toBeUndefined();
    expect(
      client
        .snapshot()
        .events.filter((e) => e.event === "session.assistant_message")
        .map((e) => e.payload.text),
    ).toEqual(["writing done"]);
    client.disconnect();
    const reopened = new LocalClient({ storage });
    try {
      const fresh = await connectLoopback(discovery);
      await reopened.connect({
        ...fresh,
        subscribe: (id, frame, base, after) =>
          fresh.subscribe(
            id,
            frame,
            (snapshot) => base({ ...snapshot, recentEvents: snapshot.recentEvents.slice(-1) }),
            after,
          ),
      });
      expect(reopened.snapshot().historyTruncated).toBe(true);
      await reopened.refreshSession(true);
      expect(reopened.snapshot().historyTruncated).toBe(false);
      expect(reopened.snapshot().detail).toBe("ready");
      expect(reopened.snapshot().session?.sessionId).toBe(session.sessionId);
      expect(
        reopened.snapshot().events.filter((e) => e.event === "session.assistant_message"),
      ).toHaveLength(1);
      expect(prompts).toBe(1);
    } finally {
      reopened.disconnect();
    }
  } finally {
    proceed.resolve();
    finish.resolve();
    client.disconnect();
  }
});

it("uploads a large UTF-8 paste to the authenticated Machine and rejects an obsolete reply", async () => {
  const { discovery } = await startMachine();
  const connection = await connectLoopback(discovery);
  const paste = "文".repeat(10923);
  try {
    const [id] = await uploadPastes(connection, [paste], () => true);
    const response = await fetch(`http://127.0.0.1:${discovery.port}/api/v1/attachments/${id}`, {
      headers: { Authorization: `Bearer ${discovery.loopbackToken}` },
    });
    expect(response.headers.get("content-type")).toBe("text/plain");
    expect(await response.text()).toBe(paste);
    let current = true;
    const uploading = uploadPastes(connection, [paste], () => current);
    current = false;
    await expect(uploading).rejects.toThrow();
  } finally {
    connection.close();
  }
});

it("reconciles a lost creation reply including a paste on a fresh client using only Machine reads", async () => {
  let executions = 0;
  const adapter: HarnessAdapter = {
    harnessId: "codex",
    getDefaultCapabilities: createDefaultCodexCapabilities,
    async createSession() {
      return {
        harnessId: "codex",
        harnessSessionId: "lost-reply",
        capabilities: createDefaultCodexCapabilities(),
      };
    },
    async resumeSession() {
      throw Error("unexpected resume");
    },
    async prompt(input) {
      executions++;
      writeFileSync(join(project, "once.txt"), input.prompt, { flag: "wx" });
      return { stopReason: "end_turn" };
    },
    async cancel() {},
    async unloadSession() {},
    isSessionLoaded() {
      return true;
    },
    async dispose() {},
  };
  const { project, discovery, stateFile } = await startMachine(adapter);
  const storage = new FileLocalStorage(stateFile);
  const writer = new LocalClient({ storage });
  const connection = await connectLoopback(discovery);
  const id = "lost acknowledgement";
  const paste = "山".repeat(11000);
  try {
    await writer.connect({
      ...connection,
      async request(method, params, action) {
        const response = await connection.request(method, params, action);
        if (method === "session.create") {
          connection.close();
          throw Error(id);
        }
        return response;
      },
    });
    const selected = await writer.registerProject(project);
    writer.saveDraft({ projectId: selected.projectId, prompt: "write once", pastedTexts: [paste] });
    await expect(
      writer.createSession({ harnessId: "codex", prompt: "write once" }, [paste]),
    ).rejects.toThrow("attachments_not_ready");
    await expect.poll(() => writer.snapshot().attachmentUploads?.["paste-0"]).toBe("ready");
    await expect(
      writer.createSession({ harnessId: "codex", prompt: "write once" }, [paste]),
    ).rejects.toThrow(id);
    await expect.poll(() => executions).toBe(1);
    expect(storage.load()?.pending?.pastedTexts).toEqual([paste]);
  } finally {
    writer.disconnect();
  }

  // The very same operation is visible on Machine. A cached action from
  // another epoch must still require manual review and never cause a write.
  const cached = storage.load();
  if (!cached?.pending) throw Error("missing pending action");
  const old = new FileLocalStorage(join(project, "..", "previous"));
  old.save({ ...cached, epochId: "previous-epoch" });
  const manualReader = new LocalClient({ storage: old });
  const live = await connectLoopback(discovery);
  const requests: string[] = [];
  try {
    await manualReader.connect({
      ...live,
      async request(method, params, action) {
        requests.push(method);
        return live.request(method, params, action);
      },
    });
    expect(manualReader.snapshot().pending).toEqual(cached.pending);
    const manualId = manualReader.snapshot().manualReturnId;
    if (!manualId) throw Error("missing manual return");
    await manualReader.returnToDraft(cached.project.projectId, manualId);
    expect(manualReader.snapshot().composer).toMatchObject({
      prompt: "write once",
      pastedTexts: [paste],
    });
    expect(manualReader.snapshot().session).toBeUndefined();
    expect(requests).toEqual(["project.list"]);
    expect(executions).toBe(1);
  } finally {
    manualReader.disconnect();
  }

  const reader = new LocalClient({ storage: new FileLocalStorage(stateFile) });
  const reads: string[] = [];
  const reopened = await connectLoopback(discovery);
  try {
    await reader.connect({
      ...reopened,
      async request(method, params, action) {
        reads.push(method);
        if (
          action !== undefined ||
          !["project.list", "session.list", "session.snapshot"].includes(method)
        ) {
          throw Error("unexpected write");
        }
        return reopened.request(method, params);
      },
    });
    expect(reads).toEqual(["project.list", "session.list", "session.snapshot"]);
    expect(reader.snapshot().pending).toBeUndefined();
    expect(storage.load()?.pending).toBeUndefined();
    expect(reader.snapshot().detail).toBe("ready");
    expect(
      reader.snapshot().events.filter((event) => event.event === "session.user_message"),
    ).toHaveLength(1);
    expect(readFileSync(join(project, "once.txt"), "utf8")).toBe("write once");
    expect(executions).toBe(1);
  } finally {
    reader.disconnect();
  }
});

it("restores project drafts offline and accepts a newer authenticated epoch on a private Machine", async () => {
  const { project, discovery } = await startMachine();
  const dir = join(project, "..", "desktop");
  const storage = new FileLocalStorage(dir);
  const client = new LocalClient({ storage });
  await client.connect(await connectLoopback(discovery));
  try {
    const p = await client.registerProject(project);
    client.saveDraft({ projectId: p.projectId, prompt: "unsent" });
    const second = join(project, "..", "second");
    mkdirSync(second);
    await client.registerProject(second);
    client.disconnect();
    const cold = new LocalClient({ storage: new FileLocalStorage(dir) });
    cold.selectProject(p.projectId);
    expect(cold.snapshot().composer?.prompt).toBe("unsent");
    const cached = storage.load();
    if (!cached) throw Error("missing_record");
    storage.save({ ...cached, epochId: "old-epoch" });
    const restored = new LocalClient({ storage });
    try {
      await restored.connect(await connectLoopback(discovery));
      expect(restored.snapshot()).toMatchObject({
        connected: true,
        composer: { prompt: "unsent" },
      });
      expect(storage.load()?.epochId).toBe(discovery.epochId);
    } finally {
      restored.disconnect();
    }
  } finally {
    client.disconnect();
  }
});

it("keeps a real session created before attachment rejection while another project is selected", async () => {
  let prompts = 0;
  const { project, discovery, stateFile } = await startMachine({
    harnessId: "codex",
    getDefaultCapabilities: createDefaultCodexCapabilities,
    async createSession() {
      return {
        harnessId: "codex",
        harnessSessionId: "retry",
        capabilities: createDefaultCodexCapabilities(),
      };
    },
    async resumeSession() {
      throw Error("unexpected resume");
    },
    async prompt() {
      prompts++;
      return { stopReason: "end_turn" };
    },
    async cancel() {},
    async unloadSession() {},
    isSessionLoaded() {
      return true;
    },
    async dispose() {},
  });
  const client = new LocalClient({ storage: new FileLocalStorage(stateFile) });
  const connection = await connectLoopback(discovery);
  const writes: string[] = [];
  try {
    await client.connect({
      ...connection,
      async request(method, params, action) {
        if (method === "session.create" || method === "session.prompt") writes.push(method);
        return connection.request(method, params, action);
      },
    });
    const other = join(project, "..", "other");
    mkdirSync(other);
    const b = await client.registerProject(other);
    const a = await client.registerProject(project);
    const sending = client.createSession({
      prompt: "try",
      harnessId: "codex",
      attachmentIds: ["missing"],
    });
    client.selectProject(b.projectId);
    await expect(sending).rejects.toMatchObject({ code: "not_found" });
    expect(client.snapshot().failed).toBeUndefined();
    client.selectProject(a.projectId);
    const id = client.snapshot().failed?.sessionId;
    expect(id).toBeTruthy();
    await expect.poll(() => client.snapshot().detail).toBe("ready");
    const retried = await client.createSession({ prompt: "retry", harnessId: "codex" });
    expect(retried.sessionId).toBe(id);
    expect(writes).toEqual(["session.create", "session.prompt"]);
    await expect.poll(() => prompts).toBe(1);
  } finally {
    client.disconnect();
  }
});

it("round-trips binary copies alongside a large paste on the authenticated Machine", async () => {
  const { project, discovery } = await startMachine();
  const connection = await connectLoopback(discovery);
  try {
    const vault = new AttachmentVault(join(project, "state"));
    const bytes = new Uint8Array([0, 255, 1]);
    const ref = vault.importBytes({
      filename: "数据.bin",
      mimeType: "application/octet-stream",
      source: "upload",
      bytes,
    });
    const refs = [
      ref,
      ...[10 * 1024 * 1024, 1, 2].map((size) =>
        vault.importBytes({
          filename: `数据-${size}.bin`,
          mimeType: "application/octet-stream",
          source: "upload",
          bytes: new Uint8Array(size),
        }),
      ),
    ];
    const ids = await vault.upload(connection, refs, () => true, ["文".repeat(12000)]);
    expect(new Set(ids).size).toBe(5);
    const [id] = ids;
    const response = await fetch(`http://127.0.0.1:${discovery.port}/api/v1/attachments/${id}`, {
      headers: { Authorization: `Bearer ${discovery.loopbackToken}` },
    });
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  } finally {
    connection.close();
  }
});

it("reopens a private attachment, sends it alone and recovers a lost quote-only reply without replay", async () => {
  const prompts: string[] = [];
  const { project, discovery, stateFile } = await startMachine({
    harnessId: "codex",
    getDefaultCapabilities: createDefaultCodexCapabilities,
    async createSession() {
      return {
        harnessId: "codex",
        harnessSessionId: "composer",
        capabilities: createDefaultCodexCapabilities(),
      };
    },
    async resumeSession() {
      throw Error("unexpected resume");
    },
    async prompt(input, callbacks) {
      prompts.push(input.prompt);
      callbacks.onTextDelta("line A\nline B");
      return { stopReason: "end_turn" };
    },
    async cancel() {},
    async unloadSession() {},
    isSessionLoaded() {
      return true;
    },
    async dispose() {},
  });
  const reopen = () => new LocalClient({ storage: new FileLocalStorage(stateFile) });
  let client = reopen();
  try {
    await client.connect(await connectLoopback(discovery));
    const { projectId } = await client.registerProject(project);
    client.disconnect();
    const path = join(project, "sample.txt");
    writeFileSync(path, "private content");
    client.attachFile({ projectId }, path);
    rmSync(path);
    client = reopen();
    const attachment = client.snapshot().composer?.attachments?.[0];
    if (!attachment) throw Error("missing copy");
    const copy = join(stateFile, "attachments", attachment.id);
    expect(readFileSync(copy, "utf8")).toBe("private content");
    await client.connect(await connectLoopback(discovery));
    await expect.poll(() => client.snapshot().attachmentUploads?.[attachment.id]).toBe("ready");
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    );
    client.attachBytes(
      { projectId },
      { filename: "test.png", mimeType: "image/png", source: "paste_image", bytes: png },
    );
    const big = client.snapshot().composer?.attachments?.[0];
    expect(big?.filename).toBe("sample.txt");
    const largePath = join(project, "large.bin");
    writeFileSync(largePath, Buffer.alloc(13 * 1024 * 1024));
    const importing = client.stageAttachment({ projectId }, largePath);
    expect(client.snapshot().importingAttachments).toBe(1);
    await expect(client.createSession({ harnessId: "codex", prompt: "" })).rejects.toThrow(
      "attachments_not_ready",
    );
    await importing;
    rmSync(largePath);
    expect(client.snapshot().importingAttachments).toBeUndefined();
    await expect(client.createSession({ harnessId: "codex", prompt: "" })).rejects.toThrow(
      "attachments_not_ready",
    );
    await expect
      .poll(() => Object.values(client.snapshot().attachmentUploads ?? {}))
      .toEqual(["ready", "ready", "ready"]);
    expect(prompts).toEqual([]);
    const { sessionId } = await client.createSession({ harnessId: "codex", prompt: "" });
    expect(existsSync(copy)).toBe(false);
    const files = client.snapshot().events.find((e) => e.event === "session.user_message")?.payload
      .attachments as { attachmentId: string; thumbnailId: string }[];
    const image = files[1];
    if (!image?.thumbnailId) throw Error("missing image");
    await expect(client.attachmentImage(sessionId, "wrong-id", true)).rejects.toThrow();
    expect(await client.attachmentImage(sessionId, image.attachmentId, true)).toMatch(
      /^data:image\/jpeg;base64,/,
    );
    expect(await client.attachmentImage(sessionId, image.attachmentId, false)).toBe(
      "data:image/png;base64," + png.toString("base64"),
    );
    await expect.poll(() => client.snapshot().events.at(-1)?.event).toBe("session.turn.completed");
    client.disconnect();
    client = reopen();
    const target = { projectId, sessionId };
    const event = client.snapshot().events.find((e) => e.event === "session.assistant_message");
    if (!event) throw Error("missing transcript");
    expect(() => client.quoteMessage(target, event.seq + 100)).toThrow();
    client.quoteMessage(target, event.seq);
    client.removeReference(target, event.seq);
    client.quoteMessage(target, event.seq);
    client.quoteMessage(target, event.seq);
    client = reopen();
    expect(client.snapshot().composer?.references).toEqual([
      { sessionId, seq: event.seq, text: "line A\nline B" },
    ]);
    let reject = true;
    const link = await connectLoopback(discovery);
    await client.connect({
      ...link,
      async request(method, params, action) {
        if (reject && method === "session.prompt") {
          reject = false;
          throw new KotoTransportError(createKotoError("forbidden", "blocked", false));
        }
        const response = await link.request(method, params, action);
        if (method === "session.prompt") throw Error("lost reply");
        return response;
      },
    });
    await expect(client.promptSession({ sessionId, prompt: "" })).rejects.toThrow("blocked");
    const failed = client.snapshot().failed;
    if (!failed) throw Error("missing failure");
    client.saveDraft({ ...target, prompt: "next" });
    await expect(client.retryFailed(failed.clientActionId)).rejects.toThrow("lost reply");
    expect(client.snapshot().pending?.input.prompt).toBe("");
    client.disconnect();
    client = reopen();
    const connection = await connectLoopback(discovery);
    const upload = connection.uploadAttachment;
    if (!upload) throw Error("missing attachment transport");
    const releaseFirst = Promise.withResolvers<void>();
    await client.connect({
      ...connection,
      async uploadAttachment(input) {
        if (input.filename === "first.png") await releaseFirst.promise;
        return upload(input);
      },
    });
    expect(client.snapshot().pending).toBeUndefined();
    expect(client.snapshot().composer?.prompt).toBe("next");
    await expect.poll(() => prompts).toEqual(["", "> line A\n> line B"]);
    for (const filename of ["first.png", "second.png"]) {
      client.attachBytes(target, {
        filename,
        mimeType: "image/png",
        source: "paste_image",
        bytes: png,
      });
    }
    await expect
      .poll(() => Object.values(client.snapshot().attachmentUploads ?? {}))
      .toEqual(["uploading", "ready"]);
    releaseFirst.resolve();
    await expect
      .poll(() => Object.values(client.snapshot().attachmentUploads ?? {}))
      .toEqual(["ready", "ready"]);
    const [first, second] = client.snapshot().composer?.attachments ?? [];
    if (!first || !second) throw Error("missing staged images");
    await client.promptSession({
      sessionId,
      prompt: `[second.png](#att-${second.id})中间 $review [first.png](#att-${first.id} "path:dir/first.png")结尾`,
    });
    await expect.poll(() => prompts.at(-1)).toBe("中间 $review [first.png](dir/first.png)结尾");
    client.disconnect();
    client = reopen();
    const sent = client
      .snapshot()
      .events.filter((e) => e.event === "session.user_message")
      .at(-1)?.payload;
    if (!sent) throw Error("missing sent message");
    expect(sent.attachments).toMatchObject([{ filename: "first.png" }, { filename: "second.png" }]);
    const ids = (sent.attachments as { attachmentId: string }[]).map((file) => file.attachmentId);
    expect(sent.text).toBe(
      `[second.png](koto-attachment://file/${ids[1]})中间 $review [first.png](koto-attachment://file/${ids[0]} "path:dir/first.png")结尾`,
    );
  } finally {
    client.disconnect();
  }
});

it("cancels an in-progress drain and stops only after a second wait completes", async () => {
  const { daemon, discovery } = await startMachine();
  const connection = await connectLoopback(discovery);
  const turn = Promise.withResolvers<void>();
  void daemon.trackActiveTurn("user-turn", turn.promise);
  const draining = async () =>
    vi.waitFor(async () =>
      expect(await preflightLocalStop(connection)).toMatchObject({ draining: true }),
    );
  try {
    expect(await requestLocalStop(connection)).toBe("busy");
    const controller = new AbortController();
    const first = requestLocalStop(connection, { mode: "wait", signal: controller.signal });
    await draining();
    controller.abort();
    expect(await first).toBe("cancelled");
    expect(await preflightLocalStop(connection)).toMatchObject({ draining: false, activeTurns: 1 });
    const second = requestLocalStop(connection, { mode: "wait" });
    await draining();
    turn.resolve();
    expect(await second).toBe("accepted");
    await vi.waitFor(() => expect(connection.connected).toBe(false));
  } finally {
    turn.resolve();
    connection.close();
  }
});
