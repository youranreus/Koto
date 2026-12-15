import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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
    register: vi.fn(() => "requiresApproval" as const),
  };
}

test("manual enable never duplicates a registered or pending service", async () => {
  const io = host();
  await expect(manageService("embedded", "enable", io)).rejects.toThrow("批准");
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
  await expect(manageService("embedded", "enable", io)).rejects.toThrow("批准");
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
