import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { FileLocalStorage, LocalClient } from "@koto/client-core";
import { expect, test, vi } from "vitest";
import { pastedAttachment, validDroppedPaths } from "./attachment-input.ts";
import { LocalDesktop } from "./local.ts";

test("only native file URLs confirmed by the user or actual clipboard images may be pasted", async () => {
  const path = "/Users/example/My file.png";
  const confirm = vi.fn(() => false);
  const png = Buffer.from([1, 2]);
  const format = 'electron application/osclipboard;format="public.file-url"';
  const entry = {
    types: [format, "image/png"],
    getType: vi.fn(async (_type: string) => new Blob([pathToFileURL(path).href])),
  };
  const paste = () => pastedAttachment([entry], confirm);
  expect(await paste()).toBeUndefined();
  expect(entry.getType).toHaveBeenCalledWith(format);
  expect(confirm).toHaveBeenCalledWith([path]);
  expect(entry.getType).toHaveBeenCalledTimes(1);
  confirm.mockReturnValue(true);
  expect(await paste()).toEqual({ paths: [path] });
  for (const value of [
    path,
    "https://site",
    "file://remote/tmp/a",
    "file:///tmp/a%00",
    "file:///tmp/a%0Ab",
    "file:///tmp/a?query",
  ]) {
    entry.getType.mockResolvedValue(new Blob([value]));
    await expect(paste()).rejects.toThrow();
  }
  expect(confirm).toHaveBeenCalledTimes(2);
  entry.types = ["image/png"];
  entry.getType.mockResolvedValue(new Blob([png]));
  expect(await paste()).toMatchObject({
    source: "paste_image",
    mimeType: "image/png",
    bytes: new Uint8Array(png),
  });
  entry.types = ["text/plain"];
  await expect(paste()).rejects.toThrow();
});

test("the drop channel only accepts complete batches of absolute file paths", () => {
  expect(validDroppedPaths(["/tmp/a", "/tmp/b"])).toBe(true);
  for (const invalid of [
    "/tmp/a",
    [],
    ["/tmp/a", ""],
    ["/tmp/a", "../b"],
    ["/tmp/a", null],
    ["a\0b"],
  ]) {
    expect(validDroppedPaths(invalid)).toBe(false);
  }
});

test("multi-file paste validates the whole list before one confirmation", async () => {
  const confirm = vi.fn(() => true);
  const item = (value: string) => ({
    types: ["text/uri-list"],
    getType: async () => new Blob([value]),
  });
  const paths = ["/tmp/a", "/tmp/b c", "/tmp/d"];
  const files = [item("file:///tmp/a\r\nfile:///tmp/b%20c"), item("file:///tmp/d")];
  await expect(
    pastedAttachment([...files, item("https://example.invalid")], confirm),
  ).rejects.toThrow();
  expect(confirm).not.toHaveBeenCalled();
  expect(await pastedAttachment(files, confirm)).toEqual({ paths });
  expect(confirm).toHaveBeenCalledOnce();
  expect(confirm).toHaveBeenCalledWith(paths);
});

function fixture(after: (fn: () => void) => void) {
  const dir = mkdtempSync(join(tmpdir(), "koto-local-attachments-"));
  after(() => rmSync(dir, { recursive: true, force: true }));
  const storage = new FileLocalStorage(join(dir, "profile"));
  const date = "2026-12-15T00:00:00.000Z";
  const project = {
    machineId: "m",
    projectId: "p",
    name: "Project",
    rootPath: "/repo",
    createdAt: date,
    updatedAt: date,
  };
  storage.save({
    version: 1,
    project,
    epochId: "e",
    directory: [project, { ...project, projectId: "q", rootPath: "/other" }],
  });
  const path = join(dir, "a.txt");
  writeFileSync(path, "abc");
  const client = new LocalClient({ storage });
  const attachment = vi.fn(
    async (): Promise<{ paths: string[] } | undefined> => ({ paths: [path] }),
  );
  const desktop = new LocalDesktop(client, { pick: async () => undefined, attachment }, vi.fn());
  after(() => desktop.close());
  return { client, storage, path, attachment, desktop };
}
const attach = { kind: "attachFile", projectId: "p" } as const;
test("a dropped local file is first published together with its path chip", async ({
  onTestFinished,
}) => {
  const { client, path } = fixture(onTestFinished);
  const desktop = new LocalDesktop(
    client,
    { localPaths: true, pick: async () => undefined },
    vi.fn(),
  );
  onTestFinished(() => desktop.close());
  const prompts: string[] = [];
  const unsubscribe = client.subscribe(({ composer }) => {
    if (composer?.attachments?.length) prompts.push(composer.prompt);
  });
  onTestFinished(() => {
    unsubscribe();
  });
  await desktop.run({ kind: "draft", projectId: "p", prompt: "keep" });
  const result = await desktop.run(attach, [path]);
  expect(result.composer?.attachments).toHaveLength(1);
  expect(new Set(prompts)).toEqual(new Set([`keep [a.txt](${path}) `]));
});

