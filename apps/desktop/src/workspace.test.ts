import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HubClient, HubCredentials, LocalConnection } from "@koto/client-core";
import { expect, test, vi } from "vitest";
import { parseIntent } from "./access.ts";
import { DesktopProfile } from "./profile.ts";
import { applicationLocation, DesktopWorkspace } from "./workspace.ts";

const auth: HubCredentials = {
  deviceId: "client",
  role: "client",
  credential: "secret-hub-token",
  hubId: "h",
  epochId: "e",
  hubUrl: "https://hub.example",
  wsUrl: "wss://hub.example/ws",
  enrolledAt: "2026-12-15T00:00:00.000Z",
};
function profile(after: (fn: () => void) => void) {
  const dir = mkdtempSync(join(tmpdir(), "koto-desktop-mode-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const cipher = {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(s),
    decryptString: (b: Buffer) => b.toString(),
  };
  return { dir, open: () => new DesktopProfile(dir, cipher) };
}
function services() {
  return {
    connect: vi.fn(async (): Promise<LocalConnection> => {
      throw Error("no service");
    }),
    open: vi.fn(async (_auth: HubCredentials): Promise<HubClient> => {
      throw Error("offline");
    }),
    enroll: vi.fn(async () => auth),
    pick: vi.fn(async () => undefined),
    confirm: vi.fn(() => true),
    clipboard: vi.fn(
      () => "koto://enroll?hub=https%3A%2F%2Fhub.example&code=OTC-987654&role=client",
    ),
  };
}
test.each(["/Applications/KotoMac.app", "/tmp/隔离/KotoMac.app"])(
  "reports the running bundle at %s",
  (path) => {
    expect(applicationLocation(`${path}/Contents/MacOS/KotoMac`)).toBe(path);
  },
);
test("remote-only mode cannot activate the local service or let stale targets issue writes", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const io = services();
  const app = new DesktopWorkspace(dir, open(), io, vi.fn());
  onTestFinished(() => app.close());
  const first = await app.run({ kind: "read" });
  expect(io.connect).not.toHaveBeenCalled();
  const mode = await app.run({ kind: "mode", mode: "remote", targetKey: first.targetKey ?? "" });
  expect(mode.mode).toBe("remote");
  expect(mode.installationPath).toBe(process.execPath);
  expect(mode.targetKey).not.toBe(first.targetKey);
  await expect(app.run({ kind: "enable", targetKey: first.targetKey ?? "" })).rejects.toThrow();
  for (const kind of ["enable", "takeover", "pick"] as const) {
    await expect(app.run({ kind, targetKey: mode.targetKey ?? "" })).rejects.toThrow();
  }
  const paired = await app.run({ kind: "pair", targetKey: mode.targetKey ?? "" });
  expect(io.confirm).toHaveBeenCalledWith("https://hub.example");
  expect(io.enroll).toHaveBeenCalledOnce();
  expect(io.open).toHaveBeenCalledWith(auth);
  expect(paired.hubStatus).toBe("offline");
  expect(JSON.stringify(paired)).not.toContain("secret-hub-token");
  expect(io.connect).not.toHaveBeenCalled();
  expect(open().current.mode).toBe("remote");
});

function machine(machineId: string): LocalConnection {
  const listeners = new Set<() => void>();
  let connected = true;
  const date = auth.enrolledAt;
  return {
    machineId,
    epochId: "e",
    get connected() {
      return connected;
    },
    close() {
      if (!connected) return;
      connected = false;
      for (const fn of listeners) fn();
    },
    onClose(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    request: async (method) => {
      const common = { epochId: "e", machineSeq: 1 };
      if (method === "project.list")
        return {
          ...common,
          projects: [
            {
              machineId,
              projectId: "p",
              name: machineId,
              rootPath: "/repo",
              createdAt: date,
              updatedAt: date,
            },
          ],
        };
      if (method === "harness.catalog.get" || method === "harness.catalog.refresh")
        return { ...common, catalog: { updatedAt: date, harnesses: [] } };
      throw Error("unexpected_request");
    },
    subscribe: async () => {
      throw Error("unexpected_subscription");
    },
  };
}

function hub(): HubClient {
  const listeners = new Set<() => void>();
  const date = auth.enrolledAt;
  return {
    directory: () =>
      ({
        hub: { hubId: "h" },
        machines: ["mac", "other"].map((machineId) => ({
          machineId,
          name: machineId,
          status: "online",
          epochId: "e",
        })),
        projects: ["mac", "other"].map((machineId) => ({
          machineId,
          projectId: "p",
          name: machineId,
          rootPath: "/repo",
          createdAt: date,
          updatedAt: date,
        })),
      }) as ReturnType<HubClient["directory"]>,
    onDirectory: () => () => {},
    onClose(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    remoteConnection: (id) => machine(id),
    close() {
      for (const fn of listeners) fn();
    },
  };
}

test("authenticate local before excluding it, retry independently and keep an offline remote draft across restarts", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "cli", localId: "mac" });
  p.pair(auth);
  const io = services();
  const service = hub();
  const local = machine("mac");
  io.open.mockResolvedValueOnce(service).mockImplementation(async () => hub());
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  app.start();
  expect(app.currentView().connectingLocal).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(io.open).not.toHaveBeenCalled();
  const initial = await app.run({ kind: "read" });
  expect(initial.connectingLocal).toBeUndefined();
  expect(initial.hubStatus).toBe("waiting");
  io.connect.mockResolvedValueOnce(local).mockImplementation(async () => machine("mac"));
  const ready = await app.run({ kind: "connect", targetKey: initial.targetKey ?? "" });
  expect(io.open).toHaveBeenCalledWith(auth);
  expect(ready.machines?.map((m) => m.machineId)).toEqual(["mac", "other"]);
  await vi.advanceTimersByTimeAsync(1100);
  expect(io.connect).toHaveBeenCalledTimes(2);
  expect(ready.error).toBeUndefined();
  service.close();
  expect((await app.run({ kind: "read" })).connected).toBe(true);
  await vi.advanceTimersByTimeAsync(1100);
  expect(io.open).toHaveBeenCalledTimes(2);
  const remote = await app.run({
    kind: "switch",
    machineId: "other",
    targetKey: initial.targetKey ?? "",
  });
  expect(remote.connected).toBe(true);
  expect(remote.projects[0]?.name).toBe("other");
  await expect(
    app.run({ kind: "select", projectId: "p", targetKey: initial.targetKey ?? "" }),
  ).rejects.toThrow();
  await app.run({ kind: "select", projectId: "p", targetKey: remote.targetKey ?? "" });
  await app.run({
    kind: "draft",
    projectId: "p",
    prompt: "remote only",
    targetKey: remote.targetKey ?? "",
  });
  local.close();
  expect((await app.run({ kind: "read" })).connected).toBe(true);
  await vi.advanceTimersByTimeAsync(1100);
  expect(io.connect).toHaveBeenCalledTimes(3);
  expect(io.open).toHaveBeenCalledTimes(2);
  app.close();
  const offline = new DesktopWorkspace(dir, open(), services(), vi.fn());
  onTestFinished(() => offline.close());
  offline.start();
  const cached = await offline.run({ kind: "read" });
  // Local startup continues independently while the cached remote draft is offline.
  expect(cached.connectingLocal).toBe(true);
  expect(cached.machineId).toBe("other");
  expect(cached.connected).toBe(false);
  expect(cached.composer?.prompt).toBe("remote only");
  const edited = await offline.run({
    kind: "draft",
    projectId: "p",
    prompt: "offline",
    targetKey: cached.targetKey ?? "",
  });
  expect(edited.composer?.prompt).toBe("offline");
  const back = await offline.run({
    kind: "switch",
    machineId: "mac",
    targetKey: edited.targetKey ?? "",
  });
  expect(back.composer).toBeUndefined();
  expect(back.revision).toBeGreaterThan(edited.revision);
});
test("pairing needs confirmation, preserves cached machines if keychain decryption fails", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.pair(auth);
  p.save({
    ...p.current,
    mode: "remote",
    machines: [{ name: "Other", machineId: "other" }],
    selected: "other",
  });
  const io = services();
  const locked = new DesktopProfile(dir, {
    isEncryptionAvailable: () => true,
    encryptString: () => {
      throw Error();
    },
    decryptString: () => {
      throw Error();
    },
  });
  const app = new DesktopWorkspace(dir, locked, io, vi.fn());
  onTestFinished(() => app.close());
  app.start();
  const initial = await app.run({ kind: "read" });
  expect(initial.hubStatus).toBe("reconnect");
  expect(initial.machineId).toBe("other");
  io.confirm.mockReturnValue(false);
  const result = await app.run({ kind: "pair", targetKey: initial.targetKey ?? "" });
  expect(result.hubStatus).toBe("reconnect");
  expect(io.enroll).not.toHaveBeenCalled();
  expect(io.open).not.toHaveBeenCalled();
  expect(io.connect).not.toHaveBeenCalled();
  expect(open().credentials).toEqual(auth);
});

test("an in-flight service takeover cannot continue once a remote target is selected", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.pair(auth);
  const gate = Promise.withResolvers<void>();
  let canRegister = false;
  const app = new DesktopWorkspace(
    dir,
    p,
    {
      ...services(),
      open: async () => hub(),
      connect: async (_mode, action, offer, current) => {
        offer(true);
        if (action === "takeover") {
          await gate.promise;
          canRegister = current();
        }
        return machine("mac");
      },
    },
    vi.fn(),
  );
  onTestFinished(() => app.close());
  const first = await app.run({ kind: "read" });
  const local = await app.run({ kind: "connect", targetKey: first.targetKey ?? "" });
  expect(local.takeoverAvailable).toBe(true);
  const key = local.targetKey ?? "";
  const pending = app.run({ kind: "takeover", targetKey: key });
  const remote = await app.run({ kind: "switch", machineId: "other", targetKey: key });
  gate.resolve();
  expect((await pending).targetKey).toBe(remote.targetKey);
  expect(canRegister).toBe(false);
});

test("authenticated local identity unlocks Hub even while project discovery retries", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "cli" });
  p.pair(auth);
  const io = services();
  const unavailable = machine("mac");
  unavailable.request = async () => {
    throw Error("project.list unavailable");
  };
  io.connect.mockResolvedValueOnce(unavailable).mockResolvedValueOnce(machine("mac"));
  io.open.mockResolvedValue(hub());
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  app.start();
  await vi.advanceTimersByTimeAsync(1);
  expect(io.open).toHaveBeenCalledWith(auth);
  const initial = await app.run({ kind: "read" });
  expect(initial.connected).toBe(false);
  const remote = await app.run({
    kind: "switch",
    machineId: "other",
    targetKey: initial.targetKey ?? "",
  });
  expect(remote.connected).toBe(true);
  await vi.advanceTimersByTimeAsync(1100);
  expect(io.connect).toHaveBeenCalledTimes(2);
  expect(io.open).toHaveBeenCalledOnce();
  expect((await app.run({ kind: "read" })).machineId).toBe("other");
});

