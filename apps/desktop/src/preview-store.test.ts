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
