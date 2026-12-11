import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zstdCompressSync, zstdDecompressSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import {
  createTarBuffer,
  createTarZstBuffer,
  parseTarBuffer,
  parseTarZstBuffer,
} from "./archive-tar-zst.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function buildRawTarHeader(fields: {
  readonly name: string;
  readonly typeflag: string;
  readonly size?: number;
  readonly linkname?: string;
  readonly mode?: number;
}): Buffer {
  const header = Buffer.alloc(512, 0);
  header.write(fields.name, 0, 100, "utf8");
  header.write(`${(fields.mode ?? 0o644).toString(8).padStart(7, "0")}\0`, 100, 8, "ascii");
  header.write("0000000\0", 108, 8, "ascii");
  header.write("0000000\0", 116, 8, "ascii");
  header.write(`${(fields.size ?? 0).toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
  header.write("00000000000\0", 136, 12, "ascii");
  header.fill(0x20, 148, 156);
  header.write(fields.typeflag, 156, 1, "ascii");
  if (fields.linkname !== undefined) {
    header.write(fields.linkname, 157, 100, "utf8");
  }
  header.write("ustar\0", 257, 6, "ascii");
  header.write("00", 263, 2, "ascii");

  let sum = 0;
  for (let i = 0; i < 512; i += 1) {
    sum += header[i] ?? 0;
  }
  header.write(`${sum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
  return header;
}

describe("archive-tar-zst (POSIX USTAR/PAX + built-in node:zlib zstd)", () => {
  it("round-trips binary files, permissions, UTF-8 names, and paths > 100 chars via PAX headers", () => {
    const longPath = `hermes/${"nested-segment-".repeat(8)}deep-memory-note.md`;
    expect(longPath.length).toBeGreaterThan(100);

    const binaryPayload = Buffer.from([0x00, 0x01, 0xff, 0xfe, 0x42, 0x10, 0x20, 0x30]);
    const archive = createTarZstBuffer([
      {
        path: "manifest.json",
        content: Buffer.from('{"schemaVersion":1}\n', "utf8"),
        mode: 0o644,
        mtimeMs: 1_700_000_000_000,
      },
      {
        path: "hermes/.env",
        content: Buffer.from("ANTHROPIC_API_KEY=sk-test\n", "utf8"),
        mode: 0o600,
        mtimeMs: 1_700_000_001_000,
      },
      {
        path: "hub/hub.db",
        content: binaryPayload,
        mode: 0o600,
        mtimeMs: 1_700_000_002_000,
      },
      {
        path: longPath,
        content: Buffer.from("long path payload\n", "utf8"),
        mode: 0o640,
        mtimeMs: 1_700_000_003_000,
      },
    ]);

    // Standard zstd frame magic bytes: 0x28 0xB5 0x2F 0xFD
    expect(archive.subarray(0, 4).equals(Buffer.from([0x28, 0xb5, 0x2f, 0xfd]))).toBe(true);

    const decoded = parseTarZstBuffer(archive);
    expect(decoded.map((e) => e.path)).toEqual([
      "manifest.json",
      "hermes/.env",
      "hub/hub.db",
      longPath,
    ]);
    expect(decoded[1]?.mode).toBe(0o600);
    expect(decoded[2]?.content.equals(binaryPayload)).toBe(true);
    expect(decoded[3]?.content.toString("utf8")).toBe("long path payload\n");

    // Verify interoperability with OS /usr/bin/tar
    const dir = makeTempDir("koto-tar-interop-");
    const rawTarPath = join(dir, "uncompressed.tar");
    const extractDir = join(dir, "out");
    writeFileSync(rawTarPath, zstdDecompressSync(archive));
    execFileSync("mkdir", ["-p", extractDir]);
    execFileSync("tar", ["-xf", rawTarPath, "-C", extractDir]);
    expect(readFileSync(join(extractDir, "hermes/.env"), "utf8")).toBe(
      "ANTHROPIC_API_KEY=sk-test\n",
    );
    expect(readFileSync(join(extractDir, longPath), "utf8")).toBe("long path payload\n");
    expect(readFileSync(join(extractDir, "hub/hub.db")).equals(binaryPayload)).toBe(true);
  });

  it("rejects path traversal, absolute paths, symlinks, hardlinks, duplicate entries, and bad checksums", () => {
    const eof = Buffer.alloc(1024, 0);

    // Path traversal (..)
    const traversalTar = Buffer.concat([
      buildRawTarHeader({ name: "../escape.txt", typeflag: "0", size: 0 }),
      eof,
    ]);
    expect(() => parseTarBuffer(traversalTar)).toThrow(/unsafe|traversal|path/i);

    // Absolute path
    const absTar = Buffer.concat([
      buildRawTarHeader({ name: "/etc/passwd", typeflag: "0", size: 0 }),
      eof,
    ]);
    expect(() => parseTarBuffer(absTar)).toThrow(/unsafe|absolute|path/i);

    // Symlink
    const symlinkTar = Buffer.concat([
      buildRawTarHeader({
        name: "hermes/link",
        typeflag: "2",
        linkname: "/etc/passwd",
        size: 0,
      }),
      eof,
    ]);
    expect(() => parseTarBuffer(symlinkTar)).toThrow(/symlink|unsupported|type/i);

    // Hardlink
    const hardlinkTar = Buffer.concat([
      buildRawTarHeader({
        name: "hermes/hardlink",
        typeflag: "1",
        linkname: "hub/hub.db",
        size: 0,
      }),
      eof,
    ]);
    expect(() => parseTarBuffer(hardlinkTar)).toThrow(/hardlink|unsupported|type/i);

    // Duplicate archive paths
    const dupTar = Buffer.concat([
      buildRawTarHeader({ name: "hub/hub.db", typeflag: "0", size: 0 }),
      buildRawTarHeader({ name: "hub/hub.db", typeflag: "0", size: 0 }),
      eof,
    ]);
    expect(() => parseTarBuffer(dupTar)).toThrow(/duplicate/i);

    // Corrupted checksum
    const validTar = createTarBuffer([
      { path: "hub/a.txt", content: Buffer.from("hello", "utf8"), mode: 0o600 },
    ]);
    const corruptedTar = Buffer.from(validTar);
    corruptedTar[10] = (corruptedTar[10] ?? 0) ^ 0xff;
    expect(() => parseTarBuffer(corruptedTar)).toThrow(/checksum/i);

    // Oversized uncompressed payload limit
    const smallArchive = zstdCompressSync(
      createTarBuffer([{ path: "hub/big.bin", content: Buffer.alloc(4096, 1) }]),
    );
    expect(() => parseTarZstBuffer(smallArchive, { maxUncompressedBytes: 1024 })).toThrow(
      /exceed|size|limit/i,
    );
  });
});
