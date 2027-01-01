import { expect, it } from "vitest";
import { decodeSource, fileLocation, parseFileRequest } from "./file-access.ts";
import { PreviewStore } from "./preview-store.ts";

const target = { sessionId: "session", scope: "a".repeat(64), targetKey: "device" };
it("accepts bounded display sizes only for full image reads", () => {
  const request = { ...target, kind: "attachmentImage", id: "shot", thumbnail: false };
  expect(parseFileRequest([{ ...request, previewMaxPixel: 4096 }])).toMatchObject(request);
  for (const previewMaxPixel of [-1, 0, 0.5, 4097, "200"]) {
    expect(() => parseFileRequest([{ ...request, previewMaxPixel }])).toThrow();
  }
  expect(() => parseFileRequest([{ ...request, thumbnail: true, previewMaxPixel: 100 }])).toThrow();
});

it("resolves workspace and outside-workspace document links while refusing forged requests", () => {
  expect(fileLocation("/work/a/a%20b.ts#L412-L415", "/work/a")).toEqual({
    path: "a b.ts",
    line: 412,
  });
  expect(fileLocation("./src/test.ts:62", "/work/a")).toEqual({ path: "src/test.ts", line: 62 });
  expect(fileLocation("/work/a-copy/x", "/work/a")).toEqual({ path: "/work/a-copy/x", line: 1 });
  expect(fileLocation("file:///Users/me/.koto/tmp/icons.html", "/work/a")).toEqual({
    path: "/Users/me/.koto/tmp/icons.html",
    line: 1,
  });
  expect(fileLocation("~/Desktop/notes.md#L12", "/work/a")).toEqual({
    path: "~/Desktop/notes.md",
    line: 12,
  });
  expect(fileLocation("../outside.png", "/work/a")).toEqual({
    path: "/work/outside.png",
    line: 1,
  });
  expect(fileLocation("src/%2e%2e/x", "/work/a")).toEqual({ path: "x", line: 1 });
  expect(fileLocation("/Users/me/.koto/tmp/icons/", "/work/a")).toEqual({
    path: "/Users/me/.koto/tmp/icons/",
    line: 1,
  });
  for (const path of [
    "//evil/a",
    "file://host/path",
    "javascript:alert(1)",
    "a#L0",
    "test\\x",
    "/",
    "~/",
    "~/../etc/passwd",
  ])
    expect(fileLocation(path, "/work/a")).toBeUndefined();
  expect(parseFileRequest([{ ...target, kind: "watch" }]).kind).toBe("watch");
  expect(() => parseFileRequest([{ ...target, kind: "watch", path: "." }])).toThrow();
  expect(parseFileRequest([{ ...target, kind: "stat", path: "src/main.ts" }]).kind).toBe("stat");
  expect(parseFileRequest([{ ...target, kind: "stat", path: "/tmp/x" }]).kind).toBe("stat");
  expect(parseFileRequest([{ ...target, kind: "stat", path: "~/Desktop/a.png" }]).kind).toBe(
    "stat",
  );
  expect(() => parseFileRequest([{ ...target, kind: "stat", path: "../secret" }])).toThrow();
  expect(() => parseFileRequest([{ ...target, kind: "list", path: "/tmp" }])).toThrow();
  const readId = crypto.randomUUID();
  const cancel = { ...target, kind: "cancelRead", readId };
  expect(parseFileRequest([cancel])).toEqual(cancel);
  expect(() => parseFileRequest([{ ...cancel, path: "any" }])).toThrow();
  const request = { ...target, kind: "read", path: "src/ok.ts", readId };
  expect(parseFileRequest([request])).toEqual(request);
  expect(parseFileRequest([{ ...request, path: "/tmp/x" }]).kind).toBe("read");
  expect(parseFileRequest([{ ...request, path: "~/Desktop/a.md" }]).kind).toBe("read");
  for (const change of [
    { kind: "write" },
    { readId: undefined },
    { readId: "" },
    { path: "/" },
    { path: "~/" },
    { path: "/tmp/../etc/passwd" },
    { path: "foo/../bar" },
    { cwd: "/etc" },
    { scope: "" },
    { sessionId: undefined },
  ])
    expect(() => parseFileRequest([{ ...request, ...change }])).toThrow();
});
it("serves only short lived document handles, never paths or bytes authorized for another workspace", async () => {
  let active = true;
  const store = new PreviewStore();
  const doc = store.publish(
    {
      kind: "image",
      mime: "image/png",
      path: "secret/path.png",
      base64: "AQI=",
      revision: "a",
      byteLength: 2,
    },
    () => active,
  );
  expect(doc.url).not.toContain("secret");
  const read = () => store.serve(new Request(doc.url));
  expect(store.serve(new Request(doc.url, { method: "POST" })).status).toBe(403);
  expect(store.serve(new Request(`${doc.url}?q=1`)).status).toBe(403);
  const response = read();
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([1, 2]);
  active = false;
  expect(read().status).toBe(403);
});
it("keeps large UTF-8 bytes off IPC and rejects partial transfer before displaying a file", async () => {
  const store = new PreviewStore();
  const text = `\uFEFFKoto\r\n${"文件".repeat(400000)}`;
  const doc = store.publishText(
    { kind: "text", text, path: "report.md", revision: "1", byteLength: Buffer.byteLength(text) },
    () => true,
  );
  expect(JSON.stringify(doc).length).toBeLessThan(256);
  const response = store.serve(new Request(doc.url));
  expect(await decodeSource(doc, response)).toEqual({
    path: "report.md",
    revision: "1",
    byteLength: doc.byteLength,
    text,
    kind: "text",
  });
  const truncated = new Response("Koto", { headers: response.headers });
  await expect(decodeSource(doc, truncated)).rejects.toThrow();
});

