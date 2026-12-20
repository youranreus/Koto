import { expect, it } from "vitest";
import { decodeSource, fileLocation, parseFileRequest } from "./file-access.ts";
import { PreviewStore } from "./preview-store.ts";

const target = { sessionId: "session", scope: "a".repeat(64), targetKey: "device" };
it("only opens document links inside the active checkout and refuses forged requests", () => {
  expect(fileLocation("/work/a/a%20b.ts#L412-L415", "/work/a")).toEqual({
    path: "a b.ts",
    line: 412,
  });
  expect(fileLocation("./src/test.ts:62", "/work/a")).toEqual({ path: "src/test.ts", line: 62 });
  for (const path of [
    "/work/a-copy/x",
    "/etc/passwd",
    "../a",
    "src/%2e%2e/x",
    "//evil/a",
    "file://host/path",
    "javascript:alert(1)",
    "a#L0",
    "test\\x",
  ])
    expect(fileLocation(path, "/work/a")).toBeUndefined();
  expect(parseFileRequest([{ ...target, kind: "watch" }]).kind).toBe("watch");
  expect(() => parseFileRequest([{ ...target, kind: "watch", path: "." }])).toThrow();
  expect(parseFileRequest([{ ...target, kind: "stat", path: "src/main.ts" }]).kind).toBe("stat");
  expect(() => parseFileRequest([{ ...target, kind: "stat", path: "../secret" }])).toThrow();
  const readId = crypto.randomUUID();
  const cancel = { ...target, kind: "cancelRead", readId };
  expect(parseFileRequest([cancel])).toEqual(cancel);
  expect(() => parseFileRequest([{ ...cancel, path: "any" }])).toThrow();
  const request = { ...target, kind: "read", path: "src/ok.ts", readId };
  expect(parseFileRequest([request])).toEqual(request);
  for (const change of [
    { kind: "write" },
    { readId: undefined },
    { readId: "" },
    { path: "/tmp/x" },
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
