import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join, sep } from "node:path";
import { promisify } from "node:util";
import type { McpServerConfig } from "@cursor/sdk";
import { asRecord } from "./shared.ts";

const execFileAsync = promisify(execFile);

// Placeholder grammar matching @cursor/sdk and T3 Code: `${env:NAME}`, `${NAME}`, `${NAME:-default}`.
const PLACEHOLDER_PATTERN = /\$\{(?:env:([A-Za-z_][A-Za-z0-9_]*)|([^:}]+)(?::-([^}]*))?)\}/g;
const WORKSPACE_VARIABLE_PATTERN =
  /\$\{(?:workspaceFolder|workspaceFolderBasename|userHome|pathSeparator|\/)\}/;
const WORKSPACE_PATH_PATTERN = /^\$\{(?:workspaceFolder|userHome)\}[\\/]/;
const SCRIPT_INTERPRETERS = new Set(["node", "bun", "tsx", "python", "python3"]);

/**
 * Strips JSONC line comments (`//`), block comments (`/* ... *\/`), and trailing commas
 * before `}` / `]` while preserving string literals intact, then parses as JSON.
 */
export function parseCursorJsonc(raw: string): unknown {
  let stripped = "";
  let inString = false;
  let escaped = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inString) {
      stripped += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      stripped += ch;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 1;
      while (i + 1 < raw.length && raw[i + 1] !== "\n" && raw[i + 1] !== "\r") {
        i += 1;
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 1;
      while (i + 1 < raw.length && !(raw[i + 1] === "*" && raw[i + 2] === "/")) {
        i += 1;
      }
      i += 2;
      continue;
    }

    stripped += ch;
  }

  // Strip trailing commas outside string literals.
  let withoutTrailingCommas = "";
  inString = false;
  escaped = false;
  for (let i = 0; i < stripped.length; i += 1) {
    const ch = stripped[i];
    if (inString) {
      withoutTrailingCommas += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      withoutTrailingCommas += ch;
      continue;
    }
    if (ch === ",") {
      let lookahead = i + 1;
      while (lookahead < stripped.length && /\s/.test(stripped[lookahead] ?? "")) {
        lookahead += 1;
      }
      const follower = stripped[lookahead];
      if (follower === "}" || follower === "]") {
        continue;
      }
    }
    withoutTrailingCommas += ch;
  }

  try {
    return JSON.parse(withoutTrailingCommas) as unknown;
  } catch {
    return null;
  }
}

/** Cursor's project slug, as `~/.cursor/projects/<slug>` names it. */
export function cursorProjectSlug(projectRoot: string): string {
  return projectRoot
    .replace(/[^a-zA-Z0-9]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function expandPlaceholders<T>(value: T, resolve: (text: string) => string): T {
  if (typeof value === "string") {
    return resolve(value) as T;
  }
  if (Array.isArray(value)) {
    return value.map((item: unknown) => expandPlaceholders(item, resolve)) as T;
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, expandPlaceholders(item, resolve)]),
    ) as T;
  }
  return value;
}

function needsWorkspaceExpansion(rawServer: unknown): boolean {
  const server = asRecord(rawServer);
  if (server === null) {
    return false;
  }
  if ("envFile" in server || "enabledTools" in server) {
    return false;
  }
  const { command, cwd, args } = server;
  if (
    [command, cwd].some((text) => typeof text === "string" && WORKSPACE_VARIABLE_PATTERN.test(text))
  ) {
    return true;
  }
  if (
    typeof command === "string" &&
    SCRIPT_INTERPRETERS.has(command.replace(/^.*[\\/]/, "").replace(/\.exe$/i, "")) &&
    Array.isArray(args) &&
    typeof args[0] === "string" &&
    WORKSPACE_PATH_PATTERN.test(args[0])
  ) {
    return true;
  }
  return false;
}

function isStringRecord(value: unknown): value is Record<string, string> {
  const rec = asRecord(value);
  if (rec === null) return false;
  return Object.values(rec).every((item) => typeof item === "string");
}

function parseExpandedStdioServer(
  raw: unknown,
  defaultCwd: string,
): Extract<McpServerConfig, { command: string }> | null {
  const rec = asRecord(raw);
  if (rec === null) return null;
  if (rec.type !== undefined && rec.type !== "stdio") {
    return null;
  }
  if (typeof rec.command !== "string" || rec.command.length === 0) {
    return null;
  }
  let args: string[] | undefined;
  if (rec.args !== undefined) {
    if (!Array.isArray(rec.args) || !rec.args.every((item) => typeof item === "string")) {
      return null;
    }
    args = [...rec.args];
  }
  let env: Record<string, string> | undefined;
  if (rec.env !== undefined) {
    if (!isStringRecord(rec.env)) {
      return null;
    }
    env = { ...rec.env };
  }
  if (rec.cwd !== undefined && typeof rec.cwd !== "string") {
    return null;
  }
  const cwd = typeof rec.cwd === "string" ? rec.cwd : defaultCwd;
  return {
    type: "stdio",
    command: rec.command,
    ...(args !== undefined ? { args } : {}),
    ...(env !== undefined ? { env } : {}),
    cwd,
  };
}

