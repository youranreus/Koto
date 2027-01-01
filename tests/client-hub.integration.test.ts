import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { StatusDenied } from "../apps/desktop/src/access.ts";
import { closedFiles } from "../apps/desktop/src/file-tabs.ts";
import type { WorkspaceLayout } from "../apps/desktop/src/layout.ts";
import { LocalDesktop } from "../apps/desktop/src/local.ts";
import { DesktopProfile } from "../apps/desktop/src/profile.ts";
import { terminalAction } from "../apps/desktop/src/terminal-actions.ts";
import { DesktopWorkspace } from "../apps/desktop/src/workspace.ts";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import { HubStore } from "../apps/hub/src/store.ts";
import { MachineDaemon } from "../apps/machine/src/daemon.ts";
import type { HarnessAdapter } from "../apps/machine/src/harness/adapter.ts";
import { createDefaultCodexCapabilities } from "../apps/machine/src/harness/codex-adapter.ts";
import { enrollMachineWithHub } from "../apps/machine/src/hub-credentials.ts";
import { AttachmentVault } from "../packages/client-core/src/attachments.ts";
import { connectHub, enrollHub } from "../packages/client-core/src/hub.ts";
import {
  connectLoopback,
  DualClient,
  FileLocalStorage,
  LocalClient,
} from "../packages/client-core/src/index.ts";
import {
  jsonObjectSchema,
  projectListResultSchema,
  type ResFrame,
  sessionCreateResultSchema,
  sessionSnapshotSchema,
} from "../packages/protocol/src/index.ts";
import {
  StreamMux,
  sessionChannel,
  WssOutboundAdapter,
  WssServerAdapter,
} from "../packages/transport/src/index.ts";
import { runtimeScenario } from "./fixtures/runtime-ui.ts";

const options = { allowInsecureLoopback: true };
const cleanup: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of cleanup.splice(0).reverse()) await stop();
});
async function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "koto-hub-client-")));
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }));
  const server = new HubDaemon({
    dataDir: join(dir, "hub"),
    host: "127.0.0.1",
    port: 0,
    drainTimeoutMs: 1000,
  });
  await server.start();
  cleanup.push(() => server.shutdown({ drainTimeoutMs: 1000 }));
  const enrollUri = server.issueLocalEnrollCode({ role: "client" }).enrollUri;
  return { dir, server, enrollUri };
}
it("requires explicit client pairing and binds a saved credential to its original secure endpoint", async () => {
  const { server, enrollUri } = await setup();
  await expect(
    enrollHub(server.issueLocalEnrollCode({ role: "machine" }).enrollUri, "test", options),
  ).rejects.toThrow();
  await expect(enrollHub(enrollUri, "test")).rejects.toThrow();
  const credentials = await enrollHub(enrollUri, "test", options);
  expect(credentials.role).toBe("client");
  await expect(enrollHub(enrollUri, "test", options)).rejects.toThrow();
  await expect(connectHub(credentials)).rejects.toThrow();
  await expect(
    connectHub({ ...credentials, wsUrl: "wss://example.invalid/ws" }, options),
  ).rejects.toThrow();
  await expect(connectHub({ ...credentials, hubId: "wrong" }, options)).rejects.toThrow();
  const client = await connectHub(credentials, options);
  cleanup.push(() => client.close());
  expect(client.directory().hub.hubId).toBe(credentials.hubId);
  expect(client.directory().machines).toEqual([]);
});

it("rejects a different protocol major before subscription", async () => {
  const credential = crypto.randomUUID();
  const server = new WssServerAdapter({
    auth: { token: credential },
    handshake: { role: "hub", protocolVersion: 2, epochId: "future", allowedPeerRoles: ["client"] },
  });
  const { url, port } = await server.listen();
  cleanup.push(() => server.close());
  await expect(
    connectHub(
      {
        credential,
        deviceId: "temporary",
        role: "client",
        hubId: "hub",
        epochId: "future",
        hubUrl: `http://127.0.0.1:${port}`,
        wsUrl: url,
        enrolledAt: new Date().toISOString(),
      },
      options,
    ),
  ).rejects.toMatchObject({ code: "protocol_incompatible", retryable: false });
});

async function attach(server: HubDaemon, dir: string, label: string, adapter?: HarnessAdapter) {
  const baseDir = join(dir, label);
  const { machineId } = await enrollMachineWithHub({
    baseDir,
    enrollUri: server.issueLocalEnrollCode({ role: "machine" }).enrollUri,
    deviceName: label,
  });
  const machine = new MachineDaemon({
    baseDir,
    port: 0,
    autoProbeHarnessesOnStart: false,
    shell: "/bin/sh",
    shellCapturer: async () => ({ HOME: baseDir }),
    ...(adapter ? { harnessAdapters: new Map([[adapter.harnessId, adapter]]) } : {}),
  });
  const discovery = await machine.start();
  cleanup.push(() => machine.shutdown({ drainTimeoutMs: 1000 }));
  await machine.waitForHubSynced(5000);
  const local = await connectLoopback(discovery);
  cleanup.push(() => local.close());
  const project = join(dir, `${label}-repo`);
  mkdirSync(project);
  await local.request("project.register", { rootPath: project }, crypto.randomUUID());
  return { machineId, machine, project, local, discovery };
}
it("isolates local identity on initial and live directories and revokes only an offline target", async () => {
  const { server, enrollUri, dir } = await setup();
  const a = await attach(server, dir, "a");
  const credentials = await enrollHub(enrollUri, "test", options);
  const local = new LocalClient({ storage: new FileLocalStorage(join(dir, "local-profile")) });
  const routes = new DualClient({
    mode: "dual",
    local,
    remote: (_hubId, machineId) =>
      new LocalClient({ storage: new FileLocalStorage(join(dir, `remote-${machineId}`)) }),
  });
  cleanup.push(() => routes.disconnect());
  await routes.connectLocal(a.local);
  let hub: Awaited<ReturnType<typeof connectHub>> | undefined;
  await routes.connectHub(credentials.hubId, async () => {
    hub = await connectHub(credentials, options);
    return hub;
  });
  if (!hub) throw Error("missing hub");
  expect(hub.directory().excludedMachineIds).toBeUndefined();
  expect(hub.directory().machines.map((m) => m.machineId)).toEqual([a.machineId]);
  expect(routes.snapshot().machines).toMatchObject([
    { machineId: a.machineId, local: true, hubPresence: "online", connected: true },
  ]);
  expect(routes.connection(a.machineId)).toBeUndefined();
  const b = await attach(server, dir, "b");
  await expect
    .poll(() => routes.snapshot().machines.map((m) => m.machineId))
    .toEqual([a.machineId, b.machineId]);
  await expect
    .poll(() =>
      routes
        .select(b.machineId)
        .snapshot()
        .projects.map((p) => p.rootPath),
    )
    .toEqual([b.project]);
  const client = routes.connection(b.machineId);
  if (!client) throw Error("missing remote connection");
  expect(await client.request("project.list", {})).toMatchObject({
    projects: [{ rootPath: b.project }],
  });
  await expect(client.request("project.list", { machineId: a.machineId })).rejects.toThrow();
  await b.machine.shutdown({ drainTimeoutMs: 1000 });
  await expect.poll(() => client.connected).toBe(false);
  await expect(client.request("project.list", {})).rejects.toThrow();
  expect(() => hub?.remoteConnection(b.machineId)).toThrow();
  expect(routes.connection(b.machineId)).toBeUndefined();
  expect(a.local.connected).toBe(true);
});

it("applies live and replayed full directory events and reloads on resync_required", async () => {
  const { server, dir, enrollUri } = await setup();
  const b = await attach(server, dir, "replay");
  const auth = await enrollHub(enrollUri, "test", options);
  const subscribe = vi.spyOn(StreamMux.prototype, "subscribe");
  cleanup.push(() => subscribe.mockRestore());
  const first = await connectHub(auth, options);
  cleanup.push(() => first.close());
  const machine = first.directory().machines.find((m) => m.machineId === b.machineId);
  if (!machine) throw Error("missing machine");
  const change = (name: string, machineId = b.machineId) =>
    server.publishEvent(
      "machine.status_changed",
      jsonObjectSchema.parse({ machine: { ...machine, machineId, name } }),
      { machineId },
    );
  change("live");
  await expect.poll(() => first.directory().machines[0]?.name).toBe("live");
  const cursor = first.directory().hubSeq;
  first.close();
  change("other", "direct");
  change("replayed");
  const second = await connectHub(auth, options);
  cleanup.push(() => second.close());
  expect(subscribe.mock.calls.at(-1)?.[0]).toMatchObject({
    epochId: first.directory().epochId,
    afterSeq: cursor,
  });
  expect(subscribe.mock.calls.at(-1)?.[0].excludeMachineIds).toBeUndefined();
  expect(second.directory().machines.find((m) => m.machineId === b.machineId)?.name).toBe(
    "replayed",
  );
  expect(second.directory().machines.find((m) => m.machineId === "direct")?.name).toBe("other");
  change("local", "direct");
  change("after replay");
  await expect
    .poll(() => second.directory().machines.find((m) => m.machineId === b.machineId)?.name)
    .toBe("after replay");
  second.close();
  const unchanged = await connectHub(auth, options);
  cleanup.push(() => unchanged.close());
  expect(unchanged.directory().machines.find((m) => m.machineId === b.machineId)?.name).toBe(
    "after replay",
  );
  server.publishEvent("sync.resync_required", {});
  await expect
    .poll(() => unchanged.directory().machines.map((m) => m.name))
    .toEqual([machine.name]);
  unchanged.close();
  const fresh = await connectHub({ ...auth }, options);
  cleanup.push(() => fresh.close());
  expect(subscribe.mock.calls.at(-1)?.[0].afterSeq).toBeUndefined();
  expect(fresh.directory().machines.map((m) => m.name)).toEqual([machine.name]);
});

