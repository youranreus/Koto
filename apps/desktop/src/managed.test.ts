import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { connectLoopback, type LocalConnection } from "@koto/client-core";
import { afterEach, expect, test, vi } from "vitest";
import { manageService } from "./managed.ts";
import type { NativeStatus } from "./native.ts";

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});
function host(status: NativeStatus["service"] = "notRegistered") {
  const home = mkdtempSync(join(tmpdir(), "koto-managed-"));
  homes.push(home);
  return {
    home,
    status: vi.fn(() => status),
    confirm: vi.fn(() => true),
    current: () => true,
    free: () => true,
    register: vi.fn(() => "failed" as const),
  };
}

test("manual enable never duplicates a registered or pending service", async () => {
  const io = host();
  await expect(manageService("embedded", "enable", io)).rejects.toThrow("未能启用");
  expect(io.register).toHaveBeenCalledTimes(1);
  for (const value of ["requiresApproval", "enabled", "unknown", "notFound"] as const) {
    const started = host(value);
    await expect(manageService("embedded", "enable", started)).rejects.toThrow(
      value === "requiresApproval" ? "批准" : value === "enabled" ? "启动" : "确认",
    );
    expect(started.confirm).not.toHaveBeenCalled();
    expect(started.register).not.toHaveBeenCalled();
  }
});

test("changing mode, declining, or another registration during consent aborts", async () => {
  for (const transition of ["remote", "decline", "approval"]) {
    const io = host();
    io.confirm.mockImplementation(() => {
      if (transition === "remote") io.current = () => false;
      if (transition === "approval") io.status.mockReturnValue("requiresApproval");
      return transition !== "decline";
    });
    await expect(manageService("embedded", "enable", io)).rejects.toThrow();
    expect(io.confirm).toHaveBeenCalledTimes(1);
    expect(io.register).not.toHaveBeenCalled();
  }
});

test("an external CLI login item or a held kernel lock prevents starting a second service", async () => {
  const io = host();
  const agents = join(io.home, "Library/LaunchAgents");
  mkdirSync(agents, { recursive: true });
  const plist = join(agents, "dev.koto.machine.service.plist");
  writeFileSync(plist, "untouched");
  await expect(manageService("embedded", "enable", io)).rejects.toThrow("登录");
  rmSync(plist);
  const data = join(io.home, ".koto/userdata");
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const path = join(data, "daemon-owner.sqlite");
  const lock = new DatabaseSync(path);
  chmodSync(path, 0o600);
  try {
    lock.exec("CREATE TABLE owner(id INTEGER); BEGIN EXCLUSIVE;");
    await expect(manageService("embedded", "enable", io)).rejects.toThrow("退出");
  } finally {
    lock.close();
  }
  expect(io.register).not.toHaveBeenCalled();
  await expect(manageService("embedded", "enable", io)).rejects.toThrow("未能启用");
  expect(io.register).toHaveBeenCalledTimes(1);
  io.register.mockClear();
  rmSync(path);
  symlinkSync("/tmp", path);
  await expect(manageService("embedded", "enable", io)).rejects.toThrow();
  expect(io.register).not.toHaveBeenCalled();
});

test("no implicit start while waiting for CLI or reconnecting", async () => {
  const io = host();
  for (const action of ["enable", "connect", "takeover"] as const) {
    await expect(manageService("cli", action, io)).rejects.toThrow();
  }
  await expect(manageService("embedded", "connect", io)).rejects.toThrow();
  expect(io.confirm).not.toHaveBeenCalled();
  expect(io.register).not.toHaveBeenCalled();
});

vi.mock("@koto/client-core", { spy: true });

function external() {
  const io = host();
  const data = join(io.home, ".koto/userdata");
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const descriptor = join(data, "daemon.json");
  writeFileSync(
    descriptor,
    JSON.stringify({
      ownerId: "owner",
      machineId: "local",
      pid: process.pid,
      host: "127.0.0.1",
      port: 6000,
      wsUrl: "ws://127.0.0.1:6000",
      loopbackToken: "secret",
      epochId: "epoch",
      protocolVersion: 1,
      startedAt: "2026-12-15T00:00:00.000Z",
      managedBy: "cli",
    }),
    { mode: 0o600 },
  );
  const state = {
    activeTurns: 0,
    pendingApprovals: 0,
    activeTerminals: 0,
    inFlight: 0,
    draining: false,
  };
  const requestDrain = vi.fn<NonNullable<LocalConnection["requestDrain"]>>(async ({ action }) => {
    if (action === "preflight") return state;
    if (action === "begin") return "started";
    return "accepted";
  });
  const probe: LocalConnection = {
    machineId: "local",
    epochId: "epoch",
    connected: true,
    requestDrain,
    close: vi.fn(),
    request: vi.fn(),
    subscribe: vi.fn(),
    onClose: vi.fn(),
  };
  vi.mocked(connectLoopback).mockResolvedValue(probe);
  return { io, state, requestDrain, descriptor };
}