test("remote draft accepts a verified drop but refuses delayed native input across device changes", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.pair(auth);
  const selection = Promise.withResolvers<{ paths: string[] }>();
  const attachment = vi.fn(() => selection.promise);
  const app = new DesktopWorkspace(
    dir,
    p,
    {
      ...services(),
      attachment,
      connect: async () => machine("mac"),
      open: async () => hub(),
    },
    vi.fn(),
  );
  onTestFinished(() => app.close());
  const first = await app.run({ kind: "read" });
  const key = first.targetKey ?? "";
  await app.run({ kind: "connect", targetKey: key });
  const remote = await app.run({ kind: "switch", machineId: "other", targetKey: key });
  const targetKey = remote.targetKey ?? "";
  await app.run({ kind: "select", targetKey, projectId: "p" });
  const path = join(dir, "input.txt");
  writeFileSync(path, "ok");
  const intent = { kind: "attachFile", projectId: "p", targetKey } as const;
  expect((await app.run(intent, [])).error).toContain("无法添加附件");
  const dropped = await app.run(intent, [path]);
  expect(dropped.composer?.attachments).toHaveLength(1);
  expect(attachment).not.toHaveBeenCalled();
  const delayed = app.run({ ...intent, kind: "pasteAttachment" });
  expect(attachment).toHaveBeenCalledOnce();
  const local = await app.run({ kind: "switch", machineId: "mac", targetKey });
  selection.resolve({ paths: [path] });
  expect((await delayed).machineId).toBe("mac");
  const returned = await app.run({
    kind: "switch",
    machineId: "other",
    targetKey: local.targetKey ?? "",
  });
  expect(returned.composer).toEqual(dropped.composer);
});

test("a remote upload completing after switching to the same project locally cannot send or replace either draft", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.pair(auth);
  const local = machine("mac");
  const remote = machine("other");
  const started = Promise.withResolvers<void>();
  const receipt = Promise.withResolvers<void>();
  remote.uploadAttachment = async ({ filename, mimeType, source, bytes }) => {
    started.resolve();
    await receipt.promise;
    return {
      attachment: {
        filename,
        mimeType,
        source,
        sizeBytes: bytes.length,
        attachmentId: "remote-file",
        createdAt: auth.enrolledAt,
        expiresAt: "2099-12-15T11:00:00.000Z",
        kind: "text",
        status: "available",
        sha256: createHash("sha256").update(bytes).digest("hex"),
      },
    };
  };
  const caps = {
    resumeSession: true,
    loadSession: true,
    listSessions: true,
    cancelTurn: true,
    steerTurn: false,
    requestPermission: true,
    thinkingStream: false,
    planStream: false,
    diffStream: false,
    imageInput: false,
    embeddedContext: false,
    rewindCheckpoint: false,
  };
  const request = remote.request;
  remote.request = async (method, params, action) => {
    if (method !== "harness.catalog.get") return request(method, params, action);
    return {
      epochId: "e",
      machineSeq: 1,
      catalog: {
        updatedAt: auth.enrolledAt,
        harnesses: [
          {
            harnessId: "codex",
            displayName: "Codex",
            enabled: true,
            status: "ready",
            capabilities: caps,
            models: [],
          },
        ],
      },
    };
  };
  const requests = [local, remote].map((link) => vi.spyOn(link, "request"));
  const app = new DesktopWorkspace(
    dir,
    p,
    {
      ...services(),
      connect: async () => local,
      open: async () => ({ ...hub(), remoteConnection: () => remote }),
    },
    vi.fn(),
  );
  onTestFinished(() => app.close());
  const key = (await app.run({ kind: "read" })).targetKey ?? "";
  await app.run({ kind: "connect", targetKey: key });
  const other = await app.run({ kind: "switch", machineId: "other", targetKey: key });
  const target = { projectId: "p", targetKey: other.targetKey ?? "" };
  await app.run({ kind: "select", ...target });
  await app.run({ kind: "draft", ...target, prompt: "remote" });
  const path = join(dir, "input.txt");
  writeFileSync(path, "ok");
  const draft = await app.run({ kind: "attachFile", ...target }, [path]);
  const id = draft.composer?.attachments?.[0]?.id;
  if (!id) throw Error("missing file");
  const sending = app.run({
    kind: "send",
    ...target,
    harnessId: "codex",
    prompt: "remote",
    attachmentIds: [id],
  });
  await Promise.race([
    started.promise,
    sending.then(() => {
      throw Error("upload did not start");
    }),
  ]);
  const home = await app.run({ kind: "switch", machineId: "mac", targetKey: target.targetKey });
  const here = { projectId: "p", targetKey: home.targetKey ?? "" };
  await app.run({ kind: "select", ...here });
  const next = await app.run({ kind: "draft", ...here, prompt: "local" });
  receipt.resolve();
  const result = await sending;
  expect(result.machineId).toBe("mac");
  expect(result.composer).toEqual(next.composer);
  const returned = await app.run({ kind: "switch", machineId: "other", targetKey: here.targetKey });
  for (const spy of requests)
    expect(
      spy.mock.calls.filter(
        ([method]) => method === "session.create" || method === "session.prompt",
      ),
    ).toEqual([]);
  expect(returned.composer).toEqual(draft.composer);
  expect(returned.pending).toBe(false);
});

test("a blank pairing code never reaches confirmation from either entry point", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const io = services();
  const app = new DesktopWorkspace(dir, open(), io, vi.fn());
  onTestFinished(() => app.close());
  const link = "koto://enroll?hub=https%3A%2F%2Fhub.example&code=%20&role=client";
  io.clipboard.mockReturnValueOnce(link);
  expect((await app.pair()).error).toBeTruthy();
  expect((await app.pair(link)).error).toBeTruthy();
  expect(io.confirm).not.toHaveBeenCalled();
  expect(io.enroll).not.toHaveBeenCalled();
});

test("a deep link requires explicit native confirmation and never reads the clipboard", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const io = services();
  const app = new DesktopWorkspace(dir, open(), io, vi.fn());
  onTestFinished(() => app.close());
  const link = "koto://enroll?hub=https%3A%2F%2Fhub.example&code=secret&role=client";
  io.confirm.mockReturnValueOnce(false);
  const result = await app.pair(link);
  expect(io.clipboard).not.toHaveBeenCalled();
  expect(io.enroll).not.toHaveBeenCalled();
  expect(io.confirm).toHaveBeenCalledWith("https://hub.example");
  expect(JSON.stringify(result)).not.toContain("secret");
  await app.pair(link);
  expect(io.enroll).toHaveBeenCalledWith(link);
});

test("current Hub names follow renames and clear on disconnect, ignoring delayed old results", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "remote" });
  p.pair(auth);
  const io = services();
  const service = hub();
  let notify: (name: string | undefined) => void = () => {};
  service.onAssistantName = (fn) => {
    notify = fn;
  };
  io.open.mockResolvedValue(service);
  const publish = vi.fn();
  const app = new DesktopWorkspace(dir, p, io, publish);
  onTestFinished(() => app.close());
  await app.run({ kind: "reconnectHub", targetKey: app.currentView().targetKey ?? "" });
  notify("小满");
  expect(app.currentView().assistantName).toBe("小满");
  notify("小雨");
  expect(publish.mock.lastCall?.[0].assistantName).toBe("小雨");
  service.close();
  notify("小满");
  expect(app.currentView().assistantName).toBeUndefined();
});

test("deep links validate the complete destination before changing the saved device and project", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "remote" });
  p.pair(auth);
  const io = services();
  const service = hub();
  io.open.mockResolvedValue(service);
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  const first = await app.run({
    kind: "reconnectHub",
    targetKey: app.currentView().targetKey ?? "",
  });
  const before = await app.run({
    kind: "select",
    projectId: "p",
    targetKey: first.targetKey ?? "",
  });
  expect(before.machineId).toBe("mac");
  for (const route of [{ projectId: "absent" }, { projectId: "p", sessionId: "absent" }]) {
    const request = {
      kind: "openProject" as const,
      machineId: "other",
      targetKey: before.targetKey ?? "",
      ...route,
    };
    expect(parseIntent(request)).toEqual(request);
    const result = await app.run(request);
    expect(result.error).toContain("尚未同步");
    expect(app.currentView()).toMatchObject({
      targetKey: before.targetKey,
      machineId: "mac",
      projectId: "p",
    });
    expect(open().current.selected).toBe("mac");
  }
  expect(
    await app.run({
      kind: "openProject",
      machineId: "other",
      projectId: "p",
      targetKey: before.targetKey ?? "",
    }),
  ).toMatchObject({ machineId: "other", projectId: "p" });
});
test("workspace refresh reloads the selected machine project and harness catalog", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const io = services();
  const local = machine("mac");
  const requests = vi.spyOn(local, "request");
  io.connect.mockResolvedValue(local);
  const app = new DesktopWorkspace(dir, open(), io, vi.fn());
  onTestFinished(() => app.close());
  const current = await app.run({ kind: "connect", targetKey: app.currentView().targetKey ?? "" });
  requests.mockClear();
  await app.run({ kind: "refreshWorkspace", targetKey: current.targetKey ?? "" });
  expect(requests.mock.calls.map(([method]) => method)).toEqual(
    expect.arrayContaining(["project.list", "harness.catalog.get"]),
  );
});

test("offline assistant drafts and native copies survive restart but stale or path-bearing writes are denied", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.pair(auth);
  p.save({ ...p.current, mode: "remote" });
  const io = { ...services(), attachment: vi.fn(async () => ({ paths: [join(dir, "test.txt")] })) };
  writeFileSync(join(dir, "test.txt"), "test data");
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  const targetKey = app.currentView().targetKey ?? "";
  const save = { kind: "assistant", targetKey, action: { kind: "draft", text: "草稿" } };
  await app.run(parseIntent(save));
  await app.run(parseIntent({ kind: "assistant", targetKey, action: { kind: "attachFile" } }));
  const paste = (text: string) =>
    parseIntent({ kind: "assistant", targetKey, action: { kind: "pasteText", text } });
  expect(() => paste("x".repeat(32768))).toThrow();
  await app.run(paste(`${"x".repeat(32768)}好`));
  expect(() =>
    parseIntent({ kind: "assistant", targetKey, action: { kind: "attachFile", path: "/tmp/foo" } }),
  ).toThrow();
  app.close();
  const next = new DesktopWorkspace(dir, open(), io, vi.fn());
  onTestFinished(() => next.close());
  expect(next.currentView().assistant?.draft).toMatchObject({
    text: "草稿",
    attachments: [{ filename: "test.txt" }, { filename: "粘贴的文本.txt", sizeBytes: 32771 }],
  });
  expect(JSON.stringify(next.currentView().assistant)).not.toContain("sha256");
  const stale = await next.run(
    parseIntent({
      kind: "assistant",
      targetKey: next.currentView().targetKey,
      action: { kind: "send", text: "草稿", attachmentIds: [], references: [] },
    }),
  );
  expect(stale.assistantError).toContain("草稿已经变化");
  expect(stale.assistant?.draft.attachments).toHaveLength(2);
  await expect(next.run(parseIntent(save))).rejects.toThrow();
  expect(io.open).not.toHaveBeenCalled();

  // Inline @koto mention URIs inside draft text must be accepted on send without false draft_changed errors
  const inlineText = "[本机](koto://machine/m-1) 看看这个";
  const nextTargetKey = next.currentView().targetKey ?? "";
  for (const att of next.currentView().assistant?.draft.attachments ?? []) {
    await next.run(
      parseIntent({
        kind: "assistant",
        targetKey: nextTargetKey,
        action: { kind: "removeAttachment", id: att.id },
      }),
    );
  }
  await next.run(
    parseIntent({
      kind: "assistant",
      targetKey: nextTargetKey,
      action: { kind: "draft", text: inlineText },
    }),
  );
  const inlineSend = await next.run(
    parseIntent({
      kind: "assistant",
      targetKey: nextTargetKey,
      action: {
        kind: "send",
        text: inlineText,
        attachmentIds: [],
        references: ["koto://machine/m-1"],
      },
    }),
  );
  expect(inlineSend.assistantError ?? "").not.toContain("草稿已经变化");
});
test("a handoff preview must refer to the active coding session and cannot carry arbitrary methods", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.pair(auth);
  const app = new DesktopWorkspace(dir, p, services(), vi.fn());
  onTestFinished(() => app.close());
  const view = app.currentView();
  const token = view.assistant?.dispatch.token ?? "";
  const targetKey = view.targetKey ?? "";
  const intent = parseIntent({
    kind: "dispatch",
    action: { kind: "preview", machineId: "other", sessionId: "stale", token },
    targetKey,
  });
  await expect(app.run(intent)).rejects.toThrow();
  await expect(
    app.run(
      parseIntent({
        kind: "dispatch",
        targetKey,
        action: { kind: "refresh", method: "test", token },
      }),
    ),
  ).rejects.toThrow();
});

