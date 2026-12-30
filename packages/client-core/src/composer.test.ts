import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKotoError, KotoTransportError } from "@koto/transport";
import { afterEach, expect, test, vi } from "vitest";
import type { LocalConnection } from "./index.ts";
import { FileLocalStorage, LocalClient } from "./index.ts";

const timestamp = "2026-12-15T00:00:00.000Z";
const project = {
  machineId: "local",
  projectId: "p",
  rootPath: "/repo",
  name: "repo",
  createdAt: timestamp,
  updatedAt: timestamp,
};
const target = { projectId: "p" };
const paste = {
  filename: "paste.txt",
  mimeType: "text/plain",
  source: "paste_text" as const,
  bytes: Buffer.from("山".repeat(11000)),
};
const dirs: string[] = [];
function fixture() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "koto-composer-")));
  dirs.push(dir);
  const storage = new FileLocalStorage(dir);
  storage.save({
    version: 1,
    epochId: "epoch",
    project,
    directory: [project, { ...project, projectId: "other", rootPath: "/other" }],
  });
  const client = new LocalClient({ storage });
  const files = () => readdirSync(join(dir, "attachments")).sort();
  return { dir, storage, client, files };
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

test("offline edits retain private copies across restart, reject forged refs and clean only after commit", () => {
  const { dir, storage, client, files } = fixture();
  const original = join(dir, "original.txt");
  writeFileSync(original, "body");
  client.attachFile(target, original);
  rmSync(original);
  client.attachBytes(target, paste);
  const draft = {
    ...target,
    prompt: "draft",
    runtimeMode: "approval-required" as const,
    interactionMode: "plan" as const,
    model: "mini",
    thinkingLevel: "high",
    worktreeId: "w",
  };
  client.saveDraft(draft);
  const restored = new LocalClient({ storage });
  const refs = restored.snapshot().composer?.attachments;
  if (!refs?.[0] || !refs[1]) throw Error("missing attachments");
  const firstId = refs[0].id;
  expect(restored.snapshot().composer).toMatchObject(draft);
  expect(files()).toEqual(refs.map((r) => r.id).sort());
  expect(() => restored.saveDraft({ ...draft, ...{ attachments: refs } })).toThrow();
  expect(() =>
    restored.saveDraft({ ...draft, ...{ references: [{ sessionId: "s", seq: 1, text: "fake" }] } }),
  ).toThrow();
  expect(() => restored.removeAttachment({ ...target, sessionId: "wrong" }, firstId)).toThrow();
  const save = vi.spyOn(storage, "save").mockImplementation(() => {
    throw Error("ENOSPC");
  });
  expect(() => restored.removeAttachment(target, firstId)).toThrow("ENOSPC");
  expect(() => restored.attachBytes(target, paste)).toThrow("ENOSPC");
  save.mockRestore();
  expect(files()).toEqual(refs.map((r) => r.id).sort());
  restored.removeAttachment(target, refs[0].id);
  expect(files()).toEqual([refs[1].id]);
});

function channel(overrides: Partial<LocalConnection> = {}): LocalConnection {
  let count = 0;
  return {
    machineId: "local",
    epochId: "epoch",
    connected: true,
    onClose: () => () => {},
    close: () => {},
    subscribe: async () => {
      throw Error("unexpected subscription");
    },
    async uploadAttachment({ filename, bytes, mimeType, source }) {
      return {
        attachment: {
          filename,
          mimeType,
          source,
          sizeBytes: bytes.length,
          attachmentId: `a${++count}`,
          createdAt: timestamp,
          expiresAt: "2099-12-15T11:00:00.000Z",
          kind: "text",
          status: "available",
          sha256: createHash("sha256").update(bytes).digest("hex"),
        },
      };
    },
    request: async (method) => {
      if (method === "project.list")
        return { projects: [project], machineSeq: 1, epochId: "epoch" };
      throw new KotoTransportError(createKotoError("forbidden", "blocked", false));
    },
    ...overrides,
  };
}