test("dropping the same path twice keeps one upload and different paths stay independent", async ({
  onTestFinished,
}) => {
  const { client, path } = fixture(onTestFinished);
  const desktop = new LocalDesktop(
    client,
    { localPaths: true, pick: async () => undefined },
    vi.fn(),
  );
  onTestFinished(() => desktop.close());
  const first = await desktop.run(attach, [path]);
  const second = await desktop.run(attach, [path]);
  expect(second.composer).toEqual(first.composer);
  const other = join(path, "..", "other");
  mkdirSync(other);
  const sameName = join(other, "a.txt");
  writeFileSync(sameName, "abc");
  const both = await desktop.run(attach, [sameName]);
  expect(both.composer?.attachments).toHaveLength(2);
  writeFileSync(sameName, "changed");
  const changed = await desktop.run(attach, [sameName]);
  expect(changed.composer?.attachments?.map((a) => a.sizeBytes)).toEqual([3, 7]);
  expect(changed.composer?.attachments?.[0]).toEqual(first.composer?.attachments?.[0]);
  const files = changed.composer?.attachments ?? [];
  expect(files.map((file) => file.inlineToken)).toEqual([
    `[a.txt](${path})`,
    `[a.txt](${sameName})`,
  ]);
  const removed = await desktop.run({
    kind: "removeAttachment",
    projectId: "p",
    attachmentId: files[0]?.id ?? "",
  });
  expect(removed.composer?.attachments).toEqual([files[1]]);
  expect(removed.composer?.prompt.trim()).toBe(`[a.txt](${sameName})`);
});

test("a multi-file drop or native selection is committed once, or rolled back in full", async ({
  onTestFinished,
}) => {
  const { client, path } = fixture(onTestFinished);
  const paths = Array.from({ length: 6 }, (_, index) => join(path, "..", `item-${index}.txt`));
  const desktop = new LocalDesktop(
    client,
    {
      localPaths: true,
      pick: async () => undefined,
      attachment: async () => ({ paths }),
    },
    vi.fn(),
  );
  onTestFinished(() => desktop.close());
  const lengths = new Set<number>();
  const stop = client.subscribe(({ composer }) => {
    if (composer?.attachments?.length) lengths.add(composer.attachments.length);
  });
  onTestFinished(() => {
    stop();
  });
  const failed = await desktop.run(attach, [path, ...paths]);
  expect(failed.error).toBeTruthy();
  expect(lengths.size).toBe(0);
  for (const file of paths) writeFileSync(file, "test");
  const picked = await desktop.run(attach);
  expect(picked.composer?.attachments?.map((file) => file.filename)).toEqual(
    paths.map((_, i) => `item-${i}.txt`),
  );
  expect([...lengths]).toEqual([6]);
  const dropped = await desktop.run(attach, [path, ...paths, path]);
  expect(dropped.composer?.attachments).toHaveLength(7);
  expect([...lengths]).toEqual([6, 7]);
});

