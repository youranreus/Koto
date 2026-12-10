import { execFileSync } from "node:child_process";

/**
 * Normalizes a Git remote URL (SSH, SCP-like, HTTPS, git://) into a canonical
 * cross-machine `repoIdentity` such as `github.com/youranreus/Koto`.
 * Returns `undefined` for local filesystem remotes or unparseable URLs.
 */
export function normalizeGitRemoteUrl(rawUrl: string): string | undefined {
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) {
    return undefined;
  }

  // SCP-like syntax: [user@]host:path/to/repo[.git]
  const scpMatch = /^(?:[^@/\s]+@)?([A-Za-z0-9.-]+):([^\s]+)$/.exec(trimmed);
  if (scpMatch !== null && !trimmed.includes("://")) {
    const host = scpMatch[1]?.toLowerCase();
    const rawPath = scpMatch[2] ?? "";
    const normalizedPath = cleanRepoPath(rawPath);
    if (host && normalizedPath) {
      return `${host}/${normalizedPath}`;
    }
    return undefined;
  }

  // Standard URL syntax: https://, http://, ssh://, git://
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol !== "https:" &&
      parsed.protocol !== "http:" &&
      parsed.protocol !== "ssh:" &&
      parsed.protocol !== "git:"
    ) {
      return undefined;
    }
    const host = parsed.hostname.toLowerCase();
    const normalizedPath = cleanRepoPath(parsed.pathname);
    if (host.length === 0 || normalizedPath === undefined) {
      return undefined;
    }
    return `${host}/${normalizedPath}`;
  } catch {
    return undefined;
  }
}

function cleanRepoPath(rawPath: string): string | undefined {
  let cleaned = rawPath.replace(/^\/+/, "").replace(/\/+$/, "");
  if (cleaned.endsWith(".git")) {
    cleaned = cleaned.slice(0, -4);
  }
  cleaned = cleaned.replace(/\/+$/, "");
  return cleaned.length > 0 ? cleaned : undefined;
}

export interface GitProjectMetadata {
  readonly repoIdentity?: string;
  readonly defaultBranch?: string;
}

export interface DeriveGitProjectMetadataOptions {
  readonly env?: NodeJS.ProcessEnv;
}

export function deriveGitProjectMetadata(
  rootPath: string,
  options?: DeriveGitProjectMetadataOptions,
): GitProjectMetadata {
  let repoIdentity: string | undefined;
  let defaultBranch: string | undefined;
  const env = options?.env;

  try {
    const remoteUrl = execFileSync(
      "git",
      ["-C", rootPath, "config", "--get", "remote.origin.url"],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 2_000,
        ...(env !== undefined ? { env } : {}),
      },
    ).trim();
    repoIdentity = normalizeGitRemoteUrl(remoteUrl);
  } catch {
    // Not a git repository or no origin remote configured — allowed per ADR-0002.
  }

  try {
    const branch = execFileSync("git", ["-C", rootPath, "symbolic-ref", "--short", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2_000,
      ...(env !== undefined ? { env } : {}),
    }).trim();
    if (branch.length > 0) {
      defaultBranch = branch;
    }
  } catch {
    // Detached HEAD or non-git directory.
  }

  return {
    ...(repoIdentity !== undefined ? { repoIdentity } : {}),
    ...(defaultBranch !== undefined ? { defaultBranch } : {}),
  };
}