it("discards a reconnect cursor after a Hub restore rotates the epoch", async () => {
  const { server, dir, enrollUri } = await setup();
  const auth = await enrollHub(enrollUri, "test", options);
  const before = await connectHub(auth, options);
  const old = before.directory();
  before.close();
  await server.shutdown({ drainTimeoutMs: 1000 });
  const dataDir = join(dir, "hub");
  const store = new HubStore({ dbPath: join(dataDir, "hub.db") });
  const epoch = store.rotateEpoch();
  store.close();
  const restored = new HubDaemon({
    dataDir,
    host: "127.0.0.1",
    port: Number(new URL(auth.hubUrl).port),
  });
  await restored.start();
  cleanup.push(() => restored.shutdown({ drainTimeoutMs: 1000 }));
  const subscribe = vi.spyOn(StreamMux.prototype, "subscribe");
  cleanup.push(() => subscribe.mockRestore());
  const after = await connectHub(auth, options);
  cleanup.push(() => after.close());
  expect(subscribe.mock.calls.at(-1)?.[0].afterSeq).toBeUndefined();
  expect(after.directory().epochId).toBe(epoch);
  expect(after.directory().hubSeq).toBeLessThan(old.hubSeq);
});

it.each(["other", "same"])(
  "refreshes idle A after a lost update followed by a newer %s-session event",
  async (source) => {
    const { server, dir, enrollUri } = await setup();
    const auth = await enrollHub(enrollUri, "test", options);
    const { b, create, a } = await sessionFixture(server, dir);
    const other = await create("B");
    const hub = await connectHub(auth, { ...options, refreshMs: 15 });
    cleanup.push(() => hub.close());
    await expect.poll(() => hub.directory().sessions?.length).toBe(2);
    const remote = hub.remoteConnection(b.machineId);
    const titles: string[] = [];
    const stop = await remote.subscribe(
      a,
      () => {},
      (snapshot) => {
        titles.push(snapshot.session.title);
      },
    );
    cleanup.push(stop);
    expect(titles).toEqual(["A"]);
    // Drop only the first outbound notification. Hub persists it and must
    // replay it when the next live frame exposes the gap.
    const epoch = hub.directory().epochId;
    const send = StreamMux.prototype.sendEvent;
    const delivered: number[] = [];
    let lost: number | undefined;
    const events = vi.spyOn(StreamMux.prototype, "sendEvent").mockImplementation(async function (
      this: StreamMux,
      frame,
    ) {
      if (frame.epochId === epoch && frame.event === "session.updated") {
        if (lost === undefined) {
          lost = frame.seq;
          return;
        }
        delivered.push(frame.seq);
      }
      return send.call(this, frame);
    });
    const requests = vi.spyOn(StreamMux.prototype, "request");
    cleanup.push(() => {
      events.mockRestore();
      requests.mockRestore();
    });
    const rename = (sessionId: string, title: string) =>
      b.local.request("session.rename", { sessionId, title }, crypto.randomUUID());
    await rename(a, "A1");
    await expect.poll(() => lost).toBeDefined();
    await rename(source === "same" ? a : other, "latest");
    await expect.poll(() => delivered).toEqual([Number(lost) + 1, lost, Number(lost) + 1]);
    const expected = source === "same" ? "latest" : "A1";
    await expect
      .poll(() => hub.directory().sessions?.find((s) => s.sessionId === a)?.title)
      .toBe(expected);
    const reads = () =>
      requests.mock.calls.filter(
        ([method, params]) =>
          method === "hub.machine.proxy" && params?.method === "session.snapshot",
      ).length;
    await expect.poll(reads).toBe(1);
    await expect.poll(() => titles).toEqual(["A", expected]);
    expect(reads()).toBe(1);
  },
);

it("pairs a pure remote client, replays the active draft and sends Hub attachments to one Machine", async () => {
  const { server, enrollUri, dir } = await setup();
  const credential = await enrollHub(enrollUri, "test", options);
  const finish = Promise.withResolvers<void>();
  const pasted = "消息".repeat(6000);
  const push = Promise.withResolvers<(text: string) => void>();
  let cwd = "";
  const commands: string[] = [];
  let attachment: string | undefined;
  const adapter: HarnessAdapter = {
    harnessId: "codex",
    getDefaultCapabilities: createDefaultCodexCapabilities,
    async createSession(input) {
      cwd = input.cwd;
      return {
        harnessId: "codex",
        harnessSessionId: "test",
        capabilities: createDefaultCodexCapabilities(),
      };
    },
    async resumeSession() {
      throw Error("unexpected resume");
    },
    async prompt(input, cb) {
      commands.push(input.prompt);
      if (commands.length === 1) {
        const path = input.attachments?.[0]?.filePath;
        attachment = path ? readFileSync(path, "utf8") : undefined;
        writeFileSync(join(cwd, "changed.txt"), input.prompt, { flag: "wx" });
        cb.onTextDelta("working");
        push.resolve((text) => cb.onTextDelta(text));
        await finish.promise;
      }
      cb.onTextDelta("completed");
      return { stopReason: "end_turn" };
    },
    async cancel() {
      finish.resolve();
    },
    async unloadSession() {},
    isSessionLoaded() {
      return !!cwd;
    },
    async dispose() {
      finish.resolve();
    },
  };
  const b = await attach(server, dir, "remote", adapter);
  cleanup.push(() => finish.resolve());
  const client = await connectHub(credential, { ...options, refreshMs: 15 });
  cleanup.push(() => client.close());
  const machine = client.remoteConnection(b.machineId);
  const first = new LocalClient({ storage: new FileLocalStorage(join(dir, "profile")) });
  await first.connect(machine);
  const project = first.snapshot().projects[0];
  if (!project) throw Error("missing test project");
  let published = 0;
  first.subscribe((snapshot) => {
    published = snapshot.events.filter((e) => e.event === "session.assistant_message").length;
  });
  first.selectProject(project.projectId);
  first.saveDraft({ projectId: project.projectId, prompt: "first", pastedTexts: [pasted] });
  await expect.poll(() => first.snapshot().attachmentUploads?.["paste-0"]).toBe("ready");
  const session = await first.createSession({ harnessId: "codex", prompt: "first" }, [pasted]);
  expect(first.snapshot().detail).toBe("ready");
  await expect.poll(() => first.snapshot().draft?.text).toBe("working");
  expect(attachment).toBe(pasted);
  expect(readFileSync(join(b.project, "changed.txt"), "utf8")).toBe("first");
  // A held metadata refresh must not stall the active stream or rewind it after completion.
  const request = StreamMux.prototype.request;
  const held = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  let hold = false;
  let snapshots = 0;
  const wire = vi.spyOn(StreamMux.prototype, "request").mockImplementation(async function (
    this: StreamMux,
    method,
    params,
    options,
  ) {
    const result = await request.call(this, method, params, options);
    if (method === "hub.machine.proxy" && params?.method === "session.snapshot") {
      snapshots++;
      if (hold) {
        hold = false;
        held.resolve();
        await release.promise;
      }
    }
    return result;
  });
  cleanup.push(() => {
    release.resolve();
    wire.mockRestore();
  });
  await new Promise((resolve) => setTimeout(resolve, 350));
  expect(snapshots).toBeLessThan(10);
  await expect
    .poll(
      () =>
        client.directory().sessions?.find((s) => s.sessionId === session.sessionId)?.activeTurnId,
    )
    .toBeTruthy();
  hold = true;
  await b.local.request(
    "session.rename",
    { sessionId: session.sessionId, title: "renamed" },
    crypto.randomUUID(),
  );
  await held.promise;
  (await push.promise)(" streaming");
  await expect
    .poll(() => first.snapshot().draft?.text, { timeout: 1000 })
    .toBe("working streaming");
  const before = snapshots;
  finish.resolve();
  await expect
    .poll(
      () =>
        client.directory().sessions?.find((s) => s.sessionId === session.sessionId)?.activeTurnId,
    )
    .toBeUndefined();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(snapshots).toBe(before);
  release.resolve();
  await expect.poll(() => published).toBe(1);
  await expect.poll(() => snapshots).toBe(before + 1);
  expect(first.snapshot().draft).toBeUndefined();
  wire.mockRestore();
  await first.promptSession({ sessionId: session.sessionId, prompt: "next" });
  await expect.poll(() => published).toBe(2);
  client.close();
  await expect.poll(() => first.snapshot().connected).toBe(false);
  const next = await connectHub(credential, options);
  cleanup.push(() => next.close());
  const reopened = new LocalClient({ storage: new FileLocalStorage(join(dir, "profile")) });
  const draft = {
    sessionId: session.sessionId,
    projectId: project.projectId,
    prompt: "offline follow-up",
  };
  expect(reopened.snapshot().connected).toBe(false);
  expect(
    reopened.snapshot().events.filter((e) => e.event === "session.assistant_message"),
  ).toHaveLength(2);
  reopened.saveDraft(draft);
  await expect(reopened.promptSession(draft)).rejects.toThrow();
  await reopened.connect(next.remoteConnection(b.machineId));
  expect(reopened.snapshot().composer).toEqual(draft);
  expect(
    reopened.snapshot().events.filter((e) => e.event === "session.assistant_message"),
  ).toHaveLength(2);
  expect(commands).toEqual(["first", "next"]);
});

