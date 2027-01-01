import type { WorkspaceFiles } from "@koto/client-core";

export const fileChannel = "desktop:workspace-files";
export interface FileTarget {
  targetKey: string;
  sessionId: string;
  scope: string;
}
export type FileAction =
  | { kind: "snapshot"; snapshotId: string }
  | { kind: "html"; path: string }
  | { kind: "attachmentImage"; id: string; thumbnail: boolean; previewMaxPixel?: number }
  | { kind: "saveAttachment"; id: string }
  | { kind: "watch" }
  | { kind: "stat"; path: string }
  | { kind: "list"; path: string }
  | { kind: "search"; query: string; mode: "name" | "text" }
  | { kind: "cancelRead"; readId: string }
  | { kind: "media"; readId: string; path: string }
  | { kind: "read"; readId: string; path: string; revision?: string };
export type FileRequest = FileTarget & FileAction;
export type FileDocument = { path: string; revision: string; byteLength: number } & (
  | { kind: "text"; text: string }
  | { kind: "image" | "pdf" | "audio" | "video"; mime: string; url: string }
);
export type SourceHandle = {
  kind: "utf8";
  path: string;
  url: string;
  revision: string;
  byteLength: number;
};
export async function decodeSource(
  handle: SourceHandle,
  response: Response,
  signal?: AbortSignal,
): Promise<FileDocument> {
  if (!response.ok || response.headers.get("Content-Type") !== "text/plain; charset=utf-8")
    throw Error();
  const bytes = await response.arrayBuffer();
  signal?.throwIfAborted();
  if (bytes.byteLength !== handle.byteLength) throw Error();
  const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  const { path, revision, byteLength } = handle;
  return { kind: "text", text, path, revision, byteLength };
}
export type FileResult =
  | { kind: "html"; payload: import("@koto/protocol/html-preview").HtmlPreview }
  | { kind: "attachmentImage"; uri: string | undefined }
  | { kind: "stat"; revision: string | null }
  | { kind: "invalidate" }
  | { kind: "cancelled" }
  | { kind: "list"; entries: Awaited<ReturnType<WorkspaceFiles["list"]>>["entries"] }
  | {
      kind: "search";
      matches: Awaited<ReturnType<WorkspaceFiles["search"]>>["matches"];
      truncated: boolean;
    }
  | { kind: "read"; document: FileDocument | SourceHandle }
  | { kind: "saved" }
  | { kind: "error"; message: string; expired?: boolean };
export type FileBridge = (input: FileRequest) => Promise<FileResult>;

function text(value: unknown, limit = 4096): value is string {
  return (
    typeof value === "string" && !!value.trim() && value.length <= limit && !/[\p{Cc}]/u.test(value)
  );
}
export function workspacePath(value: unknown): value is string {
  return (
    text(value) &&
    !value.includes("\\") &&
    value.split("/").every((p) => p !== "" && p !== "." && p !== "..")
  );
}
export function isOutsideWorkspacePath(path: string): boolean {
  return path.startsWith("/") || path.startsWith("~/");
}
export function sessionFilePath(value: unknown): value is string {
  if (!text(value) || value.includes("\\")) return false;
  if (value.startsWith("/")) {
    const rest = value.slice(1);
    return !!rest && rest.split("/").every((p) => p !== "" && p !== "." && p !== "..");
  }
  if (value.startsWith("~/")) {
    const rest = value.slice(2);
    return !!rest && rest.split("/").every((p) => p !== "" && p !== "." && p !== "..");
  }
  return workspacePath(value);
}

export function parseFileRequest(args: unknown[]): FileRequest {
  const request = args[0] as FileRequest;
  if (
    args.length === 1 &&
    request &&
    typeof request === "object" &&
    !Array.isArray(request) &&
    text(request.targetKey) &&
    text(request.sessionId) &&
    text(request.scope) &&
    ((request.kind === "snapshot" && ["session", "assistant", "side"].includes(request.scope)) ||
      /^[0-9a-f]{64}$/.test(request.scope) ||
      ((request.scope === "side" || request.scope === "assistant") &&
        (request.kind === "attachmentImage" ||
          request.kind === "saveAttachment" ||
          request.kind === "media" ||
          request.kind === "cancelRead")))
  ) {
    const count = Object.keys(request).length;
    switch (request.kind) {
      case "saveAttachment":
        if (count === 5 && text(request.id, 128) && /^[a-zA-Z0-9_-]+$/.test(request.id))
          return request;
        break;
      case "attachmentImage":
        if (
          (count === 6 ||
            (count === 7 &&
              !request.thumbnail &&
              typeof request.previewMaxPixel === "number" &&
              Number.isInteger(request.previewMaxPixel) &&
              request.previewMaxPixel > 0 &&
              request.previewMaxPixel <= 4096)) &&
          text(request.id, 128) &&
          /^[a-zA-Z0-9_-]+$/.test(request.id) &&
          typeof request.thumbnail === "boolean"
        )
          return request;
        break;
      case "snapshot":
        if (
          count === 5 &&
          text(request.snapshotId, 64) &&
          /^[0-9a-f]{64}$/.test(request.snapshotId)
        )
          return request;
        break;
      case "html":
        if (
          count === 5 &&
          workspacePath(request.path) &&
          !isOutsideWorkspacePath(request.path) &&
          /\.html?$/i.test(request.path)
        )
          return request;
        break;
      case "watch":
        if (count === 4) return request;
        break;
      case "stat":
        if (count === 5 && sessionFilePath(request.path)) return request;
        break;
      case "list":
        if (count === 5 && (workspacePath(request.path) || request.path === ".")) return request;
        break;
      case "search":
        if (
          count === 6 &&
          text(request.query, 512) &&
          (request.mode === "name" || request.mode === "text")
        )
          return request;
        break;
      case "cancelRead":
        if (count === 5 && text(request.readId, 64)) return request;
        break;
      case "media":
        if (count !== 6 || !text(request.readId, 64) || !text(request.path, 12288)) break;
        if (/^https?:\/\//i.test(request.path)) {
          const url = new URL(request.path);
          if (!url.username && !url.password) return request;
        } else if (
          (request.scope !== "assistant" || assistantMediaPath(request.path)) &&
          sessionFilePath(request.path) &&
          (isImagePath(request.path) || isStreamPath(request.path))
        )
          return request;
        break;
      case "read":
        if (
          text(request.readId, 64) &&
          sessionFilePath(request.path) &&
          ("revision" in request ? count === 7 && text(request.revision, 512) : count === 6)
        )
          return request;
    }
  }
  throw Error("拒绝访问");
}

