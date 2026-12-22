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

it.each(["image/png", "image/heic"])(
  "loads a verified %s original without a thumbnail",
  async (mimeType) => {
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response("a", {
          status: 206,
          headers: { "Content-Type": mimeType, "Content-Length": "1" },
        }),
      ),
    );
    const { thumbnailId: _, ...metadata } = image;
    expect(
      await imageReader("http://localhost", "token")(
        {
          ...metadata,
          sha256: "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb",
        },
        false,
      ),
    ).toBe(`data:${mimeType};base64,YQ==`);
  },
);

it("allows saving a verified ordinary file but never renders it as an image", async () => {
  const meta = {
    ...image,
    kind: "file" as const,
    sha256: "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb",
  };
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(
      new Response("a", {
        status: 206,
        headers: { "Content-Type": "text/plain", "Content-Length": "1" },
      }),
    ),
  );
  const read = imageReader("http://localhost", "token");
  await expect(read(meta, false)).rejects.toThrow();
  expect(await read(meta, false, true)).toBe("data:application/octet-stream;base64,YQ==");
  await expect(read(meta, false)).rejects.toThrow();
});
