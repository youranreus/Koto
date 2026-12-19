import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { downloadRelease } from "./update-source.ts";

test("only downloads a newer stable release after explicit consent and a trusted redirect", async () => {
  const directory = mkdtempSync(join(tmpdir(), "koto-updates-"));
  try {
    const request = vi.fn(
      async (_url: string, _options: RequestInit) =>
        new Response(JSON.stringify({ tag_name: "v1.10.0" })),
    );
    const confirm = vi.fn(() => false);
    expect(await downloadRelease(directory, "1.9.0", confirm, request)).toBeUndefined();
    expect(request).toHaveBeenCalledOnce();
    confirm.mockReturnValue(true);
    request
      .mockResolvedValueOnce(new Response('{"tag_name":"v1.10.0"}'))
      .mockResolvedValueOnce(Response.redirect("https://release-assets.githubusercontent.com/test"))
      .mockResolvedValueOnce(new Response("signed image"));
    const result = await downloadRelease(directory, "1.9.0", confirm, request);
    expect(request.mock.calls[2]?.[0]).toBe(
      "https://github.com/youranreus/Koto/releases/download/v1.10.0/KotoMac-" +
        process.arch +
        ".dmg",
    );
    expect(readFileSync(result?.path ?? "", "utf8")).toBe("signed image");
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
test.each([
  "https://release-assets.githubusercontent.com.malicious.invalid/",
  "https://user@release-assets.githubusercontent.com/",
  "http://127.0.0.1/",
  "https://release-assets.githubusercontent.com:8443/",
])("never follows a redirect to %s", async (target) => {
  const request = vi
    .fn()
    .mockResolvedValueOnce(new Response('{"tag_name":"v1.0.1"}'))
    .mockResolvedValueOnce(Response.redirect(target));
  await expect(downloadRelease("/unused", "1.0.0", () => true, request)).rejects.toThrow();
  expect(request).toHaveBeenCalledTimes(2);
});
test("an interrupted download leaves no usable candidate", async () => {
  const directory = mkdtempSync(join(tmpdir(), "koto-updates-"));
  try {
    const request = vi
      .fn()
      .mockResolvedValueOnce(new Response('{"tag_name":"v1.0.1"}'))
      .mockResolvedValueOnce(new Response("partial", { headers: { "content-length": "100" } }));
    await expect(downloadRelease(directory, "1.0.0", () => true, request)).rejects.toThrow();
    expect(() => readFileSync(join(directory, `KotoMac-${process.arch}.dmg`))).toThrow();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("releases for a different architecture never prompt for installation", async () => {
  const request = vi.fn(
    async () =>
      new Response(
        JSON.stringify({
          tag_name: "v1.2.0",
          assets: [{ name: process.arch === "arm64" ? "KotoMac-x64.dmg" : "KotoMac-arm64.dmg" }],
        }),
      ),
  );
  const confirm = vi.fn(() => true);
  expect(await downloadRelease("/unused", "1.1.0", confirm, request)).toBeNull();
  expect(confirm).not.toHaveBeenCalled();
});
