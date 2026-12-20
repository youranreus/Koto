import { randomUUID } from "node:crypto";
import { extname } from "node:path";
import {
  type CodingSession,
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

// Only the requested format is eligible. Never infer active content from an
// extension, or promote a mismatched response into a different preview type.
const tiff = (header: string) => header.startsWith("II*\0") || header.startsWith("MM\0*");
const previews = new Map<string, [string, RegExp | ((header: string) => boolean)]>([
  [".png", ["image/png", (header) => header.startsWith("\x89PNG\r\n\x1a\n")]],
  [".jpg", ["image/jpeg", /^\xff\xd8\xff/]],
  [".jpeg", ["image/jpeg", /^\xff\xd8\xff/]],
  [".gif", ["image/gif", /^GIF8[79]a/]],
  [".webp", ["image/webp", /^RIFF.{4}WEBP/s]],
  [".tiff", ["image/tiff", tiff]],
  [".tif", ["image/tiff", tiff]],
  [".bmp", ["image/bmp", /^BM/]],
  [".heic", ["image/heic", /^.{4}ftyp(?:heic|heix|hevc|hevx)/s]],
  [".heif", ["image/heif", /^.{4}ftyp(?:heic|heix|hevc|hevx|mif1|msf1)/s]],
  [".avif", ["image/avif", /^.{4}ftyp(?:avif|avis)/s]],
  [".pdf", ["application/pdf", /^%PDF-\d\.\d/]],
]);

type ReadOptions = { revision?: string; signal?: AbortSignal };
type DocumentInfo = { path: string; revision: string; byteLength: number } & (
  | { kind: "text" }
  | { kind: "image" | "pdf"; mime: string }
);
type ChunkSink = (bytes: Buffer<ArrayBuffer>, total: number) => Promise<void>;

export interface WorkspaceFiles {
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
  async function chunk(path: string, offset: number, revision?: string, metadataOnly = false) {
    assertCurrent();
    const result = projectFileChunkResultSchema.parse(
      await connection.request(metadataOnly ? "project.file.stat" : "project.file.chunk", {
        ...scope,
        path,
        offset,
        ...(revision ? { revision } : {}),
      }),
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
  async function readInto(
    path: string,
    options: ReadOptions,
    write: ChunkSink,
  ): Promise<DocumentInfo> {
    if (!validPath(path)) throw Error("invalid_path");
    const preview = previews.get(extname(path).toLowerCase());
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let revision = options.revision;
    let offset = 0;
    let size: number | undefined;
    do {
      options.signal?.throwIfAborted();
      const result = await chunk(path, offset, revision);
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
        const signature = preview[1];
        const header = bytes.toString("latin1", 0, 12);
        if (
          !offset &&
          !(typeof signature === "function" ? signature(header) : signature.test(header))
        )
          throw Error("invalid_preview");
      } else {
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
    return preview
      ? { ...info, kind: preview[0] === "application/pdf" ? "pdf" : "image", mime: preview[0] }
      : { ...info, kind: "text" };
  }
  return {
    async watch() {
      assertCurrent();
      await connection.request("project.directory.watch", { ...scope, path: "." });
      assertCurrent();
    },
    async revision(path) {
      if (!validPath(path)) throw Error("invalid_path");
      return (await chunk(path, 0, undefined, true)).revision;
    },
    async verify(path, revision) {
      if (!validPath(path) || !revision) throw Error("invalid_path");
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
