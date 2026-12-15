import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { HubDaemon } from "../apps/hub/src/daemon.ts";
import { MachineDaemon } from "../apps/machine/src/daemon.ts";
import type { HarnessAdapter } from "../apps/machine/src/harness/adapter.ts";
import { createDefaultCodexCapabilities } from "../apps/machine/src/harness/codex-adapter.ts";
import { enrollMachineWithHub } from "../apps/machine/src/hub-credentials.ts";
import { connectHub, enrollHub } from "../packages/client-core/src/hub.ts";
import {
  connectLoopback,
  DualClient,
  FileLocalStorage,
  LocalClient,
} from "../packages/client-core/src/index.ts";

import { WssServerAdapter } from "../packages/transport/src/index.ts";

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
    shellCapturer: async () => ({}),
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
it("filters local identity on initial and live directories and revokes only an offline target", async () => {
  const { server, enrollUri, dir } = await setup();
  const a = await attach(server, dir, "a");
  const credentials = await enrollHub(enrollUri, "test", options);
  const hub = await connectHub(credentials, { ...options, excludeMachineIds: [a.machineId] });
  cleanup.push(() => hub.close());
  expect(hub.directory().machines).toEqual([]);
  expect(hub.directory().excludedMachineIds).toEqual([a.machineId]);
  await expect(hub.openMachine(a.machineId)).rejects.toThrow();
  const b = await attach(server, dir, "b");
  await expect.poll(() => hub.directory().projects.map((p) => p.rootPath)).toEqual([b.project]);
  expect(hub.directory().machines.map((m) => m.machineId)).toEqual([b.machineId]);
  const client = await hub.openMachine(b.machineId);
  expect(await client.request("project.list", {})).toMatchObject({
    projects: [{ rootPath: b.project }],
  });
  await expect(client.request("project.list", { machineId: a.machineId })).rejects.toThrow();
  await b.machine.shutdown({ drainTimeoutMs: 1000 });
  await expect.poll(() => client.connected).toBe(false);
  await expect(client.request("project.list", {})).rejects.toThrow();
  expect(a.local.connected).toBe(true);
});

it("pairs a pure remote client, replays the active draft and sends Hub attachments to one Machine", async () => {
  const { server, enrollUri, dir } = await setup();
  const credential = await enrollHub(enrollUri, "test", options);
  const finish = Promise.withResolvers<void>();
  const pasted = "消息".repeat(6000);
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
  const machine = await client.openMachine(b.machineId);
  const first = new LocalClient({ storage: new FileLocalStorage(join(dir, "profile")) });
  await first.connect(machine);
  const project = first.snapshot().projects[0];
  if (!project) throw Error("missing test project");
  let published = 0;
  first.subscribe((snapshot) => {
    published = snapshot.events.filter((e) => e.event === "session.assistant_message").length;
  });
  first.selectProject(project.projectId);
  const session = await first.createSession({ harnessId: "codex", prompt: "first" }, [pasted]);
  expect(first.snapshot().detail).toBe("ready");
  await expect.poll(() => first.snapshot().draft?.text).toBe("working");
  expect(attachment).toBe(pasted);
  expect(readFileSync(join(b.project, "changed.txt"), "utf8")).toBe("first");
  finish.resolve();
  await expect.poll(() => published).toBe(1);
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
  await reopened.connect(await next.openMachine(b.machineId));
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
  const login = async (excludeMachineIds: readonly string[]) => {
    subscriptions++;
    const hub = await connectHub(credentials, { ...options, excludeMachineIds });
    expect(hub.directory().excludedMachineIds).toEqual([a.machineId]);
    expect(hub.directory().machines.map((m) => m.machineId)).toEqual([b.machineId]);
    return hub;
  };
  await routes.connectHub(credentials.hubId, login);
  expect(subscriptions).toBe(0);
  await routes.connectLocal(a.local);
  await expect.poll(() => routes.snapshot().hubConnected).toBe(true);
  const remote = await routes.open(b.machineId);
  expect(remote.snapshot().projects.map((p) => p.rootPath)).toEqual([b.project]);
  expect((await routes.open(a.machineId)).snapshot().projects.map((p) => p.rootPath)).toEqual([
    a.project,
  ]);
  a.local.close();
  await expect.poll(() => local.snapshot().connected).toBe(false);
  await expect(routes.open(a.machineId)).rejects.toThrow();
  const second = join(dir, "second-project");
  mkdirSync(second);
  expect((await remote.registerProject(second)).machineId).toBe(b.machineId);
  await routes.connectLocal(await connectLoopback(a.discovery));
  routes.disconnectHub();
  expect(remote.snapshot().connected).toBe(false);
  await expect(remote.registerProject(second)).rejects.toThrow();
  const localPath = join(dir, "direct-project");
  mkdirSync(localPath);
  expect((await local.registerProject(localPath)).machineId).toBe(a.machineId);
});