test("skipping setup survives restart without enabling service or enrolling", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const io = services();
  function launch() {
    const app = new DesktopWorkspace(dir, open(), io, vi.fn());
    app.start();
    onTestFinished(() => app.close());
    return app;
  }
  const app = launch();
  const first = app.currentView();
  expect(first.needsSetup).toBe(true);
  await app.run(parseIntent({ kind: "finishSetup", targetKey: first.targetKey }));
  app.close();
  expect(launch().currentView().needsSetup).toBe(false);
  expect(io.connect).not.toHaveBeenCalled();
  expect(io.enroll).not.toHaveBeenCalled();
});
test("settings change only local tool preferences and invalidate stale writes", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const conn = machine("mac");
  const request = conn.request;
  const patch = {
    harnessId: "codex" as const,
    enabled: true,
    cliPath: "/tmp/test-cli",
    cliArgs: ["a b", "-x"],
    defaultModel: "model",
    defaultThinkingLevel: "high",
  };
  const config = {
    name: "mac",
    localCeiling: "read-only",
    maxRuntimeMode: "approval-required",
    mindMaxRuntimeMode: "approval-required",
    allowRemoteTerminal: false,
    harnesses: [patch],
  };
  conn.request = vi.fn(async (method, params, id) => {
    if (method === "machine.config.update" || method === "machine.config.get") return { config };
    return request(method, params, id);
  });
  const app = new DesktopWorkspace(
    dir,
    open(),
    { ...services(), connect: async () => conn },
    vi.fn(),
  );
  onTestFinished(() => app.close());
  const targetKey = app.currentView().targetKey ?? "";
  await app.run({ kind: "connect", targetKey });
  expect(await app.settings({ kind: "tool", targetKey, patch })).toEqual({ tools: [patch] });
  expect(conn.request).toHaveBeenCalledWith(
    "machine.config.update",
    { harnesses: [patch] },
    expect.any(String),
  );
  const connectedRequest = conn.request;
  conn.request = async (method, params, id) => {
    if (method.startsWith("harness.catalog.")) throw Error("unavailable");
    return connectedRequest(method, params, id);
  };
  expect(await app.settings({ kind: "tool", targetKey, patch })).toEqual({
    tools: [patch],
    catalogStale: true,
  });
  await expect(app.settings({ kind: "probe", targetKey })).rejects.toThrow();
  const next = await app.run({ kind: "mode", targetKey, mode: "remote" });
  for (const key of [targetKey, next.targetKey ?? ""])
    await expect(app.settings({ kind: "tool", targetKey: key, patch })).rejects.toThrow();
});
test("confirmed service reset detaches only the old local cache and accepts a new local identity", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const io = services();
  io.connect.mockResolvedValueOnce(machine("old")).mockResolvedValueOnce(machine("new"));
  const app = new DesktopWorkspace(dir, open(), io, vi.fn());
  onTestFinished(() => app.close());
  const targetKey = app.currentView().targetKey ?? "";
  await app.run({ kind: "connect", targetKey });
  const reset = { kind: "service" as const, action: "reset" as const, targetKey };
  await app.settings(
    reset,
    () => true,
    async () => ({ ok: false, message: "取消" }),
  );
  expect(open().current.localId).toBe("old");
  await app.settings(
    reset,
    () => true,
    async (_, __, prepareReset) => {
      prepareReset();
      return { ok: true, message: "完成" };
    },
  );
  expect(open().current.localId).toBeUndefined();
  app.close();
  const next = new DesktopWorkspace(dir, open(), io, vi.fn());
  onTestFinished(() => next.close());
  expect(
    await next.run({ kind: "connect", targetKey: next.currentView().targetKey ?? "" }),
  ).toMatchObject({ machineId: "new", connected: true });
});
test("external editor preference persists and stays separate from service activation", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const io = services();
  const app = new DesktopWorkspace(dir, open(), io, vi.fn());
  const targetKey = app.currentView().targetKey ?? "";
  await app.settings({ kind: "editor", targetKey, editor: "zed" });
  app.close();
  const restored = new DesktopWorkspace(dir, open(), io, vi.fn());
  onTestFinished(() => restored.close());
  expect(restored.currentView().editor).toBe("zed");
  expect(io.connect).not.toHaveBeenCalled();
});
test("project settings bound remote grants to live ceilings, reject forged fields and stale or negative replies", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "remote" });
  p.pair(auth);
  const io = services(),
    remote = machine("other"),
    service = hub();
  const original = remote.request;
  const writes: string[] = [];
  remote.request = async (method, params, id) => {
    if (method === "machine.status")
      return {
        machine: {
          machineId: "other",
          epochId: "e",
          name: "Other",
          platform: "darwin",
          arch: "arm64",
          status: "online",
          machineSeq: 1,
          startedAt: auth.enrolledAt,
          localCeiling: "read-only",
          maxRuntimeMode: "auto",
          mindMaxRuntimeMode: "auto",
          effectiveAuthorizationLevel: "read-only",
          effectiveMindMaxRuntimeMode: "approval-required",
          allowRemoteTerminal: false,
        },
      };
    if (id) {
      writes.push(method);
      if (method === "project.remove")
        return { projectId: "p", removed: false, epochId: "e", machineSeq: 2 };
      return {
        machineId: "other",
        epochId: "e",
        seq: 2,
        localCeiling: "read-only",
        effectiveAuthorizationLevel: "read-only",
        mindMaxRuntimeMode: "auto",
        effectiveMindMaxRuntimeMode: "approval-required",
      };
    }
    return original(method, params, id);
  };
  service.remoteConnection = (id) => (id === "other" ? remote : machine(id));
  io.open.mockResolvedValue(service);
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  app.start();
  await vi.waitFor(() => expect(app.currentView().hubStatus).toBe("connected"));
  const target = { targetKey: app.currentView().targetKey, machineId: "other" };
  const data = await app.projects({ ...target, kind: "read" });
  expect(data?.projects[0]?.name).toBe("other");
  const grant = {
    ...target,
    kind: "grant",
    epochId: "e",
    authorizationLevel: "read-only",
    mindMaxRuntimeMode: "approval-required",
  };
  for (const extra of [
    { localCeiling: "auto-dispatch" },
    { authorizationLevel: "auto-dispatch" },
    { mindMaxRuntimeMode: "full-access" },
    { targetKey: "old" },
    { epochId: "old" },
    {
      kind: "ceiling",
      localCeiling: "read-only",
      maxRuntimeMode: "auto",
      allowRemoteTerminal: true,
    },
  ]) {
    await expect(app.projects({ ...grant, ...extra })).rejects.toThrow();
  }
  const remove = {
    ...target,
    kind: "remove",
    epochId: "e",
    projectId: "p",
    rootPath: "/repo",
    updatedAt: auth.enrolledAt,
  };
  await expect(app.projects({ ...remove, rootPath: "/other" })).rejects.toThrow();
  expect(writes).toEqual([]);
  await app.projects(grant);
  await expect(app.projects(remove)).rejects.toThrow();
  expect(writes).toEqual(["machine.policy.update", "project.remove"]);
  expect(io.connect).not.toHaveBeenCalled();
});
test("Hub pairing links stay in Main, reject foreign origins, disconnect and forget credentials on restart", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "remote" });
  p.pair(auth);
  const io = { ...services(), copyLink: vi.fn() };
  const service = hub();
  const link = "koto://enroll?hub=https%3A%2F%2Fhub.example&code=OTC-987654&role=machine";
  const reply = {
    role: "machine",
    code: "OTC-987654",
    enrollUri: link,
    hubUrl: auth.hubUrl,
    expiresAt: new Date(Date.now() + 600000).toISOString(),
    ttlSeconds: 600,
  };
  const request = vi
    .fn()
    .mockResolvedValueOnce({ ...reply, enrollUri: link.replace("hub.example", "other.example") })
    .mockResolvedValue(reply);
  io.open.mockResolvedValue({
    ...service,
    services: {
      hubId: "h",
      deviceId: "client",
      request,
      connected: true,
    } as unknown as NonNullable<HubClient["services"]>,
  });
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  app.start();
  await vi.waitFor(() => expect(app.currentView().hubStatus).toBe("connected"));
  const action = { targetKey: app.currentView().targetKey, kind: "copyLink" };
  await expect(app.projects(action)).rejects.toThrow();
  expect(io.copyLink).not.toHaveBeenCalled();
  expect(await app.projects(action)).toBeUndefined();
  expect(request).toHaveBeenCalledWith(
    "hub.enroll.issue_machine",
    { role: "machine", ttlSeconds: 600 },
    expect.any(String),
  );
  expect(io.copyLink).toHaveBeenCalledWith(link);
  await app.projects({ ...action, kind: "unpair" });
  expect(app.currentView().hubStatus).toBe("unpaired");
  expect(open().credentials).toBeUndefined();
  expect(open().current).toMatchObject({ machines: [], mode: "remote" });
  await expect(app.projects(action)).rejects.toThrow();
});

