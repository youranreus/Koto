import { expect, test, vi } from "vitest";
import { installUpdate } from "./update.ts";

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
    launch: vi.fn(async () => {}),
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
  expect(host.launch).toHaveBeenCalledOnce();
});
test("failed launch restores the verified previous Electron bundle and service", async () => {
  const { host, versions } = fixture();
  Object.assign(versions[1] ?? {}, { payload: "two" });
  host.launch.mockRejectedValueOnce(Error());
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
    host.launch.mockImplementationOnce(async () => {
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
test("installation cannot commit if the initiating window disappears during the launch check", async () => {
  const { host, versions } = fixture();
  host.launch.mockImplementationOnce(async () => {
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
test("a different release cannot replace the approved app between the probe and relaunch", async () => {
  const { host, versions } = fixture();
  host.launch.mockImplementationOnce(async () => {
    versions[0] = { version: "1.0.1", payload: "one", seal: "unapproved" };
  });
  expect((await installUpdate(host)).ok).toBe(false);
  expect(host.scheduleRestart).not.toHaveBeenCalled();
  expect(versions[0]?.version).toBe("1.0.0");
});