test("explicit retry reuploads just the failed copies with original options, preserving a new draft", async () => {
  const { client, storage, files } = fixture();
  const link = channel();
  const spy = vi.spyOn(link, "request");
  await client.connect(link);
  client.attachBytes(target, paste);
  const original = {
    prompt: "",
    harnessId: "codex" as const,
    createWorktree: { createBranch: true, branch: "feature/retry" },
  };
  await expect(client.createSession(original)).rejects.toThrow("blocked");
  const rejected = client.snapshot().failed;
  if (!rejected?.attachments?.[0]) throw Error("missing failed input");
  client.saveDraft({ ...target, prompt: "next" });
  client.attachBytes(target, paste);
  const next = client.snapshot().composer;
  client.disconnect();
  const restored = new LocalClient({ storage });
  await restored.connect(link);
  await expect(restored.retryFailed("stale")).rejects.toThrow();
  await expect(restored.retryFailed(rejected.clientActionId)).rejects.toThrow("blocked");
  expect(
    spy.mock.calls.filter(([method]) => method === "session.create").map(([, params]) => params),
  ).toEqual(["a1", "a2"].map((id) => ({ ...original, projectId: "p", attachmentIds: [id] })));
  expect(restored.snapshot().composer).toEqual(next);
  expect(files()).toHaveLength(2);
  const failed = restored.snapshot().failed;
  if (!failed) throw Error("missing failure");
  restored.discardFailed(failed.clientActionId);
  expect(files()).toEqual(next?.attachments?.map((a) => a.id));
});

test("missing or changed copies and late uploads cannot send incomplete messages", async () => {
  const { dir, client, files } = fixture();
  const link = channel();
  const requests = vi.spyOn(link, "request");
  await client.connect(link);
  client.attachBytes(target, paste);
  const [id] = files();
  if (!id) throw Error("missing copy");
  const path = join(dir, "attachments", id);
  const original = { prompt: "must keep files" };
  const sending = client.createSession(original);
  client.invalidateUploads();
  await expect(sending).rejects.toThrow();
  writeFileSync(path, "tampered");
  await expect(client.createSession(original)).rejects.toThrow();
  rmSync(path);
  await expect(client.createSession(original)).rejects.toThrow();
  expect(client.snapshot().pending).toBeUndefined();
  expect(client.snapshot().composer?.attachments).toHaveLength(1);
  expect(requests.mock.calls.map(([method]) => method)).toEqual(["project.list"]);
});

test("an inactive failed input retains a shared copy until the last reference is discarded", () => {
  const { storage, client, files } = fixture();
  client.attachBytes(target, paste);
  const attachments = client.snapshot().composer?.attachments;
  const record = storage.load();
  if (!record || !attachments?.[0]) throw Error("missing fixture");
  storage.save({
    ...record,
    inactive: [
      {
        project: { ...project, projectId: "other", rootPath: "/other" },
        epochId: "epoch",
        failed: {
          clientActionId: "a",
          input: { prompt: "x", attachmentIds: ["remote"] },
          attachments,
          createdAt: timestamp,
        },
      },
    ],
  });
  const restored = new LocalClient({ storage });
  restored.removeAttachment(target, attachments[0].id);
  expect(files()).toEqual([attachments[0].id]);
  restored.selectProject("other");
  restored.discardFailed("a");
  expect(files()).toEqual([]);
});

test("restoring a missing receipt recovers creation settings and keeps every local copy", async () => {
  const { storage, client, files } = fixture();
  const options = {
    prompt: "",
    createWorktree: { branch: "feature/next", createBranch: true },
    runtimeMode: "approval-required" as const,
    interactionMode: "plan" as const,
    model: "mini",
    thinkingLevel: "high",
  };
  const link = channel();
  const request = link.request;
  link.request = async (method, params, id) => {
    if (method === "session.create") throw Error("lost");
    if (method === "session.creation.get") return { created: false };
    return request(method, params, id);
  };
  await client.connect(link);
  client.attachBytes(target, paste);
  client.saveDraft({ ...target, ...options });
  await expect(client.createSession(options)).rejects.toThrow("lost");
  const pending = storage.load()?.pending;
  if (!pending) throw Error("missing send");
  await expect(client.retryFailed(pending.clientActionId)).rejects.toThrow();
  client.disconnect();
  const restored = new LocalClient({ storage });
  await restored.connect(link);
  await restored.returnToDraft("p", pending.clientActionId);
  expect(restored.snapshot().composer).toMatchObject({
    ...target,
    ...options,
    attachments: pending.attachments,
  });
  expect(files()).toHaveLength(1);
});

