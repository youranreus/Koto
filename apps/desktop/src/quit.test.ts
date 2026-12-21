import { expect, test, vi } from "vitest";
import { quitGesture } from "./quit.ts";

test("⌘Q ignores repeats, allows Escape, expires after two seconds and confirms by hold or a second press", async () => {
  vi.useFakeTimers();
  try {
    const show = vi.fn();
    const quit = vi.fn();
    const key = quitGesture(show, quit, async () => "将中断 1 个任务");
    key("down");
    await vi.advanceTimersByTimeAsync(999);
    expect(show).toHaveBeenLastCalledWith("按住或再次按 ⌘Q 退出", "将中断 1 个任务");
    key("repeat");
    key("cancel");
    await vi.advanceTimersByTimeAsync(1001);
    expect(show).toHaveBeenLastCalledWith("");
    key("down");
    key("up");
    await vi.advanceTimersByTimeAsync(2001);
    expect(show).toHaveBeenLastCalledWith("");
    key("down");
    await vi.advanceTimersByTimeAsync(999);
    expect(quit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(quit).toHaveBeenCalledOnce();
    key("down");
    key("releaseCommand");
    await vi.advanceTimersByTimeAsync(1100);
    expect(quit).toHaveBeenCalledOnce();
    key("up");
    key("down");
    expect(quit).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

test("menu quit lists only interrupted work and a cancelled quit leaves the child running", async () => {
  const { quitImpact, allowQuit } = await import("./quit.ts");
  const state = {
    activeTurns: 2,
    pendingApprovals: 1,
    activeTerminals: 0,
    inFlight: 0,
    draining: false,
  };
  expect(quitImpact(state)).toBe("将中断 2 个任务、1 项待审批操作");
  const ask = vi.fn(() => false);
  const requestDrain = vi.fn(async ({ action }: { action: string }) =>
    action === "preflight"
      ? state
      : action === "begin"
        ? ("started" as const)
        : ("accepted" as const),
  );
  const connection = {
    connected: true,
    machineId: "local",
    epochId: "epoch",
    requestDrain,
    request: vi.fn(),
    subscribe: vi.fn(),
    onClose: vi.fn(),
    close: vi.fn(),
  };
  expect(await allowQuit(connection, ask)).toBe(false);
  expect(ask).toHaveBeenCalledWith("将中断 2 个任务、1 项待审批操作");
  state.activeTurns = state.pendingApprovals = 0;
  expect(await allowQuit(connection, ask)).toBe(true);
  expect(ask).toHaveBeenCalledOnce();
});

test("confirmed quit waits for the owned child to finish cleanup", async () => {
  const { spawn } = await import("node:child_process");
  const { once } = await import("node:events");
  const { stopDesktopChild } = await import("./quit.ts");
  const child = spawn(
    process.execPath,
    [
      "-e",
      `
    process.on("SIGTERM", () => setTimeout(() => process.exit(0), 25));
    setInterval(() => {}, 1000);
    console.log("ready");
  `,
    ],
    { env: {} },
  );
  try {
    await once(child.stdout, "data");
    await stopDesktopChild(child);
    expect(child.exitCode).toBe(0);
  } finally {
    if (child.exitCode === null) child.kill("SIGKILL");
  }
});
