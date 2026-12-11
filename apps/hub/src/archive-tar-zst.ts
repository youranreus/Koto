import { zstdCompressSync, zstdDecompressSync } from "node:zlib";

const TAR_BLOCK_SIZE = 512;
const DEFAULT_MAX_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024; // 2 GiB (covers Hub attachments limit)
const DEFAULT_MAX_ENTRIES = 100_000;

export interface TarEntryInput {
  readonly path: string;
  readonly content: Uint8Array;
  readonly mode?: number;
  readonly mtimeMs?: number;
}

export interface TarEntry {
  readonly path: string;
  readonly content: Buffer;
  readonly mode: number;
  readonly mtimeMs: number;
}

export interface ParseTarOptions {
  readonly maxUncompressedBytes?: number;
  readonly maxEntries?: number;
}

export function normalizeAndValidateArchivePath(rawPath: string): string {
  if (rawPath.length === 0) {
    throw new Error("Archive contains an empty path");
  }
  if (rawPath.includes("\0")) {
    throw new Error(`Unsafe archive path containing NUL byte: "${rawPath}"`);
  }
  if (rawPath.includes("\\")) {
    throw new Error(`Unsafe archive path containing backslash: "${rawPath}"`);
  }
  if (rawPath.startsWith("/") || /^[A-Za-z]:/.test(rawPath)) {
    throw new Error(`Unsafe absolute archive path: "${rawPath}"`);
  }

  const trimmed = rawPath.replace(/\/+$/, "");
  if (trimmed.length === 0) {
    throw new Error(`Unsafe empty archive path: "${rawPath}"`);
  }

  const segments = trimmed.split("/");
  const cleanSegments: string[] = [];
  for (const seg of segments) {
    if (seg === "" || seg === ".") {
      continue;
    }
    if (seg === "..") {
      throw new Error(`Unsafe path traversal segment ".." in archive path: "${rawPath}"`);
    }
    cleanSegments.push(seg);
  }

  if (cleanSegments.length === 0) {
    throw new Error(`Unsafe archive path resolves to empty: "${rawPath}"`);
  }
  return cleanSegments.join("/");
}

function writeOctalField(target: Buffer, offset: number, length: number, value: number): void {
  const maxVal = 8 ** (length - 1) - 1;
  const clamped = Math.max(0, Math.min(Math.floor(value), maxVal));
  const encoded = clamped.toString(8).padStart(length - 1, "0");
  target.write(encoded, offset, length - 1, "ascii");
  target[offset + length - 1] = 0;
}

function buildPaxRecord(key: string, value: string): Buffer {
  // Format: "<length> <key>=<value>\n" where <length> includes its own decimal digits.
  const body = ` ${key}=${value}\n`;
  const bodyBytes = Buffer.byteLength(body, "utf8");
  let len = bodyBytes + 1;
  while (true) {
    const candidate = `${len}${body}`;
    const actualLen = Buffer.byteLength(candidate, "utf8");
    if (actualLen === len) {
      return Buffer.from(candidate, "utf8");
    }
    len = actualLen;
  }
}

function buildHeaderBlock(fields: {
  readonly name: string;
  readonly prefix?: string;
  readonly mode: number;
  readonly size: number;
  readonly mtimeSec: number;
  readonly typeflag: string;
}): Buffer {
  const header = Buffer.alloc(TAR_BLOCK_SIZE, 0);
  header.write(fields.name, 0, 100, "utf8");
  writeOctalField(header, 100, 8, fields.mode & 0o777);
  writeOctalField(header, 108, 8, 0); // uid
  writeOctalField(header, 116, 8, 0); // gid
  writeOctalField(header, 124, 12, fields.size);
  writeOctalField(header, 136, 12, fields.mtimeSec);
  header.fill(0x20, 148, 156); // checksum placeholder spaces
  header.write(fields.typeflag, 156, 1, "ascii");
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");
  if (fields.prefix !== undefined && fields.prefix.length > 0) {
    header.write(fields.prefix, 345, 155, "utf8");
  }

  let checksum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    checksum += header[i] ?? 0;
  }
  header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return header;
}

