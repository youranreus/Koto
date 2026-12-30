import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { assetUrl } from "./update-feed.ts";
import { verifyImage } from "./update-macos.ts";
import { createUpdates } from "./update-manager.ts";

vi.mock("./update-macos.ts", () => ({ verifyImage: vi.fn(async () => {}) }));
function release(version: string) {
  return {
    version,
    date: "2026-12-26",
    notes: "更新",
    history: [],
    arch: "arm64",
    size: version.length,
    urls: [assetUrl(version, "arm64")],
    sha: "sha256:" + createHash("sha256").update(version).digest("hex"),
  };
}
const roots: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "update-state-"));
  roots.push(root);
  const request = vi.fn();
  vi.stubGlobal("fetch", request);
  const prepare = vi.fn(async () => vi.fn());
  const start = (installed = "1.0.0", auto = false) =>
    createUpdates(root, installed, () => {}, auto, "arm64", prepare);
  return { request, start, prepare };
}
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
test("coalesces checks, retains a skipped version across restart and failure, discovers a higher version", async () => {
  const { request, start } = fixture();
  const updates = start();
  request.mockResolvedValueOnce(Response.json(release("1.0.1")));
  await Promise.all([updates.check(), updates.check()]);
  expect(request).toHaveBeenCalledOnce();
  expect(verifyImage).not.toHaveBeenCalled();
  updates.skip("1.0.1");
  updates.automatic(false);
  const restored = start();
  request.mockRejectedValue(Error("network"));
  expect(await restored.check()).toBe(false);
  expect(restored.state).toMatchObject({
    automatic: false,
    skipped: "1.0.1",
    latest: { version: "1.0.1" },
  });
  request.mockResolvedValueOnce(Response.json(release("1.0.2")));
  await restored.check();
  expect(restored.state.latest?.version).toBe("1.0.2");
  expect(() => restored.download("1.0.1", false)).toThrow();
});
test("schedules after startup, suppresses early checks after restart and honors opt out", async () => {
  vi.useFakeTimers();
  const { request, start } = fixture();
  request.mockImplementation(async () => Response.json(release("1.0.1")));
  const updates = start("1.0.0", true);
  await vi.advanceTimersByTimeAsync(29999);
  expect(request).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(request).toHaveBeenCalledOnce();
  expect(updates.state.latest?.version).toBe("1.0.1");
  vi.clearAllTimers();
  vi.setSystemTime(updates.state.checked);
  const restored = start("1.0.0", true);
  const count = request.mock.calls.length;
  await vi.advanceTimersByTimeAsync(3600000);
  expect(request).toHaveBeenCalledTimes(count);
  restored.automatic(false);
  await vi.advanceTimersByTimeAsync(6 * 3600000);
  expect(request).toHaveBeenCalledTimes(count);
});
test("a failed replacement never discards a previously verified image", async () => {
  const { request, start } = fixture();
  const original = release("1.0.1"),
    next = release("1.0.2");
  const updates = start();
  request
    .mockResolvedValueOnce(Response.json(original))
    .mockResolvedValueOnce(new Response(original.version));
  await updates.check();
  updates.download(original.version, false);
  await vi.waitFor(() => expect(updates.state.ready).toEqual(original));
  const restored = start();
  await restored.restoring;
  expect(restored.state.ready).toEqual(original);
  request.mockResolvedValueOnce(Response.json(next)).mockResolvedValueOnce(new Response("wrong"));
  await restored.check();
  expect(await restored.download(next.version, false)).toBe(false);
  expect(restored.state.error).toContain("验证");
  expect(restored.state.error).not.toContain("存储空间");
  expect(restored.state.detail).toBe("更新包不完整");
  expect(restored.state.ready).toEqual(original);
  expect(existsSync(restored.image(next))).toBe(false);
  expect(existsSync(restored.image(original))).toBe(true);
  const restarted = start(original.version);
  expect(restarted.state.ready).toBeNull();
  expect(restarted.state.completed).toBeNull();
  expect(restarted.confirmRestart()).toBe(true);
  expect(restarted.state.completed).toEqual(original);
  expect(restarted.state.latest).toEqual(next);
});

test.each(["foreground", "background", "cancel"])(
  "only a verified foreground download authorizes installation: %s",
  async (mode) => {
    const { request, start } = fixture();
    const updates = start();
    const feed = release("1.0.2");
    request
      .mockResolvedValueOnce(Response.json(feed))
      .mockResolvedValueOnce(new Response(feed.version));
    await updates.check();
    const done = updates.download(feed.version, false);
    if (mode === "background") updates.background();
    if (mode === "cancel") updates.cancel();
    expect(await done).toBe(mode === "foreground");
    expect(updates.state.ready).toEqual(mode === "cancel" ? null : feed);
    expect(updates.state.stage).toBe("idle");
  },
);

test("backgrounding during preparation revokes automatic install and relaunch rechecks before ready", async () => {
  const { request, start, prepare } = fixture();
  const feed = release("1.0.2");
  const updates = start();
  request
    .mockResolvedValueOnce(Response.json(feed))
    .mockResolvedValueOnce(new Response(feed.version));
  await updates.check();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof prepare>>>();
  prepare.mockImplementationOnce(() => pending.promise);
  const download = updates.download(feed.version, false);
  await vi.waitFor(() => expect(prepare).toHaveBeenCalledOnce());
  expect(updates.state.ready).toBeNull();
  expect(updates.state.stage).toBe("verify");
  updates.background();
  pending.resolve(vi.fn());
  expect(await download).toBe(false);
  const restored = start();
  expect(restored.state.ready).toBeNull();
  expect(restored.state.stage).toBe("verify");
  await restored.restoring;
  expect(restored.state.ready).toEqual(feed);
  expect(prepare).toHaveBeenLastCalledWith(
    feed,
    restored.image(feed),
    expect.any(AbortSignal),
    true,
  );
});

test("reports low storage when preparing the bundle runs out of space", async () => {
  const { request, start, prepare } = fixture();
  const updates = start();
  const feed = release("1.0.1");
  request
    .mockResolvedValueOnce(Response.json(feed))
    .mockResolvedValueOnce(new Response(feed.version));
  prepare.mockRejectedValueOnce(Object.assign(new Error(), { code: "ENOSPC" }));
  await updates.check();
  expect(await updates.download(feed.version, false)).toBe(false);
  expect(updates.state.error).toContain("存储空间不足");
  expect(updates.state.ready).toBeNull();
});