test("local scripts, project restrictions and ceilings survive restart, a false confirmation never saves", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "cli" });
  const io = services();
  const state = {
    machineId: "mac",
    epochId: "e",
    name: "Mac",
    platform: "darwin",
    arch: "arm64",
    status: "online",
    machineSeq: 1,
    startedAt: auth.enrolledAt,
    localCeiling: "read-only",
    maxRuntimeMode: "auto",
    mindMaxRuntimeMode: "auto",
    effectiveAuthorizationLevel: "read-only",
    effectiveMindMaxRuntimeMode: "auto",
    allowRemoteTerminal: false,
  };
  let project = {
    projectId: "p",
    machineId: "mac",
    name: "Example",
    rootPath: "/repo",
    createdAt: auth.enrolledAt,
    updatedAt: auth.enrolledAt,
  };
  let ignored = true;
  io.connect.mockImplementation(async () => {
    const local = machine("mac");
    const original = local.request;
    local.request = async (method, params, id) => {
      if (method === "machine.status") return { machine: state };
      if (method === "project.list") return { epochId: "e", machineSeq: 1, projects: [project] };
      if (method === "machine.config.update" && id) {
        Object.assign(state, params);
        return { config: state };
      }
      if (method === "project.update" && id) {
        const next = { ...project, ...params };
        if (!ignored) project = next;
        return { project: next, epochId: "e", machineSeq: 2 };
      }
      return original(method, params, id);
    };
    return local;
  });
  async function launch() {
    const app = new DesktopWorkspace(dir, open(), io, vi.fn());
    onTestFinished(() => app.close());
    app.start();
    await vi.waitFor(() => expect(app.currentView().connected).toBe(true));
    return app;
  }
  const first = await launch();
  const target = { targetKey: first.currentView().targetKey, machineId: "mac", epochId: "e" };
  const item = { ...target, projectId: "p", rootPath: "/repo", updatedAt: auth.enrolledAt };
  const edit = {
    ...item,
    kind: "edit",
    allowMainWorkspaceDispatch: true,
    projectInstructions: "  始\n" + "指令".repeat(40000) + "终  ",
    worktreeSetupCommand: "pnpm install",
  };
  await expect(first.projects(edit)).rejects.toThrow();
  ignored = false;
  await first.projects(edit);
  const instructions = { ...item, kind: "instructions", projectInstructions: "" };
  await expect(
    first.projects({ ...instructions, worktreeSetupCommand: "unexpected" }),
  ).rejects.toThrow();
  const cleared = await first.projects(instructions);
  expect(cleared?.projects[0]).toMatchObject({
    projectInstructions: "",
    worktreeSetupCommand: "pnpm install",
    allowMainWorkspaceDispatch: true,
  });
  await first.projects({ ...instructions, projectInstructions: edit.projectInstructions });
  const policy = {
    ...item,
    kind: "policy",
    authorizationLevel: "read-only",
    maxRuntimeMode: "auto",
    mindMaxRuntimeMode: "auto",
  };
  await expect(first.projects({ ...policy, mindMaxRuntimeMode: "full-access" })).rejects.toThrow();
  await first.projects(policy);
  await first.projects({
    ...target,
    kind: "ceiling",
    maxRuntimeMode: "auto",
    mindMaxRuntimeMode: "auto",
    localCeiling: "auto-dispatch",
    allowRemoteTerminal: true,
  });
  first.close();
  const second = await launch();
  const result = await second.projects({
    targetKey: second.currentView().targetKey,
    machineId: "mac",
    kind: "read",
  });
  expect(result?.projects[0]).toMatchObject({
    projectInstructions: "  始\n" + "指令".repeat(40000) + "终  ",
    worktreeSetupCommand: "pnpm install",
    allowMainWorkspaceDispatch: true,
    authorizationLevel: "read-only",
    mindMaxRuntimeMode: "auto",
  });
  expect(result?.machine).toMatchObject({
    localCeiling: "auto-dispatch",
    allowRemoteTerminal: true,
  });
});

test("cancelling enable preserves a paused service through restart and never retries", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "embedded", servicePaused: true });
  const io = services();
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  await app.run({ kind: "enable", targetKey: app.currentView().targetKey ?? "" });
  await vi.advanceTimersByTimeAsync(5000);
  expect(open().current.servicePaused).toBe(true);
  expect(io.connect).toHaveBeenCalledOnce();
  io.connect.mockResolvedValueOnce(machine("mac"));
  await app.run({ kind: "enable", targetKey: app.currentView().targetKey ?? "" });
  expect(open().current.servicePaused).toBeUndefined();
});

test("after disabling the local service, restart reconnects only the paired Hub", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "embedded", localId: "mac" });
  p.pair(auth);
  const io = services();
  io.open.mockResolvedValue(hub());
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  await app.settings(
    { kind: "service", action: "disable", targetKey: app.currentView().targetKey ?? "" },
    () => true,
    async () => ({ ok: true, message: "已关闭" }),
  );
  app.close();
  const next = new DesktopWorkspace(dir, open(), io, vi.fn());
  onTestFinished(() => next.close());
  next.start();
  await vi.waitFor(() => expect(next.currentView().hubStatus).toBe("connected"));
  expect(io.open).toHaveBeenCalledWith(auth);
  expect(io.connect).not.toHaveBeenCalled();
  expect(next.currentView().machines?.map((m) => m.machineId)).toEqual(["mac", "other"]);
});

test("assistant attachments stay on Hub when local disconnects and an expired receipt preserves both the failed file and history", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "cli", localId: "mac" });
  p.pair(auth);
  const io = { ...services(), attachment: async () => ({ paths: [join(dir, "notes.txt")] }) };
  writeFileSync(join(dir, "notes.txt"), "text");
  const local = machine("mac");
  io.connect.mockResolvedValueOnce(local);
  const createdAt = "2020-01-01T00:00:00.000Z";
  const session = {
    sessionId: "main",
    title: "助理",
    status: "idle",
    messageCount: 1,
    linkedTaskIds: [],
    createdAt,
    updatedAt: createdAt,
  };
  const request = vi.fn(async (method: string) => {
    if (method === "mind.binding.get")
      return {
        status: "online",
        sessionId: "main",
        bindingId: "b",
        adapter: "basic",
        displayName: "小满",
        capabilities: [],
      };
    if (method === "mind.session.list") return { epochId: "e", hubSeq: 1, sessions: [session] };
    if (method === "mind.session.get")
      return {
        session,
        messages: [
          {
            messageId: "m",
            sessionId: "main",
            role: "user",
            createdAt,
            text: "历史\n\n[Koto Attachments]\n- [Koto Attachment] id=old name=old.txt mime=text/plain bytes=4 path=/private/removed",
          },
        ],
      };
    throw Error("unexpected_request");
  });
  const uploadAttachment = vi.fn(async () => ({
    attachment: {
      attachmentId: "old",
      status: "expired",
      filename: "notes.txt",
      mimeType: "text/plain",
      source: "upload",
      kind: "text",
      sizeBytes: 4,
      sha256: createHash("sha256").update("text").digest("hex"),
      createdAt,
      expiresAt: createdAt,
      expiredAt: createdAt,
    },
  }));
  io.open.mockResolvedValueOnce({
    ...hub(),
    services: {
      hubId: "h",
      deviceId: "client",
      epochId: "e",
      connected: true,
      onClose: () => () => {},
      onEvent: () => () => {},
      subscribeMind: async () => () => {},
      request,
      uploadAttachment,
    },
  });
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  await app.run({ kind: "connect", targetKey: app.currentView().targetKey ?? "" });
  await vi.waitFor(() => expect(app.currentView().assistant?.connected).toBe(true));
  local.close();
  expect(app.currentView().connected).toBe(false);
  const targetKey = app.currentView().targetKey ?? "";
  const draft = await app.run(
    parseIntent({ kind: "assistant", targetKey, action: { kind: "attachFile" } }),
  );
  expect(uploadAttachment).not.toHaveBeenCalled();
  const attachments = draft.assistant?.draft.attachments ?? [];
  expect(attachments).toHaveLength(1);
  const result = await app.run(
    parseIntent({
      kind: "assistant",
      targetKey,
      action: {
        kind: "send",
        text: "",
        attachmentIds: attachments.map((a) => a.id),
        references: [],
      },
    }),
  );
  expect(uploadAttachment).toHaveBeenCalledOnce();
  expect(request.mock.calls.some(([method]) => method === "mind.session.send")).toBe(false);
  expect(result.assistant?.failed?.input.attachments).toEqual(attachments);
  expect(result.assistant?.groups[0]?.messages[0]).toMatchObject({
    text: "历史",
    attachments: [{ attachmentId: "old", filename: "old.txt", sizeBytes: 4 }],
  });
  expect(JSON.stringify(result.assistant)).not.toContain("/private/removed");
  expect(result.assistantError).toContain("过期");
});

test.for(["embedded", "cli"] as const)(
  "closing the %s workspace disconnects without a stop or drain request",
  async (mode, { onTestFinished }) => {
    const { dir, open } = profile(onTestFinished);
    const current = open();
    current.save({ ...current.current, mode, localId: "mac" });
    const connection = machine("mac");
    const requests = vi.spyOn(connection, "request");
    const io = services();
    io.connect.mockResolvedValue(connection);
    const app = new DesktopWorkspace(dir, open(), io, vi.fn());
    onTestFinished(() => app.close());
    app.start();
    await vi.waitFor(() => expect(app.currentView().connected).toBe(true));
    requests.mockClear();
    app.close();
    expect(connection.connected).toBe(false);
    expect(requests).not.toHaveBeenCalled();
    expect(io.connect).toHaveBeenCalledOnce();
    expect(open().current.mode).toBe(mode);
    expect(open().current.servicePaused).not.toBe(true);
  },
);

test("update reconnect retries once and leaves an unavailable service idle", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "embedded", localId: "mac" });
  const io = services();
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  const result = app.reconnectAfterUpdate();
  await vi.advanceTimersByTimeAsync(30000);
  expect(await result).toBe(false);
  expect(io.connect).toHaveBeenCalledTimes(2);
  io.connect.mockResolvedValueOnce(machine("mac"));
  expect(await app.reconnectAfterUpdate()).toBe(true);
});
test("sidebar push tracks external settle and reopen without any clicks", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const { connectLoopback } = await import("@koto/client-core");
  const { MachineDaemon } = await import("../../machine/src/daemon.ts");
  const daemon = new MachineDaemon({
    baseDir: join(dir, "machine"),
    port: 0,
    acpOptions: {
      command: process.execPath,
      args: [join(import.meta.dirname, "../../machine/src/harness/fake-acp-server.mjs")],
    },
    shellCapturer: async () => ({}),
  });
  const discovery = await daemon.start();
  onTestFinished(async () => {
    await daemon.shutdown();
  });
  const actor = await connectLoopback(discovery);
  onTestFinished(() => actor.close());
  const call = (method: string, params: Record<string, string>) =>
    actor.request(method, params, crypto.randomUUID());
  const { project } = (await call("project.register", { rootPath: dir })) as {
    project: { projectId: string };
  };
  const create = async (projectId = project.projectId) =>
    (
      (await call("session.create", {
        projectId,
        harnessId: "antigravity",
        title: "test",
      })) as { session: { sessionId: string } }
    ).session.sessionId;
  const id = await create();
  const p = open();
  p.save({ ...p.current, mode: "cli", localId: actor.machineId });
  p.pair(auth);
  const io = services();
  io.open.mockResolvedValue(hub());
  io.connect.mockImplementation(() => connectLoopback(discovery));
  const publish = vi.fn();
  const app = new DesktopWorkspace(dir, p, io, publish);
  onTestFinished(() => app.close());
  const initial = await app.run({ kind: "read" });
  const ready = await app.run({ kind: "connect", targetKey: initial.targetKey ?? "" });
  const settled = (sid: string) =>
    publish.mock.lastCall?.[0].directory.items.find(
      (item: { sessionId: string }) => item.sessionId === sid,
    )?.settled;
  expect(settled(id)).toBe(false);
  const opened = await app.run({
    kind: "openProject",
    targetKey: ready.targetKey ?? "",
    machineId: actor.machineId,
    projectId: project.projectId,
    sessionId: id,
  });
  expect(opened).toMatchObject({ sessionId: id, detail: "loading" });
  await vi.waitFor(() => expect(app.currentView().detail).toBe("ready"));
  for (const sessionId of [id, await create()]) {
    await vi.waitFor(() => expect(settled(sessionId)).toBe(false));
    await call("session.settle", { sessionId });
    await vi.waitFor(() => expect(settled(sessionId)).toBe(true));
    if (sessionId === id) expect(publish.mock.lastCall?.[0].strategy?.settled).toBe(true);
    await call("session.reopen", { sessionId });
    await vi.waitFor(() => expect(settled(sessionId)).toBe(false));
  }
  const external = mkdtempSync(join(tmpdir(), "koto-external-"));
  onTestFinished(() => rmSync(external, { recursive: true, force: true }));
  const registered = (await call("project.register", { rootPath: external })) as {
    project: { projectId: string };
  };
  const sid = await create(registered.project.projectId);
  await vi.waitFor(() => expect(settled(sid)).toBe(false));
  const remote = await app.run({
    kind: "switch",
    machineId: "other",
    targetKey: ready.targetKey ?? "",
  });
  expect(remote.machineId).toBe("other");
  await call("session.settle", { sessionId: id });
  await vi.waitFor(() => expect(settled(id)).toBe(true));
});