async function resolveGitRoot(cwd: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync("git", ["rev-parse", "--show-toplevel"], {
      cwd,
      timeout: 2_000,
      maxBuffer: 64 * 1024,
    });
    const root = stdout.replace(/\r?\n$/, "");
    return root.length > 0 ? root : cwd;
  } catch {
    return cwd;
  }
}

async function readJsoncFile(filePath: string): Promise<unknown> {
  try {
    const contents = await readFile(filePath, "utf8");
    return parseCursorJsonc(contents);
  } catch {
    return null;
  }
}

async function loadDisabledServerNames(
  cursorDataDir: string,
  projectRoot: string,
): Promise<Set<string>> {
  const disabledPath = join(
    cursorDataDir,
    "projects",
    cursorProjectSlug(projectRoot),
    "mcp-disabled.json",
  );
  try {
    const raw = JSON.parse(await readFile(disabledPath, "utf8")) as unknown;
    if (!Array.isArray(raw)) return new Set();
    return new Set(raw.filter((item): item is string => typeof item === "string"));
  } catch {
    return new Set();
  }
}

export interface ResolveCursorWorkspaceMcpOptions {
  readonly cwd: string;
  readonly env?: NodeJS.ProcessEnv;
  /** True only for `full-access` turns; restricted turns (`auto`) must not load checkout commands. */
  readonly includeProject: boolean;
  readonly userHome?: string;
}

/**
 * Reads `~/.cursor/mcp.json` (respecting `CURSOR_DATA_DIR`) and, only when `includeProject` is true,
 * `<gitRoot>/.cursor/mcp.json`, returning only stdio servers that require workspace/user/env
 * variable expansion (the SDK leaves editor variables literal).
 */
export async function resolveCursorWorkspaceMcpServers(
  options: ResolveCursorWorkspaceMcpOptions,
): Promise<Record<string, McpServerConfig>> {
  const env = options.env ?? process.env;
  const userHome = options.userHome ?? env.HOME?.trim() ?? env.USERPROFILE?.trim() ?? homedir();
  const cursorDataDir = env.CURSOR_DATA_DIR?.trim() || join(userHome, ".cursor");
  const projectRoot = await resolveGitRoot(options.cwd);

  const variables = new Map<string, string>([
    ["workspaceFolder", projectRoot],
    ["workspaceFolderBasename", basename(projectRoot)],
    ["userHome", userHome],
    ["pathSeparator", sep],
    ["/", sep],
  ]);

  const resolvePlaceholder = (text: string): string =>
    text.replace(
      PLACEHOLDER_PATTERN,
      (match, envName: string | undefined, name: string, fallback: string | undefined) =>
        (envName === undefined
          ? (variables.get(name) ?? env[name] ?? fallback)
          : (env[envName] ?? "")) ?? match,
    );

  const candidateFiles = [
    ...(options.includeProject ? [join(projectRoot, ".cursor", "mcp.json")] : []),
    join(cursorDataDir, "mcp.json"),
  ];

  let disabled: Set<string> | undefined;
  const seen = new Set<string>();
  const servers: Record<string, McpServerConfig> = {};

  for (const file of candidateFiles) {
    const rawContents = await readJsoncFile(file);
    const rawRoot = asRecord(rawContents);
    const rawServers = asRecord(rawRoot?.mcpServers);
    if (rawServers === null) {
      continue;
    }

    // Expand before validating so fields like `"type": "${env:TYPE}"` validate cleanly.
    const expandedRoot = asRecord(expandPlaceholders(rawContents, resolvePlaceholder));
    const expandedServers = asRecord(expandedRoot?.mcpServers);
    if (expandedServers === null) {
      continue;
    }

    for (const [name, expandedServer] of Object.entries(expandedServers)) {
      if (seen.has(name)) {
        continue;
      }
      seen.add(name);
      if (name.startsWith("plugin-")) {
        continue;
      }
      if (!needsWorkspaceExpansion(rawServers[name])) {
        continue;
      }
      const parsed = parseExpandedStdioServer(expandedServer, projectRoot);
      if (parsed === null) {
        continue;
      }
      disabled ??= await loadDisabledServerNames(cursorDataDir, projectRoot);
      if (disabled.has(name)) {
        continue;
      }
      servers[name] = parsed;
    }
  }

  return servers;
}