test("an explicit resend after receipt review preserves a newer draft and both sets of files", async () => {
  const { storage, client, files } = fixture();
  const link = channel();
  const request = link.request;
  const sends: unknown[] = [];
  link.request = async (method, params, id) => {
    if (method === "session.create") {
      sends.push({ params, id });
      throw Error("lost");
    }
    if (method === "session.creation.get") return { created: false };
    return request(method, params, id);
  };
  await client.connect(link);
  client.attachBytes(target, paste);
  const original = { prompt: "old", harnessId: "codex" as const };
  await expect(client.createSession(original)).rejects.toThrow("lost");
  const first = client.snapshot().pending;
  if (!first) throw Error("missing send");
  client.saveDraft({ ...target, prompt: "new" });
  client.attachBytes(target, paste);
  const next = client.snapshot().composer;
  client.disconnect();
  const restored = new LocalClient({ storage });
  await restored.connect(link);
  await expect(restored.retryFailed(first.clientActionId)).rejects.toThrow("wrong_failed_target");
  await restored.returnToDraft("p", first.clientActionId);
  expect(restored.snapshot().failed?.unconfirmed).toBe(true);
  expect(sends).toHaveLength(1);
  await expect(restored.retryFailed(first.clientActionId)).rejects.toThrow("lost");
  const second = restored.snapshot().pending;
  expect(second?.clientActionId).not.toBe(first.clientActionId);
  expect(second?.attachments).toEqual(first.attachments);
  expect(second?.input).toEqual({ ...original, attachmentIds: ["a2"] });
  expect(sends).toHaveLength(2);
  expect(restored.snapshot().composer).toEqual(next);
  expect(files()).toHaveLength(2);
});

test("retiring history keeps unsent failures and their files without replaying them", async () => {
  const { dir, storage, client, files } = fixture();
  client.attachBytes(target, paste);
  client.attachBytes(target, { ...paste, bytes: Buffer.from("second") });
  const [a, b] = client.snapshot().composer?.attachments ?? [];
  if (!a || !b) throw Error("missing attachments");
  const failed = {
    clientActionId: "a",
    input: { prompt: "x" },
    attachments: [a],
    createdAt: timestamp,
  };
  const other = { ...project, projectId: "other", rootPath: "/other" };
  writeFileSync(
    join(dir, "local.json"),
    JSON.stringify({
      version: 1,
      project,
      directory: [project, other],
      epochId: "old",
      failed,
      inactive: [
        {
          project: other,
          epochId: "old",
          failed: { ...failed, clientActionId: "other", attachments: [] },
        },
        { project: other, epochId: "old", failed: { ...failed, sessionId: "retired" } },
      ],
      otherFailures: ["b", "c"].map((id) => ({
        projectId: "p",
        rootPath: "/repo",
        failed: {
          ...failed,
          attachments: id === "b" ? [b] : [],
          clientActionId: id,
          sessionId: id === "c" ? "retired" : undefined,
        },
      })),
    }),
  );
  const restored = new LocalClient({ storage });
  expect(restored.snapshot().failed?.clientActionId).toBe("a");
  expect(restored.snapshot().pending).toBeUndefined();
  restored.selectProject("other");
  expect(restored.snapshot().failed?.clientActionId).toBe("other");
  restored.selectProject("p");
  expect(restored.snapshot().failed).toMatchObject({ clientActionId: "a", attachments: [a] });
  expect(files()).toEqual([a.id, b.id].sort());

  const restarted = new LocalClient({ storage });
  const link = channel();
  const requests = vi.spyOn(link, "request");
  await restarted.connect(link);
  expect(restarted.snapshot().failed).toMatchObject({ clientActionId: "a", attachments: [a] });
  restarted.discardFailed("a");
  expect(restarted.snapshot().failed).toMatchObject({ clientActionId: "b", attachments: [b] });
  expect(files()).toEqual([b.id]);
  restarted.editFailed("b");
  expect(restarted.snapshot().composer?.attachments).toEqual([b]);
  expect(restarted.snapshot().failed).toBeUndefined();
  expect(requests.mock.calls.some(([method]) => method === "session.create")).toBe(false);
});

test("desktop draft moves attachment copies and text without leaking another project's draft", async () => {
  const a = fixture(),
    b = fixture();
  const source = new LocalClient({ storage: a.storage, independentDrafts: true });
  const destination = new LocalClient({ storage: b.storage, independentDrafts: true });
  source.startSession("p");
  source.attachBytes(target, paste);
  source.saveDraft({ ...target, prompt: "move", worktreeId: "old" });
  destination.startSession("other");
  destination.saveDraft({ projectId: "other", prompt: "previous" });
  await source.moveDraftTo(destination, "other");
  expect(destination.snapshot().composer).toMatchObject({ prompt: "move", projectId: "other" });
  expect(destination.snapshot().composer?.worktreeId).toBeUndefined();
  expect(destination.draftRows().map((d) => d.text)).toEqual(["previous"]);
  expect(a.files()).toEqual([]);
  expect(b.files()).toHaveLength(1);
});
