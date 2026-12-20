import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import {
  PROJECT_FILE_CHUNK_BYTES,
  PROJECT_FILE_READ_MAX_BYTES,
  PROJECT_FILE_READ_MAX_LINES,
  type ProjectFileChunkParams,
  type ProjectFileReadParams,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";

function invalid(message: string): never {
  throw new KotoTransportError(createKotoError("invalid_request", message, false));
}
const sourceDocument = /\.(?:md|markdown|svg)$/i;
const binaryDocument = /\.(?:png|jpe?g|gif|webp|heic|heif|tiff?|bmp|avif|pdf)$/i;

function invalidText(path: string, reason: string): never {
  if (!sourceDocument.test(path)) invalid(reason);
  throw new KotoTransportError(
    createKotoError("invalid_request", reason, false, { damagedDocument: true }),
  );
}

function changed(): never {
  throw new KotoTransportError(createKotoError("conflict", "File changed during preview", false));
}

async function identity(file: FileHandle) {
  const st = await file.stat({ bigint: true });
  if (!st.isFile()) invalid("Not a regular file");
  return {
    size: Number(st.size),
    revision: createHash("sha256")
      .update([st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(":"))
      .digest("hex"),
  };
}

interface SourceCursor {
  line: number;
  offset: number;
  skip: number;
}

// Only retain the last possible page of line starts for reverse reads.
// Even a single line spanning gigabytes never needs to be held in memory.
async function locate(file: FileHandle, size: number, params: ProjectFileReadParams) {
  const from = params.startLine ?? 1;
  const needle = params.findText ? Buffer.from(params.findText) : undefined;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const block = Buffer.allocUnsafe(128 * 1024);
  const empty = Buffer.alloc(0);
  let carry: Buffer = empty;
  let line = size === 0 ? 0 : 1;
  let lineStart = 0;
  let target: SourceCursor | undefined;
  const previous = new Map<number, number>();
  const reverse = params.backwards && !needle && !params.lineByteOffset;
  let cursor = 0;
  while (cursor < size) {
    const { bytesRead } = await file.read(block, 0, Math.min(block.length, size - cursor), cursor);
    if (!bytesRead) changed();
    const data = block.subarray(0, bytesRead);
    if (data.includes(0)) invalidText(params.path, "Binary file");
    try {
      decoder.decode(data, { stream: cursor + bytesRead < size });
    } catch {
      invalidText(params.path, "Invalid UTF-8 file");
    }
    let start = 0;
    while (start <= bytesRead) {
      const lf = data.indexOf(10, start);
      const end = lf < 0 ? bytesRead : lf;
      if (reverse && line < from && line >= from - PROJECT_FILE_READ_MAX_LINES) {
        previous.set(line, lineStart);
      }
      if (!needle && line === from && !target) {
        target = { line, offset: lineStart, skip: params.lineByteOffset ?? 0 };
      }
      if (
        target?.line === line &&
        target.skip > cursor + end - lineStart &&
        (lf >= 0 || cursor + end === size)
      )
        invalid("Offset beyond line");
      if (
        needle &&
        (params.backwards ? line <= from && target?.line !== line : line >= from && !target)
      ) {
        const piece = data.subarray(start, end);
        const text = carry.length ? Buffer.concat([carry, piece]) : piece;
        const index = text.indexOf(needle);
        if (index >= 0) {
          const match = cursor + start - carry.length + index - lineStart;
          target = {
            line,
            offset: lineStart,
            skip:
              match + needle.length > (params.maxBytes ?? PROJECT_FILE_READ_MAX_BYTES) ? match : 0,
          };
        }
        carry =
          lf < 0 ? Buffer.from(text.subarray(Math.max(0, text.length - needle.length + 1))) : empty;
      }
      if (lf < 0) break;
      line++;
      start = lf + 1;
      lineStart = cursor + start;
      carry = empty;
    }
    cursor += bytesRead;
  }
  return { target, totalLines: line, previous };
}

async function readWindow(file: FileHandle, offset: number, length: number, revision: string) {
  const bytes = Buffer.allocUnsafe(length);
  let count = 0;
  while (count < bytes.length) {
    const { bytesRead } = await file.read(bytes, count, bytes.length - count, offset + count);
    if (!bytesRead) changed();
    count += bytesRead;
  }
  if ((await identity(file)).revision !== revision) changed();
  return bytes;
}

// Unlike line navigation, a sequential download never scans outside its requested range.
export async function readSourceChunk(
  file: FileHandle,
  params: ProjectFileChunkParams,
  metadataOnly = false,
) {
  const { offset } = params;
  if (offset && !params.revision) invalid("Missing revision");
  const { size, revision } = await identity(file);
  if (params.revision && params.revision !== revision) changed();
  if (offset > size || !Number.isSafeInteger(size)) invalid("Invalid file range");
  if (metadataOnly) return { offset, size, revision, data: "" };
  const bytes = await readWindow(
    file,
    offset,
    Math.min(size - offset, PROJECT_FILE_CHUNK_BYTES),
    revision,
  );
  return { revision, size, offset, data: bytes.toString("base64") };
}

// The cursor is exclusive. Prefer complete preceding lines. If the nearest
// line alone exceeds the budget, take its UTF-8-aligned suffix instead.
async function precedingPage(
  file: FileHandle,
  cursor: SourceCursor,
  previous: Map<number, number>,
  limit: number,
  revision: string,
  totalLines: number,
) {
  const fragment = cursor.skip > 0;
  const endLine = fragment ? cursor.line : cursor.line - 1;
  const end = cursor.offset + cursor.skip;
  let startLine = endLine;
  let lineStart = fragment ? cursor.offset : previous.get(endLine);
  if (lineStart === undefined) invalid("No preceding page");
  if (!fragment) {
    for (const [line, offset] of previous) {
      if (end - offset <= limit + 1) {
        startLine = line;
        lineStart = offset;
        break;
      }
    }
  }
  // Keep both CR and LF until the actual terminator is known.
  const offset = Math.max(lineStart, end - limit - (fragment ? 0 : 2));
  const bytes = await readWindow(file, offset, end - offset, revision);
  let length = bytes.length;
  if (!fragment) {
    length--;
    if (bytes[length - 1] === 13) length--;
  }
  let skip = Math.max(0, length - limit);
  while (skip < length && ((bytes[skip] ?? 0) & 0xc0) === 0x80) skip++;
  if (length > 0 && skip === length) invalid("Byte budget cannot fit character");
  if (!isUtf8(bytes.subarray(skip, length))) invalid("Offset splits UTF-8 character");
  const lineByteOffset = offset + skip - lineStart;
  const content = bytes.subarray(skip, length).toString("utf8").replaceAll("\r\n", "\n");
  return {
    revision,
    startLine,
    endLine,
    totalLines,
    lineByteOffset,
    firstLinePartial: lineByteOffset > 0,
    lastLinePartial: fragment,
    content,
    truncated: true,
    byteLength: Buffer.byteLength(content),
    encoding: "utf-8" as const,
  };
}

export async function readSourcePage(file: FileHandle, params: ProjectFileReadParams) {
  const { size, revision } = await identity(file);
  if (params.revision && params.revision !== revision) changed();
  // Choose by the authorized, resolved target, never the extension of a symlink.
  // Source documents first open a normal page. A versioned follow-up asks for
  // the complete rendering snapshot only when the first page was insufficient.
  if (
    params.preview &&
    (binaryDocument.test(params.path) || (params.revision && sourceDocument.test(params.path)))
  ) {
    if (!params.sessionId) invalid("Preview requires a session");
    // Base64 expansion and the Hub envelope must fit in a single 4 MiB frame.
    if (size > 2 * 1024 * 1024) {
      throw new KotoTransportError(
        createKotoError("invalid_request", "Document exceeds preview limit", false, {
          previewTooLarge: true,
        }),
      );
    }
    const data = await readWindow(file, 0, size, revision);
    return {
      revision,
      previewBase64: data.toString("base64"),
      startLine: 1,
      endLine: 0,
      totalLines: 0,
      content: "",
      truncated: false,
      byteLength: size,
      encoding: "utf-8" as const,
    };
  }
  const { target, totalLines, previous } = await locate(file, size, params);
  const startLine = target?.line ?? params.startLine ?? 1;
  const lineByteOffset = target?.skip ?? 0;
  const offset = target ? target.offset + lineByteOffset : size;
  const limit = Math.min(
    params.maxBytes ?? PROJECT_FILE_READ_MAX_BYTES,
    PROJECT_FILE_READ_MAX_BYTES,
  );
  if (target && params.backwards && !params.findText) {
    return precedingPage(file, target, previous, limit, revision, totalLines);
  }
  const maxEnd = startLine + PROJECT_FILE_READ_MAX_LINES - 1;
  const end = Math.min(params.endLine ?? maxEnd, maxEnd);
  if (end < startLine) invalid("Invalid line range");
  // Include CRLF normalization overhead and lookahead past the final scalar.
  const bytes = await readWindow(
    file,
    offset,
    Math.min(size - offset, limit + PROJECT_FILE_READ_MAX_LINES + 4),
    revision,
  );
  if (((bytes[0] ?? 0) & 0xc0) === 0x80) invalid("Offset splits UTF-8 character");
  const lines = target ? bytes.toString("utf8").split(/\r?\n/, end - startLine + 1) : [];
  const raw = Buffer.from(lines.join("\n"));
  let length = Math.min(raw.length, limit);
  while (length > 0 && ((raw[length] ?? 0) & 0xc0) === 0x80) length--;
  // A normal viewer page prefers complete, quotable lines. Fragment only
  // oversized first lines, or honor an explicit caller-provided byte budget.
  if (params.maxBytes === undefined && length < raw.length && raw[length] !== 10) {
    const newline = raw.lastIndexOf(10, length);
    if (newline >= 0) length = newline;
  }
  const content = raw.subarray(0, length).toString("utf8");
  const endLine = target ? startLine + content.split("\n").length - 1 : 0;
  const lastLinePartial = length < raw.length && raw[length] !== 10;
  const truncated =
    length < raw.length ||
    (!!target && endLine < totalLines && (params.endLine ?? Infinity) > endLine);
  return {
    revision,
    startLine,
    endLine,
    totalLines,
    lineByteOffset,
    firstLinePartial: lineByteOffset > 0,
    lastLinePartial,
    content,
    truncated,
    byteLength: length,
    encoding: "utf-8" as const,
  };
}
