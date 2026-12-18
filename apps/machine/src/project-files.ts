import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import {
  type Dirent,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "node:path";
import { promisify } from "node:util";
import {
  type ProjectFileSearchEntry,
  type ProjectFilesSearchParams,
  type ProjectFilesSearchResult,
  type ProjectImageThumbnailParams,
  type ProjectImageThumbnailResult,
  projectFilesSearchResultSchema,
  projectImageThumbnailResultSchema,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";

const execFileAsync = promisify(execFile);

export const DEFAULT_PROJECT_FILE_CACHE_TTL_MS = 15_000;
export const DEFAULT_PROJECT_FILE_SEARCH_LIMIT = 50;
export const MAX_PROJECT_FILE_SEARCH_LIMIT = 200;
export const DEFAULT_MAX_INDEXED_FILES = 20_000;
export const DEFAULT_MAX_THUMBNAIL_RAW_BYTES = 10 * 1024 * 1024; // 10 MiB
const DEFAULT_GIT_LS_TIMEOUT_MS = 10_000;
const SIPS_RESIZE_MIN_BYTES = 64 * 1024; // Resize via macOS sips only when > 64 KiB

const SEARCH_IMAGE_EXTENSIONS = new Set<string>([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "bmp",
  "tiff",
  "tif",
  "heic",
  "avif",
  "ico",
  "svg",
]);

const THUMBNAIL_MIME_BY_EXTENSION: Readonly<Record<string, string>> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  tiff: "image/tiff",
  tif: "image/tiff",
  heic: "image/heic",
  avif: "image/avif",
  ico: "image/x-icon",
};

const SIPS_SUPPORTED_EXTENSIONS = new Set<string>([
  "png",
  "jpg",
  "jpeg",
  "gif",
  "bmp",
  "tiff",
  "tif",
  "heic",
]);

const DEFAULT_FALLBACK_IGNORED_NAMES = new Set<string>([
  ".git",
  "node_modules",
  ".DS_Store",
  "dist",
  "build",
  ".next",
  ".nuxt",
  ".turbo",
  ".cache",
  "DerivedData",
  ".swiftpm",
  "target",
  "__pycache__",
  ".venv",
  "venv",
  "coverage",
  ".idea",
  ".vscode",
]);

export interface ProjectFileManagerOptions {
  readonly getEnv?: () => NodeJS.ProcessEnv;
  readonly cacheTtlMs?: number;
  readonly maxIndexedFiles?: number;
  readonly maxThumbnailRawBytes?: number;
  readonly gitTimeoutMs?: number;
  readonly now?: () => number;
}

interface CachedWorkspaceIndex {
  readonly cachedAtMs: number;
  readonly entries: readonly ProjectFileSearchEntry[];
  readonly directoryEntries: readonly ProjectFileSearchEntry[];
}

function isOutsideRoot(realRoot: string, targetPath: string): boolean {
  const rel = relative(realRoot, targetPath);
  return (
    rel.length === 0 ||
    rel === "." ||
    rel === ".." ||
    rel.startsWith("../") ||
    rel.startsWith("..\\") ||
    isAbsolute(rel)
  );
}

function buildSearchEntry(relativePathPosix: string): ProjectFileSearchEntry {
  const base = basename(relativePathPosix);
  const rawDir = dirname(relativePathPosix);
  const directory = rawDir === "." ? "" : rawDir;
  const rawExt = extname(base);
  const fileExtension = rawExt.length > 1 ? rawExt.slice(1).toLowerCase() : undefined;
  const isImage = fileExtension !== undefined && SEARCH_IMAGE_EXTENSIONS.has(fileExtension);
  return {
    relativePath: relativePathPosix,
    basename: base,
    directory,
    isImage,
    ...(fileExtension !== undefined ? { fileExtension } : {}),
  };
}

function buildDirectoryEntries(files: readonly ProjectFileSearchEntry[]): ProjectFileSearchEntry[] {
  const seen = new Set<string>();
  const dirs: ProjectFileSearchEntry[] = [];
  for (const file of files) {
    let dir = file.directory;
    while (dir.length > 0 && !seen.has(dir)) {
      seen.add(dir);
      const base = basename(dir);
      const parent = dirname(dir);
      dirs.push({
        relativePath: dir,
        basename: base,
        directory: parent === "." ? "" : parent,
        isImage: false,
        isDirectory: true,
      });
      dir = parent === "." ? "" : parent;
    }
  }
  dirs.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return dirs;
}

function isWordBoundary(text: string, idx: number): boolean {
  if (idx <= 0) {
    return true;
  }
  const prev = text[idx - 1] ?? "";
  return prev === "/" || prev === "-" || prev === "_" || prev === "." || prev === " ";
}

function scoreSubsequence(text: string, query: string): number | null {
  let ti = 0;
  let score = 0;
  let prevMatchIdx = -2;
  for (let qi = 0; qi < query.length; qi += 1) {
    const ch = query[qi] ?? "";
    const found = text.indexOf(ch, ti);
    if (found === -1) {
      return null;
    }
    if (found === prevMatchIdx + 1) {
      score += 12;
    }
    if (isWordBoundary(text, found)) {
      score += 10;
    }
    score -= Math.min(found - ti, 15) * 0.25;
    prevMatchIdx = found;
    ti = found + 1;
  }
  return score;
}

function scoreEntry(entry: ProjectFileSearchEntry, queryLower: string): number | null {
  const baseLower = entry.basename.toLowerCase();
  const baseNoExtLower =
    entry.fileExtension !== undefined && baseLower.endsWith(`.${entry.fileExtension}`)
      ? baseLower.slice(0, -(entry.fileExtension.length + 1))
      : baseLower;
  const pathLower = entry.relativePath.toLowerCase();

  if (baseLower === queryLower || baseNoExtLower === queryLower) {
    return 1_000 - Math.min(entry.relativePath.length, 200) * 0.1;
  }

  if (baseLower.startsWith(queryLower)) {
    return (
      800 - Math.min(baseLower.length, 100) * 0.2 - Math.min(entry.relativePath.length, 200) * 0.05
    );
  }

  const baseSubIdx = baseLower.indexOf(queryLower);
  if (baseSubIdx !== -1) {
    const boundaryBonus = isWordBoundary(baseLower, baseSubIdx) ? 25 : 0;
    return 600 + boundaryBonus - baseSubIdx * 0.5 - Math.min(entry.relativePath.length, 200) * 0.05;
  }

  const baseFuzzy = scoreSubsequence(baseLower, queryLower);
  if (baseFuzzy !== null) {
    return 400 + baseFuzzy - Math.min(entry.relativePath.length, 200) * 0.05;
  }

  const pathSubIdx = pathLower.indexOf(queryLower);
  if (pathSubIdx !== -1) {
    const boundaryBonus = isWordBoundary(pathLower, pathSubIdx) ? 20 : 0;
    return 250 + boundaryBonus - Math.min(pathSubIdx, 200) * 0.2;
  }

  const pathFuzzy = scoreSubsequence(pathLower, queryLower);
  if (pathFuzzy !== null) {
    return 100 + pathFuzzy - Math.min(entry.relativePath.length, 200) * 0.05;
  }

  return null;
}

export class ProjectFileManager {
  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly cacheTtlMs: number;
  private readonly maxIndexedFiles: number;
  private readonly maxThumbnailRawBytes: number;
  private readonly gitTimeoutMs: number;
  private readonly now: () => number;
  private readonly indexCache = new Map<string, CachedWorkspaceIndex>();

  constructor(options: ProjectFileManagerOptions = {}) {
    this.getEnv = options.getEnv ?? (() => process.env);
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_PROJECT_FILE_CACHE_TTL_MS;
    this.maxIndexedFiles = options.maxIndexedFiles ?? DEFAULT_MAX_INDEXED_FILES;
    this.maxThumbnailRawBytes = options.maxThumbnailRawBytes ?? DEFAULT_MAX_THUMBNAIL_RAW_BYTES;
    this.gitTimeoutMs = options.gitTimeoutMs ?? DEFAULT_GIT_LS_TIMEOUT_MS;
    this.now = options.now ?? (() => Date.now());
  }

  clearCache(): void {
    this.indexCache.clear();
  }

  private resolveProjectRoot(cwd: string): string {
    const trimmed = cwd.trim();
    if (trimmed.length === 0 || !existsSync(trimmed)) {
      throw new KotoTransportError(
        createKotoError("not_found", `Workspace directory does not exist: ${cwd}`, false, { cwd }),
      );
    }
    const realRoot = realpathSync(trimmed);
    const st = statSync(realRoot);
    if (!st.isDirectory()) {
      throw new KotoTransportError(
        createKotoError("invalid_request", `Workspace path is not a directory: ${cwd}`, false, {
          cwd,
        }),
      );
    }
    return realRoot;
  }

  private async indexViaGit(realRoot: string): Promise<ProjectFileSearchEntry[] | null> {
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["ls-files", "--cached", "--others", "--exclude-standard", "-z"],
        {
          cwd: realRoot,
          env: this.getEnv(),
          timeout: this.gitTimeoutMs,
          maxBuffer: 32 * 1024 * 1024,
        },
      );

      const rawPaths = stdout.split("\0");
      const seen = new Set<string>();
      const entries: ProjectFileSearchEntry[] = [];
      for (const rawPath of rawPaths) {
        if (rawPath.length === 0) {
          continue;
        }
        const normalized = rawPath.replaceAll("\\", "/");
        if (normalized === ".git" || normalized.startsWith(".git/") || seen.has(normalized)) {
          continue;
        }
        seen.add(normalized);
        entries.push(buildSearchEntry(normalized));
        if (entries.length >= this.maxIndexedFiles) {
          break;
        }
      }
      entries.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
      return entries;
    } catch {
      return null;
    }
  }

  private indexViaFallbackWalk(realRoot: string): ProjectFileSearchEntry[] {
    const entries: ProjectFileSearchEntry[] = [];

    const walk = (absDir: string, relPrefix: string): void => {
      if (entries.length >= this.maxIndexedFiles) {
        return;
      }
      let dirEntries: Dirent[];
      try {
        dirEntries = readdirSync(absDir, { withFileTypes: true }).sort((a, b) =>
          a.name.localeCompare(b.name),
        );
      } catch {
        return;
      }

      for (const dirent of dirEntries) {
        if (entries.length >= this.maxIndexedFiles) {
          return;
        }
        const name = dirent.name;
        if (DEFAULT_FALLBACK_IGNORED_NAMES.has(name)) {
          continue;
        }
        const relPath = relPrefix.length > 0 ? `${relPrefix}/${name}` : name;
        const absPath = join(absDir, name);
        if (dirent.isDirectory()) {
          walk(absPath, relPath);
        } else if (dirent.isFile()) {
          entries.push(buildSearchEntry(relPath));
        }
      }
    };

    walk(realRoot, "");
    entries.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
    return entries;
  }

  private async getWorkspaceEntries(realRoot: string): Promise<CachedWorkspaceIndex> {
    const nowMs = this.now();
    const cached = this.indexCache.get(realRoot);
    if (cached !== undefined && nowMs - cached.cachedAtMs < this.cacheTtlMs) {
      return cached;
    }

    const gitEntries = await this.indexViaGit(realRoot);
    const entries = gitEntries ?? this.indexViaFallbackWalk(realRoot);
    const directoryEntries = buildDirectoryEntries(entries);
    const index: CachedWorkspaceIndex = {
      cachedAtMs: nowMs,
      entries,
      directoryEntries,
    };

    this.indexCache.set(realRoot, index);
    return index;
  }

  async searchFiles(params: ProjectFilesSearchParams): Promise<ProjectFilesSearchResult> {
    const realRoot = this.resolveProjectRoot(params.cwd);
    const index = await this.getWorkspaceEntries(realRoot);
    const entries = params.includeDirectories
      ? [...index.directoryEntries, ...index.entries]
      : index.entries;
    const limit = Math.min(
      Math.max(1, params.limit ?? DEFAULT_PROJECT_FILE_SEARCH_LIMIT),
      MAX_PROJECT_FILE_SEARCH_LIMIT,
    );
    const trimmedQuery = params.query.trim();

    if (trimmedQuery.length === 0) {
      const ordered = params.includeDirectories
        ? [...entries].sort((a, b) => a.relativePath.localeCompare(b.relativePath))
        : entries;
      const files = ordered.slice(0, limit);
      return projectFilesSearchResultSchema.parse({
        cwd: params.cwd,
        query: params.query,
        files,
        truncated: ordered.length > limit,
      });
    }

    const queryLower = trimmedQuery.toLowerCase();
    const scored: Array<{ readonly entry: ProjectFileSearchEntry; readonly score: number }> = [];
    for (const entry of entries) {
      const score = scoreEntry(entry, queryLower);
      if (score !== null) {
        scored.push({ entry, score });
      }
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) {
        return b.score - a.score;
      }
      if (a.entry.relativePath.length !== b.entry.relativePath.length) {
        return a.entry.relativePath.length - b.entry.relativePath.length;
      }
      return a.entry.relativePath.localeCompare(b.entry.relativePath);
    });

    const files = scored.slice(0, limit).map((item) => item.entry);
    return projectFilesSearchResultSchema.parse({
      cwd: params.cwd,
      query: params.query,
      files,
      truncated: scored.length > limit,
    });
  }

  private async maybeResizeWithSips(
    realFilePath: string,
    ext: string,
    rawBytes: Buffer,
    maxDimension?: number,
  ): Promise<Buffer> {
    if (
      process.platform !== "darwin" ||
      maxDimension === undefined ||
      rawBytes.byteLength < SIPS_RESIZE_MIN_BYTES ||
      !SIPS_SUPPORTED_EXTENSIONS.has(ext)
    ) {
      return rawBytes;
    }

    const tempOut = join(tmpdir(), `koto-thumb-${randomUUID()}.${ext}`);
    try {
      await execFileAsync("sips", ["-Z", String(maxDimension), realFilePath, "--out", tempOut], {
        timeout: 5_000,
      });
      const resized = readFileSync(tempOut);
      return resized.byteLength > 0 && resized.byteLength < rawBytes.byteLength
        ? resized
        : rawBytes;
    } catch {
      return rawBytes;
    } finally {
      rmSync(tempOut, { force: true });
    }
  }

  async readImageThumbnail(
    params: ProjectImageThumbnailParams,
  ): Promise<ProjectImageThumbnailResult> {
    const realRoot = this.resolveProjectRoot(params.cwd);
    const rawPath = params.relativePath.trim();

    if (
      rawPath.length === 0 ||
      rawPath.includes("\0") ||
      isAbsolute(rawPath) ||
      rawPath.startsWith("~")
    ) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Invalid relative image path "${params.relativePath}"`,
          false,
          { relativePath: params.relativePath },
        ),
      );
    }

    const normalizedInput = rawPath.replaceAll("\\", "/");
    const candidatePath = resolve(realRoot, normalizedInput);
    if (isOutsideRoot(realRoot, candidatePath)) {
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Requested image path "${params.relativePath}" escapes workspace root`,
          false,
          { relativePath: params.relativePath },
        ),
      );
    }

    if (!existsSync(candidatePath)) {
      throw new KotoTransportError(
        createKotoError("not_found", `Image "${params.relativePath}" does not exist`, false, {
          relativePath: params.relativePath,
        }),
      );
    }

    const realFilePath = realpathSync(candidatePath);
    if (isOutsideRoot(realRoot, realFilePath)) {
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Requested image path "${params.relativePath}" resolves outside workspace root via symlink`,
          false,
          { relativePath: params.relativePath },
        ),
      );
    }

    const st = statSync(realFilePath);
    if (!st.isFile()) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Path "${params.relativePath}" is not a regular file`,
          false,
          { relativePath: params.relativePath },
        ),
      );
    }

    const rawExt = extname(realFilePath);
    const ext = rawExt.length > 1 ? rawExt.slice(1).toLowerCase() : "";
    const mimeType = THUMBNAIL_MIME_BY_EXTENSION[ext];
    if (mimeType === undefined) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Unsupported image extension for "${params.relativePath}"`,
          false,
          { relativePath: params.relativePath, extension: ext },
        ),
      );
    }

    if (st.size > this.maxThumbnailRawBytes) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Image "${params.relativePath}" exceeds maximum allowed size of ${this.maxThumbnailRawBytes} bytes`,
          false,
          {
            relativePath: params.relativePath,
            sizeBytes: st.size,
            maxBytes: this.maxThumbnailRawBytes,
          },
        ),
      );
    }

    const rawBytes = readFileSync(realFilePath);
    const outputBytes = await this.maybeResizeWithSips(
      realFilePath,
      ext,
      rawBytes,
      params.maxDimension,
    );

    const canonicalRelativePath = relative(realRoot, realFilePath).replaceAll("\\", "/");

    return projectImageThumbnailResultSchema.parse({
      cwd: params.cwd,
      relativePath: canonicalRelativePath,
      mimeType,
      base64Data: outputBytes.toString("base64"),
      byteSize: outputBytes.byteLength,
    });
  }
}
