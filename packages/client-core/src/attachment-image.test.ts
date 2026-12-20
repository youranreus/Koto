import { afterEach, expect, it, vi } from "vitest";
import { imageReader } from "./attachment-image.ts";

const image = {
  attachmentId: "a",
  kind: "image",
  thumbnailId: "a",
  status: "available",
  filename: "a.png",
  mimeType: "image/png",
  sizeBytes: 1,
  sha256: "a",
  createdAt: "",
  expiresAt: "",
} as const;
afterEach(() => vi.unstubAllGlobals());
it.each([true, false])(
  "marks temporary transport and server failures as pending for thumbnail=%s",
  async (thumbnail) => {
    const fetch = vi
      .fn()
      .mockRejectedValueOnce(new TypeError("fetch failed"))
      .mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
    vi.stubGlobal("fetch", fetch);
    const read = imageReader("http://localhost", "token");
    for (const code of [408, 429, 500, 502, 503, 504, 404])
      fetch.mockResolvedValueOnce(new Response(null, { status: code }));
    for (let i = 0; i < 9; i++) expect(await read(image, thumbnail)).toBeUndefined();
    for (const code of [401, 403, 410, 422]) {
      fetch.mockResolvedValueOnce(new Response(null, { status: code }));
      await expect(read(image, thumbnail)).rejects.toThrow();
    }
    await expect(read({ ...image, status: "expired" }, thumbnail)).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(13);
  },
);

it("discards interrupted thumbnail bytes and caches only the complete retry", async () => {
  const headers = { "Content-Type": "image/png", "Content-Length": "1" };
  const broken = new Response(
    new ReadableStream({
      start(controller) {
        controller.error(new TypeError("connection lost"));
      },
    }),
    { headers },
  );
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(broken)
    .mockResolvedValueOnce(new Response("a", { headers }));
  vi.stubGlobal("fetch", fetch);
  const read = imageReader("http://localhost", "token");
  expect(await read(image, true)).toBeUndefined();
  expect(await read(image, true)).toBe("data:image/png;base64,YQ==");
  expect(await read(image, true)).toBe("data:image/png;base64,YQ==");
  expect(fetch).toHaveBeenCalledTimes(2);
});