test("offline native selection and removal survive restart without showing source paths", async ({
  onTestFinished,
}) => {
  const { desktop, storage, path, attachment } = fixture(onTestFinished);
  await desktop.run({ kind: "draft", projectId: "p", prompt: "keep" });
  for (const stale of [{ projectId: "q" }, { sessionId: "other" }]) {
    expect((await desktop.run({ ...attach, ...stale })).error).toBeTruthy();
  }
  expect(attachment).not.toHaveBeenCalled();
  const view = await desktop.run(attach);
  expect(view.connected).toBe(false);
  const ref = view.composer?.attachments?.[0];
  if (!ref) throw Error("missing attachment");
  expect(ref).toEqual({ id: expect.any(String), filename: "a.txt", sizeBytes: 3 });
  expect(JSON.stringify(view)).not.toContain(path);
  const restored = new LocalClient({ storage }).snapshot().composer;
  expect(restored).toMatchObject({ prompt: "keep", attachments: [ref] });
  expect(restored?.attachments?.[0]?.sha256).toHaveLength(64);
  attachment.mockRejectedValueOnce(Object.assign(Error(path), { code: "ENOSPC" }));
  const full = await desktop.run({ kind: "pasteAttachment", projectId: "p" });
  expect(full.error).toContain("空间");
  expect(full.composer).toEqual(view.composer);
  expect(JSON.stringify(full)).not.toContain(path);
  const removed = await desktop.run({
    kind: "removeAttachment",
    projectId: "p",
    attachmentId: ref.id,
  });
  expect(removed.composer?.attachments ?? []).toEqual([]);
  expect(removed.composer?.prompt).toBe("keep");
});
test("a picker cannot commit after a second cancelled picker, target switch and return, or window close", async ({
  onTestFinished,
}) => {
  const { desktop, attachment, path, storage } = fixture(onTestFinished);
  for (const action of ["cancel", "switch", "close"]) {
    const late = Promise.withResolvers<{ paths: string[] }>();
    attachment.mockReturnValueOnce(late.promise);
    const picking = desktop.run(attach);
    if (action === "cancel") {
      attachment.mockResolvedValueOnce(undefined);
      expect((await desktop.run(attach)).error).toBeUndefined();
    } else if (action === "switch") {
      expect((await desktop.run({ kind: "select", projectId: "q" })).projectId).toBe("q");
      await desktop.run({ kind: "select", projectId: "p" });
    } else desktop.close();
    late.resolve({ paths: [path] });
    await picking;
    expect(new LocalClient({ storage }).snapshot().composer?.attachments).toBeUndefined();
  }
  expect(attachment).toHaveBeenCalledTimes(4);
});

test.for([true, false])(
  "edits preserve trusted options, and reply only sends the selected attachments and references (connected=%s)",
  async (connected, { onTestFinished }) => {
    const { desktop, client } = fixture(onTestFinished);
    const options = {
      runtimeMode: "approval-required" as const,
      interactionMode: "plan" as const,
      thinkingLevel: "high",
      worktreeId: "w",
    };
    client.saveDraft({ projectId: "p", prompt: "before", ...options });
    const edited = await desktop.run({ kind: "draft", projectId: "p", prompt: "after" });
    expect(edited.composer).toMatchObject({ ...options, prompt: "after" });
    const view = await desktop.run(attach);
    const sessionId = "s";
    const state = client.snapshot();
    const first = view.composer?.attachments?.[0];
    if (!state.composer || !first) throw Error("missing attachment");
    const composer = {
      ...state.composer,
      sessionId,
      references: [{ seq: 1, sessionId, text: "trusted" }],
    };
    vi.spyOn(client, "snapshot").mockReturnValue({
      ...state,
      connected,
      composerTarget: { projectId: "p", sessionId },
      composer,
    });
    const reply = vi
      .spyOn(client, connected ? "promptSession" : "queueMessage")
      .mockRejectedValueOnce(Error("offline"));
    const intent = {
      kind: "prompt",
      prompt: "",
      sessionId,
      attachmentIds: [first.id],
      referenceSeqs: [1],
    } as const;
    for (const change of [
      { attachmentIds: [] },
      { attachmentIds: ["forged"] },
      { referenceSeqs: [2] },
      { sessionId: "t" },
    ]) {
      expect(
        (
          await desktop.run({
            ...intent,
            attachmentIds: [...intent.attachmentIds],
            referenceSeqs: [1],
            ...change,
          })
        ).error,
      ).toBeTruthy();
    }
    expect(reply).not.toHaveBeenCalled();
    await desktop.run({ ...intent, attachmentIds: [...intent.attachmentIds], referenceSeqs: [1] });
    expect(reply).toHaveBeenCalledWith(
      {
        sessionId,
        prompt: "",
        runtimeMode: options.runtimeMode,
        interactionMode: options.interactionMode,
        thinkingLevel: options.thinkingLevel,
      },
      undefined,
    );
  },
);
test("failed IDs stay bound to the original target and never substitute new text", async ({
  onTestFinished,
}) => {
  const { desktop, client } = fixture(onTestFinished);
  client.saveDraft({ projectId: "p", prompt: "new" });
  const state = client.snapshot();
  vi.spyOn(client, "snapshot").mockReturnValue({
    ...state,
    failed: {
      clientActionId: "failed",
      input: { harnessId: "codex", prompt: "old" },
      createdAt: "2026-12-15T00:00:00.000Z",
    },
  });
  const retry = vi
    .spyOn(client, "startRetryFailed")
    .mockRejectedValue(Object.assign(Error("private path"), { code: "ENOENT" }));
  expect(desktop.view().failed).toMatchObject({ id: "failed", prompt: "old" });
  const intent = { kind: "retryFailed", projectId: "p", failedId: "failed" } as const;
  for (const change of [{ failedId: "stale" }, { projectId: "q" }, { sessionId: "s" }]) {
    expect((await desktop.run({ ...intent, ...change })).error).toBeTruthy();
  }
  expect(retry).not.toHaveBeenCalled();
  const result = await desktop.run(intent);
  expect(result.error).toContain("失效");
  expect(result.composer?.prompt).toBe("new");
  expect(retry).toHaveBeenCalledWith("failed");
});

