import { createHash, randomUUID } from "node:crypto";
import fs, {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { lstat, open, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import { ATTACHMENT_MAX_FILE_BYTES, attachmentSourceSchema } from "@koto/protocol";
import { z } from "zod";
import { pastedTextsSchema, uploadPastes } from "./pastes.ts";
import type { LocalConnection } from "./types.ts";
import { uploadReceipt } from "./upload-receipt.ts";

export const attachmentRefSchema = z
  .strictObject({
    id: z.uuidv4().lowercase(),
    filename: z
      .string()
      .min(1)
      .max(200)
      .refine(
        (name) =>
          name.trim() === name && name !== "." && name !== ".." && !/[\\/\r\n\0]/.test(name),
      ),
    mimeType: z.string().regex(/^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/),
    source: attachmentSourceSchema,
    sizeBytes: z.number().int().positive(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  })
  .refine(
    (ref) =>
      ref.source === "upload" ||
      (ref.source === "paste_image"
        ? ref.mimeType.startsWith("image/")
        : ref.mimeType === "text/plain"),
  );
export type AttachmentRef = z.infer<typeof attachmentRefSchema>;
export const attachmentRefsSchema = z
  .array(attachmentRefSchema)

  .refine((refs) => new Set(refs.map((ref) => ref.id)).size === refs.length);
export type AttachmentInput = Pick<AttachmentRef, "filename" | "mimeType" | "source"> & {
  readonly signal?: AbortSignal;
  readonly bytes: Uint8Array;
};
function hash(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}
function checkSize(n: number) {
  if (n <= 0 || !Number.isSafeInteger(n)) throw Error("invalid_attachment_size");
}
function canonical(path: string) {
  if (!isAbsolute(path) || resolve(path) !== path) throw Error("unsafe_attachment_path");
  // Apple exposes /tmp and /var through system symlinks.
  return process.platform === "darwin" && /^\/(tmp|var)\//.test(path) ? `/private${path}` : path;
}
function checkPrivate(path: string) {
  const stat = lstatSync(path);
  if (
    !stat.isDirectory() ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o077) !== 0 ||
    realpathSync(path) !== path
  )
    throw Error("unsafe_attachment_directory");
}
function ensurePrivate(path: string) {
  if (!lstatSync(path, { throwIfNoEntry: false })) {
    const parent = dirname(path);
    if (!lstatSync(parent, { throwIfNoEntry: false })) ensurePrivate(parent);
    if (realpathSync(parent) !== parent) throw Error("unsafe_attachment_directory");
    mkdirSync(path, { mode: 0o700 });
  }
  checkPrivate(path);
}
function read(path: string, privateCopy = false) {
  if (realpathSync(path) !== path || !lstatSync(path).isFile())
    throw Error("unsafe_attachment_path");
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      (privateCopy &&
        (stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))
    )
      throw Error("unsafe_attachment_file");
    checkSize(stat.size);
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!n) throw Error("attachment_changed");
      offset += n;
    }
    if (fstatSync(fd).size !== stat.size) throw Error("attachment_changed");
    return bytes;
  } finally {
    closeSync(fd);
  }
}
const mimeTypes: Record<string, string> = {
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".avif": "image/avif",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".json": "application/json",
  ".pdf": "application/pdf",
};