it("keeps the other machine writable when either half of a live dual connection drops", async () => {
  const { server, dir, enrollUri } = await setup();
  const a = await attach(server, dir, "direct");
  const b = await attach(server, dir, "indirect");
  const credentials = await enrollHub(enrollUri, "client", options);
  const local = new LocalClient({ storage: new FileLocalStorage(join(dir, "direct-client")) });
  const routes = new DualClient({
    mode: "dual",
    local,
    remote: () => new LocalClient({ storage: new FileLocalStorage(join(dir, "remote-client")) }),
  });
  cleanup.push(() => routes.disconnect());
  let subscriptions = 0;
  const login = async () => {
    subscriptions++;
    const hub = await connectHub(credentials, options);
    expect(hub.directory().excludedMachineIds).toBeUndefined();
    expect(
      hub
        .directory()
        .machines.map((m) => m.machineId)
        .sort(),
    ).toEqual([a.machineId, b.machineId].sort());
    return hub;
  };
  await routes.connectHub(credentials.hubId, login);
  expect(subscriptions).toBe(0);
  await routes.connectLocal(a.local);
  await expect.poll(() => routes.snapshot().hubConnected).toBe(true);
  await expect
    .poll(() => routes.snapshot().machines)
    .toMatchObject([
      { local: true, hubPresence: "online", name: a.local.machineName, connected: true },
      { local: false, hubPresence: "online", connected: true },
    ]);
  expect(routes.connection(a.machineId)).toBeUndefined();
  expect(routes.connection(b.machineId)?.connected).toBe(true);
  const remote = routes.select(b.machineId);
  expect(remote.snapshot().projects.map((p) => p.rootPath)).toEqual([b.project]);
  const target = { machineId: b.machineId, targetKey: "indirect" };
  const { machine, projects } = await remote.projectSettings(
    { ...target, kind: "read" },
    () => true,
  );
  const project = projects[0];
  if (!project) throw Error("missing project");
  await remote.projectSettings(
    {
      ...target,
      kind: "edit",
      epochId: machine.epochId,
      projectId: project.projectId,
      rootPath: project.rootPath,
      updatedAt: project.updatedAt,
      projectInstructions: "  remote rules  ",
      worktreeSetupCommand: "",
      allowMainWorkspaceDispatch: false,
    },
    () => true,
  );
  expect(await b.local.request("project.list", {})).toMatchObject({
    projects: [{ projectInstructions: "  remote rules  " }],
  });
  expect(JSON.stringify(await a.local.request("project.list", {}))).not.toContain("remote rules");
  expect(routes.select(a.machineId)).toBe(local);
  expect(
    routes
      .select(a.machineId)
      .snapshot()
      .projects.map((p) => p.rootPath),
  ).toEqual([a.project]);
  a.local.close();
  await expect.poll(() => local.snapshot().connected).toBe(false);
  expect(routes.connection(a.machineId)).toBeUndefined();
  await expect(local.registerProject(join(dir, "offline-local"))).rejects.toThrow();
  const second = join(dir, "second-project");
  mkdirSync(second);
  expect((await remote.registerProject(second)).machineId).toBe(b.machineId);
  await routes.connectLocal(await connectLoopback(a.discovery));
  routes.disconnectHub();
  expect(remote.snapshot().connected).toBe(false);
  expect(routes.connection(b.machineId)).toBeUndefined();
  await expect(remote.registerProject(second)).rejects.toThrow();
  const localPath = join(dir, "direct-project");
  mkdirSync(localPath);
  expect((await local.registerProject(localPath)).machineId).toBe(a.machineId);
});

it("routes desktop pairing, first sends and follow-ups, retaining offline history after credential rejection", async () => {
  const { server, dir, enrollUri } = await setup();
  const prompts: string[] = [];
  let cwd: string | undefined;
  const remote = await attach(server, dir, "isolated", {
    harnessId: "codex",
    getDefaultCapabilities: createDefaultCodexCapabilities,
    async probe() {
      return {
        status: "ready",
        models: [{ id: "fixture", name: "Fixture", supportedThinkingLevels: [] }],
        capabilities: createDefaultCodexCapabilities(),
      };
    },
    async createSession(input) {
      cwd = input.cwd;
      return {
        harnessId: "codex",
        harnessSessionId: "test",
        capabilities: createDefaultCodexCapabilities(),
      };
    },
    async resumeSession() {
      throw Error("unexpected resume");
    },
    async prompt({ prompt }, cb) {
      prompts.push(prompt);
      cb.onTextDelta(`response-${prompt}`);
      return { stopReason: "end_turn" };
    },
    async cancel() {},
    async unloadSession() {},
    isSessionLoaded() {
      return !!cwd;
    },
    async dispose() {},
  });
  await remote.machine.getHarnessCatalogManager().refreshCatalog(["codex"]);
  const root = join(dir, "test-profile");
  mkdirSync(root, { mode: 0o700 });
  let key = "";
  const profile = () =>
    new DesktopProfile(join(root, "connections"), {
      isEncryptionAvailable: () => true,
      encryptString: (value) => {
        key = value;
        return Buffer.from("sealed");
      },
      decryptString: () => key,
    });
  let localAttempts = 0;
  let invalid = false;
  let confirmed = false;
  const launch = () => {
    const app = new DesktopWorkspace(
      root,
      profile(),
      {
        connect: async () => {
          localAttempts++;
          throw Error("local not permitted");
        },
        pick: async () => {
          throw Error("pick not permitted");
        },
        // Production requires HTTPS. Inject only the loopback transport at the I/O boundary.
        clipboard: () => "koto://enroll?hub=https%3A%2F%2Fhub.example&code=temporary&role=client",
        confirm: (origin) => {
          confirmed = origin === "https://hub.example";
          return confirmed;
        },
        enroll: async () => {
          if (!confirmed) throw Error("not confirmed");
          return enrollHub(enrollUri, "test", options);
        },
        open: (auth) =>
          connectHub(invalid ? { ...auth, credential: crypto.randomUUID() } : auth, options),
      },
      () => {},
    );
    cleanup.push(() => app.close());
    app.start();
    return app;
  };
  const app = launch();
  const read = () => app.run({ kind: "read" });
  const mode = await app.run({
    kind: "mode",
    mode: "remote",
    targetKey: (await read()).targetKey ?? "",
  });
  const paired = await app.run({ kind: "pair", targetKey: mode.targetKey ?? "" });
  expect(paired).toMatchObject({
    connected: true,
    machineId: remote.machineId,
    hubStatus: "connected",
  });
  expect(JSON.stringify(paired)).not.toContain(profile().credentials?.credential);
  const projectId = paired.projects.find((p) => p.path === remote.project)?.id;
  if (!projectId || !paired.targetKey) throw Error("missing remote project");
  const targetKey = paired.targetKey;
  await app.run({ kind: "select", projectId, targetKey });
  await expect
    .poll(async () =>
      (await read()).harnesses.some(
        (h) => h.id === "codex" && h.models.some((m) => m.id === "fixture"),
      ),
    )
    .toBe(true);
  const sent = await app.run({
    kind: "send",
    projectId,
    targetKey,
    harnessId: "codex",
    model: "fixture",
    prompt: "first",
  });
  expect(sent.error).toBeUndefined();
  expect(sent.pending).toBe(true);
  await expect.poll(async () => (await read()).sessionId).toBeTruthy();
  const sessionId = (await read()).sessionId;
  if (!sessionId) throw Error("missing session");
  await expect
    .poll(async () => {
      const current = await read();
      return current.detail === "ready" && !current.turnActive;
    })
    .toBe(true);
  const scope = (await read()).workbench?.scope;
  if (!scope) throw Error("missing workspace");
  const service = app.devService({ targetKey, sessionId, scope }, "http://localhost:3000/");
  expect(() =>
    app.devService({ targetKey, sessionId, scope: "other" }, "http://localhost:3000/"),
  ).toThrow();
  expect(service.current).not.toThrow();
  const prompted = await app.run({ kind: "prompt", targetKey, sessionId, prompt: "next" });
  expect(prompted.error).toBeUndefined();
  await expect
    .poll(async () =>
      (await read()).rows.filter((row) => row.kind === "assistant").map((row) => row.text),
    )
    .toEqual(["response-first", "response-next"]);
  expect(cwd).toBe(remote.project);
  app.close();
  const online = launch();
  await expect.poll(async () => (await online.run({ kind: "read" })).connected).toBe(true);
  await expect.poll(async () => (await online.run({ kind: "read" })).detail).toBe("ready");
  online.close();
  invalid = true;
  const offline = launch();
  await expect.poll(async () => (await offline.run({ kind: "read" })).hubStatus).toBe("reconnect");
  const cached = await offline.run({ kind: "read" });
  expect(cached.connected).toBe(false);
  expect(cached.rows.filter((row) => row.kind === "assistant")).toHaveLength(2);
  const edited = await offline.run({
    kind: "draft",
    projectId,
    sessionId,
    targetKey: cached.targetKey ?? "",
    prompt: "offline",
  });
  expect(edited.composer?.prompt).toBe("offline");
  expect(prompts).toEqual(["first", "next"]);
  expect(localAttempts).toBe(0);
});

it("round-trips clipboard bytes over the paired Hub and rejects a closed target", async () => {
  const { server, dir, enrollUri } = await setup();
  const remote = await attach(server, dir, "attachments");
  const credentials = await enrollHub(enrollUri, "test", options);
  const hub = await connectHub(credentials, options);
  cleanup.push(() => hub.close());
  const connection = hub.remoteConnection(remote.machineId);
  const vault = new AttachmentVault(join(dir, "vault"));
  const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 255]);
  const ref = vault.importBytes({
    filename: "截图.png",
    mimeType: "image/png",
    source: "paste_image",
    bytes,
  });
  const [id] = await vault.upload(connection, [ref], () => true);
  const response = await fetch(new URL(`/api/v1/attachments/${id}`, credentials.hubUrl), {
    headers: { Authorization: `Bearer ${credentials.credential}` },
  });
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  connection.close();
  await expect(vault.upload(connection, [ref], () => true)).rejects.toThrow();
});

