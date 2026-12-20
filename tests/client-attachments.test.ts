import fs, {
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { AttachmentVault } from "../packages/client-core/src/attachments.ts";

let dir: string;
let vault: AttachmentVault;
let copies: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "koto-vault-")));
  copies = join(dir, "attachments");
  vault = new AttachmentVault(dir);
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});
const image = {
  filename: "截图.png",
  mimeType: "image/png",
  source: "paste_image" as const,
  bytes: new Uint8Array([1, 0, 255]),
};
it("stores independent private copies across restarts and releases only the final reference", () => {
  const path = join(dir, "文件.txt");
  writeFileSync(path, "original");
  const ref = vault.importFile(path);
  writeFileSync(path, "modified");
  const other = vault.importBytes(image);
  const reopened = new AttachmentVault(dir);
  reopened.releaseUnused([ref, other], [ref]);
  expect(readdirSync(copies)).toEqual([ref.id]);
  expect(statSync(copies).mode & 0o777).toBe(0o700);
  expect(statSync(join(copies, ref.id)).mode & 0o777).toBe(0o600);
  expect(readFileSync(join(copies, ref.id), "utf8")).toBe("original");
  reopened.releaseUnused([ref], []);
  expect(readdirSync(copies)).toEqual([]);
});
it("rejects directories, symlinks, escapes, and empty input before retaining it", () => {
  const path = join(dir, "source");
  writeFileSync(path, "ok");
  symlinkSync(path, join(dir, "link"));
  expect(() => vault.importFile(dir)).toThrow();
  expect(() => vault.importFile(join(dir, "link"))).toThrow();
  expect(() => vault.importBytes({ ...image, filename: "../outside" })).toThrow();
  expect(() => vault.importBytes({ ...image, bytes: new Uint8Array(0) })).toThrow();
  symlinkSync(dir, copies);
  expect(() => vault.importBytes(image)).toThrow();
  expect(readdirSync(dir).sort()).toEqual(["attachments", "link", "source"]);
});
it("preserves the previous copy and cleans up staging on ENOSPC", () => {
  const ref = vault.importBytes(image);
  vi.spyOn(fs, "fsyncSync").mockImplementationOnce(() => {
    throw Object.assign(Error("disk full"), { code: "ENOSPC" });
  });
  expect(() => vault.importBytes(image)).toThrow("disk full");
  expect(readdirSync(copies)).toEqual([ref.id]);
});
it("validates the whole message before uploading and rechecks the selected session after each response", async () => {
  const refs = Array.from({ length: 5 }, () => vault.importBytes(image));
  const ref = refs[0];
  if (!ref) throw Error("missing fixture");
  let current = true;
  const attachment = {
    ...ref,
    attachmentId: "remote",
    kind: "image",
    status: "available",
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  };
  const uploadAttachment = vi.fn(async () => ({ attachment }));
  const target = { connected: true, uploadAttachment };
  await expect(vault.upload(target, refs, () => true, ["x".repeat(40000)])).rejects.toThrow();
  await expect(vault.upload(target, [ref], () => false)).rejects.toThrow();
  expect(uploadAttachment).not.toHaveBeenCalled();
  uploadAttachment.mockImplementationOnce(async () => {
    current = false;
    return { attachment };
  });
  await expect(vault.upload(target, [ref], () => current)).rejects.toThrow();
  for (const change of [
    { expiresAt: new Date(0).toISOString() },
    { sha256: "wrong" },
    { filename: "another" },
    { status: "expired" },
    { mimeType: "text/plain" },
    { kind: "file" },
    { attachmentId: "../bad" },
  ]) {
    uploadAttachment.mockResolvedValueOnce({ attachment: { ...attachment, ...change } });
    await expect(vault.upload(target, [ref], () => true)).rejects.toThrow(
      "invalid_upload_response",
    );
  }
  await expect(vault.upload(target, refs.slice(0, 2), () => true)).rejects.toThrow();
  await expect(vault.upload(target, [ref], () => true)).resolves.toEqual(["remote"]);
  expect(readdirSync(copies)).toHaveLength(5);
});
it("fails closed on corrupted or redirected copies and retains the reference", async () => {
  const ref = vault.importBytes(image);
  const path = join(copies, ref.id);
  writeFileSync(path, "bad");
  const target = { connected: true, uploadAttachment: vi.fn() };
  await expect(vault.upload(target, [ref], () => true)).rejects.toThrow();
  rmSync(path);
  const other = join(dir, "other");
  writeFileSync(other, image.bytes, { mode: 0o600 });
  symlinkSync(other, path);
  await expect(vault.upload(target, [ref], () => true)).rejects.toThrow();
  expect(target.uploadAttachment).not.toHaveBeenCalled();
  vault.releaseUnused([ref], []);
  expect(readFileSync(other)).toEqual(Buffer.from(image.bytes));
});
it("isolates missing target directories and refuses to acquire a non-private vault", async () => {
  const foreign = new AttachmentVault(join(dir, "remote", "target"));
  const ref = foreign.importBytes(image);
  const target = { connected: true, uploadAttachment: vi.fn() };
  await expect(vault.upload(target, [ref], () => true)).rejects.toThrow();
  expect(target.uploadAttachment).not.toHaveBeenCalled();
  fs.chmodSync(copies, 0o755);
  expect(() => vault.importBytes(image)).toThrow();
  expect(() => foreign.releaseUnused([{ ...ref, id: "../outside" }], [])).toThrow();
  expect(() => foreign.releaseUnused([{ ...ref, id: `A${ref.id.slice(1)}` }], [])).toThrow();
  expect(readdirSync(join(dir, "remote", "target", "attachments"))).toEqual([ref.id]);
});

it("copies large files incrementally, honors cancellation and removes staging files", async () => {
  const source = join(dir, "selected.bin");
  const bytes = Buffer.alloc(13 * 1024 * 1024, 17);
  writeFileSync(source, bytes);
  const syncRead = vi.spyOn(fs, "readSync");
  const file = await vault.importFileAsync(source, () => true);
  expect(syncRead).not.toHaveBeenCalled();
  expect(file.sizeBytes).toBe(bytes.length);
  expect(readFileSync(join(copies, file.id)).equals(bytes)).toBe(true);
  let checks = 0;
  await expect(vault.importFileAsync(source, () => ++checks < 3)).rejects.toThrow(
    "invalid_upload_target",
  );
  symlinkSync(source, join(dir, "symbolic"));
  await expect(vault.importFileAsync(join(dir, "symbolic"), () => true)).rejects.toThrow();
  expect(readdirSync(copies)).toEqual([file.id]);
});