export class AttachmentVault {
  private readonly root: string;
  constructor(directory: string) {
    this.root = canonical(directory);
  }
  private directory() {
    ensurePrivate(this.root);
    const path = join(this.root, "attachments");
    ensurePrivate(path);
    return path;
  }
  // Desktop selection streams into a private staging file. Keep a single bounded
  // buffer alive and yield between reads, including when the source is local.
  async importFiles(paths: readonly string[], current: () => boolean): Promise<AttachmentRef[]> {
    const staged: AttachmentRef[] = [];
    try {
      for (const path of paths) {
        if (!current()) throw Error("invalid_upload_target");
        staged.push(await this.importFileAsync(path, current));
      }
      if (!current()) throw Error("invalid_upload_target");
      return staged;
    } catch (error) {
      this.releaseUnused(staged, []);
      throw error;
    }
  }
  async importFileAsync(absolutePath: string, current: () => boolean): Promise<AttachmentRef> {
    const path = canonical(absolutePath);
    if ((await realpath(path)) !== path || !(await lstat(path)).isFile())
      throw Error("unsafe_attachment_path");
    const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await fd.stat();
      if (!stat.isFile()) throw Error("unsafe_attachment_file");
      checkSize(stat.size);
      const dir = this.directory();
      const id = randomUUID();
      const temp = join(dir, id + ".tmp");
      const final = join(dir, id);
      const output = await open(temp, "wx", 0o600);
      let renamed = false;
      try {
        const hash = createHash("sha256");
        const buffer = Buffer.alloc(Math.min(512 * 1024, stat.size));
        let copied = 0;
        while (copied < stat.size) {
          if (!current()) throw Error("invalid_upload_target");
          const { bytesRead } = await fd.read(
            buffer,
            0,
            Math.min(buffer.length, stat.size - copied),
            copied,
          );
          if (bytesRead === 0) throw Error("attachment_changed");
          const chunk = buffer.subarray(0, bytesRead);
          hash.update(chunk);
          await output.writeFile(chunk);
          copied += bytesRead;
        }
        const after = await fd.stat();
        if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs)
          throw Error("attachment_changed");
        const ref = attachmentRefSchema.parse({
          id,
          filename: basename(path),
          mimeType: mimeTypes[extname(path).toLowerCase()] ?? "application/octet-stream",
          source: "upload",
          sizeBytes: copied,
          sha256: hash.digest("hex"),
        });
        await output.sync();
        await output.close();
        if (!current()) throw Error("invalid_upload_target");
        await rename(temp, final);
        renamed = true;
        const parent = await open(
          dir,
          constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
        );
        try {
          await parent.sync();
        } finally {
          await parent.close();
        }
        if (!current()) throw Error("invalid_upload_target");
        return ref;
      } catch (error) {
        await rm(renamed ? final : temp, { force: true });
        throw error;
      } finally {
        await output.close();
      }
    } finally {
      await fd.close();
    }
  }

  copyFrom(source: AttachmentVault, file: AttachmentRef) {
    const ref = attachmentRefSchema.parse(file);
    const bytes = read(join(source.directory(), ref.id), true);
    if (hash(bytes) !== ref.sha256) throw Error("attachment_changed");
    return this.importBytes({ ...ref, bytes });
  }
  importFile(absolutePath: string, mimeType?: string) {
    const path = canonical(absolutePath);
    return this.importBytes({
      filename: basename(path),
      mimeType: mimeType ?? mimeTypes[extname(path).toLowerCase()] ?? "application/octet-stream",
      source: "upload",
      bytes: read(path),
    });
  }
  importBytes({ filename, mimeType, source, bytes }: AttachmentInput): AttachmentRef {
    checkSize(bytes.byteLength);
    const ref = attachmentRefSchema.parse({
      id: randomUUID(),
      filename,
      mimeType,
      source,
      sizeBytes: bytes.byteLength,
      sha256: hash(bytes),
    });
    const dir = this.directory();
    const tmp = join(dir, `${ref.id}.tmp`);
    const target = join(dir, ref.id);
    const fd = openSync(tmp, "wx", 0o600);
    let renamed = false;
    try {
      try {
        writeFileSync(fd, bytes);
        fs.fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      renameSync(tmp, target);
      renamed = true;
      const parent = openSync(
        dir,
        constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
      );
      try {
        fs.fsyncSync(parent);
      } finally {
        closeSync(parent);
      }
      return ref;
    } catch (error) {
      rmSync(renamed ? target : tmp, { force: true });
      throw error;
    }
  }
  // Only consider copies mentioned by the previous committed state, never in-flight imports.
  releaseUnused(removed: readonly AttachmentRef[], retained: readonly AttachmentRef[]) {
    const keep = new Set(retained.map((ref) => attachmentRefSchema.parse(ref).id));
    for (const { id } of z.array(attachmentRefSchema).parse(removed)) {
      if (!keep.has(id)) rmSync(join(this.directory(), id), { force: true });
    }
  }

  // Only preview a verified, bounded private copy. Never reopen the source path.
  async previewImage(file: AttachmentRef) {
    const ref = attachmentRefSchema.parse(file);
    if (!ref.mimeType.startsWith("image/") || ref.sizeBytes > 8 * 1024 * 1024) return;
    const handle = await open(
      join(this.directory(), ref.id),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await handle.stat();
      if (
        !stat.isFile() ||
        stat.size !== ref.sizeBytes ||
        stat.nlink !== 1 ||
        stat.uid !== process.getuid?.() ||
        (stat.mode & 0o077) !== 0
      )
        return;
      const bytes = Buffer.alloc(ref.sizeBytes);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead !== ref.sizeBytes || hash(bytes) !== ref.sha256) return;
      return `data:${ref.mimeType};base64,${bytes.toString("base64")}`;
    } finally {
      await handle.close();
    }
  }

  async upload(
    connection: Pick<
      LocalConnection,
      "connected" | "uploadAttachment" | "uploadText" | "uploadFileParts"
    >,
    refs: readonly AttachmentRef[],
    isCurrent: () => boolean,
    pastedTexts: readonly string[] = [],
    signal?: AbortSignal,
    expires?: (at: number) => void,
  ) {
    const files = attachmentRefsSchema.parse(refs);

    const texts = pastedTexts.length ? pastedTextsSchema.parse(pastedTexts) : [];
    const ids: string[] = [];
    let deadline = Infinity;
    const current = () => connection.connected && isCurrent() && Date.now() < deadline;
    if (!current() || (texts.length && !connection.uploadText))
      throw Error("invalid_upload_target");
    for (const ref of files) {
      if (!current() || !connection.uploadAttachment) throw Error("invalid_upload_target");
      if (connection.uploadFileParts && ref.sizeBytes > ATTACHMENT_MAX_FILE_BYTES) {
        const handle = await open(
          join(this.directory(), ref.id),
          constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
        );
        try {
          const stat = await handle.stat();
          if (
            !stat.isFile() ||
            stat.size !== ref.sizeBytes ||
            stat.nlink !== 1 ||
            stat.uid !== process.getuid?.() ||
            (stat.mode & 0o077) !== 0
          )
            throw Error("unsafe_attachment_file");
          const response = await connection.uploadFileParts(
            ref,
            async (offset, length) => {
              if (!current()) throw Error("invalid_upload_target");
              const bytes = Buffer.alloc(length);
              const part = await handle.read(bytes, 0, length, offset);
              if (part.bytesRead !== length) throw Error("attachment_changed");
              return bytes;
            },
            signal,
          );
          const receipt = uploadReceipt(response, ref, ids);
          deadline = Math.min(deadline, receipt.expiresAt);
          expires?.(deadline);
          ids.push(receipt.id);
          continue;
        } finally {
          await handle.close();
        }
      }
      const bytes = read(join(this.directory(), ref.id), true);
      if (bytes.length !== ref.sizeBytes || hash(bytes) !== ref.sha256)
        throw Error("attachment_changed");
      const { filename, mimeType, source } = ref;
      const receipt = uploadReceipt(
        await connection.uploadAttachment({
          filename,
          mimeType,
          source,
          bytes,
          ...(signal ? { signal } : {}),
        }),
        ref,
        ids,
      );
      deadline = Math.min(deadline, receipt.expiresAt);
      expires?.(deadline);
      if (!current()) throw Error("invalid_upload_response");
      ids.push(receipt.id);
    }
    if (texts.length) ids.push(...(await uploadPastes(connection, texts, current)));
    if (!current() || new Set(ids).size !== ids.length) throw Error("invalid_upload_response");
    return ids;
  }
}
