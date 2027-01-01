import { PROJECT_FILE_CHUNK_BYTES } from "@koto/protocol";
import { expect, test } from "vitest";
import type { LocalConnection } from "./types.ts";
import { workspaceFiles } from "./workspace-files.ts";

const scope = { machineId: "machine", projectId: "repo", sessionId: "session" };
const sample = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAukB9pNShkAAAAAASUVORK5CYII=",
  "base64",
);
function files(bytes: Buffer, alter?: (offset: number) => Record<string, unknown>) {
  const connection: Pick<LocalConnection, "request"> = {
    async request(method, { offset, path }) {
      if (typeof offset !== "number") throw Error("missing offset");
      expect(method).toBe("project.file.chunk");
      return {
        ...scope,
        path,
        revision: "a",
        offset,
        size: bytes.length,
        data: bytes.subarray(offset, offset + PROJECT_FILE_CHUNK_BYTES).toString("base64"),
        ...alter?.(offset),
      };
    },
  };
  return workspaceFiles(connection, { ...scope, cwd: "/repo" }, () => {});
}

test("only recognized file types with matching signatures leave the reader as preview bytes", async () => {
  expect(await files(sample).read("image.PNG")).toMatchObject({
    kind: "image",
    mime: "image/png",
    base64: sample.toString("base64"),
  });
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
  expect(await files(jpeg).read("rembg.png")).toMatchObject({
    kind: "image",
    mime: "image/jpeg",
    base64: jpeg.toString("base64"),
  });
  const pdf = Buffer.from("%PDF-1.7\n%%EOF");
  expect(await files(pdf).read("notes.pdf")).toMatchObject({
    kind: "pdf",
    mime: "application/pdf",
  });
  await expect(files(sample).read("image.pdf")).rejects.toThrow();
  await expect(files(sample).read("image.svg")).rejects.toThrow();
  await expect(files(Buffer.from("<svg/>")).read("image.jpg")).rejects.toThrow();
  await expect(files(Buffer.from([255, 0, 23])).read("bad.md")).rejects.toThrow();
  expect(await files(Buffer.from("<svg/>")).read("a.svg")).toMatchObject({
    kind: "text",
    text: "<svg/>",
  });
  expect(await files(Buffer.alloc(0)).read("empty")).toMatchObject({
    kind: "text",
    text: "",
    byteLength: 0,
  });
  expect(
    await files(Buffer.from("<h1>ok</h1>")).read("/Users/me/.koto/tmp/icons.html"),
  ).toMatchObject({
    kind: "text",
    path: "/Users/me/.koto/tmp/icons.html",
    text: "<h1>ok</h1>",
  });
  expect(await files(Buffer.from("note")).read("~/Desktop/note.md")).toMatchObject({
    kind: "text",
    path: "~/Desktop/note.md",
    text: "note",
  });
  await expect(files(Buffer.from("x")).list("/Users/me/.koto/tmp")).rejects.toThrow("invalid_path");
});

test("a changed, incomplete, reordered or interrupted range cannot produce a document", async () => {
  const bytes = Buffer.alloc(PROJECT_FILE_CHUNK_BYTES + 7, "a");
  for (const change of [
    { machineId: "peer" },
    { projectId: "different" },
    { sessionId: "other" },
    { revision: "changed" },
    { offset: 0 },
    { size: bytes.length + 1 },
    { path: "other.md" },
    { data: "" },
    { data: "not base64" },
  ]) {
    await expect(
      files(bytes, (offset) => (offset ? change : {})).read("notes.md"),
    ).rejects.toThrow();
  }
  const interrupted = files(bytes, (offset) => {
    if (offset) throw Error("offline");
    return {};
  });
  await expect(interrupted.read("notes.md")).rejects.toThrow("offline");
  const abort = new AbortController();
  const offsets: number[] = [];
  const cancelled = files(bytes, (offset) => {
    offsets.push(offset);
    abort.abort();
    return {};
  });
  await expect(cancelled.read("notes.md", { signal: abort.signal })).rejects.toThrow();
  expect(offsets).toEqual([0]);
});

test("external opens recheck permission and the displayed revision with one bounded request", async () => {
  const offsets: number[] = [];
  const workspace = files(Buffer.alloc(PROJECT_FILE_CHUNK_BYTES + 1), (offset) => {
    offsets.push(offset);
    return {};
  });
  await workspace.verify("src/file.ts", "a");
  expect(offsets).toEqual([0]);
  await expect(workspace.verify("src/file.ts", "old")).rejects.toThrow();
  await expect(
    files(sample, () => ({ sessionId: "other" })).verify("src/file.ts", "a"),
  ).rejects.toThrow();
  await expect(
    files(sample, () => {
      throw Error("denied");
    }).verify("src/file.ts", "a"),
  ).rejects.toThrow("denied");
});

test("streams only checked chunks and validates split UTF-8 without allocating the declared size", async () => {
  const data = Buffer.from(`${"a".repeat(PROJECT_FILE_CHUNK_BYTES - 1)}界`);
  const sizes: number[] = [];
  const doc = await files(data).readInto("file.md", {}, async (bytes) => {
    sizes.push(bytes.length);
  });
  expect(sizes).toEqual([PROJECT_FILE_CHUNK_BYTES, 2]);
  expect(doc).toEqual({ kind: "text", path: "file.md", revision: "a", byteLength: data.length });
  await expect(files(data.subarray(0, -1)).readInto("file.md", {}, async () => {})).rejects.toThrow(
    "unsupported_file",
  );
  const abort = new AbortController();
  await expect(
    files(data, () => ({ size: Number.MAX_SAFE_INTEGER })).readInto(
      "file.md",
      { signal: abort.signal },
      async () => {
        abort.abort();
      },
    ),
  ).rejects.toThrow();
});

test("seeks large media using a pinned revision, skipping intervening bytes", async () => {
  const bytes = Buffer.alloc(PROJECT_FILE_CHUNK_BYTES * 8 + 4);
  bytes.write("ID3\x04");
  bytes.write("tail", bytes.length - 4);
  const offsets: number[] = [];
  const file = await files(bytes, (offset) => {
    offsets.push(offset);
    return {};
  }).openMedia("song.mp3", {});
  expect(file).toMatchObject({ kind: "audio", mime: "audio/mpeg", byteLength: bytes.length });
  expect((await file.read(bytes.length - 4)).toString()).toBe("tail");
  expect(offsets).toEqual([0, bytes.length - 4]);
  const changed = await files(bytes, (offset) => (offset ? { revision: "new" } : {})).openMedia(
    "song.mp3",
    {},
  );
  await expect(changed.read(bytes.length - 4)).rejects.toThrow("wrong_file_version");
  await expect(files(bytes).openMedia("bad.mp4", {})).rejects.toThrow("invalid_preview");
});

test("HTML dependencies use project-only reads even for binary fonts", async () => {
  const reader = workspaceFiles(
    {
      async request(method, { path }) {
        expect(method).toBe("project.file.asset");
        return { ...scope, path, offset: 0, size: 2, data: "AP8=", revision: "v1" };
      },
    },
    { ...scope, cwd: "/repo" },
    () => {},
  );
  expect(await reader.readResource("font.woff2", 2)).toEqual(Buffer.from([0, 255]));
  await expect(reader.readResource("../secret.woff2", 2)).rejects.toThrow();
  await expect(reader.readResource("font.woff2", 1)).rejects.toThrow();
});