export interface FileLocation {
  path: string;
  line: number;
  revision?: string;
  lineByteOffset?: number;
  visit?: number;
  previewTop?: number;
  previewOffset?: number;
  mode?: "preview" | "source";
}
function normalizePosixAbsolute(value: string): string | undefined {
  if (!value.startsWith("/") || value.includes("\\")) return;
  const parts: string[] = [];
  for (const part of value.slice(1).split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      parts.pop();
    } else {
      parts.push(part);
    }
  }
  return `/${parts.join("/")}`;
}

export function fileLocation(href: string, cwd: string): FileLocation | undefined {
  if (!text(href, 12288) || href.includes("?") || href.startsWith("//")) return;
  let path = href;
  if (path.startsWith("koto-session-file:/")) path = path.slice("koto-session-file:/".length);
  else if (path.startsWith("file:///")) path = path.slice("file://".length);
  const suffix = path.match(/(?:#|:)L?(\d+)(?:-L?(\d+))?$/);
  if (suffix) path = path.slice(0, -suffix[0].length);
  if (path.includes("#") || /^[a-z][\w+.-]*:/i.test(path)) return;
  const line = Number(suffix?.[1] ?? 1),
    end = Number(suffix?.[2] ?? line);
  if (line < 1 || end < line || end > 2147483647) return;
  try {
    path = decodeURIComponent(path);
  } catch {
    return;
  }
  if (!text(path) || path.includes("\\")) return;
  const isDir = !suffix && path.endsWith("/");
  const trimmed = isDir ? path.replace(/\/+$/, "") : path;
  if (!trimmed || trimmed === "~") return;
  if (trimmed.startsWith("~/")) {
    const rest = trimmed.slice(2);
    if (!rest) return;
    const parts = rest.split("/");
    if (!parts.every((p) => p !== "" && p !== "." && p !== "..")) return;
    return { path: isDir ? `~/${rest}/` : `~/${rest}`, line };
  }
  const normalizedRoot = cwd.startsWith("/") ? normalizePosixAbsolute(cwd) : undefined;
  const rootPrefix = normalizedRoot
    ? normalizedRoot.endsWith("/")
      ? normalizedRoot
      : `${normalizedRoot}/`
    : undefined;
  if (trimmed.startsWith("/")) {
    const normalized = normalizePosixAbsolute(trimmed);
    if (!normalized || normalized === "/") return;
    if (rootPrefix && normalized.startsWith(rootPrefix)) {
      const rel = normalized.slice(rootPrefix.length);
      if (workspacePath(rel)) return { path: isDir ? `${rel}/` : rel, line };
    }
    if (sessionFilePath(normalized)) return { path: isDir ? `${normalized}/` : normalized, line };
    return;
  }
  const cleanRel = trimmed.replace(/^(?:\.\/)+/, "");
  if (cleanRel.split("/").includes("..")) {
    if (!normalizedRoot) return;
    const normalized = normalizePosixAbsolute(`${normalizedRoot}/${cleanRel}`);
    if (!normalized || normalized === "/") return;
    if (rootPrefix && normalized.startsWith(rootPrefix)) {
      const rel = normalized.slice(rootPrefix.length);
      if (workspacePath(rel)) return { path: isDir ? `${rel}/` : rel, line };
    }
    if (sessionFilePath(normalized)) return { path: isDir ? `${normalized}/` : normalized, line };
    return;
  }
  if (workspacePath(cleanRel)) return { path: isDir ? `${cleanRel}/` : cleanRel, line };
}

export function assistantMediaPath(path: string) {
  return (
    /^(?:~|\/[^\\]*)\/cache\/scratch\//.test(path) &&
    sessionFilePath(path) &&
    (isImagePath(path) || isStreamPath(path))
  );
}
export function isImagePath(path: string) {
  return /\.(?:png|jpe?g|gif|webp|heic|heif|avif|bmp|tiff?|svg)$/i.test(path);
}
export function isStreamPath(path: string) {
  return /\.(?:mp3|flac|aac|wav|ogg|opus|m4a|mp4|m4v|mov|webm|pdf)$/i.test(path);
}
