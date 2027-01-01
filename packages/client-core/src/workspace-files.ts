import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import {
  type CodingSession,
  mindMediaChunkSchema,
  PROJECT_FILE_CHUNK_BYTES,
  type ProjectDirectoryListResult,
  type ProjectSearchResult,
  projectDirectoryListResultSchema,
  projectFileChunkResultSchema,
  projectSearchParamsSchema,
  projectSearchResultSchema,
} from "@koto/protocol";
import type { LocalConnection } from "./types.ts";

export type WorkspaceDocument = { path: string; revision: string; byteLength: number } & (
  | { kind: "text"; text: string }
  | { kind: "image" | "pdf"; mime: string; base64: string }
);

function validPath(path: string) {
  return (
    !!path.trim() &&
    !/[\\\0]/.test(path) &&
    path.split("/").every((part) => part && part !== "." && part !== "..")
  );
}

function validReadablePath(path: string) {
  if (!path.trim() || /[\\\0]/.test(path)) return false;
  if (path.startsWith("/")) {
    const rest = path.slice(1);
    return !!rest && rest.split("/").every((part) => part && part !== "." && part !== "..");
  }
  if (path.startsWith("~/")) {
    const rest = path.slice(2);
    return !!rest && rest.split("/").every((part) => part && part !== "." && part !== "..");
  }
  return validPath(path);
}

// Only recognized safe preview formats are eligible. Never promote active
// content (e.g. HTML/SVG) or mismatch PDF with images; raster images may sniff
// across safe raster formats when a file's extension differs from its bytes.
const tiff = (header: string) => header.startsWith("II*\0") || header.startsWith("MM\0*");
type PreviewCheck = [string, RegExp | ((header: string) => boolean)];
const pngPreview: PreviewCheck = ["image/png", (header) => header.startsWith("\x89PNG\r\n\x1a\n")];
const jpegPreview: PreviewCheck = ["image/jpeg", /^\xff\xd8\xff/];
const gifPreview: PreviewCheck = ["image/gif", /^GIF8[79]a/];
const webpPreview: PreviewCheck = ["image/webp", /^RIFF.{4}WEBP/s];
const tiffPreview: PreviewCheck = ["image/tiff", tiff];
const bmpPreview: PreviewCheck = ["image/bmp", /^BM/];
const heicPreview: PreviewCheck = ["image/heic", /^.{4}ftyp(?:heic|heix|hevc|hevx)/s];
const heifPreview: PreviewCheck = ["image/heif", /^.{4}ftyp(?:heic|heix|hevc|hevx|mif1|msf1)/s];
const avifPreview: PreviewCheck = ["image/avif", /^.{4}ftyp(?:avif|avis)/s];
const rasterSignatures: readonly PreviewCheck[] = [
  pngPreview,
  jpegPreview,
  gifPreview,
  webpPreview,
  tiffPreview,
  bmpPreview,
  heicPreview,
  heifPreview,
  avifPreview,
];
const previews = new Map<string, PreviewCheck>([
  [".png", pngPreview],
  [".jpg", jpegPreview],
  [".jpeg", jpegPreview],
  [".gif", gifPreview],
  [".webp", webpPreview],
  [".tiff", tiffPreview],
  [".tif", tiffPreview],
  [".bmp", bmpPreview],
  [".heic", heicPreview],
  [".heif", heifPreview],
  [".avif", avifPreview],
  [".pdf", ["application/pdf", /^%PDF-\d\.\d/]],
]);
function matchesPreview(signature: PreviewCheck[1], header: string) {
  return typeof signature === "function" ? signature(header) : signature.test(header);
}
function sniffPreviewMime(expected: PreviewCheck, header: string): string | undefined {
  if (matchesPreview(expected[1], header)) return expected[0];
  if (expected[0] === "application/pdf") return undefined;
  return rasterSignatures.find(([, sig]) => matchesPreview(sig, header))?.[0];
}

type ReadOptions = { revision?: string; signal?: AbortSignal };
type DocumentInfo = { path: string; revision: string; byteLength: number } & (
  | { kind: "text" }
  | { kind: "image" | "pdf"; mime: string }
);
type ChunkSink = (bytes: Buffer<ArrayBuffer>, total: number) => Promise<void>;

