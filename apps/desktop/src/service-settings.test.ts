import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { LocalConnection } from "@koto/client-core";
import { afterEach, expect, test, vi } from "vitest";
import type { NativeStatus } from "./native.ts";
import { manageSettings, matchesAgent } from "./service-settings.ts";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
function fixture() {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "koto-settings-")));
  roots.push(home);
  const payload = join(home, "app/koto-machine");
  const link = join(home, ".local/bin/koto-machine");
  const target = join(payload, "bin/koto-machine");
  for (const file of [
    target,
    join(payload, "bin/node"),
    join(payload, "app/apps/machine/src/cli.ts"),
    join(payload, "koto-machine-launcher"),
  ]) {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, "", { mode: 0o700 });
  }
  const host = {
    home,
    payload,
    prepareReset: vi.fn(() => {}),
    current: vi.fn(() => true),
    installation: vi.fn((): "verified" | "wrong-install" => "verified"),
    status: vi.fn((): NativeStatus["service"] => "notRegistered"),
    confirm: vi.fn(() => true),
    owned: vi.fn(() => true),
    exited: vi.fn(() => true),
    free: vi.fn(() => true),
    unregister: vi.fn(() => true),
    connect: vi.fn<() => Promise<LocalConnection>>(),
    busy: vi.fn((): "defer" | "wait" | "force" => "defer"),
  };
  return { host, link, target };
}
test("only manages a link pointing directly to this app's CLI", async () => {
  const { host, link, target } = fixture();
  expect(await manageSettings("installLink", host)).toMatchObject({ ok: true, link: "installed" });
  expect(realpathSync(link)).toBe(target);
  expect(await manageSettings("removeLink", host)).toMatchObject({ ok: true, link: "absent" });
  for (const setup of [
    () => writeFileSync(link, "mine"),
    () => mkdirSync(link),
    () => symlinkSync("elsewhere", link),
  ]) {
    setup();
    const ino = lstatSync(link).ino;
    for (const action of ["installLink", "removeLink"] as const) {
      expect(await manageSettings(action, host)).toMatchObject({ ok: false, link: "conflict" });
      expect(lstatSync(link).ino).toBe(ino);
    }
    rmSync(link, { recursive: true });
  }
});

function running() {
  const { host } = fixture();
  host.status.mockReturnValue("enabled");
  host.unregister.mockImplementation(() => {
    host.status.mockReturnValue("notRegistered");
    return true;
  });
  const data = join(host.home, ".koto/userdata");
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const descriptor = join(data, "daemon.json");
  const db = join(data, "machine.db");
  const lock = join(data, "daemon-owner.sqlite");
  writeFileSync(db, "secret", { mode: 0o600 });
  writeFileSync(lock, "", { mode: 0o600 });
  const target = {
    ownerId: "owner",
    machineId: "local",
    pid: 420,
    host: "127.0.0.1",
    port: 6000,
    wsUrl: "ws://127.0.0.1:6000",
    loopbackToken: "secret",
    epochId: "epoch",
    protocolVersion: 1,
    startedAt: "2026-12-15T00:00:00.000Z",
    managedBy: "app",
    executablePath: join(host.payload, "koto-machine-launcher"),
  };
  writeFileSync(descriptor, JSON.stringify(target), { mode: 0o600 });
  const state = {
    activeTurns: 0,
    pendingApprovals: 0,
    activeTerminals: 0,
    inFlight: 0,
    draining: false,
  };
  const drain = vi.fn<NonNullable<LocalConnection["requestDrain"]>>(async ({ action }) => {
    if (action === "preflight") return state;
    if (action === "begin") {
      state.draining = true;
      return "started";
    }
    if (action === "commit") {
      rmSync(descriptor);
      return "accepted";
    }
    state.draining = false;
    return "cancelled";
  });
  const connection: LocalConnection = {
    machineId: "local",
    epochId: "epoch",
    connected: true,
    requestDrain: drain,
    request: vi.fn(),
    subscribe: vi.fn(),
    onClose: vi.fn(),
    close: vi.fn(),
  };
  host.connect.mockResolvedValue(connection);
  return { host, db, lock, descriptor, state, drain, connection, target };
}
test("turning off login waits for exit before unregistering and keeps local data", async () => {
  const { host, db, connection, drain } = running();
  expect(await manageSettings("disable", host)).toMatchObject({ ok: true, login: false });
  expect(drain.mock.calls.at(-1)?.[0].action).toBe("commit");
  expect(host.exited).toHaveBeenCalledBefore(host.unregister);
  expect(connection.close).toHaveBeenCalledOnce();
  expect(readFileSync(db, "utf8")).toBe("secret");
});
test("reset separately confirms and moves only service state into a private recovery directory without unlinking the lock", async () => {
  const { host, db, lock } = running();
  const ino = lstatSync(lock).ino;
  const custom = join(dirname(db), "personal.txt");
  writeFileSync(custom, "mine");
  expect(await manageSettings("reset", host)).toMatchObject({ ok: true, login: false });
  expect(host.confirm).toHaveBeenCalledWith("reset");
  expect(existsSync(db)).toBe(false);
  expect(lstatSync(lock).ino).toBe(ino);
  expect(readFileSync(custom, "utf8")).toBe("mine");
  const root = join(host.home, ".koto");
  const name = readdirSync(root).find((p) => p.startsWith("recovery-"));
  if (!name) throw Error("missing recovery directory");
  const backup = join(root, name);
  expect(lstatSync(backup).mode & 0o077).toBe(0);
  expect(readFileSync(join(backup, "machine.db"), "utf8")).toBe("secret");
});

