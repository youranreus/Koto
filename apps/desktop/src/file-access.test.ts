import { expect, it } from "vitest";
import { fileLocation, parseFileRequest } from "./file-access.ts";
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
  const request = { ...target, kind: "read", path: "src/ok.ts" };
  expect(parseFileRequest([request])).toEqual(request);
  for (const change of [
    { kind: "write" },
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