const mediaSignatures = new Map<string, PreviewCheck>([
  [".pdf", ["application/pdf", /^%PDF-\d\.\d/]],
  [
    ".mp3",
    [
      "audio/mpeg",
      (head) =>
        (head.startsWith("ID3") && [2, 3, 4].includes(head.charCodeAt(3))) ||
        /^\xff[\xfb\xfa\xf3\xf2\xe3\xe2]/.test(head),
    ],
  ],
  [".wav", ["audio/wav", /^RIFF.{4}WAVE/s]],
  [".flac", ["audio/flac", /^fLaC/]],
  [".aac", ["audio/aac", /^\xff[\xf0\xf1\xf8\xf9]/]],
  [".ogg", ["audio/ogg", /^OggS\0.*(?:vorbis|OpusHead)/s]],
  [".opus", ["audio/ogg", /^OggS\0.*OpusHead/s]],
  [".m4a", ["audio/mp4", /^.{4}ftyp(?:M4A |isom|mp4[12])/s]],
  [".mp4", ["video/mp4", /^.{4}ftyp(?:iso\w|mp4[12]|M4V |avc1|dash|MSNV)/s]],
  [".m4v", ["video/mp4", /^.{4}ftyp(?:M4V |isom|mp4[12])/s]],
  [".mov", ["video/quicktime", /^.{4}(?:ftypqt {2}|moov|mdat)/s]],
  [".webm", ["video/webm", (head) => head.startsWith("\x1a\x45\xdf\xa3") && head.includes("webm")]],
]);

export function mediaMime(path: string, head: Buffer) {
  const media = mediaSignatures.get(extname(path).toLowerCase());
  if (!media || !matchesPreview(media[1], head.toString("latin1", 0, 256)))
    throw Error("invalid_preview");
  return media[0];
}

export type WorkspaceMedia = {
  path: string;
  kind: "audio" | "video" | "pdf";
  mime: string;
  revision: string;
  byteLength: number;
  read(offset: number): Promise<Buffer<ArrayBuffer>>;
};

export interface WorkspaceFiles {
  openMedia(path: string, options: ReadOptions): Promise<WorkspaceMedia>;
  readResource(path: string, remaining: number): Promise<Buffer>;
  readInto(path: string, options: ReadOptions, write: ChunkSink): Promise<DocumentInfo>;
  watch(): Promise<void>;
  revision(path: string): Promise<string>;
  verify(path: string, revision: string): Promise<void>;
  list(path?: string): Promise<ProjectDirectoryListResult>;
  search(query: string, mode: "name" | "text", signal?: AbortSignal): Promise<ProjectSearchResult>;
  read(
    path: string,
    options?: { revision?: string; signal?: AbortSignal },
  ): Promise<WorkspaceDocument>;
}

export function workspaceFiles(
  connection: Pick<LocalConnection, "request">,
  session: Pick<CodingSession, "machineId" | "projectId" | "sessionId" | "cwd">,
  assertCurrent: () => void,
): WorkspaceFiles {
  const { machineId, projectId, sessionId, cwd: expectedCwd } = session;
  const scope = { projectId, sessionId, expectedCwd };
  function check(result: { machineId: string; projectId: string; sessionId: string }) {
    assertCurrent();
    if (
      result.machineId !== machineId ||
      result.projectId !== projectId ||
      result.sessionId !== sessionId
    )
      throw Error("wrong_workspace");
  }
  async function chunk(
    path: string,
    offset: number,
    revision?: string,
    metadataOnly = false,
    asset = false,
  ) {
    assertCurrent();
    const result = projectFileChunkResultSchema.parse(
      await connection.request(
        asset ? "project.file.asset" : metadataOnly ? "project.file.stat" : "project.file.chunk",
        {
          ...scope,
          path,
          offset,
          ...(revision ? { revision } : {}),
        },
      ),
    );

    check(result);
    if (
      result.path !== path ||
      result.offset !== offset ||
      (revision !== undefined && revision !== result.revision)
    )
      throw Error("wrong_file_version");
    return result;
  }
  const { readInto, openMedia } = mediaReaders(chunk, assertCurrent);
  return {
    openMedia,
    async readResource(path, remaining) {
      if (!validPath(path)) throw Error("invalid_path");
      const chunks: Buffer[] = [];
      await readInto(
        path,
        {},
        async (bytes, size) => {
          if (size > remaining) throw Error("页面和资源总计超过 50 MiB。");
          chunks.push(bytes);
        },
        true,
      );
      return Buffer.concat(chunks);
    },
    async watch() {
      assertCurrent();
      await connection.request("project.directory.watch", { ...scope, path: "." });
      assertCurrent();
    },
    async revision(path) {
      if (!validReadablePath(path)) throw Error("invalid_path");
      return (await chunk(path, 0, undefined, true)).revision;
    },
    async verify(path, revision) {
      if (!validReadablePath(path) || !revision) throw Error("invalid_path");
      await chunk(path, 0, revision);
    },
    async list(path = ".") {
      assertCurrent();
      if (path !== "." && !validPath(path)) throw Error("invalid_path");
      const result = projectDirectoryListResultSchema.parse(
        await connection.request("project.directory.list", { ...scope, path }),
      );
      check(result);
      if (
        result.path !== path ||
        result.entries.some(({ name }) => name.includes("/") || !validPath(name))
      )
        throw Error("invalid_directory");
      return result;
    },
    async search(query, mode, signal) {
      assertCurrent();
      signal?.throwIfAborted();
      const params = projectSearchParamsSchema.parse({
        ...scope,
        query,
        mode,
        searchId: randomUUID(),
      });
      const cancel = () => {
        void connection
          .request("project.search.cancel", { projectId, sessionId, searchId: params.searchId })
          .catch(() => {});
      };
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        const result = projectSearchResultSchema.parse(
          await connection.request("project.search", params),
        );
        signal?.throwIfAborted();
        check(result);
        if (
          result.searchId !== params.searchId ||
          result.matches.some(({ path }) => !validPath(path))
        )
          throw Error("invalid_search");
        return result;
      } finally {
        signal?.removeEventListener("abort", cancel);
      }
    },
    readInto,
    async read(path, options = {}) {
      const blocks: Buffer[] = [];
      const info = await readInto(path, options, async (bytes) => {
        blocks.push(bytes);
      });
      const data =
        blocks.length === 1 && blocks[0] ? blocks[0] : Buffer.concat(blocks, info.byteLength);
      return info.kind === "text"
        ? { ...info, text: data.toString("utf8") }
        : { ...info, base64: data.toString("base64") };
    },
  };
}