test("a matching launchd label alone does not establish ownership", () => {
  const launcher =
    "/Applications/KotoMac.app/Contents/Resources/koto-machine/koto-machine-launcher";
  const info = `gui/501/dev.koto.machine = {
 path = /Applications/KotoMac.app/Contents/Library/LaunchAgents/dev.koto.machine.plist
 program = ${launcher}
 pid = 420
}`;
  expect(matchesAgent(info, 420)).toBe(true);
  expect(matchesAgent(info)).toBe(false);
  expect(matchesAgent(info.replace("pid = 420", ""))).toBe(true);
  expect(matchesAgent(info, 100)).toBe(false);
  expect(matchesAgent(info.replace(launcher, "/fake"), 420)).toBe(false);
  expect(matchesAgent(info.replace("/Applications/", "/tmp/"), 420)).toBe(false);
});

test("recognizes only the Koto ServiceManagement job with its bundle-relative launcher", () => {
  const job = `path = (submitted by smd.335)
managed_by = com.apple.xpc.ServiceManagement
parent bundle identifier = dev.koto.mac
program identifier = Contents/Resources/koto-machine/koto-machine-launcher (mode: 2)`;
  expect(matchesAgent(job)).toBe(true);
  expect(matchesAgent(job + "\npid = 420")).toBe(false);
  expect(matchesAgent(job + "\npid = 420", 420)).toBe(true);
  expect(matchesAgent(job.replace("dev.koto.mac", "other"))).toBe(false);
  expect(matchesAgent(job.replace("launcher", "other"))).toBe(false);
  expect(matchesAgent(job + "\nprogram = /tmp/other")).toBe(false);
});