async function pairedApproval(mode: "allow" | "decline" | "stop") {
  const { server, dir, enrollUri } = await setup();
  const scenario = runtimeScenario(mode, join(dir, "approval-repo"), async () => {});
  const { machineId, local } = await attach(server, dir, "approval", {
    harnessId: "codex",
    getDefaultCapabilities: createDefaultCodexCapabilities,
    async createSession() {
      return {
        harnessId: "codex",
        harnessSessionId: "approval",
        capabilities: createDefaultCodexCapabilities(),
      };
    },
    async resumeSession() {
      throw Error("unexpected resume");
    },
    prompt: scenario.prompt,
    async cancel() {
      scenario.cancel();
    },
    async unloadSession() {},
    isSessionLoaded() {
      return true;
    },
    async dispose() {},
  });
  scenario.connect(local);
  const storage = new FileLocalStorage(join(dir, "first"));
  const first = new LocalClient({ storage });
  cleanup.push(() => first.disconnect());
  await first.connect(local);
  const project = first.snapshot().projects[0];
  if (!project) throw Error("missing project");
  first.selectProject(project.projectId);
  const { sessionId } = await first.createSession({
    prompt: "edit this project",
    harnessId: "codex",
    runtimeMode: "approval-required",
  });
  await expect.poll(() => first.snapshot().runtimeRequests.length).toBe(1);
  const request = first.snapshot().runtimeRequests[0];
  if (!request) throw Error("missing permission");
  const target = { sessionId, turnId: request.turnId, requestId: request.requestId };
  // Seed only the selection. Each profile must obtain its own live approval via its transport.
  const other = new FileLocalStorage(join(dir, "second"));
  const selection = storage.load();
  if (!selection) throw Error("missing selection");
  other.save(selection);
  const second = new LocalClient({ storage: other });
  const auth = await enrollHub(enrollUri, "approval", options);
  async function connect() {
    // Delay background samples to isolate explicit result reconciliation.
    const hub = await connectHub(auth, { ...options, refreshMs: 60000 });
    cleanup.push(() => hub.close());
    const remote = hub.remoteConnection(machineId);
    await second.connect(remote);
    return remote;
  }
  const remote = await connect();
  cleanup.push(() => second.disconnect());
  expect(second.snapshot().runtimeRequests).toEqual([request]);
  return {
    first,
    second,
    target,
    local,
    remote,
    connect,
    verify: async () => {
      await expect.poll(() => first.snapshot().session?.activeTurnId).toBeUndefined();
      await scenario.verify();
    },
  };
}

it("checks Machine after a lost proxied approval receipt before allowing another vote", async () => {
  const { first, second, target, remote, connect, verify } = await pairedApproval("allow");
  const request = remote.request;
  const wire = vi.spyOn(StreamMux.prototype, "request");
  cleanup.push(() => wire.mockRestore());
  remote.request = async (method, params, id) => {
    const result = await request(method, params, id);
    if (method === "session.runtime_request.respond") throw Error("lost receipt");
    return result;
  };
  await expect(second.respondRuntime({ ...target, decision: "accept" })).rejects.toThrow(
    "lost receipt",
  );
  expect(second.snapshot().runtimeRequests).toEqual([]);
  await expect(second.respondRuntime({ ...target, decision: "decline" })).rejects.toThrow(
    "expired_request",
  );
  second.disconnect();
  await connect();
  expect(second.snapshot().runtimeRequests).toEqual([]);
  expect(first.snapshot().runtimeRequests).toEqual([]);
  expect(
    wire.mock.calls.filter(
      ([method, params]) =>
        method === "hub.machine.proxy" && params?.method === "session.runtime_request.respond",
    ),
  ).toHaveLength(1);
  await verify();
});

function approvalDesktop(client: LocalClient) {
  const desktop = new LocalDesktop(client, { pick: async () => undefined }, () => {});
  cleanup.push(() => desktop.close());
  return desktop;
}

it.each(["allow", "decline"] as const)(
  "applies the first %s exactly once in a simultaneous Hub and loopback vote",
  async (mode) => {
    const { first, second, target, local, remote, verify } = await pairedApproval(mode);
    const direct = approvalDesktop(first);
    const proxied = approvalDesktop(second);
    const delayed = mode === "allow" ? remote : local;
    const request = delayed.request;
    const release = Promise.withResolvers<void>();
    cleanup.push(() => release.resolve());
    delayed.request = async (method, params, id) => {
      if (method === "session.runtime_request.respond") await release.promise;
      return request(method, params, id);
    };
    const allow = direct.run({ kind: "answer", ...target, decision: "accept" });
    const decline = proxied.run({ kind: "answer", ...target, decision: "decline" });
    for (const app of [direct, proxied]) expect(app.view().requests).toHaveLength(1);
    const [winner, loser] = mode === "allow" ? [allow, decline] : [decline, allow];
    expect((await winner).error).toBeUndefined();
    release.resolve();
    expect(await loser).toMatchObject({ requests: [], error: "权限请求已在另一台设备处理。" });
    await verify();
    for (const app of [direct, proxied]) {
      expect(app.view().requests).toEqual([]);
      expect(app.view().rows).toContainEqual(
        expect.objectContaining({
          text: mode === "allow" ? "权限请求 · 允许本次" : "权限请求 · 拒绝",
        }),
      );
    }
  },
);

it("does not queue an offline vote or retry an expired request after a remote cancellation", async () => {
  const { first, second, remote, target, connect, verify } = await pairedApproval("stop");
  remote.close();
  const answer = { ...target, decision: "accept" } as const;
  await expect(second.respondRuntime(answer)).rejects.toThrow();
  const connected = await connect();
  expect(second.snapshot().runtimeRequests).toHaveLength(1);
  const desktop = approvalDesktop(second);
  await first.stopTurn({ sessionId: target.sessionId, turnId: target.turnId });
  expect(await desktop.run({ kind: "answer", ...answer })).toMatchObject({
    requests: [],
    error: "权限请求已取消。",
  });
  const spy = vi.spyOn(connected, "request");
  expect(await desktop.run({ kind: "answer", ...answer })).toMatchObject({
    requests: [],
    error: "权限请求已取消。",
  });
  await expect(second.respondRuntime(answer)).rejects.toThrow("expired_request");
  expect(spy).not.toHaveBeenCalled();
  await verify();
});

it("preserves long Unicode assistant names and elides oversized labels without splitting emoji", async () => {
  const { enrollUri } = await setup();
  const auth = await enrollHub(enrollUri, "test", options);
  const hub = await connectHub(auth, options);
  cleanup.push(() => hub.close());
  const original = StreamMux.prototype.request;
  let displayName = "🌟".repeat(33);
  const wire = vi.spyOn(StreamMux.prototype, "request").mockImplementation(async function (
    this: StreamMux,
    method,
    params,
    options,
  ) {
    if (method !== "mind.binding.get") return original.call(this, method, params, options);
    return { status: "offline", displayName, capabilities: [] };
  });
  cleanup.push(() => wire.mockRestore());
  const read = () => new Promise<string | undefined>((resolve) => hub.onAssistantName?.(resolve));
  expect(await read()).toBe(displayName);
  displayName = "🌟".repeat(5000);
  expect(await read()).toBe(`${"🌟".repeat(4095)}…`);
});

