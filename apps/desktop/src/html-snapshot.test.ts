import { DatabaseSync } from "node:sqlite";
import { HtmlSnapshots } from "@koto/transport/html-snapshots";
import { expect, it } from "vitest";
import { parseFileRequest } from "./file-access.ts";
import { readHtmlSnapshot } from "./html-snapshot.ts";

it("reads a session snapshot in byte ranges, rejects mixed responses and unauthorized IPC fields", async () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE coding_sessions(session_id TEXT)");
  const store = new HtmlSnapshots(db);
  const page = {
    title: "页面",
    html: "预览".repeat(50000),
    height: 401,
    entry: "view.html",
    resources: [{ path: "a.js", mimeType: "text/javascript", base64: "YQ==" }],
  };
  const { ref } = store.save("s", "t", page);
  const request = {
    kind: "snapshot",
    scope: "session",
    targetKey: "key",
    sessionId: "s",
    snapshotId: ref.snapshotId,
  };
  expect(parseFileRequest([request])).toEqual(request);
  expect(() => parseFileRequest([{ ...request, path: "other" }])).toThrow();
  expect(() => parseFileRequest([{ ...request, snapshotId: "bad" }])).toThrow();
  const fetch = (offset: number) => Promise.resolve(store.chunk({ ...request, offset }));
  await expect(readHtmlSnapshot(request, fetch)).resolves.toEqual(page);
  await expect(
    readHtmlSnapshot(request, async (offset) => ({ ...(await fetch(offset)), sessionId: "other" })),
  ).rejects.toThrow();
  await expect(
    readHtmlSnapshot(request, async (offset) => ({ ...(await fetch(offset)), offset: 0 })),
  ).rejects.toThrow();
  db.close();
});