test("inspection reveals approval, wrong installation and missing or redirected payload without starting anything", async () => {
  const { host, target } = fixture();
  host.status.mockReturnValue("requiresApproval");
  expect((await manageSettings("inspect", host)).message).toContain("批准");
  host.installation.mockReturnValueOnce("wrong-install");
  expect((await manageSettings("inspect", host)).message).toContain("应用程序");
  rmSync(target);
  expect((await manageSettings("inspect", host)).message).toContain("组件");
  symlinkSync(join(host.payload, "bin/node"), target);
  expect((await manageSettings("installLink", host)).ok).toBe(false);
  expect(host.confirm).not.toHaveBeenCalled();
  expect(host.connect).not.toHaveBeenCalled();
});
test("does not follow redirected bin directories or replace a new file created during consent", async () => {
  const { host, link } = fixture();
  symlinkSync(host.payload, join(host.home, ".local"));
  expect((await manageSettings("installLink", host)).ok).toBe(false);
  rmSync(join(host.home, ".local"));
  mkdirSync(dirname(link), { recursive: true });
  host.confirm.mockImplementation(() => {
    writeFileSync(link, "mine");
    return true;
  });
  expect((await manageSettings("installLink", host)).ok).toBe(false);
  expect(readFileSync(link, "utf8")).toBe("mine");
});
test.each(["approval", "remote", "unknown", "different binary", "external", "stale"] as const)(
  "never sends a stop to %s",
  async (reason) => {
    const { host, target, descriptor, db } = running();
    if (reason === "approval") host.status.mockReturnValue("requiresApproval");
    if (reason === "remote") host.current.mockReturnValue(false);
    if (reason === "unknown") host.owned.mockReturnValue(false);
    if (reason === "different binary") target.executablePath = "/tmp/fake";
    if (reason === "external") target.managedBy = "cli";
    if (reason === "stale") host.status.mockReturnValue("notRegistered");
    writeFileSync(descriptor, JSON.stringify(target));
    const report = await manageSettings("reset", host);
    expect(report.ok).toBe(false);
    if (reason === "external") expect(report.message).not.toContain("退出");
    expect(host.connect).not.toHaveBeenCalled();
    expect(host.unregister).not.toHaveBeenCalled();
    expect(readFileSync(db, "utf8")).toBe("secret");
  },
);
test.each(["old", "cancel", "busy", "decline force", "switched"] as const)(
  "defers without a stop request on %s",
  async (reason) => {
    const { host, drain, db, state } = running();
    state.activeTurns = 1;
    if (reason === "old") drain.mockResolvedValue(undefined);
    if (reason === "cancel") host.confirm.mockReturnValue(false);
    if (reason === "decline force") {
      host.busy.mockReturnValue("force");
      host.confirm.mockReturnValueOnce(true).mockReturnValueOnce(false);
    }
    if (reason === "switched") {
      state.activeTurns = 0;
      host.confirm.mockImplementation(() => {
        host.current.mockReturnValue(false);
        return true;
      });
    }
    expect((await manageSettings("reset", host)).ok).toBe(false);
    expect(drain.mock.calls).toEqual([[{ action: "preflight" }]]);
    expect(readFileSync(db, "utf8")).toBe("secret");
  },
);
test("only explicitly confirmed force can interrupt an active terminal", async () => {
  const { host, drain, state } = running();
  state.activeTerminals = 1;
  host.busy.mockReturnValue("force");
  expect((await manageSettings("disable", host)).ok).toBe(true);
  expect(host.confirm.mock.calls).toEqual([["disable"], ["force"]]);
  expect(drain.mock.calls.at(-1)?.[0]).toMatchObject({ action: "commit", confirmInterrupt: true });
});
test.each(["cancel", "timeout"] as const)(
  "releases a paused queue and retains data on %s",
  async (reason) => {
    const { host, drain, db, state } = running();
    state.pendingApprovals = 1;
    host.busy.mockReturnValue("wait");
    const signal = new AbortController();
    vi.useFakeTimers();
    try {
      const result = manageSettings("reset", host, signal.signal);
      await vi.waitFor(() => expect(state.draining).toBe(true));
      if (reason === "cancel") signal.abort();
      await vi.advanceTimersByTimeAsync(60000);
      expect((await result).ok).toBe(false);
      expect(state.draining).toBe(false);
      expect(drain.mock.calls.at(-1)?.[0].action).toBe("cancel");
      expect(host.unregister).not.toHaveBeenCalled();
      expect(readFileSync(db, "utf8")).toBe("secret");
    } finally {
      vi.useRealTimers();
    }
  },
);
test.each([
  "still running",
  "lock held",
  "unregistration failed",
  "registered again",
  "unsafe data",
] as const)("acceptance alone cannot reset when %s", async (reason) => {
  const { host, drain, lock, db } = running();
  const held = new DatabaseSync(lock);
  if (reason === "still running") host.exited.mockReturnValue(false);
  if (reason === "lock held") held.exec("BEGIN EXCLUSIVE");
  if (reason === "unregistration failed") host.unregister.mockReturnValue(false);
  if (reason === "registered again") host.free.mockReturnValue(false);
  if (reason === "unsafe data") symlinkSync(host.home, join(dirname(db), "secrets"));
  vi.useFakeTimers();
  try {
    const result = manageSettings("reset", host);
    await vi.waitFor(() => expect(drain.mock.calls.at(-1)?.[0].action).toBe("commit"));
    await vi.advanceTimersByTimeAsync(12000);
    expect((await result).ok).toBe(false);
    expect(readFileSync(db, "utf8")).toBe("secret");
    if (reason === "still running" || reason === "lock held")
      expect(host.unregister).not.toHaveBeenCalled();
  } finally {
    held.close();
    vi.useRealTimers();
  }
});

