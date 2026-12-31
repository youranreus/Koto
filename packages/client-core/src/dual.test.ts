import type { CodingSession, HubDirectorySnapshot, MachineState, Project } from "@koto/protocol";
import { expect, test } from "vitest";
import { DualClient, type HubClient, LocalClient, type LocalConnection } from "./index.ts";

const NOW = "2026-01-01T00:00:00.000Z";

function client() {
  return new LocalClient({ storage: { load: () => undefined, save: () => {} } });
}

function project(machineId: string, projectId = "p"): Project {
  return {
    machineId,
    projectId,
    name: `${machineId}-${projectId}`,
    rootPath: `/repo/${projectId}`,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function session(machineId: string, projectId = "p", sessionId = `s-${machineId}`): CodingSession {
  return {
    sessionId,
    projectId,
    machineId,
    harnessId: "codex",
    title: "Session",
    cwd: `/repo/${projectId}`,
    status: "idle",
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
    sessionSeq: 1,
    queuedTurnCount: 0,
    pendingRuntimeRequestCount: 0,
    harnessLoaded: false,
    createdAt: NOW,
    updatedAt: NOW,
    lastActivityAt: NOW,
  };
}

function connection(
  machineId: string,
  epochId = "e",
  onRequest?: (method: string) => void,
): LocalConnection {
  const listeners = new Set<() => void>();
  let connected = true;
  return {
    machineId,
    epochId,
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
      onRequest?.(method);
      if (method !== "project.list") throw Error("unexpected_request");
      return { epochId, machineSeq: 0, projects: [] };
    },
    subscribe: async () => {
      throw Error("unexpected_subscription");
    },
  };
}

function hub(
  ids: string[],
  options?: {
    projects?: Project[];
    sessions?: CodingSession[];
    onRemoteRequest?: (machineId: string, method: string) => void;
  },
) {
  const closeListeners = new Set<() => void>();
  const dirListeners = new Set<(snapshot: HubDirectorySnapshot) => void>();
  const created: string[] = [];
  let connectCalls = 0;
  let current: HubDirectorySnapshot = {
    hub: { hubId: "h" },
    machines: ids.map(
      (id) =>
        ({
          machineId: id,
          name: id,
          status: "online",
          epochId: "e",
          startedAt: NOW,
        }) as MachineState,
    ),
    projects: options?.projects ?? ids.map((id) => project(id)),
    sessions: options?.sessions ?? ids.map((id) => session(id)),
  } as HubDirectorySnapshot;

  const service: HubClient = {
    directory: () => structuredClone(current),
    onDirectory: (fn) => {
      dirListeners.add(fn);
      return () => dirListeners.delete(fn);
    },
    remoteConnection: (id: string) => {
      const target = current.machines.find((m) => m.machineId === id);
      if (!target || target.status !== "online") throw Error("offline");
      created.push(id);
      return connection(id, target.epochId, (method) => options?.onRemoteRequest?.(id, method));
    },
    onClose: (fn: () => void) => {
      closeListeners.add(fn);
      return () => closeListeners.delete(fn);
    },
    close: () => {
      for (const fn of closeListeners) fn();
    },
  };

  return {
    service,
    created,
    get connectCalls() {
      return connectCalls;
    },
    emit(next: HubDirectorySnapshot) {
      current = next;
      for (const fn of dirListeners) fn(structuredClone(next));
    },
    connect: async () => {
      connectCalls++;
      return service;
    },
  };
}

test("device types survive losing the Hub and a local daemon reconnect", async () => {
  const routes = new DualClient({ mode: "dual", local: client(), remote: client });
  const broker = hub(["b"]);
  const directory = broker.service.directory();
  broker.service.directory = () => ({
    ...directory,
    machines: directory.machines.map((machine) => ({ ...machine, formFactor: "mini" as const })),
  });
  const local = connection("a");
  await routes.connectLocal({ ...local, formFactor: "laptop" });
  await routes.connectHub("h", broker.connect);
  broker.service.close();
  local.close();
  await routes.connectLocal(connection("a"));
  expect(routes.snapshot().machines.map((m) => m.formFactor)).toEqual(["laptop", "mini"]);
});

test("dual routing waits for loopback identity, consumes full Hub directory locally without excluding, tracks local hubPresence live, and synchronously attaches online remotes", async () => {
  const local = client();
  const routes = new DualClient({ mode: "dual", local, localId: "a", remote: client });
  const remoteRequests: Array<[string, string]> = [];
  const broker = hub(["a", "b"], {
    onRemoteRequest: (id, method) => remoteRequests.push([id, method]),
  });

  await routes.connectHub("h", broker.connect);
  expect(broker.connectCalls).toBe(0);

  const direct = connection("a");
  await routes.connectLocal(direct);
  await new Promise((resolve) => setImmediate(resolve));

  expect(broker.connectCalls).toBe(1);
  // Local machine is never attached as a remote connection; remote machine is synchronously connected without project.list RPC
  expect(broker.created).toEqual(["b"]);
  expect(remoteRequests).toEqual([]);
  expect(routes.snapshot().machines).toMatchObject([
    { machineId: "a", local: true, connected: true, hubPresence: "online" },
    { machineId: "b", local: false, connected: true, presence: "online", hubPresence: "online" },
  ]);

  const remote = routes.select("b");
  expect(remote.snapshot().connected).toBe(true);
  expect(remote.sessionDirectory().projects.map((p) => p.projectId)).toEqual(["p"]);
  expect(remote.sessionDirectory().sessions.map((s) => s.sessionId)).toEqual(["s-b"]);
  expect(routes.connection("b")?.connected).toBe(true);
  expect(routes.connection("a")).toBeUndefined();

  // Live Hub directory events update local hubPresence and remote projects/sessions without disconnecting
  const nextDir = broker.service.directory();
  broker.emit({
    ...nextDir,
    machines: nextDir.machines.map((m) =>
      m.machineId === "a" ? { ...m, status: "offline" as const } : m,
    ),
    projects: [...nextDir.projects, project("b", "p2")],
    sessions: [...(nextDir.sessions ?? []), session("b", "p2", "s-b2")],
  });
  expect(routes.snapshot().machines).toMatchObject([
    { machineId: "a", local: true, connected: true, hubPresence: "offline" },
    { machineId: "b", local: false, connected: true, hubPresence: "online" },
  ]);
  expect(remote.sessionDirectory().projects.map((p) => p.projectId)).toEqual(["p", "p2"]);
  expect(remote.sessionDirectory().sessions.map((s) => s.sessionId)).toEqual(["s-b", "s-b2"]);
  expect(broker.created).toEqual(["b"]);

  // Local loopback disconnect never falls back to Hub and never affects remote
  direct.close();
  expect(routes.select("a")).toBe(local);
  expect(local.snapshot().connected).toBe(false);
  expect(routes.connection("a")).toBeUndefined();
  expect(remote.snapshot().connected).toBe(true);
  expect(broker.created).toEqual(["b"]);

  // Reconnect local and drop Hub: local stays connected, remote disconnects
  await routes.connectLocal(connection("a"));
  broker.service.close();
  expect(local.snapshot().connected).toBe(true);
  expect(remote.snapshot().connected).toBe(false);
  expect(routes.connection("b")).toBeUndefined();
  expect(routes.select("b")).toBe(remote);
});

test("remote-only never touches local; restoring a directory does not leak across Hub or reconnect generations", async () => {
  const local = client();
  const cache = client();
  const targets: string[][] = [];
  const routes = new DualClient({
    mode: "remote",
    local,
    remote: (hubId, id) => {
      targets.push([hubId, id]);
      return cache;
    },
    hubId: "h",
    knownRemotes: [{ machineId: "b", name: "remote" }],
  });
  expect(routes.select("b")).toBe(cache);
  expect(targets).toEqual([["h", "b"]]);
  await expect(routes.connectLocal(connection("a"))).rejects.toThrow();
  await expect(routes.connectHub("wrong", hub([]).connect)).rejects.toThrow();

  const first = hub(["b"]);
  const second = hub(["b"]);
  await routes.connectHub("h", first.connect);
  const firstConn = routes.connection("b");
  expect(firstConn?.connected).toBe(true);
  expect(cache.snapshot().connected).toBe(true);

  await routes.connectHub("h", second.connect);
  const secondConn = routes.connection("b");
  expect(firstConn?.connected).toBe(false);
  expect(secondConn?.connected).toBe(true);
  expect(cache.snapshot().connected).toBe(true);
  expect(second.created).toEqual(["b"]);

  routes.disconnect();
  expect(cache.snapshot().connected).toBe(false);
  expect(secondConn?.connected).toBe(false);
});

test("an old Hub login cannot attach after the instance is retired", async () => {
  const routes = new DualClient({ mode: "remote", local: client(), remote: client });
  const first = hub(["b"]);
  const deferred = Promise.withResolvers<typeof first.service>();
  let closed = false;
  first.service.onClose(() => {
    closed = true;
  });
  const pending = routes.connectHub("h", () => deferred.promise);
  routes.disconnect();
  deferred.resolve(first.service);
  await expect(pending).rejects.toThrow();
  expect(closed).toBe(true);
  expect(routes.snapshot().hubConnected).toBe(false);
});

test("a presence gap or epoch change disconnects old remote handle and synchronously attaches a fresh one", async () => {
  const broker = hub(["b"]);
  const routes = new DualClient({ mode: "remote", local: client(), remote: client });
  await routes.connectHub("h", broker.connect);

  const firstConn = routes.connection("b");
  expect(firstConn?.connected).toBe(true);
  expect(routes.select("b").connected).toBe(true);

  // Machine goes offline -> disconnected immediately
  const dir = broker.service.directory();
  broker.emit({
    ...dir,
    machines: dir.machines.map((m) => ({ ...m, status: "offline" as const })),
  });
  expect(firstConn?.connected).toBe(false);
  expect(routes.select("b").connected).toBe(false);
  expect(routes.connection("b")).toBeUndefined();

  // Machine comes back online -> synchronously attached with new handle
  broker.emit({
    ...dir,
    machines: dir.machines.map((m) => ({ ...m, status: "online" as const, epochId: "e2" })),
  });
  const secondConn = routes.connection("b");
  expect(secondConn?.connected).toBe(true);
  expect(secondConn?.epochId).toBe("e2");
  expect(routes.select("b").connected).toBe(true);
  routes.disconnect();
});

test("a failed local directory cannot block Hub after loopback authentication", async () => {
  const routes = new DualClient({ mode: "dual", local: client(), remote: client });
  const broker = hub(["a", "b"]);
  await routes.connectHub("h", broker.connect);
  const direct = connection("a");
  direct.request = async () => {
    throw Error("directory_unavailable");
  };
  await expect(routes.connectLocal(direct)).rejects.toThrow("directory_unavailable");
  await new Promise((resolve) => setImmediate(resolve));
  expect(routes.snapshot()).toMatchObject({ identified: true, hubConnected: true });
  expect(routes.select("b").connected).toBe(true);
  expect(broker.connectCalls).toBe(1);
  routes.disconnect();
});

test("a complete directory removes revoked routes, while losing the Hub keeps them", async () => {
  const routes = new DualClient({ mode: "dual", local: client(), remote: client });
  await routes.connectLocal(connection("a"));
  const broker = hub(["b"]);
  await routes.connectHub("h", broker.connect);
  const cached = routes.select("b");
  broker.service.close();
  expect(routes.select("b")).toBe(cached);
  await routes.connectHub("h", hub([]).connect);
  expect(routes.snapshot().machines.map((m) => m.machineId)).toEqual(["a"]);
  expect(() => routes.select("b")).toThrow();
});