test.each(["activeTurns", "pendingApprovals", "activeTerminals", "inFlight", "old"] as const)(
  "CLI takeover defers before confirmation for %s",
  async (reason) => {
    const { io, state, requestDrain } = external();
    if (reason === "old") requestDrain.mockRejectedValue(Error("unsupported"));
    else state[reason] = 1;
    await expect(manageService("embedded", "takeover", io)).rejects.toThrow("推迟");
    expect(requestDrain.mock.calls).toEqual([[{ action: "preflight" }]]);
    expect(io.confirm).not.toHaveBeenCalled();
    expect(io.register).not.toHaveBeenCalled();
  },
);

test("CLI takeover rechecks work after consent and cannot interrupt a new task", async () => {
  const { io, state, requestDrain } = external();
  io.confirm.mockImplementation(() => {
    state.activeTurns = 1;
    return true;
  });
  await expect(manageService("embedded", "takeover", io)).rejects.toThrow("推迟");
  expect(requestDrain.mock.calls.map(([p]) => p.action)).toEqual(["preflight", "preflight"]);
  expect(io.register).not.toHaveBeenCalled();
});

test("declining a CLI takeover only probes, and a changed owner before commit releases the lease", async () => {
  const { io, requestDrain, descriptor } = external();
  io.confirm.mockReturnValueOnce(false);
  await expect(manageService("embedded", "takeover", io)).rejects.toThrow("取消");
  expect(requestDrain.mock.calls.map(([p]) => p.action)).toEqual(["preflight"]);
  requestDrain.mockClear();
  const send = requestDrain.getMockImplementation();
  if (!send) throw Error();
  requestDrain.mockImplementation((params) => {
    if (params.action === "begin") rmSync(descriptor);
    return send(params);
  });
  await expect(manageService("embedded", "takeover", io)).rejects.toThrow("推迟");
  expect(requestDrain.mock.calls.map(([p]) => p.action)).toEqual([
    "preflight",
    "preflight",
    "begin",
    "cancel",
  ]);
  expect(io.register).not.toHaveBeenCalled();
});

test.for([false, true])(
  "idle takeover checks process exit before registration (stale job %s)",
  async (stale, { onTestFinished }) => {
    const { io, requestDrain, descriptor } = external();
    const kill = vi.spyOn(process, "kill").mockImplementation(() => {
      throw Object.assign(Error(), { code: "ESRCH" });
    });
    onTestFinished(() => {
      kill.mockRestore();
    });
    const send = requestDrain.getMockImplementation();
    if (!send) throw Error();
    requestDrain.mockImplementation((params) => {
      if (params.action === "commit") rmSync(descriptor);
      return send(params);
    });
    if (stale) io.status.mockReturnValue("enabled");
    const unregister = vi.fn(() => {
      io.status.mockReturnValue("notRegistered");
      return true;
    });
    await expect(
      manageService("embedded", "takeover", {
        ...io,
        unregister,
        hasPlist: () => true,
      }),
    ).rejects.toThrow("未能启用");
    expect(unregister).toHaveBeenCalledTimes(stale ? 1 : 0);
    if (stale) expect(kill).toHaveBeenCalledBefore(unregister);
    expect(io.confirm).toHaveBeenCalledWith(true);
    expect(requestDrain.mock.calls.at(-1)?.[0]).toEqual({
      action: "commit",
      lease: expect.any(String),
    });
    expect(kill).toHaveBeenCalledWith(process.pid, 0);
    expect(kill).toHaveBeenCalledBefore(io.register);
  },
);