it.each(["loopback", "hub"])(
  "manages a coding session with the same lifecycle on %s",
  async (route) => {
    const { server, enrollUri, dir } = await setup();
    const credential = await enrollHub(enrollUri, "test", options);
    const prompts: string[] = [];
    const target = await attach(server, dir, "target", codingHarness(prompts));
    const hub = await connectHub(credential, { ...options, refreshMs: 15 });
    cleanup.push(() => hub.close());
    const client = new LocalClient({ storage: new FileLocalStorage(join(dir, "profile")) });
    cleanup.push(() => client.disconnect());
    await client.connect(route === "hub" ? hub.remoteConnection(target.machineId) : target.local);
    const projectId = client.snapshot().projects[0]?.projectId;
    if (!projectId) throw Error("missing project");
    client.startSession(projectId);
    writeFileSync(join(target.project, "composer.ts"), "temporary");
    expect(await client.complete({ projectId, kind: "file", query: "composer" })).toContainEqual({
      label: "composer.ts",
      detail: "composer.ts",
      token: "[composer.ts](composer.ts)",
      kind: "file",
      path: "composer.ts",
    });
    expect(await client.requestWorkspaceOptions(projectId)).toMatchObject({
      branches: { isGitRepository: false },
      worktrees: [],
    });
    const { sessionId } = await client.createSession({ harnessId: "codex", prompt: "first" });
    await vi.waitFor(() => expect(client.snapshot().session?.status).toBe("idle"));
    expect((await client.requestSessions()).map((s) => s.sessionId)).toEqual([sessionId]);
    await client.renameSession(sessionId, "named");
    expect(client.snapshot().session?.title).toBe("named");
    await client.updateStrategy({ sessionId, runtimeMode: "approval-required" });
    await client.settleSession(sessionId);
    expect(client.snapshot().session?.status).toBe("settled");
    await client.reopenSession(sessionId);
    expect(client.snapshot().session?.status).toBe("idle");
    await client.settleSession(sessionId);
    await client.promptSession({ sessionId, prompt: "second" });
    await vi.waitFor(() => expect(client.snapshot().session?.status).toBe("idle"));
    expect(prompts).toEqual(["first", "second"]);
    await expect(
      client.deleteSession(sessionId, { confirmed: true, confirmedWorktreeId: "wrong" }),
    ).rejects.toThrow();
    await client.deleteSession(sessionId, { confirmed: true });
    expect(client.snapshot().session).toBeUndefined();
    expect(await client.requestSessions()).toEqual([]);
    const input = {
      harnessId: "codex",
      prompt: "worktree",
      createWorktree: { branch: "feature/test", createBranch: true, baseBranch: "main" },
    } as const;
    await expect(client.createSession(input)).rejects.toThrow();
    client.editFailed(client.snapshot().failed?.clientActionId ?? "");
    expect(client.snapshot().composer).toMatchObject(input);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: target.project, stdio: "pipe" });
    git("init", "-b", "main");
    git(
      "-c",
      "user.name=Koto",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "base",
    );
    await target.local.request(
      "project.update",
      { projectId, worktreeSetupCommand: "exit 1" },
      crypto.randomUUID(),
    );
    await expect(client.createSession(input)).rejects.toThrow();
    client.editFailed(client.snapshot().failed?.clientActionId ?? "");
    expect(client.snapshot().composer).toMatchObject(input);
    expect((await client.requestWorkspaceOptions(projectId)).worktrees).toHaveLength(0);
    const wt = await client.createSession({
      ...input,
      createWorktree: { ...input.createWorktree, runSetupCommand: false },
    });
    expect(wt.branch).toBe("feature/test");
    expect(wt.cwd).not.toBe(target.project);
    await vi.waitFor(() => expect(client.snapshot().session?.status).toBe("idle"));
    expect(
      (await client.requestWorkspaceOptions(projectId)).worktrees.map((w) => w.worktreeId),
    ).toEqual([wt.worktreeId]);
    expect(
      (
        await client.deleteSession(wt.sessionId, {
          confirmed: true,
          confirmedWorktreeId: wt.worktreeId ?? "",
        })
      ).worktreeRemoved,
    ).toBe(true);
    expect((await client.requestWorkspaceOptions(projectId)).worktrees).toHaveLength(0);
  },
);
function codingHarness(prompts: string[] = []): HarnessAdapter {
  const harness = () => ({
    harnessId: "codex" as const,
    harnessSessionId: "lifecycle",
    capabilities: createDefaultCodexCapabilities(),
  });
  return {
    harnessId: "codex",
    getDefaultCapabilities: createDefaultCodexCapabilities,
    async createSession() {
      return harness();
    },
    async resumeSession() {
      return harness();
    },
    async prompt(input, cb) {
      prompts.push(input.prompt);
      cb.onTextDelta("ok");
      return { stopReason: "end_turn" };
    },
    async cancel() {},
    async unloadSession() {},
    isSessionLoaded() {
      return true;
    },
    async dispose() {},
  };
}

it("opens dev services on direct and paired remote machines", async () => {
  const { server, enrollUri, dir } = await setup();
  const direct = await attach(server, dir, "direct", codingHarness());
  const remote = await attach(server, dir, "remote", codingHarness());
  const hub = await connectHub(await enrollHub(enrollUri, "test", options), options);
  cleanup.push(() => hub.close());
  const http = (await import("node:http"))
    .createServer((req, res) => res.end("from " + req.url))
    .listen(0, "127.0.0.1");
  await (await import("node:events")).once(http, "listening");
  cleanup.push(() => {
    http.close();
  });
  for (const machine of [direct, remote]) {
    const client = new LocalClient({
      storage: new FileLocalStorage(join(dir, machine.machineId, "profile")),
    });
    cleanup.push(() => client.disconnect());
    const connection = machine === direct ? direct.local : hub.remoteConnection(machine.machineId);
    await client.connect(connection);
    client.startSession(client.snapshot().projects[0]?.projectId ?? "");
    const { sessionId } = await client.createSession({ harnessId: "codex", prompt: "ready" });
    await vi.waitFor(() => expect(client.snapshot().session?.status).toBe("idle"));

    const url = "http://localhost:" + (http.address() as import("node:net").AddressInfo).port;
    const send = client.devService(sessionId, url);
    const { id } = await send({ op: "open" });
    if (typeof id !== "string") throw Error("Missing stream");
    await send({
      id,
      op: "write",
      data: Buffer.from("GET /hello HTTP/1.0\r\n\r\n").toString("base64"),
    });
    expect(
      Buffer.from(String((await send({ id, op: "read" })).data), "base64").toString(),
    ).toContain("from /hello");
    await send({ id, op: "close" });
    await expect(
      connection.request("dev.service", { sessionId: "missing", url, op: "open" }),
    ).rejects.toThrow();
  }
});
it("reads complete matching revisions from the selected local and remote workspaces", async () => {
  const { server, enrollUri, dir } = await setup();
  const direct = await attach(server, dir, "direct", codingHarness());
  const remote = await attach(server, dir, "remote", codingHarness());
  const hub = await connectHub(await enrollHub(enrollUri, "test", options), options);
  cleanup.push(() => hub.close());
  for (const machine of [direct, remote]) {
    const client = new LocalClient({
      storage: new FileLocalStorage(join(dir, machine.machineId, "profile")),
    });
    cleanup.push(() => client.disconnect());
    const connection = machine === direct ? direct.local : hub.remoteConnection(machine.machineId);
    await client.connect(connection);
    client.startSession(client.snapshot().projects[0]?.projectId ?? "");
    const { sessionId } = await client.createSession({ harnessId: "codex", prompt: "ready" });
    await vi.waitFor(() => expect(client.snapshot().session?.status).toBe("idle"));
    const files = client.workspaceFiles(sessionId);
    const path = "Folder/notes.md";
    mkdirSync(join(machine.project, "Folder"));
    const lines = Array.from({ length: 926 }, (_, index) => `line ${index + 1}`);
    lines[0] = `${"x".repeat(262143)}🧪${"界".repeat(1500000)}`;
    lines[400] = `CaseSensitive ${machine.machineId}`;
    const text = lines.join("\r\n");
    writeFileSync(join(machine.project, path), text);
    expect((await files.list("Folder")).entries).toEqual([{ name: "notes.md", directory: false }]);
    expect((await files.search("notes.md", "name")).matches).toEqual([{ path }]);
    expect((await files.search("folder/not", "name")).matches).toEqual([{ path }]);
    expect((await files.search("casesensitive", "text")).matches).toEqual([]);
    expect((await files.search("CaseSensitive", "text")).matches).toMatchObject([
      { path, line: 401 },
    ]);
    const doc = await files.read(path);
    if (doc.kind !== "text") throw Error("expected text");
    expect(doc.byteLength).toBe(Buffer.byteLength(text));
    expect(doc.text === text).toBe(true);
    writeFileSync(join(machine.project, path), "updated");
    await expect(files.read(path, { revision: doc.revision })).rejects.toMatchObject({
      code: "conflict",
    });
    const pending = files.read(path);
    client.startSession(client.snapshot().projects[0]?.projectId ?? "");
    await expect(pending).rejects.toThrow();
    await expect(files.list(".")).rejects.toThrow();
  }
}, 30000);

it.each(["loopback", "hub"])(
  "loads complete versioned Git patches over %s without falling back",
  async (route) => {
    const { server, enrollUri, dir } = await setup();
    const target = await attach(server, dir, route, codingHarness());
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: target.project, stdio: "pipe" });
    git("init", "-b", "main");
    const path = "notes.md";
    writeFileSync(join(target.project, path), `${"context\n".repeat(100)}old\n`);
    git("add", path);
    git("-c", "user.name=Koto", "-c", "user.email=test@example.invalid", "commit", "-m", "base");
    const hub = await connectHub(await enrollHub(enrollUri, "test", options), options);
    cleanup.push(() => hub.close());
    const client = new LocalClient({ storage: new FileLocalStorage(join(dir, "profile")) });
    cleanup.push(() => client.disconnect());
    await client.connect(
      route === "loopback" ? target.local : hub.remoteConnection(target.machineId),
    );
    client.startSession(client.snapshot().projects[0]?.projectId ?? "");
    const { sessionId } = await client.createSession({ harnessId: "codex", prompt: "ready" });
    await vi.waitFor(() => expect(client.snapshot().session?.status).toBe("idle"));
    const diff = client.workspaceDiff(sessionId);
    const text = `first\n${"🧪界".repeat(1_250_000)}\nlast\n`;
    writeFileSync(join(target.project, path), "context\n".repeat(100) + text);
    const review = await diff.summary();
    git("switch", "-c", "same-content");
    await expect(diff.patch(review, path, "all")).rejects.toThrow();
    git("switch", "main");
    const result = await diff.patch(review, path, "all", { includeContext: true });
    expect(result.truncated).toBe(false);
    expect(result.patch.endsWith(`+first\n+${text.slice(6, -5)}+last\n`)).toBe(true);
    expect(result.byteLength).toBe(Buffer.byteLength(result.patch));
    expect(result.contextPatch?.includes(" context\n".repeat(100))).toBe(true);
    writeFileSync(join(target.project, path), "changed");
    await expect(diff.patch(review, path, "all")).rejects.toThrow();
    client.startSession(client.snapshot().projects[0]?.projectId ?? "");
    await expect(diff.summary()).rejects.toThrow();
  },
  30000,
);