test("a failed desktop identity save leaves the original service data in place", async () => {
  const { host, db } = running();
  host.prepareReset.mockImplementation(() => {
    expect(readFileSync(db, "utf8")).toBe("secret");
    throw Error("ENOSPC");
  });
  const result = await manageSettings("reset", host);
  expect(result.ok).toBe(false);
  expect(host.prepareReset).toHaveBeenCalledOnce();
  expect(readFileSync(db, "utf8")).toBe("secret");
  expect(result.message).toContain("~/.koto/recovery-");
});

test("declining reset preserves the database and owner lock before a drain begins", async () => {
  const { host, db, lock, drain } = running();
  const ino = lstatSync(lock).ino;
  host.confirm.mockReturnValueOnce(false);
  expect(await manageSettings("reset", host)).toMatchObject({ ok: false });
  expect(drain.mock.calls.map(([request]) => request.action)).toEqual(["preflight"]);
  expect(host.unregister).not.toHaveBeenCalled();
  expect(readFileSync(db, "utf8")).toBe("secret");
  expect(lstatSync(lock).ino).toBe(ino);
});

test.each(["activeTerminals", "activeTurns", "pendingApprovals", "inFlight"] as const)(
  "updates defer without force or waiting when %s is busy",
  async (field) => {
    const { prepareForUpdate } = await import("./service-settings.ts");
    const { host, state, drain } = running();
    state[field] = 1;
    host.busy.mockReturnValue("force");
    expect((await prepareForUpdate(host, false, true)).ok).toBe(true);
    expect(host.connect).not.toHaveBeenCalled();
    const result = await prepareForUpdate(host, true, true);
    expect(result.ok).toBe(false);
    expect(result.message).not.toContain("审批");
    expect(result.message.includes("待处理请求")).toBe(field === "pendingApprovals");
    expect(result.message).toContain("1 ");
    expect(host.busy).not.toHaveBeenCalled();
    expect(host.unregister).not.toHaveBeenCalled();
    expect(drain.mock.calls.map(([request]) => request.action)).toEqual(["preflight"]);
  },
);

test("a changed release waits across retries for the old PID after discovery disappears", async () => {
  const { prepareForUpdate } = await import("./service-settings.ts");
  const { host, descriptor, db } = running();
  host.exited.mockReturnValue(false);
  vi.useFakeTimers();
  try {
    const pending = prepareForUpdate(host, true, true);
    await vi.waitFor(() => expect(host.exited).toHaveBeenCalledWith(420));
    expect(existsSync(descriptor)).toBe(false);
    await vi.advanceTimersByTimeAsync(12000);
    expect((await pending).ok).toBe(false);
    expect(host.unregister).not.toHaveBeenCalled();
    host.status.mockReturnValue("notRegistered");
    expect((await prepareForUpdate(host, true, true)).ok).toBe(false);
    host.exited.mockReturnValue(true);
    expect((await prepareForUpdate(host, true, true)).ok).toBe(true);
    expect(readFileSync(db, "utf8")).toBe("secret");
  } finally {
    vi.useRealTimers();
  }
});