test("Hub presence enables a cold remote draft and survives Hub reconnect", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "cli", localId: "mac" });
  p.pair(auth);
  const io = services();
  io.connect.mockImplementation(async () => machine("mac"));
  const service = hub();
  let update!: Parameters<HubClient["onDirectory"]>[0];
  service.onDirectory = (fn) => {
    update = fn;
    return () => {};
  };
  io.open.mockResolvedValueOnce(service).mockImplementation(async () => hub());
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  app.start();
  const remote = () => app.currentView().directory?.locations.find((m) => m.machineId === "other");
  await vi.waitFor(() => expect(app.currentView().hubStatus).toBe("connected"));
  await vi.waitFor(() => expect(remote()).toMatchObject({ online: true, projects: [{ id: "p" }] }));
  const targetKey = app.currentView().targetKey ?? "";
  const data = service.directory();
  update({
    ...data,
    machines: data.machines.map((m) => ({
      ...m,
      name: m.machineId === "mac" ? "Studio" : "Laptop",
    })),
  });
  expect(app.currentView().machines).toMatchObject([
    { local: true, name: "Studio", hubPresence: "online" },
    { local: false, name: "Laptop", connected: true, hubPresence: "online" },
  ]);
  update({ ...data, machines: data.machines.map((m) => ({ ...m, status: "offline" as const })) });
  expect(app.currentView().machines?.map((m) => m.hubPresence)).toEqual(["offline", "offline"]);
  expect(remote()).toMatchObject({ online: false, unavailable: "离线" });
  update(data);
  expect(remote()?.online).toBe(true);
  service.close();
  expect(app.currentView().machines?.map((m) => m.hubPresence)).toEqual(["unknown", "online"]);
  expect(remote()).toMatchObject({ online: false, unavailable: "Hub 未连接" });
  io.open.mockRejectedValueOnce(Error("network"));
  expect((await app.run({ kind: "reconnectHub", targetKey })).error).toContain("无法连接 Hub");
  await app.run({ kind: "reconnectHub", targetKey });
  expect(remote()?.online).toBe(true);
  const intent = { kind: "startMachineSession", machineId: "other", targetKey };
  const result = await app.run(parseIntent(intent));
  expect(result.error).toBeUndefined();
  expect(result).toMatchObject({ machineId: "other" });
  await vi.waitFor(() =>
    expect(app.currentView()).toMatchObject({
      machineId: "other",
      projectId: "p",
      connected: true,
    }),
  );
  expect(remote()?.needsConnection).toBeFalsy();
});

test("optimistic machine switching caches catalog and branches and ignores stale remote opens", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.pair(auth);
  const io = services();
  const common = { epochId: "e", machineSeq: 1 };
  const date = auth.enrolledAt;
  const fullMachine = (machineId: string): LocalConnection => {
    const conn = machine(machineId);
    const orig = conn.request;
    conn.request = async (method, params, id) => {
      if (method === "session.list") return { ...common, sessions: [] };
      if (method === "machine.config.get") {
        return {
          ...common,
          config: {
            machineId,
            maxRuntimeMode: "full-access",
            mindMaxRuntimeMode: "auto",
            allowRemoteTerminal: true,
          },
        };
      }
      if (method === "project.branches.list") {
        return {
          projectId: "p",
          isGitRepository: true,
          branches: [{ name: "main", isCurrent: true, isRemote: false }],
        };
      }
      if (method === "worktree.list") return { ...common, worktrees: [] };
      if (method === "harness.catalog.get" || method === "harness.catalog.refresh") {
        return {
          ...common,
          catalog: {
            updatedAt: date,
            harnesses: [
              {
                harnessId: "codex",
                displayName: "Codex",
                enabled: true,
                status: "ready",
                capabilities: {
                  resumeSession: true,
                  loadSession: true,
                  listSessions: true,
                  cancelTurn: true,
                  steerTurn: true,
                  requestPermission: true,
                  thinkingStream: false,
                  planStream: true,
                  diffStream: true,
                  imageInput: false,
                  embeddedContext: false,
                  rewindCheckpoint: false,
                },
                models: [{ id: "m", name: "M", isDefault: true, supportedThinkingLevels: [] }],
              },
            ],
          },
        };
      }
      return orig(method, params, id);
    };
    return conn;
  };
  io.connect.mockImplementation(async () => fullMachine("mac"));

  let remoteCatalogCalls = 0;
  let remoteBranchCalls = 0;
  const remoteMachine = fullMachine("other");
  const baseRequest = remoteMachine.request;
  remoteMachine.request = async (method, params) => {
    if (method === "harness.catalog.get") remoteCatalogCalls++;
    if (method === "project.branches.list") remoteBranchCalls++;
    return baseRequest(method, params);
  };
  const service = hub();
  service.remoteConnection = vi.fn(() => remoteMachine);
  io.open.mockResolvedValue(service);

  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  app.start();
  await vi.waitFor(() => expect(app.currentView().hubStatus).toBe("connected"));
  await vi.waitFor(() => expect(app.currentView().projects.length).toBeGreaterThan(0));
  await app.run({
    kind: "newSession",
    projectId: "p",
    targetKey: app.currentView().targetKey ?? "",
  });
  await vi.waitFor(() => expect(app.currentView().projectId).toBe("p"));

  // Switch to online remote machine: immediately connected with project from Hub directory, no connectingRemote state.
  const firstSwitch = await app.run(
    parseIntent({
      kind: "startMachineSession",
      machineId: "other",
      targetKey: app.currentView().targetKey ?? "",
    }),
  );
  expect(firstSwitch).toMatchObject({
    machineId: "other",
    connected: true,
    projectId: "p",
  });
  expect("connectingRemote" in firstSwitch).toBe(false);

  await vi.waitFor(() => {
    const view = app.currentView();
    expect(view.machineId).toBe("other");
    expect(view.connected).toBe(true);
    expect(view.harnesses.length).toBeGreaterThan(0);
    expect(view.workspaceOptions?.branches).toEqual(["main"]);
  });
  expect(remoteCatalogCalls).toBe(1);
  expect(remoteBranchCalls).toBe(1);

  // Switch local then back to remote: cached catalog and branches appear immediately.
  const localAgain = await app.run(
    parseIntent({
      kind: "startSession",
      machineId: "mac",
      projectId: "p",
      projectPath: "/repo",
      targetKey: app.currentView().targetKey ?? "",
    }),
  );
  const remoteCached = await app.run(
    parseIntent({
      kind: "startSession",
      machineId: "other",
      projectId: "p",
      projectPath: "/repo",
      targetKey: localAgain.targetKey ?? "",
    }),
  );
  expect(remoteCached.harnesses.length).toBeGreaterThan(0);
  expect(remoteCached.workspaceOptions?.branches).toEqual(["main"]);
  expect(remoteCached.workspaceOptionsStatus).toBe("ready");
  app.close();
  const offline = new DesktopWorkspace(dir, open(), services(), vi.fn());
  onTestFinished(() => offline.close());
  offline.start();
  const restored = offline.currentView();
  expect(restored.machineId).toBe("other");
  expect(restored.connected).toBe(false);
  const first = await offline.run({
    kind: "send",
    targetKey: restored.targetKey ?? "",
    projectId: "p",
    harnessId: "codex",
    model: "m",
    prompt: "离线创建",
  });
  expect(first.unsentId).toBeTruthy();
  const cancelled = await offline.run({
    kind: "returnToDraft",
    targetKey: first.targetKey ?? "",
    projectId: "p",
    pendingId: first.unsentId ?? "",
  });
  expect(cancelled.composer?.prompt).toBe("离线创建");
});

async function navigationFixture(after: Parameters<typeof profile>[0]) {
  const { dir, open } = profile(after);
  const p = open();
  p.save({ ...p.current, mode: "remote" });
  p.pair(auth);
  const io = services();
  const service = hub();
  const connections = new Map<string, LocalConnection>();
  service.remoteConnection = (machineId) => {
    const conn = machine(machineId);
    const request = conn.request;
    const timestamp = auth.enrolledAt;
    conn.request = async (method, params, id) =>
      method === "session.list"
        ? {
            epochId: "e",
            machineSeq: 1,
            sessions: [
              {
                sessionId: machineId,
                projectId: "p",
                machineId,
                harnessId: "codex",
                title: "code",
                cwd: "/repo",
                status: "running",
                runtimeMode: "approval-required",
                interactionMode: "default",
                origin: "user",
                capabilities: {
                  resumeSession: true,
                  loadSession: true,
                  listSessions: true,
                  cancelTurn: true,
                  steerTurn: false,
                  requestPermission: true,
                  thinkingStream: false,
                  planStream: false,
                  diffStream: false,
                  imageInput: false,
                  embeddedContext: false,
                  rewindCheckpoint: false,
                },
                sessionSeq: 2,
                activeTurnId: "t",
                queuedTurnCount: 0,
                pendingRuntimeRequestCount: 0,
                harnessLoaded: true,
                createdAt: timestamp,
                updatedAt: timestamp,
                lastActivityAt: timestamp,
              },
            ],
          }
        : request(method, params, id);
    connections.set(machineId, conn);
    return conn;
  };
  io.open.mockResolvedValue(service);
  const publish = vi.fn();
  const app = new DesktopWorkspace(dir, p, io, publish);
  after(() => app.close());
  await app.run({ kind: "reconnectHub", targetKey: app.currentView().targetKey ?? "" });
  await app.run({ kind: "loadSessions", targetKey: app.currentView().targetKey ?? "" });
  const navigate = (machineId: string, targetKey = app.currentView().targetKey) =>
    app.run(
      parseIntent({
        kind: "openProject",
        machineId,
        projectId: "p",
        sessionId: machineId,
        targetKey,
      }),
    );
  return { app, navigate, service, connections, publish };
}