it("applies only confirmed versioned changes in a temporary Git workspace", async () => {
  const { server, enrollUri, dir } = await setup();
  const target = await attach(server, dir, "diff-actions", codingHarness());
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: target.project, stdio: "pipe", encoding: "utf8" }).trim();
  git("init", "-b", "main");
  git("config", "user.email", "test@example.invalid");
  git("config", "user.name", "Koto");
  const hub = await connectHub(await enrollHub(enrollUri, "test", options), options);
  cleanup.push(() => hub.close());
  const client = new LocalClient({ storage: new FileLocalStorage(join(dir, "profile")) });
  cleanup.push(() => client.disconnect());
  await client.connect(hub.remoteConnection(target.machineId));
  client.startSession(client.snapshot().projects[0]?.projectId ?? "");
  const { sessionId } = await client.createSession({ harnessId: "codex", prompt: "ready" });
  await vi.waitFor(() => expect(client.snapshot().session?.status).toBe("idle"));
  const diff = client.workspaceDiff(sessionId);
  const path = "sample.txt";
  const write = (text: string) => writeFileSync(join(target.project, path), text);
  write("first");
  const first = await diff.summary();
  expect(first.workspaceVersion).toBeTruthy();
  await expect(
    diff.fileAction(
      { ...first, files: first.files.map(({ actionVersion, ...rest }) => rest) },
      path,
      "stage",
    ),
  ).rejects.toThrow();
  await expect(diff.fileAction(first, path, "discard")).rejects.toThrow();
  const staged = await diff.fileAction(first, path, "stage");
  expect(git("show", `:${path}`)).toBe("first");
  expect((await diff.patch(staged.summary, path, "staged")).patch).toContain("+first");
  const unstaged = await diff.fileAction(staged.summary, path, "unstage");
  expect(git("ls-files")).toBe("");
  expect((await diff.patch(unstaged.summary, path, "unstaged")).patch).toContain("+first");
  write("changed after confirmation");
  await expect(
    diff.fileAction(unstaged.summary, path, "discard", { confirmDiscard: true }),
  ).rejects.toThrow();
  await expect(
    diff.commit(unstaged.summary, { message: "stale", stageAll: true, push: false }),
  ).rejects.toThrow();
  expect(git("ls-files")).toBe("");
  const committed = await diff.commit(await diff.summary(), {
    message: "initial",
    stageAll: true,
    push: false,
  });
  expect(git("rev-parse", "HEAD")).toBe(committed.commitSha);
  git("checkout", "-qb", "topic");
  write("topic");
  const branchReview = await diff.summary();
  git("checkout", "-q", "main");
  await expect(diff.fileAction(branchReview, path, "stage")).rejects.toThrow();
  expect(git("diff", "--cached", "--name-only")).toBe("");
  git("checkout", "-q", "topic");
  await expect(
    diff.commit(await diff.summary(), { message: "committed only", stageAll: true, push: true }),
  ).rejects.toThrow();
  expect(git("show", `HEAD:${path}`)).toBe("topic");
  const comparison = await diff.summary({ compare: true, baseRef: "refs/heads/main" });
  expect((await diff.patch(comparison, path, "all")).patch).toContain("+topic");
  write("keep");
  await expect(
    diff.fileAction(comparison, path, "discard", { confirmDiscard: true }),
  ).rejects.toThrow();
  await expect(
    diff.commit(comparison, { message: "no", stageAll: true, push: false }),
  ).rejects.toThrow();
  expect(readFileSync(join(target.project, path), "utf8")).toBe("keep");
  await diff.fileAction(await diff.summary(), path, "discard", { confirmDiscard: true });
  expect(readFileSync(join(target.project, path), "utf8")).toBe("topic");
  const remote = join(dir, "remote.git");
  git("init", "--bare", "-b", "main", remote);
  git("remote", "add", "origin", remote);
  write("publish to local test repository");
  const pushed = await diff.commit(await diff.summary(), {
    message: "new",
    stageAll: true,
    push: true,
  });
  expect(pushed.pushed).toBe(true);
  expect(git(`--git-dir=${remote}`, "rev-parse", "refs/heads/topic")).toBe(pushed.commitSha);
}, 30000);

it.each(["loopback", "hub"])(
  "owns independent binary terminal streams on %s",
  async (route) => {
    const { server, enrollUri, dir } = await setup();
    const target = await attach(server, dir, "pty", codingHarness());
    const hub = await connectHub(await enrollHub(enrollUri, "test", options), options);
    cleanup.push(() => hub.close());
    const dial = async () =>
      route === "hub" ? hub.remoteConnection(target.machineId) : connectLoopback(target.discovery);
    const profile = join(dir, "profile");
    const create = async () => {
      const client = new LocalClient({ storage: new FileLocalStorage(profile) });
      cleanup.push(() => client.disconnect());
      await client.connect(await dial());
      return client;
    };
    const client = await create();
    client.startSession(client.snapshot().projects[0]?.projectId ?? "");
    const { sessionId } = await client.createSession({ harnessId: "codex", prompt: "ready" });
    await vi.waitFor(() => expect(client.snapshot().session?.status).toBe("idle"));
    const terminals = client.terminals;
    const init = { cols: 80, rows: 24, runCommand: "echo start >> runs; exec /bin/sh -i" };
    if (route === "hub") {
      await expect(terminals.open(sessionId, init)).rejects.toMatchObject({ code: "forbidden" });
      await target.local.request(
        "machine.config.update",
        { allowRemoteTerminal: true },
        crypto.randomUUID(),
      );
      await vi.waitFor(() => expect(hub.directory().machines[0]?.allowRemoteTerminal).toBe(true));
    }
    const chunks: Buffer[] = [];
    const first = await terminals.open(sessionId, init);
    terminals.onData((sid, id, data) => {
      if (sid === sessionId && id === first) chunks.push(Buffer.from(data));
    });
    const second = await terminals.open(sessionId, init);
    const pids = terminals.list(sessionId).items.map((item) => item.pid);
    expect(new Set(pids).size).toBe(2);
    await expect(terminals.input("other", first, new Uint8Array([13]))).rejects.toThrow();
    await terminals.resize(sessionId, first, 109, 36);
    await terminals.input(
      sessionId,
      first,
      Buffer.from("stty size; pwd; head -c 300000 /dev/zero | tr '\\0' X; echo done\r"),
    );
    await vi.waitFor(
      () => expect(Buffer.concat(chunks).toString()).toContain(`${"X".repeat(300000)}done`),
      { timeout: 5000 },
    );
    expect(Buffer.concat(chunks).toString()).toContain("36 109");
    expect(Buffer.concat(chunks).toString()).toContain(target.project);
    terminals.layout(sessionId, { activeId: first, collapsed: true, dock: "right" });
    client.disconnect();
    expect(terminals.list(sessionId).items.map((i) => i.status)).toEqual(["offline", "offline"]);
    const next = await create();
    const restored = next.terminals;
    await vi.waitFor(() =>
      expect(restored.list(sessionId)).toMatchObject({
        activeId: first,
        collapsed: true,
        dock: "right",
        items: [
          { id: first, pid: pids[0], status: "live", cols: 109, rows: 36 },
          { id: second, pid: pids[1], status: "live" },
        ],
      }),
    );
    const out: Buffer[] = [];
    restored.onData((_sid, id, chunk) => {
      if (id === second) out.push(Buffer.from(chunk));
    });
    await restored.input(sessionId, second, Buffer.from("echo stable-$$\r"));
    await vi.waitFor(() => expect(Buffer.concat(out).toString()).toMatch(/stable-\d+/));
    expect(readFileSync(join(target.project, "runs"), "utf8")).toBe("start\nstart\n");
    await restored.close(sessionId, second);
    expect(restored.list(sessionId).items).toHaveLength(1);
    const snapshots: string[] = [];
    restored.onData((_sid, id, data, replay) => {
      if (id === first && replay) snapshots.push(Buffer.from(data).toString());
    });
    await restored.restore(sessionId, first);
    expect(snapshots[0]).toContain("done");
    await next.settleSession(sessionId);
    await vi.waitFor(() =>
      expect(restored.list(sessionId).items).toMatchObject([
        { id: first, status: "expired", recoverable: true },
      ]),
    );
    await next.reopenSession(sessionId);
    await restored.restore(sessionId, first);
    await restored.restore(sessionId, first);
    expect(snapshots[1]).toContain("上次终端已结束");
    expect(snapshots[1]).toContain("done");
    expect(readFileSync(join(target.project, "runs"), "utf8")).toBe("start\nstart\n");
  },
  20000,
);

it("attaches only to the original session and never replays an expired run", async () => {
  const { server, dir } = await setup();
  const machine = await attach(server, dir, "plain", codingHarness());
  const storage = new FileLocalStorage(join(dir, "desktop"));
  const client = new LocalClient({ storage });
  cleanup.push(() => client.disconnect());
  await client.connect(machine.local);
  const projectId = client.snapshot().projects[0]?.projectId ?? "";
  client.startSession(projectId);
  const { sessionId } = await client.createSession({ harnessId: "codex", prompt: "first" });
  await vi.waitFor(() => expect(client.snapshot().session?.status).toBe("idle"));
  const terminals = client.terminals;
  const shell = await terminals.open(sessionId, { cols: 80, rows: 30 });
  const run = await terminals.open(sessionId, {
    cols: 80,
    rows: 30,
    runCommand: "echo once >> test-runs",
  });
  await vi.waitFor(() => expect(terminals.list(sessionId).items[1]?.status).toBe("expired"));
  const saved = storage.terminals.load();
  const instanceId = saved?.panels[0]?.items[0]?.instanceId;
  expect(instanceId).toBeTruthy();
  expect(JSON.stringify(saved)).not.toContain("test-runs");
  expect(JSON.stringify(terminals.list(sessionId))).not.toContain(instanceId);
  client.startSession(projectId);
  const other = await client.createSession({ harnessId: "codex", prompt: "second" });
  await vi.waitFor(() => expect(client.snapshot().session?.status).toBe("idle"));
  await expect(terminals.input(sessionId, shell, Buffer.from("echo blocked\r"))).rejects.toThrow();
  const intruder = await connectLoopback(machine.discovery);
  cleanup.push(() => intruder.close());
  await expect(
    intruder.request("pty.attach", { sessionId: other.sessionId, instanceId }),
  ).rejects.toMatchObject({ code: "forbidden" });
  client.disconnect();
  const next = new LocalClient({ storage });
  cleanup.push(() => next.disconnect());
  await next.connect(await connectLoopback(machine.discovery));
  await vi.waitFor(() =>
    expect(next.terminals.list(sessionId).items).toMatchObject([
      { id: shell, status: "live" },
      { id: run, status: "expired" },
    ]),
  );
  expect(readFileSync(join(machine.project, "test-runs"), "utf8")).toBe("once\n");
  await next.selectSession(sessionId);
  await next.terminals.close(sessionId, shell);
  await next.terminals.close(sessionId, run);
  await vi.waitFor(() => expect(machine.machine.getPtyManager().getActivePtyCount()).toBe(0));
});

