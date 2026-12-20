import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { LocalClient, type LocalRecord } from "./index.ts";
import { uploadPastes } from "./pastes.ts";

const text = "a".repeat(32769);
const meta = {
  attachmentId: "attachment-1",
  filename: "粘贴的文本-1.txt",
  mimeType: "text/plain",
  kind: "text",
  source: "paste_text",
  status: "available",
  sizeBytes: text.length,
  sha256: createHash("sha256").update(text).digest("hex"),
  createdAt: "2026-12-15T11:00:00.000Z",
  expiresAt: "2099-12-15T11:00:00.000Z",
};
it("validates the whole set before uploading and never returns partial or stale IDs", async () => {
  const uploadText = vi.fn().mockResolvedValue({ attachment: meta });
  const connection = { connected: true, uploadText };
  for (const texts of [[text, "x"], [], ["a".repeat(32768)]]) {
    await expect(uploadPastes(connection, texts, () => true)).rejects.toThrow();
  }
  expect(uploadText).not.toHaveBeenCalled();
  for (const mismatch of [
    { status: "expired" },
    { expiresAt: "2001-01-01T00:00:00.000Z" },
    { source: "upload" },
    { sizeBytes: 1 },
    { sha256: "other" },
    { filename: "other" },
    { expiresAt: "invalid" },
  ]) {
    uploadText.mockResolvedValueOnce({ attachment: { ...meta, ...mismatch } });
    await expect(uploadPastes(connection, [text], () => true)).rejects.toThrow(
      "invalid_upload_response",
    );
  }
  uploadText.mockResolvedValueOnce({ attachment: meta }).mockRejectedValueOnce(Error("offline"));
  await expect(uploadPastes(connection, [text, text], () => true)).rejects.toThrow();
});
it("persists the paste before an attachment-only create, keeping both ID and editable source on reply loss", async () => {
  const saved: LocalRecord[] = [];
  const client = new LocalClient({
    storage: { load: () => undefined, save: (record) => saved.push(record) },
  });
  const project = {
    machineId: "local",
    projectId: "project",
    rootPath: "/tmp/repo",
    name: "repo",
    createdAt: meta.createdAt,
    updatedAt: meta.createdAt,
  };
  const uploadText = vi
    .fn()
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValue({ attachment: meta });
  const request = vi
    .fn()
    .mockResolvedValueOnce({ projects: [project], epochId: "epoch", machineSeq: 1 })
    .mockRejectedValue(Error("missing reply"));
  await client.connect({
    machineId: "local",
    epochId: "epoch",
    connected: true,
    uploadText,
    request,
    subscribe: async () => () => {},
    onClose: () => () => {},
    close: () => {},
  });
  client.selectProject(project.projectId);
  await expect(client.createSession({ prompt: "" }, [text])).rejects.toThrow("offline");
  expect(request).toHaveBeenCalledTimes(1);
  expect(client.snapshot().pending).toBeUndefined();
  await expect(client.createSession({ prompt: "" }, [text])).rejects.toThrow("missing reply");
  const pending = saved.at(-1)?.pending;
  expect(pending).toMatchObject({
    pastedTexts: [text],
    input: { prompt: "", attachmentIds: ["attachment-1"] },
  });
  expect(request).toHaveBeenLastCalledWith(
    "session.create",
    { projectId: "project", prompt: "", attachmentIds: ["attachment-1"] },
    pending?.clientActionId,
  );
  expect(client.snapshot().pending).toEqual(pending);
});

it("accepts six large pastes including one above the old single-file cutoff", async () => {
  const input = [...Array<string>(5).fill(text), "a".repeat(10 * 1024 * 1024 + 1)];
  let count = 0;
  const uploadText = vi.fn(async (value: string, filename: string) => ({
    attachment: {
      ...meta,
      filename,
      attachmentId: `attachment-${++count}`,
      sizeBytes: value.length,
      sha256: createHash("sha256").update(value).digest("hex"),
    },
  }));
  const ids = await uploadPastes({ connected: true, uploadText }, input, () => true);
  expect(ids).toEqual(input.map((_, i) => `attachment-${i + 1}`));
});