test("rapid session clicks from one rendered target select the last route without authorizing stale writes", async ({
  onTestFinished,
}) => {
  const { app, navigate } = await navigationFixture(onTestFinished);
  const targetKey = app.currentView().targetKey ?? "";
  const first = navigate("other", targetKey);
  const last = navigate("mac", targetKey);
  expect(await first).toMatchObject({ sessionId: "other" });
  expect(await last).toMatchObject({ sessionId: "mac" });
  await expect(app.run({ kind: "newSession", projectId: "p", targetKey })).rejects.toThrow();
});

test("transient session.snapshot failure on a remote session does not disconnect remote machine or Hub", async ({
  onTestFinished,
}) => {
  const { app, navigate, connections } = await navigationFixture(onTestFinished);
  const remoteConn = connections.get("other");
  if (!remoteConn) throw Error("missing remote connection");
  remoteConn.subscribe = async () => {
    throw Error("transient_snapshot_failure");
  };

  const opened = await navigate("other");
  expect(opened.sessionId).toBe("other");
  await vi.waitFor(() => {
    expect(app.currentView().detail).toBe("failed");
  });
  expect(app.currentView().connected).toBe(true);
  expect(app.currentView().hubStatus).toBe("connected");
  expect(remoteConn.connected).toBe(true);
});

test("assistant automatically retries and recovers MindClient when Hub stays connected", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "cli", localId: "mac" });
  p.pair(auth);
  const io = services();
  io.connect.mockResolvedValueOnce(machine("mac"));
  const createdAt = "2020-01-01T00:00:00.000Z";
  const session = {
    sessionId: "main",
    title: "助理",
    status: "idle",
    messageCount: 0,
    linkedTaskIds: [],
    createdAt,
    updatedAt: createdAt,
  };
  let failMind = true;
  const eventListeners = new Set<
    (frame: { event: string; payload: Record<string, unknown> }) => void
  >();
  const request = vi.fn(async (method: string) => {
    if (method === "mind.binding.get")
      return {
        status: "online",
        sessionId: "main",
        bindingId: "b",
        adapter: "basic",
        displayName: "小满",
        capabilities: [],
      };
    if (method === "mind.session.list") {
      if (failMind) throw Error("mind_unavailable");
      return { epochId: "e", hubSeq: 1, sessions: [session] };
    }
    if (method === "mind.session.get") {
      if (failMind) throw Error("mind_get_failed");
      return { session, messages: [] };
    }
    if (method === "hub.machines.list") {
      return { machines: [], epochId: "e", hubSeq: 1 };
    }
    if (method === "panic.status") {
      return { global: { active: false, scope: "global" }, machines: [], epochId: "e", seq: 1 };
    }
    if (method === "dispatch.proposal.list") {
      return { proposals: [], pendingCount: 0, totalCount: 0, epochId: "e", hubSeq: 1 };
    }
    if (method === "hub.sessions.list") {
      return { sessions: [], totalCount: 0, epochId: "e", hubSeq: 1 };
    }
    if (method === "kanban.board.get") {
      return {
        board: { tasks: [], totalCount: 0, epochId: "e", hubSeq: 1 },
        epochId: "e",
        hubSeq: 1,
      };
    }
    throw Error(`unexpected_request:${method}`);
  });
  io.open.mockResolvedValueOnce({
    ...hub(),
    services: {
      hubId: "h",
      deviceId: "client",
      epochId: "e",
      connected: true,
      onClose: () => () => {},
      onEvent: (fn) => {
        eventListeners.add(
          fn as (frame: { event: string; payload: Record<string, unknown> }) => void,
        );
        return () =>
          eventListeners.delete(
            fn as (frame: { event: string; payload: Record<string, unknown> }) => void,
          );
      },
      subscribeMind: async () => () => {},
      request,
      uploadAttachment: async () => ({}),
    },
  });

  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  await app.run({ kind: "connect", targetKey: app.currentView().targetKey ?? "" });
  await vi.advanceTimersByTimeAsync(1);
  // Dispatch succeeded while Mind failed on initial connect.
  expect(app.currentView().hubStatus).toBe("connected");
  expect(app.currentView().assistant?.dispatch.connected).toBe(true);
  expect(app.currentView().assistant?.connected).toBe(false);
  expect(app.currentView().assistant?.connectionError).toBe("助理连接未就绪，正在自动重试。");

  // Mind recovers automatically on retry without Hub reconnecting.
  failMind = false;
  await vi.advanceTimersByTimeAsync(1100);
  expect(app.currentView().assistant?.connected).toBe(true);
  expect(app.currentView().assistant?.connectionError).toBeUndefined();

  // A subsequent refresh failure disconnects Mind, and retry recovers it again.
  failMind = true;
  for (const fn of eventListeners) {
    fn({ event: "mind.session.updated", payload: { sessionId: "main" } });
  }
  await vi.advanceTimersByTimeAsync(1);
  expect(app.currentView().assistant?.connected).toBe(false);

  failMind = false;
  await vi.advanceTimersByTimeAsync(1100);
  expect(app.currentView().assistant?.connected).toBe(true);
});

test("MindClient switches to the Hub's new primary session instead of staying offline after restart", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "cli", localId: "mac" });
  p.pair(auth);
  const createdAt = "2020-01-01T00:00:00.000Z";
  const makeSession = (sessionId: string) => ({
    sessionId,
    title: "助理",
    status: "idle" as const,
    messageCount: 0,
    linkedTaskIds: [],
    createdAt,
    updatedAt: createdAt,
  });
  let currentSession = makeSession("main-1");
  const makeHubServices = () => ({
    hubId: "h",
    deviceId: "client",
    epochId: "e",
    connected: true,
    onClose: () => () => {},
    onEvent: () => () => {},
    subscribeMind: async () => () => {},
    uploadAttachment: async () => ({}),
    request: vi.fn(async (method: string, params?: Record<string, unknown>) => {
      if (method === "mind.binding.get")
        return {
          status: currentSession.sessionId === "main-2" ? "offline" : "online",
          sessionId: currentSession.sessionId,
          bindingId: "b",
          adapter: "basic",
          displayName: "小满",
          capabilities: [],
        };
      if (method === "mind.session.list")
        return { epochId: "e", hubSeq: 1, sessions: [currentSession] };
      if (method === "mind.session.get") {
        expect(params?.sessionId).toBe(currentSession.sessionId);
        return { session: currentSession, messages: [] };
      }
      if (method === "hub.machines.list") return { machines: [], epochId: "e", hubSeq: 1 };
      if (method === "panic.status")
        return { global: { active: false, scope: "global" }, machines: [], epochId: "e", seq: 1 };
      if (method === "dispatch.proposal.list")
        return { proposals: [], pendingCount: 0, totalCount: 0, epochId: "e", hubSeq: 1 };
      if (method === "hub.sessions.list")
        return { sessions: [], totalCount: 0, epochId: "e", hubSeq: 1 };
      if (method === "kanban.board.get")
        return {
          board: { tasks: [], totalCount: 0, epochId: "e", hubSeq: 1 },
          epochId: "e",
          hubSeq: 1,
        };
      throw Error(`unexpected_request:${method}`);
    }),
  });

  const io1 = services();
  io1.connect.mockResolvedValueOnce(machine("mac"));
  io1.open.mockResolvedValueOnce({ ...hub(), services: makeHubServices() });
  const app1 = new DesktopWorkspace(dir, p, io1, vi.fn());
  await app1.run({ kind: "connect", targetKey: app1.currentView().targetKey ?? "" });
  await vi.waitFor(() => expect(app1.currentView().assistant?.connected).toBe(true));
  expect(app1.currentView().assistant?.sessionId).toBe("main-1");
  app1.close();

  // Simulate Hub rotating/updating primary session before next launch.
  currentSession = makeSession("main-2");
  const io2 = services();
  io2.connect.mockResolvedValueOnce(machine("mac"));
  io2.open.mockResolvedValueOnce({ ...hub(), services: makeHubServices() });
  const app2 = new DesktopWorkspace(dir, open(), io2, vi.fn());
  onTestFinished(() => app2.close());
  await app2.run({ kind: "connect", targetKey: app2.currentView().targetKey ?? "" });
  await vi.waitFor(() => expect(app2.currentView().assistant?.binding?.status).toBe("offline"));
  expect(app2.currentView().assistant?.connected).toBe(false);
  expect(app2.currentView().assistant?.sessionId).toBe("main-2");
});

test("DesktopWorkspace routes Grok Build harnessAuth on both local and remote Machines while keeping remote tool edits blocked", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "cli", localId: "mac" });
  p.pair(auth);

  function authMachine(machineId: string) {
    const calls: Array<{ method: string; params: unknown }> = [];
    let loggedIn = false;
    const base = machine(machineId);
    const conn: LocalConnection = {
      ...base,
      request: async (method, params) => {
        calls.push({ method, params });
        if (method === "harness.auth.start") {
          return {
            loginId: `login-${machineId}`,
            status: "pending",
            authorizationUrl: `https://cursor.com/loginDeepControl?id=${machineId}`,
          };
        }
        if (method === "harness.auth.poll") {
          loggedIn = true;
          return {
            loginId: `login-${machineId}`,
            status: "completed",
            account: { email: `${machineId}@example.com`, authType: "oauth" },
          };
        }
        if (method === "harness.auth.cancel") {
          return { cancelled: true };
        }
        if (method === "harness.auth.logout") {
          loggedIn = false;
          return { loggedOut: true };
        }
        if (method === "harness.catalog.get" || method === "harness.catalog.refresh") {
          return {
            epochId: "e",
            machineSeq: 1,
            catalog: {
              updatedAt: auth.enrolledAt,
              harnesses: [
                {
                  harnessId: "cursor",
                  displayName: "Grok Build",
                  enabled: true,
                  status: loggedIn ? "ready" : "not_authenticated",
                  ...(loggedIn ? { authSource: "oauth" } : {}),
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
                    supportedRuntimeModes: ["auto", "full-access"],
                    canSwitchRuntimeMode: false,
                    requiresCliPath: false,
                  },
                  models: [],
                },
              ],
            },
          };
        }
        return base.request(method, params);
      },
    };
    return { conn, calls };
  }

  const localM = authMachine("mac");
  const remoteM = authMachine("other");
  const io = services();
  io.connect.mockResolvedValueOnce(localM.conn);
  io.open.mockResolvedValueOnce({
    ...hub(),
    remoteConnection: (id) => (id === "other" ? remoteM.conn : machine(id)),
  });

  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());

  // 1. Local Machine OAuth start -> poll (refreshes catalog!) -> logout
  const localView = await app.run({
    kind: "connect",
    targetKey: app.currentView().targetKey ?? "",
  });
  const localKey = localView.targetKey ?? "";
  const localStart = await app.settings({
    kind: "harnessAuth",
    targetKey: localKey,
    action: "start",
    harnessId: "cursor",
  });
  expect(localStart).toEqual({
    authStart: {
      loginId: "login-mac",
      status: "pending",
      authorizationUrl: "https://cursor.com/loginDeepControl?id=mac",
    },
  });
  const localPoll = await app.settings({
    kind: "harnessAuth",
    targetKey: localKey,
    action: "poll",
    harnessId: "cursor",
    loginId: "login-mac",
  });
  expect(localPoll).toMatchObject({ authPoll: { status: "completed" } });
  expect(app.currentView().harnesses[0]?.status).toBe("ready");

  const localLogout = await app.settings({
    kind: "harnessAuth",
    targetKey: localKey,
    action: "logout",
    harnessId: "cursor",
  });
  expect(localLogout).toEqual({ authLogout: { loggedOut: true } });
  expect(app.currentView().harnesses[0]?.status).toBe("not_authenticated");

  // 2. Switch to Remote Machine: regular tool edit is STILL blocked, but harnessAuth works on remote!
  await vi.waitFor(() =>
    expect(app.currentView().machines?.some((m) => m.machineId === "other")).toBe(true),
  );
  const remoteView = await app.run({
    kind: "switch",
    machineId: "other",
    targetKey: app.currentView().targetKey ?? "",
  });
  await vi.waitFor(() => expect(app.currentView().connected).toBe(true));
  const remoteKey = app.currentView().targetKey ?? remoteView.targetKey ?? "";
  expect(app.currentView().remote).toBe(true);

  await expect(
    app.settings({
      kind: "tool",
      targetKey: remoteKey,
      patch: { harnessId: "cursor", enabled: true },
    }),
  ).rejects.toThrow();

  const remoteStart = await app.settings({
    kind: "harnessAuth",
    targetKey: remoteKey,
    action: "start",
    harnessId: "cursor",
  });
  expect(remoteStart).toEqual({
    authStart: {
      loginId: "login-other",
      status: "pending",
      authorizationUrl: "https://cursor.com/loginDeepControl?id=other",
    },
  });
  const remotePoll = await app.settings({
    kind: "harnessAuth",
    targetKey: remoteKey,
    action: "poll",
    harnessId: "cursor",
    loginId: "login-other",
  });
  expect(remotePoll).toMatchObject({ authPoll: { status: "completed" } });
  expect(app.currentView().harnesses[0]?.status).toBe("ready");

  const remoteCancel = await app.settings({
    kind: "harnessAuth",
    targetKey: remoteKey,
    action: "cancel",
    harnessId: "cursor",
    loginId: "login-other",
  });
  expect(remoteCancel).toEqual({ authCancel: { cancelled: true } });
  expect(remoteM.calls.map((c) => c.method)).toContain("harness.auth.start");
  expect(remoteM.calls.map((c) => c.method)).toContain("harness.auth.poll");
  expect(remoteM.calls.map((c) => c.method)).toContain("harness.auth.cancel");
});

