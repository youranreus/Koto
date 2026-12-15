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
import { basename, dirname, extname, isAbsolute, join, resolve } from "node:path";
import {
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_PER_MESSAGE,
  attachmentSourceSchema,
  attachmentUploadResponseSchema,
} from "@koto/protocol";
import { z } from "zod";
import { pastedTextsSchema, uploadPastes } from "./pastes.ts";
import type { LocalConnection } from "./types.ts";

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
    sizeBytes: z.number().int().positive().max(ATTACHMENT_MAX_FILE_BYTES),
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
  .max(ATTACHMENT_MAX_PER_MESSAGE)
  .refine((refs) => new Set(refs.map((ref) => ref.id)).size === refs.length);
export type AttachmentInput = Pick<AttachmentRef, "filename" | "mimeType" | "source"> & {
  readonly bytes: Uint8Array;
};
function hash(bytes: Uint8Array) {
  return createHash("sha256").update(bytes).digest("hex");
}
function checkSize(n: number) {
  if (n <= 0 || n > ATTACHMENT_MAX_FILE_BYTES) throw Error("invalid_attachment_size");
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

  async upload(
    connection: Pick<LocalConnection, "connected" | "uploadAttachment" | "uploadText">,
    refs: readonly AttachmentRef[],
    isCurrent: () => boolean,
    pastedTexts: readonly string[] = [],
  ) {
    const files = attachmentRefsSchema.parse(refs);
    if (files.length + pastedTexts.length > ATTACHMENT_MAX_PER_MESSAGE)
      throw Error("too_many_attachments");
    const texts = pastedTexts.length ? pastedTextsSchema.parse(pastedTexts) : [];
    const ids: string[] = [];
    let deadline = Infinity;
    const current = () => connection.connected && isCurrent() && Date.now() < deadline;
    if (!current() || (texts.length && !connection.uploadText))
      throw Error("invalid_upload_target");
    for (const ref of files) {
      if (!current() || !connection.uploadAttachment) throw Error("invalid_upload_target");
      const bytes = read(join(this.directory(), ref.id), true);
      if (bytes.length !== ref.sizeBytes || hash(bytes) !== ref.sha256)
        throw Error("attachment_changed");
      const { filename, mimeType, source } = ref;
      const { attachment } = attachmentUploadResponseSchema.parse(
        await connection.uploadAttachment({ filename, mimeType, source, bytes }),
      );
      deadline = Math.min(deadline, Date.parse(attachment.expiresAt));
      if (
        !current() ||
        attachment.status !== "available" ||
        attachment.expiredAt ||
        !/^[A-Za-z0-9_-]{1,128}$/.test(attachment.attachmentId) ||
        attachment.source !== source ||
        attachment.mimeType !== mimeType ||
        (mimeType.startsWith("image/") && attachment.kind !== "image") ||
        (mimeType.startsWith("text/") && attachment.kind !== "text") ||
        attachment.filename !== filename ||
        attachment.sizeBytes !== ref.sizeBytes ||
        attachment.sha256 !== ref.sha256 ||
        ids.includes(attachment.attachmentId)
      )
        throw Error("invalid_upload_response");
      ids.push(attachment.attachmentId);
    }
    if (texts.length) ids.push(...(await uploadPastes(connection, texts, current)));
    if (!current() || new Set(ids).size !== ids.length) throw Error("invalid_upload_response");
    return ids;
  }
}