test("only a changed service requires a free login domain and safe drain support", async () => {
  const { prepareForUpdate } = await import("./service-settings.ts");
  const { host } = fixture();
  host.free.mockReturnValue(false);
  expect((await prepareForUpdate(host, false, false)).ok).toBe(true);
  expect(host.status).not.toHaveBeenCalled();
  expect((await prepareForUpdate(host, true, false)).ok).toBe(false);
  const legacy = running();
  delete legacy.connection.requestDrain;
  expect((await prepareForUpdate(legacy.host, true, true)).ok).toBe(false);
  expect(legacy.host.unregister).not.toHaveBeenCalled();
});
test.each(["commit", "unregister"])(
  "update cancellation after %s records possible service downtime",
  async (point) => {
    const { prepareForUpdate } = await import("./service-settings.ts");
    const { host, connection, db } = running();
    const controller = new AbortController();
    const checkpoints: string[] = [];
    if (point === "commit") connection.close = () => controller.abort();
    else
      host.unregister.mockImplementation(() => {
        host.status.mockReturnValue("notRegistered");
        controller.abort();
        return true;
      });
    const result = await prepareForUpdate(host, true, true, controller.signal, (phase) =>
      checkpoints.push(phase),
    );
    expect(result.ok).toBe(false);
    expect(checkpoints).toEqual(
      point === "commit"
        ? ["stopRequested", "stopCommitted"]
        : ["stopRequested", "stopCommitted", "exited", "unregistering", "unregistered"],
    );
    expect(result.message).toContain("重新启用");
    expect(readFileSync(db, "utf8")).toBe("secret");
  },
);

test("inspect treats notFound with verified bundle plist as not yet registered on a fresh Mac", async () => {
  const { host } = fixture();
  host.status.mockReturnValue("notFound");
  expect(await manageSettings("inspect", host)).toMatchObject({
    ok: false,
    message: "未找到本机后台服务，请重新安装 Koto。",
  });
  expect(await manageSettings("inspect", { ...host, hasPlist: () => true })).toMatchObject({
    ok: true,
    message: "应用托管未启用。",
  });
});

test("inspection reports an absent job even when login registration is enabled", async () => {
  const { host } = fixture();
  host.status.mockReturnValue("enabled");
  expect(await manageSettings("inspect", host)).toMatchObject({
    ok: false,
    login: false,
    message: expect.stringContaining("启用服务"),
  });
});

test("inspection distinguishes an external CLI from a missing login job", async () => {
  const { host, target, descriptor } = running();
  writeFileSync(descriptor, JSON.stringify({ ...target, managedBy: "cli" }));
  expect(await manageSettings("inspect", host)).toMatchObject({
    login: false,
    message: expect.stringContaining("外部 CLI"),
  });
});

test("a same-payload update defers for a busy desktop child and drains it once idle without touching login items", async () => {
  const { prepareForUpdate } = await import("./service-settings.ts");
  const { host, state, target, db } = running();
  host.status.mockReturnValue("notRegistered");
  const desktop = { ...host, child: () => target.pid };
  state.activeTerminals = 1;
  expect(await prepareForUpdate(desktop, false, true)).toMatchObject({
    ok: false,
    message: expect.stringContaining("终端"),
  });
  state.activeTerminals = 0;
  expect(await prepareForUpdate(desktop, false, true)).toMatchObject({ ok: true, login: false });
  expect(host.unregister).not.toHaveBeenCalled();
  expect(readFileSync(db, "utf8")).toBe("secret");
});

test("legacy migration leaves unknown and busy agents alone, then removes the verified login job and preserves data", async () => {
  const { migrateLoginService } = await import("./service-settings.ts");
  const { host, state, db, descriptor } = running();
  host.owned.mockReturnValue(false);
  await expect(migrateLoginService(host)).rejects.toThrow();
  host.owned.mockReturnValue(true);
  state.activeTurns = 1;
  await expect(migrateLoginService(host)).rejects.toThrow("任务");
  expect(existsSync(descriptor)).toBe(true);
  expect(host.status()).toBe("enabled");
  state.activeTurns = 0;
  expect(await migrateLoginService(host)).toBe(true);
  expect(host.status()).toBe("notRegistered");
  expect(readFileSync(db, "utf8")).toBe("secret");
});

test("migration retires a verified loaded login job without a running PID", async () => {
  const { migrateLoginService } = await import("./service-settings.ts");
  const { host, descriptor, db } = running();
  rmSync(descriptor);
  host.free.mockImplementation(() => host.status() === "notRegistered");
  expect(await migrateLoginService(host)).toBe(true);
  expect(host.status()).toBe("notRegistered");
  expect(readFileSync(db, "utf8")).toBe("secret");
});