test("dropping a directory (inside or outside workspace) inserts an inline folder chip token into the draft", async ({
  onTestFinished,
}) => {
  const { desktop, client, storage } = fixture(onTestFinished);
  const realRoot = mkdtempSync(join(tmpdir(), "koto-drop-repo-"));
  const outsideDir = mkdtempSync(join(tmpdir(), "koto-drop-ext-"));
  onTestFinished(() => {
    rmSync(realRoot, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  });
  const saved = storage.load();
  if (saved?.project) {
    storage.save({
      ...saved,
      project: { ...saved.project, rootPath: realRoot },
      directory: (saved.directory ?? []).map((p) =>
        p.projectId === "p" ? { ...p, rootPath: realRoot } : p,
      ),
    });
  }
  const freshClient = new LocalClient({ storage });
  const freshDesktop = new LocalDesktop(
    freshClient,
    { localPaths: true, pick: async () => undefined },
    vi.fn(),
  );
  onTestFinished(() => freshDesktop.close());
  void desktop;
  void client;

  const insideDir = join(realRoot, "packages", "ui");
  mkdirSync(insideDir, { recursive: true });
  const outsideText = join(outsideDir, "notes.md");
  writeFileSync(outsideText, "hello");
  const outsideImage = join(outsideDir, "shot.png");
  writeFileSync(outsideImage, Buffer.from([137, 80, 78, 71]));

  const first = await freshDesktop.run({ kind: "attachFile", projectId: "p" }, [insideDir]);
  expect(first.error).toBeUndefined();
  expect(first.composer?.prompt).toContain("[ui](packages/ui/)");

  const second = await freshDesktop.run({ kind: "attachFile", projectId: "p" }, [outsideDir]);
  expect(second.error).toBeUndefined();
  expect(second.composer?.prompt).toContain(`(${outsideDir}/)`);
  expect(second.composer?.prompt).not.toContain("/](");

  // Local files retain the path token and transfer the selected version.
  const third = await freshDesktop.run({ kind: "attachFile", projectId: "p" }, [outsideText]);
  expect(third.error).toBeUndefined();
  expect(third.composer?.prompt).toContain(`[notes.md](${outsideText})`);
  expect(third.composer?.attachments ?? []).toHaveLength(1);

  // External image file: uses real local path token AND attaches image bytes for multimodal models
  const fourth = await freshDesktop.run({ kind: "attachFile", projectId: "p" }, [outsideImage]);
  expect(fourth.error).toBeUndefined();
  expect(fourth.composer?.prompt).toContain(`[shot.png](${outsideImage})`);
  expect(fourth.composer?.attachments).toHaveLength(2);
});

test.skipIf(process.platform !== "darwin")(
  "已暂存图片的发送缩略图只在当前草稿中可用",
  async ({ onTestFinished }) => {
    const { desktop, client, path } = fixture(onTestFinished);
    const image = join(path, "..", "preview.png");
    writeFileSync(
      image,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        "base64",
      ),
    );
    const result = await desktop.run(attach, [image]);
    const id = result.composer?.attachments?.[0]?.id;
    if (!id) throw Error("missing image");
    await vi.waitFor(() =>
      expect(desktop.view().draftThumbnail).toMatch(/^data:image\/png;base64,/u),
    );
    expect(JSON.stringify(client.snapshot())).not.toContain("data:image");
    await desktop.run({ kind: "removeAttachment", projectId: "p", attachmentId: id });
    expect(desktop.view().draftThumbnail).toBeUndefined();
  },
);