it("permits side leases to load only attachments and media, not arbitrary files", () => {
  const side = { ...target, scope: "side" };
  for (const kind of ["media", "cancelRead"]) {
    const input = {
      ...side,
      kind,
      readId: "req",
      ...(kind === "media" ? { path: "movie.mp4" } : {}),
    };
    expect(parseFileRequest([input])).toEqual(input);
  }
  expect(
    parseFileRequest([{ ...side, kind: "attachmentImage", id: "shot", thumbnail: true }]),
  ).toMatchObject(side);
  expect(() =>
    parseFileRequest([{ ...side, kind: "read", path: "a.png", readId: "req" }]),
  ).toThrow();
});

it("admits scoped media requests without granting assistant sessions device file access", () => {
  const inline = { ...target, kind: "media", readId: "media-1", path: "~/Music/voice.mp3" };
  expect(parseFileRequest([inline])).toEqual(inline);
  expect(() => parseFileRequest([{ ...inline, path: "secret.txt" }])).toThrow();
  expect(() => parseFileRequest([{ ...inline, scope: "assistant" }])).toThrow();
  const scratch = {
    ...inline,
    scope: "assistant",
    path: "/root/.hermes/cache/scratch/preview211/still.png",
  };
  expect(parseFileRequest([scratch])).toEqual(scratch);
  expect(() =>
    parseFileRequest([{ ...scratch, path: "/root/.hermes/cache/scratch/../secret.png" }]),
  ).toThrow();
  const web = { ...inline, scope: "assistant", path: "https://example.org/test.png" };
  expect(parseFileRequest([web])).toEqual(web);
  expect(() =>
    parseFileRequest([{ ...web, path: "https://user:token@example.org/test.png" }]),
  ).toThrow();
});

it("HTML project previews accept only a project document and derive dependencies on the trusted side", () => {
  const request = {
    targetKey: "t",
    sessionId: "s",
    scope: "a".repeat(64),
    kind: "html",
    path: "demo/page.html",
  };
  expect(parseFileRequest([request])).toEqual(request);
  for (const path of ["/outside/page.html", "../outside.html", "secret.txt", "~/demo.html"])
    expect(() => parseFileRequest([{ ...request, path }])).toThrow();
  expect(() => parseFileRequest([{ ...request, html: "<img src=secret.png>" }])).toThrow();
});