test("an interrupted login migration explains recovery without reporting an app update", async () => {
  const { migrateLoginService } = await import("./service-settings.ts");
  const { host } = running();
  host.unregister.mockReturnValue(false);
  await expect(migrateLoginService(host)).rejects.toThrow(/迁移中断.*启用服务/);
});

test("dev reset cleans up Grok Build credentials under userdata/secrets/cursor-auth.json", async () => {
  const { host, db } = running();
  const secretsDir = join(dirname(db), "secrets");
  mkdirSync(secretsDir, { recursive: true, mode: 0o700 });
  const cursorAuthPath = join(secretsDir, "cursor-auth.json");
  writeFileSync(cursorAuthPath, JSON.stringify({ accessToken: "tok" }), { mode: 0o600 });
  expect(existsSync(cursorAuthPath)).toBe(true);

  const report = await manageSettings("reset", host);
  expect(report.ok).toBe(true);
  expect(existsSync(cursorAuthPath)).toBe(false);
  expect(existsSync(secretsDir)).toBe(false);
});

test.each(["idle", "busy", "unknown", "cancel", "unknown-cancel", "ownership"])(
  "online update holds admission closed and checks interruption consent: %s",
  async (scenario) => {
    const { prepareForUpdate } = await import("./service-settings.ts");
    const { host, state, target, drain, descriptor } = running();
    host.status.mockReturnValue("notRegistered");
    const normal = drain.getMockImplementation();
    if (!normal) throw Error();
    drain.mockImplementation(async (params) => {
      if (params.action === "preflight") {
        expect(state.draining).toBe(true);
        if (scenario.startsWith("unknown")) throw Error();
        if (scenario !== "idle") state.activeTurns = 2;
      }
      return normal(params);
    });
    const confirmUpdateInterrupt = vi.fn(() => {
      if (scenario === "ownership") host.owned.mockReturnValue(false);
      return !scenario.endsWith("cancel");
    });
    const result = await prepareForUpdate(
      { ...host, child: () => target.pid, confirmUpdateInterrupt },
      false,
      true,
    );
    expect(host.busy).not.toHaveBeenCalled();
    expect(host.confirm).not.toHaveBeenCalled();
    if (scenario === "idle") expect(confirmUpdateInterrupt).not.toHaveBeenCalled();
    else {
      expect(confirmUpdateInterrupt).toHaveBeenCalledOnce();
      expect(confirmUpdateInterrupt).toHaveBeenCalledWith(
        scenario.startsWith("unknown") ? undefined : "2 个任务",
      );
    }
    const calls = drain.mock.calls.map(([params]) => params);
    if (scenario.endsWith("cancel") || scenario === "ownership") {
      expect(result.ok).toBe(false);
      if (scenario.endsWith("cancel")) expect(result.cancelled).toBe(true);
      expect(calls.map((p) => p.action)).toEqual(["begin", "preflight", "cancel"]);
      expect(state.draining).toBe(false);
      expect(existsSync(descriptor)).toBe(true);
    } else {
      expect(result.ok).toBe(true);
      expect(calls.map((p) => p.action)).toEqual(["begin", "preflight", "commit"]);
      expect(calls[2]).toEqual({
        action: "commit",
        lease: expect.any(String),
        ...(scenario === "idle" ? {} : { confirmInterrupt: true }),
      });
    }
  },
);

test("an expired interruption prompt releases admission without committing a stop", async () => {
  const { prepareForUpdate } = await import("./service-settings.ts");
  const { host, state, drain } = running();
  state.pendingApprovals = 1;
  const clock = vi.spyOn(Date, "now");
  try {
    const result = await prepareForUpdate(
      {
        ...host,
        confirmUpdateInterrupt: () => {
          clock.mockReturnValue(Date.now() + 61_000);
          return true;
        },
      },
      true,
      true,
    );
    expect(result.ok).toBe(false);
    expect(result.message).toContain("超时");
    expect(state.draining).toBe(false);
    expect(drain.mock.calls.map(([p]) => p.action)).toEqual(["begin", "preflight", "cancel"]);
  } finally {
    clock.mockRestore();
  }
});
