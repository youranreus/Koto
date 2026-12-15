import { createHash } from "node:crypto";
import type { FileHandle } from "node:fs/promises";
import {
  PROJECT_FILE_READ_MAX_BYTES,
  PROJECT_FILE_READ_MAX_LINES,
  type ProjectFileReadParams,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";

function invalid(message: string): never {
  throw new KotoTransportError(createKotoError("invalid_request", message, false));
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

// Count and locate in bounded blocks, including when a single line spans many
// blocks. Do not keep a line index or the entire file resident in the daemon.
async function locate(file: FileHandle, size: number, params: ProjectFileReadParams) {
  const from = params.startLine ?? 1;
  const needle = params.findText ? Buffer.from(params.findText) : undefined;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const block = Buffer.allocUnsafe(128 * 1024);
  const empty = Buffer.alloc(0);
  let carry: Buffer = empty;
  let line = size === 0 ? 0 : 1;
  let lineStart = 0;
  let target: { line: number; offset: number; skip: number } | undefined;
  let cursor = 0;
  while (cursor < size) {
    const { bytesRead } = await file.read(block, 0, Math.min(block.length, size - cursor), cursor);
    if (!bytesRead) changed();
    const data = block.subarray(0, bytesRead);
    if (data.includes(0)) invalid("Binary file");
    try {
      decoder.decode(data, { stream: cursor + bytesRead < size });
    } catch {
      invalid("Invalid UTF-8 file");
    }
    let start = 0;
    while (start <= bytesRead) {
      const lf = data.indexOf(10, start);
      const end = lf < 0 ? bytesRead : lf;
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
  return { target, totalLines: line };
}

export async function readSourcePage(file: FileHandle, params: ProjectFileReadParams) {
  const { size, revision } = await identity(file);
  if (params.revision && params.revision !== revision) changed();
  const { target, totalLines } = await locate(file, size, params);
  const startLine = target?.line ?? params.startLine ?? 1;
  const lineByteOffset = target?.skip ?? 0;
  const offset = target ? target.offset + lineByteOffset : size;
  const limit = Math.min(
    params.maxBytes ?? PROJECT_FILE_READ_MAX_BYTES,
    PROJECT_FILE_READ_MAX_BYTES,
  );
  const maxEnd = startLine + PROJECT_FILE_READ_MAX_LINES - 1;
  const end = Math.min(params.endLine ?? maxEnd, maxEnd);
  if (end < startLine) invalid("Invalid line range");
  // Include CRLF normalization overhead and lookahead past the final scalar.
  const bytes = Buffer.allocUnsafe(
    Math.min(size - offset, limit + PROJECT_FILE_READ_MAX_LINES + 4),
  );
  let count = 0;
  while (count < bytes.length) {
    const { bytesRead } = await file.read(bytes, count, bytes.length - count, offset + count);
    if (!bytesRead) changed();
    count += bytesRead;
  }
  if ((await identity(file)).revision !== revision) changed();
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
