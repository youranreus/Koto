import { EventEmitter } from "node:events";
import { expect, test, vi } from "vitest";
import { monitorRestart } from "./update-monitor.ts";
import { restartTicket } from "./update-restart.ts";

const fake = vi.hoisted(() => ({
  exists: vi.fn(),
  load: vi.fn(),
  save: vi.fn(),
  swap: vi.fn(),
  inspect: vi.fn(),
  spawn: vi.fn(),
  stat: vi.fn(),
  write: vi.fn(),
  tool: vi.fn(),
}));
vi.mock("node:child_process", () => ({ spawn: fake.spawn }));
vi.mock("node:fs", () => ({
  existsSync: fake.exists,
  lstatSync: fake.stat,
  realpathSync: (path: string) => path,
  writeFileSync: fake.write,
}));
vi.mock("node:fs/promises", () => ({ rm: vi.fn(), rmdir: vi.fn() }));
vi.mock("@koto/client-core", () => ({ PrivateJsonFile: vi.fn() }));
vi.mock("./update-macos.ts", () => ({
  exchangeBundles: fake.swap,
  inspectLocalBundle: fake.inspect,
  systemTool: fake.tool,
  updateReceipt: () => fake,
}));

test.each([
  "early crash",
  "workspace started",
  "service changed",
  "untrusted original",
  "wrong seal",
  "legacy",
  "stale ticket",
  "changed identity",
])("restart supervisor protects the backup on %s", async (scenario) => {
  vi.clearAllMocks();
  const backup = ".koto-update-ABC123";
  const version = "1.0.2";
  const ticket = restartTicket("none", version, backup);
  const plan = {
    ...ticket,
    version,
    backup,
    parent: 123,
    system: "/fake",
    originalSeal: scenario === "untrusted original" ? null : "old",
    installedSeal: "new",
    started: Date.now(),
    waitingMs: 0,
    unchanged: scenario !== "service changed",
  };
  fake.load.mockReturnValue({
    ...plan,
    phase: "restarting",
    proof: scenario === "stale ticket" ? "invalid" : ticket.proof,
  });
  fake.exists.mockImplementation(
    (path: string) => path.endsWith(".started") && scenario === "workspace started",
  );
  let swapped = false,
    launched = false;
  fake.stat.mockImplementation((path: string) => ({
    isDirectory: () => true,
    dev: 1,
    ino:
      scenario === "changed identity" && launched
        ? 4
        : path.endsWith(backup)
          ? 3
          : path.includes(backup) !== swapped
            ? 1
            : 2,
  }));
  fake.tool.mockResolvedValue({ stdout: scenario === "legacy" ? "" : "1" });
  fake.inspect.mockImplementation((path: string) => ({
    payload: "same",
    seal:
      scenario === "wrong seal" ? "unexpected" : path.includes(backup) !== swapped ? "old" : "new",
  }));
  fake.swap.mockImplementation(() => {
    swapped = true;
  });
  fake.spawn.mockImplementation(() => {
    launched = true;
    const child = Object.assign(new EventEmitter(), { unref: vi.fn() });
    queueMicrotask(() => child.emit("exit", 1));
    return child;
  });
  let pending = true;
  await monitorRestart(plan, () => {
    if (pending) {
      pending = false;
      return 123;
    }
    return 1;
  });
  if (scenario === "early crash") {
    expect(fake.swap).toHaveBeenCalledOnce();
    expect(fake.spawn).toHaveBeenCalledTimes(2);
    expect(fake.save).toHaveBeenLastCalledWith({ backup, version, phase: "rolledBack" });
  } else {
    expect(fake.swap).not.toHaveBeenCalled();
    expect(fake.save).not.toHaveBeenCalled();
    expect(fake.spawn).toHaveBeenCalledTimes(scenario === "stale ticket" ? 0 : 1);
  }
});