test("a lost takeover acknowledgement blocks enable after restart until the CLI process exits", async ({
  onTestFinished,
}) => {
  const { io, requestDrain, descriptor } = external();
  const send = requestDrain.getMockImplementation();
  if (!send) throw Error();
  requestDrain.mockImplementation(async (params) => {
    if (params.action === "commit") {
      rmSync(descriptor);
      throw Error("connection lost");
    }
    return send(params);
  });
  await expect(manageService("embedded", "takeover", io)).rejects.toThrow();
  vi.resetModules();
  const restarted = await import("./managed.ts");
  await expect(restarted.manageService("embedded", "enable", { ...io })).rejects.toThrow("退出");
  expect(io.register).not.toHaveBeenCalled();
  const kill = vi.spyOn(process, "kill").mockImplementation(() => {
    throw Object.assign(Error(), { code: "ESRCH" });
  });
  onTestFinished(() => {
    kill.mockRestore();
  });
  await expect(restarted.manageService("embedded", "enable", io)).rejects.toThrow("未能启用");
  expect(io.register).toHaveBeenCalledOnce();
  kill.mockRestore();
  await expect(restarted.manageService("embedded", "enable", io)).rejects.toThrow("未能启用");
});

test("an unrelated PID file cannot be overwritten or treated as permission to stop the CLI", async () => {
  const { io, requestDrain } = external();
  const path = join(io.home, ".koto/userdata/desktop-pending-exit.json");
  const mine = JSON.stringify({ pid: process.pid, note: "mine" });
  writeFileSync(path, mine, { mode: 0o600 });
  io.current = () => !requestDrain.mock.calls.some(([p]) => p.action === "commit");
  await expect(manageService("embedded", "takeover", io)).rejects.toThrow();
  expect(readFileSync(path, "utf8")).toBe(mine);
  expect(requestDrain.mock.calls.map(([p]) => p.action)).toEqual([
    "preflight",
    "preflight",
    "begin",
    "cancel",
  ]);
  expect(io.register).not.toHaveBeenCalled();
});

test("allows first-time registration when SMAppService reports notFound on a fresh Mac with verified plist", async () => {
  const io = { ...host("notFound"), hasPlist: () => true };
  await expect(manageService("embedded", "enable", io)).rejects.toThrow("未能启用");
  expect(io.confirm).toHaveBeenCalledOnce();
  expect(io.register).toHaveBeenCalledOnce();
});

test.each(["connect", "enable"] as const)(
  "repairs missing approved login job on %s",
  async (action) => {
    const io = host("enabled");
    const unregister = vi.fn(() => {
      io.status.mockReturnValue("notRegistered");
      return true;
    });
    const repair = { ...io, unregister, disabled: () => false, hasPlist: () => true };
    await expect(manageService("embedded", action, repair)).rejects.toThrow("未能启用");
    expect(unregister).toHaveBeenCalledOnce();
    expect(io.register).toHaveBeenCalledOnce();
    expect(io.confirm).not.toHaveBeenCalled();
  },
);

test("disabled login job needs explicit consent and an empty login domain", async () => {
  const io = host("enabled");
  const unregister = vi.fn(() => false);
  const repair = { ...io, unregister, disabled: () => true, hasPlist: () => true };
  await expect(manageService("embedded", "connect", repair)).rejects.toThrow("启用服务");
  expect(unregister).not.toHaveBeenCalled();
  io.confirm.mockImplementation(() => {
    repair.free = () => false;
    return true;
  });
  await expect(manageService("embedded", "enable", repair)).rejects.toThrow();
  expect(io.confirm).toHaveBeenCalledOnce();
  expect(unregister).not.toHaveBeenCalled();
});

test("an enabled profile starts the bundled child on reopen without a login item", async () => {
  const { io, descriptor } = external();
  const info = JSON.parse(readFileSync(descriptor, "utf8"));
  rmSync(descriptor);
  const start = vi.fn(() => {
    writeFileSync(descriptor, JSON.stringify({ ...info, managedBy: "app" }), { mode: 0o600 });
    return "enabled" as const;
  });
  const service = await manageService("embedded", "connect", {
    ...io,
    autostart: true,
    register: start,
    ownsChild: (pid) => pid === process.pid,
  });
  expect(service.managedBy).toBe("app");
  rmSync(descriptor);
  await expect(
    manageService("embedded", "connect", { ...io, autostart: true, register: start }),
  ).rejects.toThrow("退出");
  expect(start).toHaveBeenCalledOnce();
  expect(io.confirm).not.toHaveBeenCalled();
});
