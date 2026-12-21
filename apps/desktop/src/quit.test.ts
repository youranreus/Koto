import { expect, test, vi } from "vitest";
import { type QuitImpact, quitGesture } from "./quit.ts";

const task = { activeTurns: 1, pendingApprovals: 0, activeTerminals: 0, inFlight: 0 };

test("⌘Q ignores repeats, allows Escape, expires after two seconds and confirms by hold or a second press", async () => {
  vi.useFakeTimers();
  try {
    const show = vi.fn();
    const quit = vi.fn();
    const key = quitGesture(
      show,
      quit,
      async () => task,
      async () => null,
    );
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
    await vi.advanceTimersByTimeAsync(0);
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
  expect(quitImpact(state)).toMatchObject({ activeTurns: 2, pendingApprovals: 1 });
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

test("a fast double press cannot confirm work first shown after the second press", async () => {
  const show = vi.fn();
  const quit = vi.fn();
  const pending = Promise.withResolvers<QuitImpact>();
  const key = quitGesture(
    show,
    quit,
    () => pending.promise,
    async () => null,
  );
  key("down");
  key("up");
  key("down");
  expect(quit).not.toHaveBeenCalled();
  pending.resolve(task);
  await vi.waitFor(() =>
    expect(show).toHaveBeenLastCalledWith("按住或再次按 ⌘Q 退出", "将中断 1 个任务"),
  );
  expect(quit).not.toHaveBeenCalled();
  key("up");
  key("down");
  await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce());
});

test("work arriving after an idle HUD must be shown before the drain can commit", async () => {
  const { verifyQuit } = await import("./quit.ts");
  const show = vi.fn();
  const quit = vi.fn();
  const state = {
    activeTurns: 0,
    pendingApprovals: 0,
    activeTerminals: 1,
    inFlight: 0,
    draining: true,
  };
  const requestDrain = vi.fn(async ({ action }: { action: string }) =>
    action === "preflight"
      ? state
      : action === "begin"
        ? ("started" as const)
        : action === "cancel"
          ? ("cancelled" as const)
          : ("accepted" as const),
  );
  const key = quitGesture(
    show,
    quit,
    async () => null,
    (warned, signal) =>
      verifyQuit(
        {
          requestDrain,
          connected: true,
          machineId: "local",
          epochId: "epoch",
          request: vi.fn(),
          subscribe: vi.fn(),
          onClose: vi.fn(),
          close: vi.fn(),
        },
        warned,
        signal,
      ),
  );
  key("down");
  key("up");
  key("down");
  await vi.waitFor(() =>
    expect(show).toHaveBeenLastCalledWith("按住或再次按 ⌘Q 退出", "将中断 1 个活跃终端"),
  );
  expect(quit).not.toHaveBeenCalled();
  expect(requestDrain.mock.calls.some(([p]) => p.action === "commit")).toBe(false);
  key("up");
  key("down");
  await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce());
  expect(requestDrain).toHaveBeenCalledWith(
    expect.objectContaining({ action: "commit", confirmInterrupt: true }),
  );
});

test.each(["cancel", "timeout"] as const)("a late validation cannot quit after %s", async (end) => {
  vi.useFakeTimers();
  try {
    const show = vi.fn();
    const quit = vi.fn();
    const pending = Promise.withResolvers<QuitImpact>();
    const verify = vi.fn((_warning: QuitImpact, _signal: AbortSignal) => pending.promise);
    const key = quitGesture(show, quit, async () => null, verify);
    key("down");
    await vi.advanceTimersByTimeAsync(1000);
    expect(verify).toHaveBeenCalledOnce();
    if (end === "cancel") key("cancel");
    else await vi.advanceTimersByTimeAsync(1000);
    expect(verify.mock.calls[0]?.[1].aborted).toBe(true);
    pending.resolve(null);
    await vi.advanceTimersByTimeAsync(1);
    expect(quit).not.toHaveBeenCalled();
    expect(show).toHaveBeenLastCalledWith("");
  } finally {
    vi.useRealTimers();
  }
});

test("a stalled preflight visibly warns before a hold can confirm", async () => {
  vi.useFakeTimers();
  try {
    const show = vi.fn();
    const quit = vi.fn();
    const pending = Promise.withResolvers<QuitImpact>();
    const key = quitGesture(
      show,
      quit,
      () => pending.promise,
      async (warning) => (warning === "unknown" ? null : task),
    );
    key("down");
    await vi.advanceTimersByTimeAsync(500);
    expect(show).toHaveBeenLastCalledWith(
      "按住或再次按 ⌘Q 退出",
      expect.stringContaining("无法确认"),
    );
    expect(quit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(500);
    expect(quit).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});

test("Escape releases the admission lock even when the final check stalls", async () => {
  const { verifyQuit } = await import("./quit.ts");
  const pending = Promise.withResolvers<unknown>();
  const controller = new AbortController();
  const close = vi.fn();
  const requestDrain = vi.fn(async ({ action }: { action: string }) =>
    action === "preflight" ? pending.promise : "started",
  );
  const result = verifyQuit(
    {
      requestDrain,
      connected: true,
      machineId: "local",
      epochId: "epoch",
      request: vi.fn(),
      subscribe: vi.fn(),
      onClose: vi.fn(),
      close,
    },
    null,
    controller.signal,
  );
  await vi.waitFor(() => expect(requestDrain).toHaveBeenCalledWith({ action: "preflight" }));
  controller.abort();
  expect(close).toHaveBeenCalledOnce();
  pending.resolve({
    activeTurns: 0,
    pendingApprovals: 0,
    activeTerminals: 0,
    inFlight: 0,
    draining: true,
  });
  await result;
  expect(requestDrain.mock.calls.some(([p]) => p.action === "commit")).toBe(false);
});
