import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";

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

function document(path: string, revision: string, bytes: Buffer): WorkspaceDocument {
  if (!isUtf8(bytes) || bytes.includes(0)) throw Error("unsupported_file");
  return { path, revision, byteLength: bytes.length, kind: "text", text: bytes.toString("utf8") };
}

export interface WorkspaceFiles {
  list(path?: string): Promise<ProjectDirectoryListResult>;
  search(query: string, mode: "name" | "text", signal?: AbortSignal): Promise<ProjectSearchResult>;
  read(
    path: string,
    options?: { revision?: string; signal?: AbortSignal },
  ): Promise<WorkspaceDocument>;
}

export function workspaceFiles(
  connection: LocalConnection,
  session: CodingSession,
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
  return {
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
        assertCurrent();
        options.signal?.throwIfAborted();
        const result = projectFileChunkResultSchema.parse(
          await connection.request("project.file.chunk", {
            ...scope,
            path,
            offset,
            ...(revision ? { revision } : {}),
          }),
        );
        options.signal?.throwIfAborted();
        check(result);
        size ??= result.size;
        revision ??= result.revision;
        if (
          result.path !== path ||
          result.offset !== offset ||
          result.revision !== revision ||
          result.size !== size
        )
          throw Error("wrong_file_version");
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
