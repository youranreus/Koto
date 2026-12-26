import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { assetUrl, parseFeed, sources } from "./update-feed.ts";
import { readFeed, receiveImage, verifyDigest } from "./update-source.ts";

const feed = parseFeed({
  version: "1.2.0",
  arch: "arm64",
  notes: "新版本",
  date: "2026-12-26",
  sha: "sha256:" + createHash("sha256").update("abcdef").digest("hex"),
  size: 6,
  urls: [assetUrl("1.2.0", "arm64")],
  history: [],
});
const files: string[] = [];
function path() {
  const directory = mkdtempSync(join(tmpdir(), "koto-update-"));
  files.push(directory);
  return join(directory, "test.dmg");
}
afterEach(() => {
  for (const file of files.splice(0)) rmSync(file, { recursive: true, force: true });
});
test("discovery reads only static metadata and falls back on invalid content", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response("<html>"))
    .mockResolvedValueOnce(
      Response.redirect("https://github.com/youranreus/Koto/releases/download/v1.2.0/latest.json"),
    )
    .mockResolvedValueOnce(Response.redirect("https://release-assets.githubusercontent.com/file"))
    .mockResolvedValueOnce(Response.json(feed));
  expect(await readFeed(request)).toEqual(feed);
  expect(request.mock.calls.slice(0, 2).map((c) => c[0])).toEqual(sources);
  expect(request).toHaveBeenCalledTimes(4);
});
test("diagnostics preserve actual status codes without leaking private response data", async () => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response("secret", { status: 439 }))
    .mockResolvedValueOnce(new Response("secret", { status: 429 }));
  await expect(readFeed(request)).rejects.toThrow(
    /^官网 · 服务器响应异常（HTTP 439）\nGitHub · 请求过于频繁（HTTP 429）$/,
  );
});
test.each([
  "https://release-assets.githubusercontent.com.malicious.invalid/",
  "https://user@release-assets.githubusercontent.com/",
  "http://127.0.0.1/",
  "https://release-assets.githubusercontent.com:8443/",
])("blocks untrusted redirects to %s", async (target) => {
  const request = vi.fn().mockResolvedValueOnce(Response.redirect(target));
  await expect(
    receiveImage(feed, path(), new AbortController().signal, () => {}, request),
  ).rejects.toThrow();
  expect(request).toHaveBeenCalledOnce();
});
test.each([true, false])(
  "partial files survive interruption, range supported=%s",
  async (range) => {
    const file = path();
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response("abc"))
      .mockResolvedValueOnce(
        range
          ? new Response("def", { status: 206, headers: { "Content-Range": "bytes 3-5/6" } })
          : new Response("abcdef"),
      );
    const download = () =>
      receiveImage(feed, file, new AbortController().signal, () => {}, request);
    await expect(download()).rejects.toThrow();
    await expect(verifyDigest(feed, file)).rejects.toThrow();
    await download();
    expect(request.mock.calls[1]?.[1].headers.Range).toBe("bytes=3-");
    expect(readFileSync(file, "utf8")).toBe("abcdef");
    await verifyDigest(feed, file);
  },
);
test("misaligned range restarts instead of appending", async () => {
  const file = path();
  writeFileSync(file, "abc");
  const request = vi
    .fn()
    .mockResolvedValueOnce(
      new Response("cdef", { status: 206, headers: { "Content-Range": "bytes 2-5/6" } }),
    )
    .mockResolvedValueOnce(new Response("abcdef"));
  await receiveImage(feed, file, new AbortController().signal, () => {}, request);
  await verifyDigest(feed, file);
});
test("only accepts stable, ordered releases and official download paths", () => {
  for (const change of [
    { version: "1.2.0-beta" },
    { history: [feed] },
    { urls: ["https://example.org/"] },
    { arch: "unknown" },
    { size: -1 },
  ])
    expect(() => parseFeed({ ...feed, ...change })).toThrow();
});

test("manual checks survive stale website deployments and an unreachable secondary", async () => {
  const same = Response.json(feed);
  const next = { ...feed, version: "1.3.0", urls: [assetUrl("1.3.0", "arm64")] };
  const request = vi
    .fn()
    .mockResolvedValueOnce(same.clone())
    .mockResolvedValueOnce(Response.json(next))
    .mockResolvedValueOnce(same)
    .mockRejectedValueOnce(Error("offline"));
  expect(await readFeed(request, feed.version)).toEqual(next);
  expect(await readFeed(request, feed.version)).toEqual(feed);
});
