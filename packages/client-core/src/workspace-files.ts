import { isUtf8 } from "node:buffer";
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

function document(path: string, revision: string, bytes: Buffer): WorkspaceDocument {
  const preview = previews.get(extname(path).toLowerCase());
  if (preview) {
    const [mime, signature] = preview;
    const header = bytes.toString("latin1", 0, 12);
    if (!(typeof signature === "function" ? signature(header) : signature.test(header)))
      throw Error("invalid_preview");
    return {
      path,
      revision,
      byteLength: bytes.length,
      kind: mime === "application/pdf" ? "pdf" : "image",
      mime,
      base64: bytes.toString("base64"),
    };
  }
  if (!isUtf8(bytes) || bytes.includes(0)) throw Error("unsupported_file");
  return { path, revision, byteLength: bytes.length, kind: "text", text: bytes.toString("utf8") };
}

export interface WorkspaceFiles {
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
  async function chunk(path: string, offset: number, revision?: string) {
    assertCurrent();
    const result = projectFileChunkResultSchema.parse(
      await connection.request("project.file.chunk", {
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
  return {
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
    async read(path, options = {}) {
      if (!validPath(path)) throw Error("invalid_path");
      const blocks: Buffer[] = [];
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
        blocks.push(bytes);
        offset += bytes.length;
      } while (offset < size);
      return document(path, revision, Buffer.concat(blocks, size));
    },
  };
}