function padToTarBlock(data: Uint8Array): Buffer {
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
  const remainder = buf.byteLength % TAR_BLOCK_SIZE;
  if (remainder === 0) {
    return buf;
  }
  return Buffer.concat([buf, Buffer.alloc(TAR_BLOCK_SIZE - remainder, 0)]);
}

function splitUstarName(path: string): { readonly name: string; readonly prefix: string } | null {
  const pathBytes = Buffer.byteLength(path, "utf8");
  if (pathBytes <= 100) {
    return { name: path, prefix: "" };
  }
  const slashIdx = path.lastIndexOf("/");
  if (slashIdx > 0) {
    const prefix = path.slice(0, slashIdx);
    const name = path.slice(slashIdx + 1);
    if (
      name.length > 0 &&
      Buffer.byteLength(name, "utf8") <= 100 &&
      Buffer.byteLength(prefix, "utf8") <= 155
    ) {
      return { name, prefix };
    }
  }
  return null;
}

export function createTarBuffer(entries: readonly TarEntryInput[]): Buffer {
  const chunks: Buffer[] = [];
  const seenPaths = new Set<string>();

  for (const entry of entries) {
    const cleanPath = normalizeAndValidateArchivePath(entry.path);
    if (seenPaths.has(cleanPath)) {
      throw new Error(`Duplicate archive entry path: "${cleanPath}"`);
    }
    seenPaths.add(cleanPath);

    const content = Buffer.isBuffer(entry.content) ? entry.content : Buffer.from(entry.content);
    const mode = (entry.mode ?? 0o600) & 0o777;
    const mtimeSec = Math.max(0, Math.floor((entry.mtimeMs ?? Date.now()) / 1000));
    const size = content.byteLength;

    const ustarSplit = splitUstarName(cleanPath);
    const isAscii = /^[\x20-\x7e]+$/.test(cleanPath);
    const needsPax = ustarSplit === null || !isAscii || size > 0o77777777777;

    if (needsPax) {
      const paxRecords: Buffer[] = [buildPaxRecord("path", cleanPath)];
      if (size > 0o77777777777) {
        paxRecords.push(buildPaxRecord("size", String(size)));
      }
      const paxPayload = Buffer.concat(paxRecords);
      const paxHeaderName = `PaxHeaders.0/${cleanPath.replace(/[^A-Za-z0-9._-]/g, "_").slice(-80)}`;
      chunks.push(
        buildHeaderBlock({
          name: paxHeaderName,
          mode: 0o644,
          size: paxPayload.byteLength,
          mtimeSec,
          typeflag: "x",
        }),
      );
      chunks.push(padToTarBlock(paxPayload));
    }

    const fallbackName =
      ustarSplit !== null
        ? ustarSplit.name
        : cleanPath.replace(/[^A-Za-z0-9._/-]/g, "_").slice(-95);
    const fallbackPrefix = ustarSplit !== null ? ustarSplit.prefix : "";

    chunks.push(
      buildHeaderBlock({
        name: fallbackName,
        prefix: fallbackPrefix,
        mode,
        size: size <= 0o77777777777 ? size : 0,
        mtimeSec,
        typeflag: "0",
      }),
    );
    if (content.byteLength > 0) {
      chunks.push(padToTarBlock(content));
    }
  }

  // Two 512-byte zero blocks terminate a POSIX tar archive.
  chunks.push(Buffer.alloc(TAR_BLOCK_SIZE * 2, 0));
  return Buffer.concat(chunks);
}

function isZeroBlock(block: Buffer): boolean {
  for (let i = 0; i < block.byteLength; i += 1) {
    if (block[i] !== 0) {
      return false;
    }
  }
  return true;
}

