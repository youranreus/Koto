import type { HubDirectorySnapshot } from "@koto/protocol";
import { expect, test } from "vitest";
import { DualClient, LocalClient, type LocalConnection } from "./index.ts";

function client() {
  return new LocalClient({ storage: { load: () => undefined, save: () => {} } });
}

function connection(machineId: string): LocalConnection {
  const listeners = new Set<() => void>();
  let connected = true;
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
      if (method !== "project.list") throw Error("unexpected_request");
      return { epochId: "e", machineSeq: 0, projects: [] };
    },
    subscribe: async () => {
      throw Error("unexpected_subscription");
    },
  };
}

function hub(ids: string[]) {
  const listeners = new Set<() => void>();
  const opened: string[] = [];
  const exclusions: string[][] = [];
  const service = {
    directory: () =>
      ({
        hub: { hubId: "h" },
        machines: ids.map((id) => ({ machineId: id, name: id, status: "online", epochId: "e" })),
      }) as HubDirectorySnapshot,
    onDirectory: () => () => {},
    openMachine: async (id: string) => {
      opened.push(id);
      return connection(id);
    },
    onClose: (fn: () => void) => {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    close: () => {
      for (const fn of listeners) fn();
    },
  };
  return {
    service,
    opened,
    exclusions,
    connect: async (excluded: readonly string[]) => {
      exclusions.push([...excluded]);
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

test("dual routing waits for this launch's loopback identity, never redirects it and isolates disconnects", async () => {
  const local = client();
  const routes = new DualClient({ mode: "dual", local, localId: "a", remote: client });
  const broker = hub(["a", "b", "b"]);
  await routes.connectHub("h", broker.connect);
  expect(broker.exclusions).toEqual([]);
  await expect(routes.open("b")).rejects.toThrow();
  const direct = connection("a");
  await routes.connectLocal(direct);
  await new Promise((resolve) => setImmediate(resolve));
  expect(broker.exclusions).toEqual([["a"]]);
  expect(routes.snapshot().machines.map((m) => m.machineId)).toEqual(["a", "b"]);
  const remote = await routes.open("b");
  expect(remote.snapshot().connected).toBe(true);
  direct.close();
  await expect(routes.open("a")).rejects.toThrow();
  expect(broker.opened).toEqual(["b"]);
  expect(remote.snapshot().connected).toBe(true);
  await routes.connectLocal(connection("a"));
  broker.service.close();
  expect(local.snapshot().connected).toBe(true);
  expect(remote.snapshot().connected).toBe(false);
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
  const slow = Promise.withResolvers<LocalConnection>();
  first.service.openMachine = async () => slow.promise;
  await routes.connectHub("h", first.connect);
  expect(first.exclusions).toEqual([[]]);
  const stale = routes.open("b");
  await routes.connectHub("h", second.connect);
  const active = await routes.open("b");
  const outdated = connection("b");
  slow.resolve(outdated);
  await expect(stale).rejects.toThrow();
  expect(outdated.connected).toBe(false);
  expect(active.snapshot().connected).toBe(true);
  expect(second.opened).toEqual(["b"]);
  await routes.open("b");
  expect(second.opened).toEqual(["b"]);
  routes.disconnect();
  expect(active.snapshot().connected).toBe(false);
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

test("a delayed remote open cannot replace a newer connection after a presence gap", async () => {
  const broker = hub(["b"]);
  let broadcast!: (value: HubDirectorySnapshot) => void;
  const slow = Promise.withResolvers<LocalConnection>();
  let calls = 0;
  const active = connection("b");
  const routes = new DualClient({ mode: "remote", local: client(), remote: client });
  await routes.connectHub("h", async () => ({
    ...broker.service,
    onDirectory(fn) {
      broadcast = fn;
      return () => {};
    },
    async openMachine() {
      return ++calls === 1 ? slow.promise : active;
    },
  }));
  const old = routes.open("b");
  broadcast({ ...broker.service.directory(), machines: [] });
  broadcast(broker.service.directory());
  await routes.open("b");
  const stale = connection("b");
  slow.resolve(stale);
  await expect(old).rejects.toThrow();
  expect(stale.connected).toBe(false);
  expect(active.connected).toBe(true);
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
  expect((await routes.open("b")).connected).toBe(true);
  expect(broker.exclusions).toEqual([["a"]]);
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
