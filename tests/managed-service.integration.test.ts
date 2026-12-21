import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { manageService } from "../apps/desktop/src/managed.ts";
import { MachineDaemon } from "../apps/machine/src/daemon.ts";

test("a healthy CLI keeps ownership when connecting and an unconfirmed exit blocks takeover", async ({
  onTestFinished,
}) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "koto-service-")));
  const stopped = vi.fn();
  const daemon = new MachineDaemon({
    onShutdownRequested: stopped,
    baseDir: join(home, ".koto"),
    port: 0,
    managedBy: "cli",
    autoConnectHub: false,
    autoProbeHarnessesOnStart: false,
    shellCapturer: async () => ({}),
  });
  onTestFinished(async () => {
    await daemon.shutdown({ drainTimeoutMs: 1000 });
    rmSync(home, { recursive: true, force: true });
  });
  const expected = await daemon.start();
  const host = {
    home,
    status: () => "notRegistered" as const,
    free: () => true,
    confirm: vi.fn(() => true),
    register: vi.fn(() => "enabled" as const),
    current: () => true,
  };
  const offer = vi.fn();
  await expect(manageService("embedded", "connect", host, offer)).resolves.toEqual(expected);
  expect(offer).toHaveBeenLastCalledWith(true);
  await expect(manageService("cli", "connect", host, offer)).resolves.toEqual(expected);
  expect(offer).toHaveBeenLastCalledWith(false);
  expect(host.confirm).not.toHaveBeenCalled();
  await expect(manageService("embedded", "takeover", host, offer)).rejects.toThrow("退出");
  expect(host.confirm).toHaveBeenCalledWith(true);
  expect(stopped).toHaveBeenCalledWith("local_drain");
  expect(host.register).not.toHaveBeenCalled();
  // The daemon stopped, but its host process (this worker) is still alive.
  const retry = { ...host, register: vi.fn(() => "failed" as const) };
  await expect(manageService("embedded", "enable", retry)).rejects.toThrow("退出");
  expect(retry.register).not.toHaveBeenCalled();
  await expect(manageService("embedded", "connect", host, offer)).rejects.toThrow("尚未启动");
}, 15000);

test("after manual CLI exit a registration failure preserves identity and explicit retry starts only one replacement", async ({
  onTestFinished,
}) => {
  const home = realpathSync(mkdtempSync(join(tmpdir(), "koto-takeover-")));
  const options = {
    baseDir: join(home, ".koto"),
    port: 0,
    autoConnectHub: false,
    autoProbeHarnessesOnStart: false,
    shellCapturer: async () => ({}),
  };
  const external = new MachineDaemon({ ...options, managedBy: "cli" });
  const embedded = new MachineDaemon({ ...options, managedBy: "app" });
  onTestFinished(async () => {
    await external.shutdown({ drainTimeoutMs: 1000 });
    await embedded.shutdown({ drainTimeoutMs: 1000 });
    rmSync(home, { recursive: true, force: true });
  });
  const cli = await external.start();
  const host = {
    home,
    current: () => true,
    status: () => "notRegistered" as const,
    free: () => true,
    confirm: vi.fn(() => true),
    register: vi.fn(() => "failed" as const),
  };
  await expect(manageService("embedded", "connect", host)).resolves.toEqual(cli);
  await external.shutdown({ drainTimeoutMs: 1000 });
  await expect(manageService("embedded", "takeover", host)).rejects.toThrow("尚未启动");
  expect(host.register).not.toHaveBeenCalled();
  await expect(manageService("embedded", "enable", host)).rejects.toThrow(
    "未能启用应用托管。请检查本机后台服务状态后重试。",
  );
  expect(host.confirm).toHaveBeenCalledWith(false);
  expect(host.register).toHaveBeenCalledTimes(1);
  let start: ReturnType<MachineDaemon["start"]> | undefined;
  const register = vi.fn((safe: () => boolean) => {
    expect(safe()).toBe(true);
    start = embedded.start();
    return "enabled" as const;
  });
  const replacement = await manageService("embedded", "enable", { ...host, register });
  expect(replacement).toEqual(await start);
  expect(replacement.machineId).toBe(cli.machineId);
  expect(replacement.ownerId).not.toBe(cli.ownerId);
  await expect(manageService("embedded", "enable", { ...host, register })).resolves.toEqual(
    replacement,
  );
  expect(register).toHaveBeenCalledTimes(1);
});
