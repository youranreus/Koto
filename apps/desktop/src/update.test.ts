import { expect, test, vi } from "vitest";
import { installUpdate, recoverUpdate } from "./update.ts";

function fixture() {
  const versions = [
    { version: "1.0.0", payload: "one", seal: "x" },
    { version: "1.0.1", payload: "one", seal: "x" },
  ];
  const host = {
    current: () => true,
    inspect: vi.fn(async (slot: "installed" | "staged") => versions[slot === "installed" ? 0 : 1]),
    confirm: vi.fn(() => true),
    prepare: vi.fn(async (_changed: boolean) => ({ ok: true, message: "" })),
    swap: vi.fn(() => {
      versions.reverse();
    }),
    scheduleRestart: vi.fn(),
    resume: vi.fn(() => true),
  };
  return { host, versions };
}
test("only a verified newer Electron release confirmed by the user can replace a working app", async () => {
  const { host, versions } = fixture();
  host.confirm.mockReturnValueOnce(false);
  expect((await installUpdate(host)).ok).toBe(false);
  expect(host.prepare).not.toHaveBeenCalled();
  expect(host.swap).not.toHaveBeenCalled();
  expect((await installUpdate(host)).ok).toBe(true);
  expect(host.prepare).toHaveBeenCalledWith(false);
  expect(versions[0]?.version).toBe("1.0.1");
  expect(host.scheduleRestart).toHaveBeenCalledOnce();
});
test("failed launch restores the verified previous Electron bundle and service", async () => {
  const { host, versions } = fixture();
  Object.assign(versions[1] ?? {}, { payload: "two" });
  host.scheduleRestart.mockImplementationOnce(() => {
    throw Error();
  });
  expect((await installUpdate(host)).ok).toBe(false);
  expect(host.prepare).toHaveBeenCalledWith(true);
  expect(host.resume).toHaveBeenCalledOnce();
  expect(versions[0]?.version).toBe("1.0.0");
});
test.each([
  "unsigned",
  "replay",
  "downgrade",
  "missing original",
  "tampered after approval",
  "timeout",
  "lost backup",
])("stops safely on %s", async (reason) => {
  const { host, versions } = fixture();
  if (reason === "unsigned")
    host.inspect.mockResolvedValueOnce(versions[0]).mockRejectedValueOnce(Error());
  if (reason === "missing original") host.inspect.mockResolvedValueOnce(undefined);
  if (reason === "downgrade" || reason === "replay")
    Object.assign(versions[1] ?? {}, { version: reason === "replay" ? "1.0.0" : "0.9.9" });
  if (reason === "timeout") host.prepare.mockResolvedValueOnce({ ok: false, message: "超时" });
  if (reason === "tampered after approval")
    host.prepare.mockImplementationOnce(async () => {
      versions[1] = { version: "1.0.1", payload: "one", seal: "y" };
      return { ok: true, message: "" };
    });
  if (reason === "lost backup")
    host.scheduleRestart.mockImplementationOnce(async () => {
      versions.pop();
      throw Error();
    });
  const result = await installUpdate(host);
  expect(result.ok).toBe(false);
  if (reason === "lost backup" || reason === "missing original")
    expect(result.message).toContain("停止更新");
  if (reason === "lost backup") expect(host.swap).toHaveBeenCalledOnce();
  else expect(host.swap).not.toHaveBeenCalled();
});
test("installation cannot commit if the initiating window disappears after exchange", async () => {
  const { host, versions } = fixture();
  host.swap.mockImplementationOnce(() => {
    versions.reverse();
    host.current = () => false;
  });
  expect((await installUpdate(host)).ok).toBe(false);
  expect(versions[0]?.version).toBe("1.0.0");
});