it("runs desktop actions only in authorized worktree subdirectories", async () => {
  const { server, dir } = await setup();
  const target = await attach(server, dir, "cwd", codingHarness());
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: target.project, stdio: "pipe" });
  git("init", "-b", "main");
  git(
    "-c",
    "user.name=Koto",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "--no-gpg-sign",
    "--allow-empty",
    "-m",
    "seed",
  );
  const other = join(dir, "other");
  git("worktree", "add", "--detach", other);
  symlinkSync(other, join(target.project, "escape"));
  const storage = new FileLocalStorage(join(dir, "profile"));
  const client = new LocalClient({ storage });
  cleanup.push(() => client.disconnect());
  await client.connect(target.local);
  client.startSession(client.snapshot().projects[0]?.projectId ?? "");
  const { sessionId } = await client.createSession({ harnessId: "codex", prompt: "ready" });
  await vi.waitFor(() => expect(client.snapshot().session?.status).toBe("idle"));
  const run = (directory: string) =>
    terminalAction(
      client,
      dir,
      undefined,
      {
        targetKey: target.machineId,
        sessionId,
        scope: "a".repeat(64),
        kind: "custom",
        action: { name: "test", command: "pwd -P > marker; exec /bin/sh -i", directory },
      },
      () => true,
    );
  await expect(run("escape")).rejects.toMatchObject({ code: "forbidden" });
  expect(existsSync(join(other, "marker"))).toBe(false);
  expect(client.terminals.list(sessionId).items).toHaveLength(0);
  const nested = join(target.project, "app's");
  mkdirSync(nested);
  symlinkSync(nested, join(target.project, "inside"));
  await run("./inside");
  await vi.waitFor(() => expect(readFileSync(join(nested, "marker"), "utf8")).toBe(`${nested}\n`));
  expect(storage.terminals.load()?.panels[0]?.items[0]?.cwd).toBe(nested);
  rmSync(join(target.project, "inside"));
  symlinkSync(other, join(target.project, "inside"));
  symlinkSync(".", join(target.project, "here"));
  await run("here");
  await vi.waitFor(() =>
    expect(readFileSync(join(target.project, "marker"), "utf8")).toBe(`${target.project}\n`),
  );
  const live = client.terminals
    .list(sessionId)
    .items.map(({ id, pid }) => ({ id, pid, status: "live" }));
  expect(live).toHaveLength(2);
  client.disconnect();
  const restored = new LocalClient({ storage });
  cleanup.push(() => restored.disconnect());
  await restored.connect(await connectLoopback(target.discovery));
  await vi.waitFor(() => expect(restored.terminals.list(sessionId).items).toMatchObject(live));
  for (const item of live) await restored.terminals.close(sessionId, item.id);
  await vi.waitFor(() => expect(target.machine.getPtyManager().getActivePtyCount()).toBe(0));
}, 20000);

it("keeps multibyte paste and following input ordered across the PTY byte budget", async () => {
  const { server, dir } = await setup();
  const target = await attach(server, dir, "paste", codingHarness());
  const client = new LocalClient({ storage: new FileLocalStorage(join(dir, "profile")) });
  cleanup.push(() => client.disconnect());
  await client.connect(target.local);
  client.startSession(client.snapshot().projects[0]?.projectId ?? "");
  const { sessionId } = await client.createSession({ harnessId: "codex", prompt: "ready" });
  await vi.waitFor(() => expect(client.snapshot().session?.status).toBe("idle"));
  const id = await client.terminals.open(sessionId, {
    cols: 80,
    rows: 24,
    runCommand: "stty raw -echo && touch ready && exec cat > pasted",
  });
  await vi.waitFor(() => expect(existsSync(join(target.project, "ready"))).toBe(true));
  const input = (data: string) =>
    terminalAction(
      client,
      dir,
      undefined,
      { targetKey: target.machineId, sessionId, scope: "a".repeat(64), kind: "input", id, data },
      () => true,
    );
  const boundary = `${"中".repeat(174762)}ab`;
  expect(Buffer.byteLength(boundary)).toBe(512 * 1024);
  const paste = "中".repeat(180000);
  await Promise.all([input(boundary), input(`${boundary}!`), input(paste), input("完")]);
  await vi.waitFor(
    () =>
      expect(readFileSync(join(target.project, "pasted"), "utf8")).toBe(
        `${boundary}${boundary}!${paste}完`,
      ),
    { timeout: 5000 },
  );
  await client.terminals.close(sessionId, id);
}, 20000);