function readTarString(block: Buffer, offset: number, length: number): string {
  const slice = block.subarray(offset, offset + length);
  const nul = slice.indexOf(0);
  return (nul === -1 ? slice : slice.subarray(0, nul)).toString("utf8");
}

function parseTarOctal(block: Buffer, offset: number, length: number, label: string): number {
  const raw = readTarString(block, offset, length).trim();
  if (raw.length === 0) {
    return 0;
  }
  if (!/^[0-7]+$/.test(raw)) {
    throw new Error(`Invalid tar octal field ${label}: "${raw}"`);
  }
  const value = Number.parseInt(raw, 8);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Tar octal field ${label} out of range: "${raw}"`);
  }
  return value;
}

function verifyTarChecksum(header: Buffer): void {
  const stored = parseTarOctal(header, 148, 8, "checksum");
  let unsignedSum = 0;
  for (let i = 0; i < TAR_BLOCK_SIZE; i += 1) {
    unsignedSum += i >= 148 && i < 156 ? 0x20 : (header[i] ?? 0);
  }
  if (unsignedSum !== stored) {
    throw new Error(`Tar header checksum mismatch (expected ${stored}, computed ${unsignedSum})`);
  }
}

function parsePaxRecords(payload: Buffer): Map<string, string> {
  const records = new Map<string, string>();
  let offset = 0;
  while (offset < payload.byteLength) {
    const spaceIdx = payload.indexOf(0x20, offset);
    if (spaceIdx === -1) {
      throw new Error("Malformed PAX extended header: missing space delimiter");
    }
    const lenStr = payload.subarray(offset, spaceIdx).toString("ascii");
    if (!/^\d+$/.test(lenStr)) {
      throw new Error(`Malformed PAX extended header length: "${lenStr}"`);
    }
    const recordLen = Number.parseInt(lenStr, 10);
    if (recordLen <= spaceIdx - offset + 1 || offset + recordLen > payload.byteLength) {
      throw new Error(`PAX extended header length out of bounds: ${recordLen}`);
    }
    const recordBuf = payload.subarray(spaceIdx + 1, offset + recordLen);
    if (recordBuf[recordBuf.byteLength - 1] !== 0x0a) {
      throw new Error("Malformed PAX extended header: missing trailing newline");
    }
    const line = recordBuf.subarray(0, recordBuf.byteLength - 1).toString("utf8");
    const eqIdx = line.indexOf("=");
    if (eqIdx > 0) {
      records.set(line.slice(0, eqIdx), line.slice(eqIdx + 1));
    }
    offset += recordLen;
  }
  return records;
}

export function parseTarBuffer(tarData: Buffer, options?: ParseTarOptions): TarEntry[] {
  const maxEntries = options?.maxEntries ?? DEFAULT_MAX_ENTRIES;
  const maxBytes = options?.maxUncompressedBytes ?? DEFAULT_MAX_UNCOMPRESSED_BYTES;
  if (tarData.byteLength > maxBytes) {
    throw new Error(
      `Uncompressed tar size (${tarData.byteLength} bytes) exceeds limit (${maxBytes} bytes)`,
    );
  }
  if (tarData.byteLength % TAR_BLOCK_SIZE !== 0) {
    throw new Error(`Invalid tar archive length (${tarData.byteLength} is not a multiple of 512)`);
  }

  const entries: TarEntry[] = [];
  const seenPaths = new Set<string>();
  let offset = 0;
  let pendingPax: Map<string, string> | null = null;
  let globalPax: Map<string, string> | null = null;

  while (offset + TAR_BLOCK_SIZE <= tarData.byteLength) {
    const header = tarData.subarray(offset, offset + TAR_BLOCK_SIZE);
    offset += TAR_BLOCK_SIZE;

    if (isZeroBlock(header)) {
      break;
    }

    verifyTarChecksum(header);

    const typeByte = header[156] ?? 0;
    const typeflag = typeByte === 0 ? "0" : String.fromCharCode(typeByte);
    const mode = parseTarOctal(header, 100, 8, "mode") & 0o777;
    let size = parseTarOctal(header, 124, 12, "size");
    const mtimeSec = parseTarOctal(header, 136, 12, "mtime");
    const rawName = readTarString(header, 0, 100);
    const rawPrefix = readTarString(header, 345, 155);

    const paxSizeRaw = pendingPax?.get("size") ?? globalPax?.get("size");
    if (paxSizeRaw !== undefined && /^\d+$/.test(paxSizeRaw)) {
      const parsedPaxSize = Number.parseInt(paxSizeRaw, 10);
      if (!Number.isSafeInteger(parsedPaxSize) || parsedPaxSize < 0) {
        throw new Error(`Invalid PAX size: "${paxSizeRaw}"`);
      }
      size = parsedPaxSize;
    }

    const paddedSize = Math.ceil(size / TAR_BLOCK_SIZE) * TAR_BLOCK_SIZE;
    if (offset + paddedSize > tarData.byteLength) {
      throw new Error("Truncated tar archive entry payload");
    }
    const payload = tarData.subarray(offset, offset + size);
    offset += paddedSize;

    if (typeflag === "x") {
      pendingPax = parsePaxRecords(payload);
      continue;
    }
    if (typeflag === "g") {
      globalPax = parsePaxRecords(payload);
      continue;
    }

    const paxPath = pendingPax?.get("path") ?? globalPax?.get("path");
    pendingPax = null;

    if (typeflag === "5") {
      // Validate directory path even though we synthesize parent directories from file entries.
      const dirPath = paxPath ?? (rawPrefix.length > 0 ? `${rawPrefix}/${rawName}` : rawName);
      if (dirPath !== "." && dirPath !== "./") {
        normalizeAndValidateArchivePath(dirPath);
      }
      continue;
    }

    if (typeflag !== "0") {
      const label =
        typeflag === "2"
          ? "symlink"
          : typeflag === "1"
            ? "hardlink"
            : `unsupported tar entry type "${typeflag}"`;
      throw new Error(`Rejected ${label} entry in archive`);
    }

    const combinedPath = paxPath ?? (rawPrefix.length > 0 ? `${rawPrefix}/${rawName}` : rawName);
    const normalizedPath = normalizeAndValidateArchivePath(combinedPath);
    if (seenPaths.has(normalizedPath)) {
      throw new Error(`Duplicate archive entry path: "${normalizedPath}"`);
    }
    seenPaths.add(normalizedPath);

    entries.push({
      path: normalizedPath,
      content: Buffer.from(payload),
      mode,
      mtimeMs: mtimeSec * 1000,
    });
    if (entries.length > maxEntries) {
      throw new Error(`Archive entry count exceeds limit (${maxEntries})`);
    }
  }

  return entries;
}

export function createTarZstBuffer(entries: readonly TarEntryInput[]): Buffer {
  const tarBuf = createTarBuffer(entries);
  return zstdCompressSync(tarBuf);
}

export function parseTarZstBuffer(archiveData: Buffer, options?: ParseTarOptions): TarEntry[] {
  const maxBytes = options?.maxUncompressedBytes ?? DEFAULT_MAX_UNCOMPRESSED_BYTES;
  let tarBuf: Buffer;
  try {
    tarBuf = zstdDecompressSync(archiveData, { maxOutputLength: maxBytes });
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "ERR_BUFFER_TOO_LARGE") {
      throw new Error(`Archive decompressed size exceeds limit (${maxBytes} bytes)`, {
        cause: err,
      });
    }
    throw new Error(
      `Invalid or corrupted .tar.zst archive: ${err instanceof Error ? err.message : String(err)}`,
      { cause: err },
    );
  }
  return parseTarBuffer(tarBuf, options);
}