test("a saved assistant profile replaces the workspace binding before the next poll", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "remote" });
  p.pair(auth);
  const io = services();
  const status = { status: "online", bindingId: "one", displayName: "小雨", capabilities: [] };
  const write = Promise.withResolvers<void>();
  const request = vi.fn(async (method: string) => {
    if (method === "mind.binding.get") return { ...status };
    if (method === "mind.binding.update") {
      await write.promise;
      status.displayName = "小满";
      return { ...status };
    }
    throw Error("unexpected_request");
  });
  io.open.mockResolvedValueOnce({
    ...hub(),
    services: {
      hubId: "h",
      deviceId: "client",
      epochId: "e",
      connected: true,
      onClose: () => () => {},
      onEvent: () => () => {},
      subscribeMind: async () => () => {},
      request,
      uploadAttachment: vi.fn(),
    },
  });
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  await app.run({ kind: "reconnectHub", targetKey: app.currentView().targetKey ?? "" });
  await vi.waitFor(() => expect(app.currentView().assistant?.binding?.displayName).toBe("小雨"));
  const renaming = app.settings({
    kind: "updateAssistant",
    targetKey: app.currentView().targetKey ?? "",
    patch: { displayName: "小满" },
  });
  expect(app.currentView().assistantName).toBe("小满");
  expect(app.currentView().assistant?.binding?.displayName).toBe("小满");
  write.resolve();
  await renaming;
  expect(app.currentView().assistant?.binding?.displayName).toBe("小满");
});

test("assistant remains visible through a failed binding query and offline restart", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "remote" });
  p.pair(auth);
  const io = services();
  let available = true;
  io.open.mockResolvedValueOnce({
    ...hub(),
    services: {
      hubId: "h",
      deviceId: "client",
      epochId: "e",
      connected: true,
      onClose: () => () => {},
      onEvent: () => () => {},
      subscribeMind: async () => () => {},
      uploadAttachment: vi.fn(),
      request: async (method) => {
        if (method === "mind.binding.get" && available)
          return { status: "online", bindingId: "one", displayName: "小满", capabilities: [] };
        throw Error("unavailable");
      },
    },
  });
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  await app.run({ kind: "reconnectHub", targetKey: app.currentView().targetKey ?? "" });
  expect(app.currentView().assistant?.binding?.displayName).toBe("小满");
  available = false;
  await vi.advanceTimersByTimeAsync(3100);
  expect(app.currentView().assistant?.binding?.displayName).toBe("小满");
  app.close();
  const next = new DesktopWorkspace(dir, open(), io, vi.fn());
  onTestFinished(() => next.close());
  expect(next.currentView().assistant?.binding?.displayName).toBe("小满");
});

test("Hub loss preserves the count and stages recovery without declaring a machine offline", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "remote" });
  p.pair(auth);
  const io = services();
  const service = hub();
  io.open.mockResolvedValueOnce(service);
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  await app.run({ kind: "reconnectHub", targetKey: app.currentView().targetKey ?? "" });
  service.close();
  const { computeDeviceFooter } = await import("./desktop/assistant-controller.ts");
  const label = () => computeDeviceFooter(app.currentView()).label;
  await vi.advanceTimersByTimeAsync(3000);
  expect(label()).toBe("2 台设备在线");
  await vi.advanceTimersByTimeAsync(17000);
  expect(label()).toContain("正在恢复");
  await vi.advanceTimersByTimeAsync(25000);
  expect(label()).toContain("无法连接 Hub");
  io.open.mockResolvedValueOnce(hub());
  await app.run({ kind: "reconnectHub", targetKey: app.currentView().targetKey ?? "" });
  expect(label()).toBe("2 台设备在线");
});

test("connection details omit raw remote fields, unknown machines and credentials", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "remote" });
  p.pair(auth);
  const io = services();
  let fail = false;
  io.open.mockResolvedValueOnce({
    ...hub(),
    services: {
      hubId: "h",
      deviceId: "client",
      epochId: "e",
      connected: true,
      onClose: () => () => {},
      onEvent: () => () => {},
      subscribeMind: async () => () => {},
      uploadAttachment: vi.fn(),
      request: async (method) => {
        if (fail || method !== "hub.connection.diagnostics") throw Error("unsupported");
        const report = {
          samples: [],
          events: [],
          timeouts: 0,
          disconnects24h: 1,
          reconnects1h: 1,
          raw: "private-path",
        };
        return { machines: { other: report, forbidden: report } };
      },
    },
  });
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  await app.run({ kind: "reconnectHub", targetKey: app.currentView().targetKey ?? "" });
  const result = await app.run(
    parseIntent({ kind: "connectionDetails", targetKey: app.currentView().targetKey }),
  );
  expect(result.diagnostics?.machines.other?.disconnects24h).toBe(1);
  expect(JSON.stringify(result.diagnostics)).not.toMatch(/private-path|forbidden|secret-hub-token/);
  fail = true;
  const failed = await app.run(
    parseIntent({ kind: "connectionDetails", targetKey: app.currentView().targetKey }),
  );
  expect(failed.diagnostics?.refreshFailed).toBe(true);
});

test("unselected online computers become accessible after startup and reconnect", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "remote" });
  p.pair(auth);
  const io = services();
  const first = hub();
  io.open.mockResolvedValueOnce(first).mockResolvedValueOnce(hub());
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  const online = () =>
    app
      .currentView()
      .machines?.filter((m) => m.connected)
      .map((m) => m.machineId);
  await app.run({ kind: "reconnectHub", targetKey: app.currentView().targetKey ?? "" });
  await vi.waitFor(() => expect(online()).toEqual(["mac", "other"]));
  first.close();
  await app.run({ kind: "reconnectHub", targetKey: app.currentView().targetKey ?? "" });
  await vi.waitFor(() => expect(online()).toEqual(["mac", "other"]));
});

test.for(["clearCache", "unpair"])(
  "%s clears downloaded history but preserves offline drafts across restart",
  async (operation, { onTestFinished }) => {
    const { dir, open } = profile(onTestFinished);
    const p = open();
    p.save({ ...p.current, mode: "remote" });
    p.pair(auth);
    const io = services();
    io.open.mockResolvedValueOnce(hub());
    const app = new DesktopWorkspace(dir, p, io, vi.fn());
    onTestFinished(() => app.close());
    await app.run({ kind: "reconnectHub", targetKey: app.currentView().targetKey ?? "" });
    const targetKey = app.currentView().targetKey ?? "";
    await app.run({ kind: "select", projectId: "p", targetKey });
    await app.run({ kind: "draft", projectId: "p", prompt: "do not erase", targetKey });
    const key = createHash("sha256")
      .update(JSON.stringify([p.current.pairing?.scope, "mac"]))
      .digest("hex");
    writeFileSync(join(dir, "remote-" + key, "timeline-" + "a".repeat(64) + ".json"), "cached", {
      mode: 0o600,
    });
    expect(
      (await app.run(parseIntent({ kind: "cacheUsage", targetKey }))).cacheBytes,
    ).toBeGreaterThan(0);
    if (operation === "unpair") {
      await app.projects({ kind: "unpair", targetKey });
      p.pair(auth);
      p.save({ ...p.current, machines: [{ machineId: "mac", name: "mac" }], selected: "mac" });
    } else
      expect((await app.run(parseIntent({ kind: "clearCache", targetKey }))).cacheBytes).toBe(0);
    app.close();
    const next = new DesktopWorkspace(dir, open(), io, vi.fn());
    onTestFinished(() => next.close());
    expect(
      (await next.run(parseIntent({ kind: "cacheUsage", targetKey: next.currentView().targetKey })))
        .cacheBytes,
    ).toBe(0);
    expect(next.currentView().composer?.prompt).toBe("do not erase");
  },
);

test("an explicit Hub revocation removes remote content without erasing local projects", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "cli", localId: "mac" });
  p.pair(auth);
  const io = services();
  const service = hub();
  let revoke = () => {};
  io.open.mockResolvedValueOnce({
    ...service,
    onRevoked: (fn) => {
      revoke = fn;
    },
  });
  io.connect.mockImplementation(async () => machine("mac"));
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  app.start();
  await vi.waitFor(() =>
    expect(app.currentView().machines?.find((m) => m.machineId === "other")?.connected).toBe(true),
  );
  revoke();
  expect(app.currentView().projects[0]?.name).toBe("mac");
  expect(app.currentView().machines?.map((m) => m.machineId)).toEqual(["mac"]);
  expect(open().credentials).toBeUndefined();
});