test("a failed request to restart the installed version reverts the exchange", async () => {
  const { host, versions } = fixture();
  host.scheduleRestart.mockImplementationOnce(() => {
    throw Error();
  });
  expect((await installUpdate(host)).ok).toBe(false);
  expect(versions[0]?.version).toBe("1.0.0");
});
test("a different release cannot replace the approved app between exchange and relaunch", async () => {
  const { host, versions } = fixture();
  host.swap.mockImplementationOnce(() => {
    versions.reverse();
    versions[0] = { version: "1.0.1", payload: "one", seal: "unapproved" };
  });
  expect((await installUpdate(host)).ok).toBe(false);
  expect(host.scheduleRestart).not.toHaveBeenCalled();
  expect(versions[0]?.version).toBe("1.0.0");
});
test("an ambiguous exchange never assumes the old service may safely resume", async () => {
  const { host } = fixture();
  host.swap.mockImplementationOnce(() => {
    throw Error();
  });
  const result = await installUpdate(host);
  expect(result.message).toContain("无法确认");
  expect(host.resume).not.toHaveBeenCalled();
  expect(host.scheduleRestart).not.toHaveBeenCalled();
});
test.each([
  "confirmed",
  "cancelled",
  "service still running",
  "Swift or unsigned",
  "substituted backup",
  "reversed",
  "post-swap damage",
])("manual recovery outside a failed app launch: %s", async (scenario) => {
  const { host, versions } = fixture();
  versions.reverse();
  const previous = versions[1];
  if (!previous) throw Error();
  if (scenario === "reversed") versions.reverse();
  if (scenario === "Swift or unsigned")
    host.inspect.mockResolvedValueOnce(versions[0]).mockRejectedValueOnce(Error());
  const result = await recoverUpdate({
    ...host,
    confirm: () => {
      if (scenario === "substituted backup") versions[1] = { ...previous, seal: "other" };
      return scenario !== "cancelled";
    },
    checkIdle: () => {
      if (scenario === "service still running") throw Error();
    },
    swap() {
      host.swap();
      if (scenario === "post-swap damage") versions[0] = { ...previous, payload: "changed" };
    },
  });
  expect(result.ok).toBe(scenario === "confirmed");
  expect(host.swap).toHaveBeenCalledTimes(
    ["confirmed", "post-swap damage"].includes(scenario) ? 1 : 0,
  );
  expect(host.scheduleRestart).not.toHaveBeenCalled();
  expect(host.resume).not.toHaveBeenCalled();
});

test("failed rollback never claims the previous version is missing when exchange is uncertain", async () => {
  const { host, versions } = fixture();
  host.scheduleRestart.mockImplementationOnce(() => {
    throw Error();
  });
  host.swap
    .mockImplementationOnce(() => {
      versions.reverse();
    })
    .mockImplementationOnce(() => {
      throw Error();
    });
  expect((await installUpdate(host)).message).toContain("无法确认");
  expect(host.resume).not.toHaveBeenCalled();
});
test("relaunch is blocked when the rollback copy vanished during exchange", async () => {
  const { host, versions } = fixture();
  host.swap.mockImplementationOnce(() => {
    versions.reverse();
    versions.pop();
  });
  expect((await installUpdate(host)).ok).toBe(false);
  expect(host.scheduleRestart).not.toHaveBeenCalled();
  expect(host.resume).not.toHaveBeenCalled();
});

test("starts both initial bundle checks before waiting for either", async () => {
  const { host } = fixture();
  const result = installUpdate(host);
  expect(host.inspect.mock.calls).toEqual([["installed"], ["staged"]]);
  expect((await result).ok).toBe(true);
});

test.each(["success", "invalid candidate", "changed target", "lost backup", "restart failed"])(
  "an identity-only installation is never executed or restored on %s",
  async (scenario) => {
    const { host, versions } = fixture();
    const original = versions[0];
    host.inspect.mockImplementation(async (slot) => {
      const release = versions[slot === "installed" ? 0 : 1];
      if (release === original || scenario === "invalid candidate") throw Error();
      return release;
    });
    const identifyOriginal = vi.fn(async (slot: "installed" | "staged") => {
      const replaced =
        (scenario === "changed target" && host.prepare.mock.calls.length > 0) ||
        (scenario === "lost backup" && slot === "staged");
      return { version: "1.0.0", id: replaced ? "different" : "original" };
    });
    if (scenario === "restart failed") host.scheduleRestart.mockRejectedValueOnce(Error());
    const result = await installUpdate({ ...host, identifyOriginal });
    expect(result.ok).toBe(scenario === "success");
    expect(host.resume).not.toHaveBeenCalled();
    expect(host.swap).toHaveBeenCalledTimes(
      scenario === "invalid candidate" || scenario === "changed target" ? 0 : 1,
    );
    if (scenario !== "invalid candidate") expect(host.prepare).toHaveBeenCalledWith(true);
    if (scenario === "lost backup") expect(host.scheduleRestart).not.toHaveBeenCalled();
  },
);