it("restores pinned worktree files and review across a desktop restart without killing either PTY", async () => {
  const { server, dir, enrollUri } = await setup();
  const machine = await attach(server, dir, "restore", codingHarness());
  const { machineId, project } = machine;
  const git = (...args: string[]) => execFileSync("git", args, { cwd: project, stdio: "pipe" });
  git("init", "-b", "main");
  const path = "notes.md";
  writeFileSync(join(project, path), "main only");
  git("add", path);
  git("-c", "user.name=Koto", "-c", "user.email=test@example.invalid", "commit", "-m", "base");
  await machine.local.request(
    "machine.config.update",
    { allowRemoteTerminal: true },
    crypto.randomUUID(),
  );
  const seed = new LocalClient({ storage: new FileLocalStorage(join(dir, "seed")) });
  cleanup.push(() => seed.disconnect());
  await seed.connect(machine.local);
  const projectId = seed.snapshot().projects[0]?.projectId;
  if (!projectId) throw Error("missing project");
  const worktree = async (branch: string) => {
    seed.startSession(projectId);
    const session = await seed.createSession({
      harnessId: "codex",
      prompt: "ready",
      createWorktree: { branch, createBranch: true, baseBranch: "main" },
    });
    await vi.waitFor(() => expect(seed.snapshot().session?.status).toBe("idle"));
    writeFileSync(join(session.cwd, path), `${branch}${"\n".repeat(926)}`);
    return session;
  };
  const left = await worktree("left");
  const right = await worktree("right");
  expect(left.cwd).not.toBe(right.cwd);
  const root = join(dir, "desktop");
  let credentials = "";
  const cipher = {
    isEncryptionAvailable: () => true,
    encryptString: (text: string) => {
      credentials = text;
      return Buffer.from("test-only");
    },
    decryptString: () => credentials,
  };
  const profile = new DesktopProfile(root, cipher);
  profile.save({ mode: "remote", machines: [] });
  profile.pair(await enrollHub(enrollUri, "test", options));
  const unavailable = (): never => {
    throw Error("unexpected local access");
  };
  const chunks = new Map<string, Buffer[]>();
  function launch(failure?: "offline" | "rejected") {
    const app = new DesktopWorkspace(
      root,
      new DesktopProfile(root, cipher),
      {
        terminalData: ({ id, data }) => {
          const frames = chunks.get(id) ?? [];
          frames.push(Buffer.from(data));
          chunks.set(id, frames);
        },
        connect: unavailable,
        pick: unavailable,
        clipboard: unavailable,
        confirm: unavailable,
        enroll: unavailable,
        open: async (auth) => {
          if (failure === "offline") throw Error("offline");
          return connectHub(
            failure === "rejected" ? { ...auth, credential: crypto.randomUUID() } : auth,
            options,
          );
        },
      },
      () => {},
    );
    cleanup.push(() => app.close());
    app.start();
    return app;
  }
  const first = launch();
  await vi.waitFor(() => expect(first.currentView().connected).toBe(true));
  const sessionId = left.sessionId;
  await first.run({
    kind: "openProject",
    targetKey: first.currentView().targetKey ?? "",
    machineId,
    projectId,
    sessionId,
  });
  await vi.waitFor(() => expect(first.currentView().workbench).toBeDefined());
  const selected = first.currentView();
  if (!selected.workbench || !selected.targetKey) throw Error("missing workbench");
  const { scope } = selected.workbench;
  const target = { scope, sessionId, targetKey: selected.targetKey };
  const read = () => ({ kind: "read", readId: crypto.randomUUID(), path }) as const;
  const result = await first.files({ ...target, ...read() });
  if (result.kind !== "read") throw Error("missing file");
  expect(result.document).toMatchObject({ text: `left${"\n".repeat(926)}` });
  const { revision } = result.document;
  const summary = await first.diff({ ...target, kind: "summary" });
  if (summary.kind !== "summary") throw Error("missing review");
  const version = summary.summary.files[0]?.diffHash;
  if (!version) throw Error("missing version");
  const layout: WorkspaceLayout = {
    sidebar: { size: 240, mode: "collapsed" },
    right: { size: 580, mode: "split" },
    pinned: ["file:notes", "diff", "project"],
    selected: "file:notes",
    files: [{ id: "file:notes", history: [{ path, line: 402, revision }], index: 0 }],
    review: {
      baseRef: "",
      branch: "left",
      state: {
        scope: "all",
        split: true,
        pendingOnly: false,
        path,
        version,
        y: 42,
        reviewed: [{ path, scope: "all", version }],
      },
    },
  };
  await first.run({ kind: "layout", targetKey: target.targetKey, scope, layout });
  await first.terminal({ ...target, kind: "open" });
  await first.terminal({ ...target, kind: "open" });
  const items = first.currentView().terminals?.items ?? [];
  expect(items).toHaveLength(2);
  const live = items.map(({ id, pid }) => ({ id, pid, status: "live" }));
  const output = (id: string) => Buffer.concat(chunks.get(id) ?? []).toString();
  // The PTY process may be a helper. Check each shell's own PID, too.
  const shellPids = new Map<string, string>();
  for (const { id, pid } of items) {
    expect(pid).toBeTruthy();
    await first.terminal({ ...target, kind: "select", id });
    await first.terminal({ ...target, kind: "input", id, data: "echo before-$$\r" });
    await vi.waitFor(() => expect(output(id)).toMatch(/before-\d+/));
    const shell = output(id).match(/before-(\d+)/)?.[1];
    if (!shell) throw Error("missing shell PID");
    shellPids.set(id, shell);
  }
  expect(new Set(shellPids.values()).size).toBe(2);
  chunks.clear();
  first.close();

  for (const failure of ["offline", "rejected"] as const) {
    const disconnected = launch(failure);
    await vi.waitFor(() =>
      expect(disconnected.currentView().hubStatus).toBe(
        failure === "offline" ? "offline" : "reconnect",
      ),
    );
    const cached = disconnected.currentView();
    expect(cached.connected).toBe(false);
    expect(cached.workbench).toBeUndefined();
    const stale = { scope, sessionId, targetKey: cached.targetKey ?? "" };
    await expect(disconnected.files({ ...stale, ...read() })).rejects.toThrow();
    await expect(disconnected.files({ ...stale, kind: "list", path: "." })).rejects.toThrow();
    await expect(
      disconnected.files({ ...stale, kind: "search", query: path, mode: "name" }),
    ).rejects.toThrow();
    disconnected.close();
  }

  const next = launch();
  await vi.waitFor(() => expect(next.currentView().workbench).toEqual({ scope, layout }), {
    timeout: 5000,
  });
  const targetKey = next.currentView().targetKey ?? "";
  const restored = { scope, sessionId, targetKey };
  await expect(next.files({ ...target, ...read() })).rejects.toThrow();
  const restoredRead = { ...restored, ...read(), revision };
  expect(await next.files(restoredRead)).toEqual(result);
  await expect(next.files(restoredRead)).rejects.toThrow(StatusDenied);
  expect(await next.diff({ ...restored, kind: "summary" })).toMatchObject({
    summary: { branch: "left", files: [{ path, diffHash: version }] },
  });
  // Emulate a volume's per-file limit in the preview sink without filling the disk.
  const large = "large.md";
  writeFileSync(join(left.cwd, large), "a".repeat(3 * 1024 * 1024));
  writeFileSync(join(right.cwd, large), "other worktree");
  let received = 0;
  const preview = vi
    .spyOn(next.previews, "read")
    .mockImplementationOnce(async (client, path, options) => {
      await client.readInto(path, options, async (bytes) => {
        received += bytes.length;
        if (received > 2 * 1024 * 1024) throw Object.assign(Error("limit"), { code: "EFBIG" });
      });
      throw Error("expected large document");
    });
  const largeRead = { ...restored, ...read(), path: large };
  const denied = await next.files(largeRead);
  expect(received).toBeGreaterThan(2 * 1024 * 1024);
  expect(denied).toEqual({ kind: "error", message: "文件太大，无法在此设备上预览。" });
  expect(preview).toHaveBeenCalledOnce();
  preview.mockRestore();
  expect(await next.files(largeRead)).toMatchObject({
    kind: "read",
    document: { kind: "utf8", byteLength: 3 * 1024 * 1024 },
  });
  expect(await next.files({ ...restored, ...read(), revision })).toEqual(result);
  await vi.waitFor(() => expect(next.currentView().terminals?.items).toMatchObject(live));
  const config = await machine.local.request("machine.config.get", {});
  expect(config).toMatchObject({ config: { allowRemoteTerminal: true } });
  for (const dock of ["bottom", "right"] as const) {
    await next.terminal({ ...restored, kind: "dock", dock });
    expect(next.currentView().terminals).toMatchObject({
      dock,
      items: live,
    });
    expect(await machine.local.request("machine.config.get", {})).toEqual(config);
  }
  await next.run({ kind: "layout", targetKey, scope, layout: closedFiles(layout) });
  expect(next.currentView().workbench?.layout.pinned).toEqual(["diff", "project"]);
  for (const [id, shell] of shellPids) {
    await next.terminal({ ...restored, kind: "select", id });
    await next.terminal({ ...restored, kind: "input", id, data: "echo after-$$; pwd\r" });
    await vi.waitFor(() => {
      expect(output(id)).toContain(`after-${shell}`);
      expect(output(id)).toContain(left.cwd);
    });
    await next.terminal({ ...restored, kind: "close", id });
  }
  writeFileSync(join(left.cwd, path), "changed");
  expect(await next.files({ ...restored, ...read(), revision })).toMatchObject({ kind: "error" });
  rmSync(join(left.cwd, path));
  expect(await next.files({ ...restored, ...read() })).toMatchObject({ kind: "error" });
  await next.run({
    kind: "openProject",
    targetKey,
    machineId,
    projectId,
    sessionId: right.sessionId,
  });
  await vi.waitFor(() => expect(next.currentView().workbench?.layout.pinned).toEqual([]));
  const other = next.currentView();
  await expect(next.files({ ...restored, ...read() })).rejects.toThrow();
  await expect(next.run({ kind: "layout", scope, targetKey, layout })).rejects.toThrow();
  expect(
    await next.files({
      ...read(),
      targetKey,
      sessionId: right.sessionId,
      scope: other.workbench?.scope ?? "",
    }),
  ).toMatchObject({ document: { text: `right${"\n".repeat(926)}` } });
}, 20000);

async function sessionFixture(server: HubDaemon, dir: string) {
  const b = await attach(server, dir, "gaps", {
    harnessId: "codex",
    getDefaultCapabilities: createDefaultCodexCapabilities,
    async createSession() {
      return {
        harnessId: "codex",
        harnessSessionId: crypto.randomUUID(),
        capabilities: createDefaultCodexCapabilities(),
      };
    },
    async resumeSession() {
      throw Error("unexpected resume");
    },
    async prompt() {
      throw Error("unexpected prompt");
    },
    async cancel() {},
    async unloadSession() {},
    isSessionLoaded() {
      return true;
    },
    async dispose() {},
  });
  const projectId = projectListResultSchema.parse(await b.local.request("project.list", {}))
    .projects[0]?.projectId;
  const create = async (title: string) =>
    sessionCreateResultSchema.parse(
      await b.local.request(
        "session.create",
        { projectId, title, harnessId: "codex" },
        crypto.randomUUID(),
      ),
    ).session.sessionId;
  const a = await create("A");

  return { b, create, a };
}

it("relays Machine resync_required instead of acknowledging a stale session cursor", async () => {
  const { server, dir, enrollUri } = await setup();
  const auth = await enrollHub(enrollUri, "watcher", options);
  const { a } = await sessionFixture(server, dir);
  const directory = await connectHub(auth, options);
  cleanup.push(() => directory.close());
  await expect.poll(() => directory.directory().sessions?.length).toBe(1);
  const viewer = await enrollHub(
    server.issueLocalEnrollCode({ role: "client" }).enrollUri,
    "second",
    options,
  );
  const adapter = new WssOutboundAdapter({
    url: viewer.wsUrl,
    allowInsecureLoopbackWs: true,
    deviceId: viewer.deviceId,
    token: viewer.credential,
    role: "client",
    autoReconnect: false,
    capabilities: ["sessionResumeV2"],
  });
  cleanup.push(() => adapter.close());
  const connection = await adapter.connect();
  const mux = connection.createStreamMux();
  const responses: ResFrame[] = [];
  mux.onControlFrame((frame) => {
    if (frame.type === "res") responses.push(frame);
  });
  await mux.subscribe({ id: "old", channel: sessionChannel(a), afterSeq: 0, epochId: "stale" });
  await expect.poll(() => responses.length).toBe(1);
  expect(responses[0]).toMatchObject({
    id: "old",
    ok: false,
    error: { code: "resync_required", details: { sessionId: a } },
  });
  const snapshot = sessionSnapshotSchema.parse(responses[0]?.error?.details?.snapshot);
  const order: string[] = [];
  mux.onControlFrame((frame) => {
    if (frame.type === "res" && frame.id === "valid" && frame.ok) order.push("accepted");
  });
  mux.onEphemeral((frame) => {
    if (frame.event === "session.caught_up" && frame.payload.subscriptionId === "valid")
      order.push("caught_up");
  });
  await mux.subscribe({
    id: "valid",
    channel: sessionChannel(a),
    afterSeq: snapshot.sessionSeq,
    epochId: snapshot.epochId,
  });
  await expect.poll(() => order).toEqual(["accepted", "caught_up"]);
});
