import type { WorkspaceFiles } from "@koto/client-core";
import { expect, it } from "vitest";
import { PreviewStore } from "./preview-store.ts";

it("serves only validated, current bytes in bounded chunks and closes a revoked stream", async () => {
  const store = new PreviewStore();
  let allowed = true;
  const block = Buffer.alloc(256 * 1024, 97);
  const total = block.length * 32;
  const reader: Pick<WorkspaceFiles, "readInto"> = {
    async readInto(path, _, write) {
      for (let i = 0; i < 32; i++) await write(block, total);
      return { path, kind: "text", byteLength: total, revision: "a" };
    },
  };
  const handle = await store.read(reader, "a.md", {}, () => allowed);
  if (handle.kind !== "utf8") throw Error("expected preview");
  const response = store.serve(new Request(handle.url));
  expect(store.serve(new Request(handle.url)).status).toBe(200);
  if (!response.body) throw Error("missing response body");
  const body = response.body.getReader();
  expect((await body.read()).value?.length).toBeLessThanOrEqual(block.length);
  allowed = false;
  await expect(body.read()).rejects.toThrow();
  store.clear();
});

it("discards interrupted transfers and retains only complete binary resources across concurrent opens", async () => {
  const store = new PreviewStore();
  const block = Buffer.alloc(256 * 1024, 65);
  const total = block.length + 1;
  const current = () => true;
  const reader: Pick<WorkspaceFiles, "readInto"> = {
    async readInto(path, _, write) {
      await write(block, total);
      if (path === "lost") throw Error("interrupted");
      await write(Buffer.from("!"), total);
      return { path, kind: "pdf", mime: "application/pdf", byteLength: total, revision: "a" };
    },
  };
  await expect(store.read(reader, "lost", {}, current)).rejects.toThrow("interrupted");
  const handle = await store.read(reader, "file.pdf", {}, current);
  if (handle.kind !== "pdf") throw Error("missing preview");
  const read = () => store.serve(new Request(handle.url));
  for (let i = 0; i < 2; i++) {
    const content = Buffer.from(await read().arrayBuffer());
    expect(content.length).toBe(total);
    expect(content[total - 1]).toBe(33);
  }
  for (let i = 0; i < 4; i++) await store.read(reader, "more.pdf", {}, current);
  expect(read().status).toBe(200);
  store.clear();
});

it("serves seekable media without downloading intervening blocks or invalidating parallel requests", async () => {
  const store = new PreviewStore();
  const positions: number[] = [];
  const media = store.stream(
    {
      kind: "video",
      mime: "video/mp4",
      path: "demo.mp4",
      revision: "a",
      byteLength: 500000000,
      async read(offset) {
        positions.push(offset);
        return Buffer.from("abcde");
      },
    },
    () => true,
  );
  const get = (range: string) => store.serve(new Request(media.url, { headers: { range } }));
  const response = get("bytes=499999995-499999997");
  expect(response.status).toBe(206);
  expect(response.headers.get("Content-Range")).toBe("bytes 499999995-499999997/500000000");
  expect(await response.text()).toBe("abc");
  expect(await get("bytes=-5").text()).toBe("abcde");
  expect(get("bytes=500000000-").status).toBe(416);
  expect(get("bytes=2-1").status).toBe(416);
  expect(positions).toEqual([499999995, 499999995]);
  store.clear();
});

it("opens embedded SVG only as a sandboxed image and rejects loopback before connecting", async () => {
  const store = new PreviewStore();
  const source = Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><script>alert(1)</script></svg>',
  );
  const client: Pick<WorkspaceFiles, "readInto" | "openMedia"> = {
    async readInto(path, _, write) {
      await write(source, source.length);
      return { path, kind: "text", byteLength: source.length, revision: "1" };
    },
    async openMedia() {
      throw Error("unexpected media");
    },
  };
  const signal = new AbortController().signal;
  const doc = await store.open(client, "icon.svg", { signal }, () => true, true);
  if (doc.kind !== "image") throw Error("expected image");
  const result = store.serve(new Request(doc.url));
  expect(result.headers.get("content-type")).toBe("image/svg+xml");
  expect(result.headers.get("content-security-policy")).toContain("default-src 'none'; sandbox");
  await expect(
    store.open(undefined, "http://127.0.0.1/img.png", { signal }, () => true, true),
  ).rejects.toThrow();
  store.clear();
});