export function assistantMediaFiles(
  request: (params: { path: string; offset: number; revision?: string }) => Promise<unknown>,
  assertCurrent: () => void,
) {
  return mediaReaders(async (path, offset, revision) => {
    assertCurrent();
    const result = mindMediaChunkSchema.parse(
      await request({ path, offset, ...(revision && { revision }) }),
    );
    assertCurrent();
    if (result.offset !== offset || (revision && revision !== result.revision))
      throw Error("wrong_file_version");
    return result;
  }, assertCurrent);
}

function mediaReaders(
  chunk: (
    path: string,
    offset: number,
    revision?: string,
    metadataOnly?: boolean,
    asset?: boolean,
  ) => Promise<{ size: number; offset: number; data: string; revision: string }>,
  assertCurrent: () => void,
): Pick<WorkspaceFiles, "openMedia"> & {
  readInto: (
    path: string,
    options: ReadOptions,
    write: ChunkSink,
    asset?: boolean,
  ) => Promise<DocumentInfo>;
} {
  async function readInto(
    path: string,
    options: ReadOptions,
    write: ChunkSink,
    asset = false,
  ): Promise<DocumentInfo> {
    if (!validReadablePath(path)) throw Error("invalid_path");
    const preview = previews.get(extname(path).toLowerCase());
    let detectedMime: string | undefined;
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let revision = options.revision;
    let offset = 0;
    let size: number | undefined;
    do {
      options.signal?.throwIfAborted();
      const result = await chunk(path, offset, revision, false, asset);
      options.signal?.throwIfAborted();
      size ??= result.size;
      revision ??= result.revision;
      if (result.size !== size) throw Error("wrong_file_version");
      const bytes = Buffer.from(result.data, "base64");
      if (
        bytes.length !== Math.min(PROJECT_FILE_CHUNK_BYTES, size - offset) ||
        bytes.toString("base64") !== result.data
      )
        throw Error("invalid_range");
      if (preview) {
        if (!offset) {
          const header = bytes.toString("latin1", 0, 12);
          detectedMime = sniffPreviewMime(preview, header);
          if (!detectedMime) throw Error("invalid_preview");
        }
      } else if (!asset) {
        if (bytes.includes(0)) throw Error("unsupported_file");
        try {
          decoder.decode(bytes, { stream: offset + bytes.length < size });
        } catch {
          throw Error("unsupported_file");
        }
      }
      await write(bytes, size);
      options.signal?.throwIfAborted();
      assertCurrent();
      offset += bytes.length;
    } while (offset < size);
    const info = { path, revision, byteLength: size };
    return preview && detectedMime
      ? { ...info, kind: detectedMime === "application/pdf" ? "pdf" : "image", mime: detectedMime }
      : { ...info, kind: "text" };
  }
  return {
    readInto,
    async openMedia(path, options) {
      const media = mediaSignatures.get(extname(path).toLowerCase());
      if (!validReadablePath(path) || !media) throw Error("invalid_preview");
      options.signal?.throwIfAborted();
      const first = await chunk(path, 0, options.revision);
      const { size, revision } = first;
      function decode(result: typeof first) {
        options.signal?.throwIfAborted();
        const bytes = Buffer.from(result.data, "base64");
        if (
          result.size !== size ||
          bytes.length !== Math.min(PROJECT_FILE_CHUNK_BYTES, size - result.offset) ||
          bytes.toString("base64") !== result.data
        )
          throw Error("invalid_range");
        return bytes;
      }
      const head = decode(first);
      const mime = mediaMime(path, head);
      return {
        path,
        revision,
        byteLength: size,
        mime,
        kind: mime.startsWith("audio/") ? "audio" : mime.startsWith("video/") ? "video" : "pdf",
        async read(offset) {
          options.signal?.throwIfAborted();
          assertCurrent();
          if (!Number.isSafeInteger(offset) || offset < 0 || offset >= size)
            throw Error("invalid_range");
          return offset < head.length
            ? head.subarray(offset)
            : decode(await chunk(path, offset, revision));
        },
      };
    },
  };
}