test("network changes interrupt backoff and ordinary retries can recover within three seconds", async ({
  onTestFinished,
}) => {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "remote" });
  p.pair(auth);
  const io = services();
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  app.start();
  await vi.advanceTimersByTimeAsync(20000);
  const restored = hub();
  io.open.mockResolvedValueOnce(restored);
  await vi.advanceTimersByTimeAsync(2900);
  expect(app.currentView().connected).toBe(true);
  restored.close();
  io.open.mockResolvedValueOnce(hub());
  app.connectionEvent("network");
  await vi.advanceTimersByTimeAsync(1);
  expect(app.currentView().connected).toBe(true);
});

test("an offline machine retains its draft until the full directory removes it", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "remote" });
  p.pair(auth);
  const io = services();
  const service = hub();
  let receive: Parameters<HubClient["onDirectory"]>[0] = () => {};
  service.onDirectory = (fn) => {
    receive = fn;
    return () => {};
  };
  io.open.mockResolvedValueOnce(service);
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  await app.run({ kind: "reconnectHub", targetKey: app.currentView().targetKey ?? "" });
  const targetKey = app.currentView().targetKey ?? "";
  await app.run({ kind: "select", projectId: "p", targetKey });
  await app.run({ kind: "draft", projectId: "p", prompt: "private", targetKey });
  const key = createHash("sha256")
    .update(JSON.stringify([p.current.pairing?.scope, "mac"]))
    .digest("hex");
  const cache = join(dir, `remote-${key}`);
  const directory = service.directory();
  receive({
    ...directory,
    machines: directory.machines.map((m) => ({ ...m, status: "offline" as const })),
  });
  expect(app.currentView().composer?.prompt).toBe("private");
  expect(existsSync(cache)).toBe(true);
  receive({ ...directory, machines: directory.machines.filter((m) => m.machineId !== "mac") });
  expect(existsSync(cache)).toBe(false);
  expect(open().current.machines.map((m) => m.machineId)).toEqual(["other"]);
  expect(app.currentView().composer).toBeUndefined();
});

test("non-blocking new session enters sessionCreations immediately and allows switching and operating on same machine", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "cli", localId: "mac" });
  const createGate = Promise.withResolvers<unknown>();
  const date = auth.enrolledAt;
  const capabilities = {
    resumeSession: true,
    loadSession: true,
    listSessions: true,
    cancelTurn: true,
    steerTurn: true,
    requestPermission: true,
    thinkingStream: false,
    planStream: true,
    diffStream: true,
    imageInput: false,
    embeddedContext: false,
    rewindCheckpoint: false,
  };
  const baseSession = {
    machineId: "mac",
    projectId: "p",
    harnessId: "codex" as const,
    cwd: "/repo",
    runtimeMode: "approval-required" as const,
    interactionMode: "default" as const,
    model: "one",
    origin: "user" as const,
    capabilities,
    sessionSeq: 1,
    queuedTurnCount: 0,
    pendingRuntimeRequestCount: 0,
    harnessLoaded: true,
    createdAt: date,
    updatedAt: date,
    lastActivityAt: date,
  };
  const existingSession = {
    ...baseSession,
    sessionId: "s-existing",
    title: "已有会话",
    status: "idle" as const,
  };
  const createdSession = {
    ...baseSession,
    sessionId: "s-new",
    title: "帮我排查登录问题",
    status: "running" as const,
    activeTurnId: "t-1",
  };
  const makeTurn = (sessionId: string) => ({
    turnId: "t-1",
    sessionId,
    status: "running" as const,
    prompt: "go",
    runtimeMode: "approval-required" as const,
    interactionMode: "default" as const,
    model: "one",
    createdAt: date,
  });
  const prompts: unknown[] = [];
  const io = services();
  io.connect.mockImplementation(async () => {
    const base = machine("mac");
    return {
      ...base,
      request: async (method: string, params: Record<string, unknown>) => {
        if (method === "harness.catalog.get" || method === "harness.catalog.refresh")
          return {
            epochId: "e",
            machineSeq: 1,
            catalog: {
              updatedAt: date,
              harnesses: [
                {
                  harnessId: "codex",
                  displayName: "Codex",
                  enabled: true,
                  status: "ready",
                  models: [
                    { id: "one", name: "One", isDefault: true, supportedThinkingLevels: [] },
                  ],
                  capabilities,
                },
              ],
            },
          };
        if (method === "session.list")
          return { epochId: "e", machineSeq: 1, sessions: [existingSession] };
        if (method === "session.create") return createGate.promise;
        if (method === "session.prompt") {
          prompts.push(params);
          return {
            sessionId: "s-existing",
            epochId: "e",
            sessionSeq: 2,
            queued: false,
            turn: makeTurn("s-existing"),
          };
        }
        return base.request(method, params);
      },
      subscribe: async (id, _, receive) => {
        receive({
          epochId: "e",
          sessionSeq: 1,
          session: id === "s-new" ? createdSession : existingSession,
          recentEvents: [],
          pendingRuntimeRequests: [],
          queuedTurns: [],
          generatedAt: date,
        });
        return () => {};
      },
    };
  });
  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  await app.run({ kind: "connect", targetKey: app.currentView().targetKey ?? "" });
  const targetKey = app.currentView().targetKey ?? "";
  await app.run({
    kind: "startSession",
    machineId: "mac",
    projectId: "p",
    projectPath: "/repo",
    targetKey,
  });

  // Send returns immediately without blocking on session.create RPC.
  const sent = await app.run({
    kind: "send",
    projectId: "p",
    harnessId: "codex",
    model: "one",
    prompt: "帮我排查登录问题",
    targetKey,
  });
  expect(sent.error).toBeUndefined();
  expect(sent.pending).toBe(true);
  expect(sent.pendingSending).toBe(true);
  expect(sent.sessionCreations).toMatchObject([
    { machineId: "mac", title: "帮我排查登录问题", status: "starting", selected: true },
  ]);
  const actionId = sent.sessionCreations![0]!.id;

  // Immediately switch to existing session on the same machine and send a message there.
  const switched = await app.run({
    kind: "openProject",
    machineId: "mac",
    projectId: "p",
    sessionId: "s-existing",
    targetKey,
  });
  expect(switched.sessionId).toBe("s-existing");
  expect(switched.sessionCreations).toMatchObject([
    { id: actionId, status: "starting", selected: false },
  ]);
  await vi.waitFor(() => expect(app.currentView().detail).toBe("ready"));
  const prompted = await app.run({
    kind: "prompt",
    sessionId: "s-existing",
    prompt: "另一条会话继续发消息",
    targetKey,
  });
  expect(prompted.error).toBeUndefined();
  expect(prompts).toHaveLength(1);

  // Can click back into the starting creation via openCreation.
  const back = await app.run({
    kind: "openCreation",
    machineId: "mac",
    actionId,
    targetKey,
  });
  expect(back.pendingId).toBe(actionId);
  expect(back.pendingSending).toBe(true);

  // Switch away again, then resolve session.create in background: settles silently without stealing focus.
  await app.run({
    kind: "openProject",
    machineId: "mac",
    projectId: "p",
    sessionId: "s-existing",
    targetKey,
  });
  createGate.resolve({
    epochId: "e",
    machineSeq: 2,
    sessionSeq: 1,
    session: createdSession,
    turn: makeTurn("s-new"),
  });
  await vi.waitFor(() => expect(app.currentView().sessionCreations).toEqual([]));
  expect(app.currentView().sessionId).toBe("s-existing");
  const confirmedRow = app.currentView().directory?.items.find((i) => i.sessionId === "s-new");
  expect(confirmedRow).toMatchObject({
    sessionId: "s-new",
    running: true,
    replacesId: `creation:mac:${actionId}`,
  });
});

test("actively probes a connected Hub on network change and wake, reusing healthy sockets and reconnecting dead ones with a concurrency guard", async ({
  onTestFinished,
}) => {
  const { dir, open } = profile(onTestFinished);
  const p = open();
  p.save({ ...p.current, mode: "remote" });
  p.pair(auth);

  const probes: Array<() => Promise<boolean>> = [];
  const closed: number[] = [];
  const probeCalls: number[] = [];

  const makeHub = (index: number): HubClient => {
    const base = hub();
    return {
      ...base,
      probe: async () => {
        probeCalls.push(index);
        const handler = probes.shift();
        return handler ? handler() : true;
      },
      close() {
        closed.push(index);
        base.close();
      },
    };
  };

  let opened = 0;
  const io = services();
  io.open = vi.fn(async () => {
    opened += 1;
    return makeHub(opened);
  });

  const app = new DesktopWorkspace(dir, p, io, vi.fn());
  onTestFinished(() => app.close());
  app.start();

  await vi.waitFor(() => expect(app.currentView().hubStatus).toBe("connected"));
  expect(io.open).toHaveBeenCalledTimes(1);

  // 1. Healthy Hub + rapid concurrent network events -> single in-flight probe, socket reused.
  let finishHealthyProbe: ((ok: boolean) => void) | undefined;
  probes.push(
    () =>
      new Promise<boolean>((resolve) => {
        finishHealthyProbe = resolve;
      }),
  );
  app.connectionEvent("network");
  app.connectionEvent("network");
  await vi.waitFor(() => expect(probeCalls).toEqual([1]));
  expect(finishHealthyProbe).toBeDefined();
  finishHealthyProbe?.(true);
  await new Promise((resolve) => setTimeout(resolve, 10));

  expect(probeCalls).toEqual([1]);
  expect(closed).toEqual([]);
  expect(io.open).toHaveBeenCalledTimes(1);
  expect(app.currentView().hubStatus).toBe("connected");

  // 2. Suspend then wake ("network") on a dead Hub -> closes dead socket and immediately reconnects.
  probes.push(async () => false);
  app.connectionEvent("suspended");
  app.connectionEvent("network");

  await vi.waitFor(() => expect(io.open).toHaveBeenCalledTimes(2));
  expect(probeCalls).toEqual([1, 1]);
  expect(closed).toEqual([1]);
  await vi.waitFor(() => expect(app.currentView().hubStatus).toBe("connected"));
});

test("reads a saved page from Hub while the execution machine is offline and rejects stale routes", async ({
  onTestFinished,
}) => {
  const { app, navigate, service, connections } = await navigationFixture(onTestFinished);
  const opened = await navigate("other");
  const target = {
    sessionId: "other",
    targetKey: opened.targetKey ?? "",
    scope: "session",
    kind: "snapshot" as const,
    snapshotId: "d".repeat(64),
  };
  const payload = { title: "历史", html: "<b>完成</b>" };
  const data = Buffer.from(JSON.stringify(payload));
  const request = vi.fn(async () => ({
    sessionId: "other",
    snapshotId: target.snapshotId,
    offset: 0,
    size: data.length,
    data: data.toString("base64"),
  }));
  Object.assign(service, { services: { request, connected: true } });
  connections.get("other")?.close();
  expect(app.currentView().connected).toBe(false);
  await expect(app.files(target)).resolves.toEqual({ kind: "html", payload });
  expect(request).toHaveBeenCalledWith("hub.machine.proxy", {
    machineId: "other",
    method: "html.snapshot.chunk",
    params: { sessionId: "other", snapshotId: target.snapshotId, offset: 0 },
  });
  await expect(app.files({ ...target, sessionId: "mac" })).rejects.toThrow();
  await navigate("mac");
  await expect(app.files(target)).rejects.toThrow();
  expect(request).toHaveBeenCalledOnce();
});
