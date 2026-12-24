import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import {
  type HarnessId,
  type HarnessSkillEntry,
  type HarnessSkillScope,
  type HarnessSkillsListParams,
  type HarnessSkillsListResult,
  harnessSkillsListResultSchema,
} from "@koto/protocol";

export const DEFAULT_SKILL_CACHE_TTL_MS = 30_000;

export const DEFAULT_CLAUDE_MANAGED_SKILL_DIRS: readonly string[] = [
  "/Library/Application Support/ClaudeCode/.claude/skills",
  "/etc/claude-code/.claude/skills",
];

export interface ParsedSkillFrontmatter {
  readonly name?: string;
  readonly description: string;
  readonly userInvocable: boolean;
  readonly disableModelInvocation: boolean;
}

export interface CodexSkillsLister {
  listSkills(
    cwd: string,
    options?: { readonly timeoutMs?: number },
  ): Promise<readonly Record<string, unknown>[]>;
}

export interface HarnessSkillDiscoveryOptions {
  readonly getEnv?: () => NodeJS.ProcessEnv;
  readonly getHomeDir?: () => string;
  readonly claudeManagedDirs?: readonly string[];
  readonly codexAdapter?: CodexSkillsLister;
  readonly listCodexSkills?: (cwd: string) => Promise<readonly Record<string, unknown>[]>;
  readonly cacheTtlMs?: number;
  readonly now?: () => number;
}

interface CachedSkillList {
  readonly cachedAtMs: number;
  readonly result: HarnessSkillsListResult;
}

function parseYaml11Boolean(raw: string): boolean | undefined {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "yes" || normalized === "on" || normalized === "y") {
    return true;
  }
  if (normalized === "false" || normalized === "no" || normalized === "off" || normalized === "n") {
    return false;
  }
  return undefined;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length >= 2) {
    if (
      (trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'"))
    ) {
      return trimmed.slice(1, -1).replaceAll('\\"', '"').replaceAll("\\'", "'");
    }
  }
  return trimmed;
}

/**
 * Tolerantly parses YAML frontmatter from a `SKILL.md` file.
 * - Splits each key/value line on the FIRST colon so unquoted scalars containing colons
 *   (e.g. `description: Fix: handle foo: bar`) are preserved intact.
 * - Supports YAML 1.1 booleans (`true`/`false`/`yes`/`no`/`on`/`off`/`y`/`n`).
 */
export function parseSkillFrontmatter(markdown: string): ParsedSkillFrontmatter {
  const normalized = markdown.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  if (lines[0]?.trim() !== "---") {
    return {
      description: "",
      userInvocable: true,
      disableModelInvocation: false,
    };
  }

  let endLine = -1;
  for (let i = 1; i < lines.length; i += 1) {
    const trimmed = lines[i]?.trim() ?? "";
    if (trimmed === "---" || trimmed === "...") {
      endLine = i;
      break;
    }
  }
  if (endLine === -1) {
    return {
      description: "",
      userInvocable: true,
      disableModelInvocation: false,
    };
  }

  const fields = new Map<string, string>();
  let currentKey: string | null = null;
  let blockStyle: "|" | ">" | null = null;
  let blockLines: string[] = [];

  const flushBlock = (): void => {
    if (currentKey !== null && blockStyle !== null) {
      const joined =
        blockStyle === ">"
          ? blockLines
              .map((l) => l.trim())
              .join(" ")
              .trim()
          : blockLines.join("\n").trim();
      fields.set(currentKey, joined);
    }
    currentKey = null;
    blockStyle = null;
    blockLines = [];
  };

  for (let i = 1; i < endLine; i += 1) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (blockStyle !== null) {
      if (line.startsWith(" ") || line.startsWith("\t") || trimmed.length === 0) {
        blockLines.push(line.replace(/^[ \t]+/, ""));
        continue;
      }
      flushBlock();
    }

    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }

    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) {
      continue;
    }
    const rawKey = line.slice(0, colonIdx).trim().toLowerCase();
    const rawValue = line.slice(colonIdx + 1).trim();

    if (rawValue === "|" || rawValue === ">" || rawValue === "|-" || rawValue === ">-") {
      currentKey = rawKey;
      blockStyle = rawValue.startsWith(">") ? ">" : "|";
      blockLines = [];
      continue;
    }

    fields.set(rawKey, unquoteYamlScalar(rawValue));
  }
  flushBlock();

  const rawName = fields.get("name")?.trim();
  const description = fields.get("description")?.trim() ?? "";

  const rawUserInvocable =
    fields.get("user-invocable") ?? fields.get("user_invocable") ?? fields.get("userinvocable");
  const parsedUserInvocable =
    rawUserInvocable !== undefined ? parseYaml11Boolean(rawUserInvocable) : undefined;
  const userInvocable = parsedUserInvocable ?? true;

  const rawDisableModel =
    fields.get("disable-model-invocation") ??
    fields.get("disable_model_invocation") ??
    fields.get("disablemodelinvocation");
  const parsedDisableModel =
    rawDisableModel !== undefined ? parseYaml11Boolean(rawDisableModel) : undefined;
  const disableModelInvocation = parsedDisableModel ?? false;

  return {
    ...(rawName !== undefined && rawName.length > 0 ? { name: rawName } : {}),
    description,
    userInvocable,
    disableModelInvocation,
  };
}

function isPathInsideDirectory(parentDir: string, candidatePath: string): boolean {
  try {
    const realParent = existsSync(parentDir) ? realpathSync(parentDir) : resolve(parentDir);
    const realCandidate = existsSync(candidatePath)
      ? realpathSync(candidatePath)
      : resolve(candidatePath);
    const rel = relative(realParent, realCandidate);
    return rel.length > 0 && !rel.startsWith("..") && !isAbsolute(rel);
  } catch {
    return false;
  }
}

function readSkillFile(
  skillFilePath: string,
  fallbackName: string,
  scope: HarnessSkillScope,
): HarnessSkillEntry | null {
  try {
    const content = readFileSync(skillFilePath, "utf8");
    const parsed = parseSkillFrontmatter(content);
    if (!parsed.userInvocable) {
      return null;
    }
    const name = (parsed.name ?? fallbackName).trim();
    if (name.length === 0) {
      return null;
    }
    return {
      name,
      description: parsed.description,
      scope,
      path: skillFilePath,
      userInvocationOnly: parsed.disableModelInvocation,
    };
  } catch {
    return null;
  }
}

function scanSkillsDirectory(
  rootDir: string,
  scope: HarnessSkillScope,
  seenNames: Set<string>,
  out: HarnessSkillEntry[],
): void {
  if (!existsSync(rootDir)) {
    return;
  }
  let rootStat: ReturnType<typeof statSync>;
  try {
    rootStat = statSync(rootDir);
  } catch {
    return;
  }
  if (!rootStat.isDirectory()) {
    return;
  }

  const visitedRealDirs = new Set<string>();

  const walk = (dir: string, depth: number): void => {
    let realDir: string;
    try {
      realDir = realpathSync(dir);
    } catch {
      return;
    }
    if (visitedRealDirs.has(realDir)) {
      return;
    }
    visitedRealDirs.add(realDir);

    let entries: string[];
    try {
      entries = readdirSync(dir).sort((a, b) => a.localeCompare(b));
    } catch {
      return;
    }

    const skillMdName = entries.find((e) => e.toLowerCase() === "skill.md");
    if (skillMdName !== undefined && depth > 0) {
      const skillFilePath = join(dir, skillMdName);
      const entry = readSkillFile(skillFilePath, basename(dir), scope);
      if (entry !== null && !seenNames.has(entry.name)) {
        seenNames.add(entry.name);
        out.push(entry);
      }
      return;
    }

    if (depth >= 2) {
      return;
    }

    for (const name of entries) {
      if (name.startsWith(".")) {
        continue;
      }
      const childPath = join(dir, name);
      try {
        const st = statSync(childPath);
        if (st.isDirectory()) {
          walk(childPath, depth + 1);
        }
      } catch {
        // Ignore broken symlinks or unreadable entries
      }
    }
  };

  walk(rootDir, 0);
}

function scanSkillManifestIfPresent(
  manifestPath: string,
  scope: HarnessSkillScope,
  seenNames: Set<string>,
  out: HarnessSkillEntry[],
): void {
  if (!existsSync(manifestPath)) {
    return;
  }
  try {
    const raw = JSON.parse(readFileSync(manifestPath, "utf8")) as unknown;
    const items = Array.isArray(raw)
      ? raw
      : typeof raw === "object" &&
          raw !== null &&
          Array.isArray((raw as { skills?: unknown }).skills)
        ? ((raw as { skills: unknown[] }).skills as unknown[])
        : [];
    for (const item of items) {
      if (typeof item !== "object" || item === null) {
        continue;
      }
      const rec = item as Record<string, unknown>;
      const rawPath = typeof rec.path === "string" ? rec.path.trim() : "";
      if (rawPath.length > 0 && existsSync(rawPath)) {
        const stat = statSync(rawPath);
        const skillFile = stat.isDirectory() ? join(rawPath, "SKILL.md") : rawPath;
        if (existsSync(skillFile)) {
          const fallbackName =
            typeof rec.name === "string" && rec.name.trim().length > 0
              ? rec.name.trim()
              : basename(stat.isDirectory() ? rawPath : resolve(rawPath, ".."));
          const entry = readSkillFile(skillFile, fallbackName, scope);
          if (entry !== null && !seenNames.has(entry.name)) {
            seenNames.add(entry.name);
            out.push(entry);
          }
          continue;
        }
      }
      const name = typeof rec.name === "string" ? rec.name.trim() : "";
      if (name.length === 0 || seenNames.has(name)) {
        continue;
      }
      if (rec.userInvocable === false || rec["user-invocable"] === false || rec.enabled === false) {
        continue;
      }
      const description = typeof rec.description === "string" ? rec.description.trim() : "";
      const userInvocationOnly = Boolean(
        rec.userInvocationOnly ?? rec.disableModelInvocation ?? rec["disable-model-invocation"],
      );
      seenNames.add(name);
      out.push({
        name,
        description,
        scope,
        path: rawPath.length > 0 ? rawPath : manifestPath,
        userInvocationOnly,
      });
    }
  } catch {
    // Ignore malformed manifests
  }
}

export class HarnessSkillDiscoveryService {
  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly getHomeDir: () => string;
  private readonly claudeManagedDirs?: readonly string[];
  private readonly codexAdapter?: CodexSkillsLister;
  private readonly listCodexSkillsFn?: (cwd: string) => Promise<readonly Record<string, unknown>[]>;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, CachedSkillList>();

  constructor(options: HarnessSkillDiscoveryOptions = {}) {
    this.getEnv = options.getEnv ?? (() => process.env);
    this.getHomeDir = options.getHomeDir ?? homedir;
    if (options.claudeManagedDirs !== undefined) {
      this.claudeManagedDirs = options.claudeManagedDirs;
    }
    if (options.codexAdapter !== undefined) {
      this.codexAdapter = options.codexAdapter;
    }
    if (options.listCodexSkills !== undefined) {
      this.listCodexSkillsFn = options.listCodexSkills;
    }
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_SKILL_CACHE_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  clearCache(): void {
    this.cache.clear();
  }

  async listSkills(params: HarnessSkillsListParams): Promise<HarnessSkillsListResult> {
    const normalizedCwd = existsSync(params.cwd) ? realpathSync(params.cwd) : resolve(params.cwd);
    const cacheKey = `${params.harnessId}::${normalizedCwd}`;
    const nowMs = this.now();

    if (params.forceRefresh !== true) {
      const cached = this.cache.get(cacheKey);
      if (cached !== undefined && nowMs - cached.cachedAtMs < this.cacheTtlMs) {
        return cached.result;
      }
    }

    const skills = await this.discoverForHarness(params.harnessId, params.cwd);
    const result = harnessSkillsListResultSchema.parse({
      harnessId: params.harnessId,
      cwd: params.cwd,
      skills,
      refreshedAt: new Date(nowMs).toISOString(),
    });

    this.cache.set(cacheKey, {
      cachedAtMs: nowMs,
      result,
    });
    return result;
  }

  private async discoverForHarness(
    harnessId: HarnessId,
    cwd: string,
  ): Promise<HarnessSkillEntry[]> {
    switch (harnessId) {
      case "claude":
        return this.discoverClaudeSkills(cwd);
      case "antigravity":
        return this.discoverAntigravitySkills(cwd);
      case "acp":
        return this.discoverAcpSkills(cwd);
      case "codex":
        return this.discoverCodexSkills(cwd);
      case "cursor":
        return [];
    }
  }

  private resolveClaudeManagedDirs(): readonly string[] {
    if (this.claudeManagedDirs !== undefined) {
      return this.claudeManagedDirs;
    }
    const envOverride = this.getEnv().KOTO_CLAUDE_MANAGED_SKILLS_DIR?.trim();
    if (envOverride !== undefined && envOverride.length > 0) {
      return [envOverride];
    }
    return DEFAULT_CLAUDE_MANAGED_SKILL_DIRS;
  }

  private discoverClaudeSkills(cwd: string): HarnessSkillEntry[] {
    const env = this.getEnv();
    const homeDir = this.getHomeDir();
    const claudeConfigDir =
      env.CLAUDE_CONFIG_DIR !== undefined && env.CLAUDE_CONFIG_DIR.trim().length > 0
        ? env.CLAUDE_CONFIG_DIR.trim()
        : join(homeDir, ".claude");

    const seen = new Set<string>();
    const out: HarnessSkillEntry[] = [];

    // 1. Managed directories (highest priority, user scope)
    for (const managedDir of this.resolveClaudeManagedDirs()) {
      scanSkillsDirectory(managedDir, "user", seen, out);
    }
    // 2. User config directory
    scanSkillsDirectory(join(claudeConfigDir, "skills"), "user", seen, out);
    // 3. Project directory
    scanSkillsDirectory(join(cwd, ".claude", "skills"), "project", seen, out);

    return out;
  }

  private discoverAntigravitySkills(cwd: string): HarnessSkillEntry[] {
    const homeDir = this.getHomeDir();
    const seen = new Set<string>();
    const out: HarnessSkillEntry[] = [];

    // Project-level directories (first-wins priority)
    const projectDirs = [
      join(cwd, ".agents", "skills"),
      join(cwd, ".agent", "skills"),
      join(cwd, ".gemini", "skills"),
    ];
    for (const dir of projectDirs) {
      scanSkillsDirectory(dir, "project", seen, out);
    }
    scanSkillManifestIfPresent(join(cwd, ".gemini", "skills.json"), "project", seen, out);

    // User-level directories
    const userDirs = [
      join(homeDir, ".gemini", "antigravity", "skills"),
      join(homeDir, ".gemini", "skills"),
      join(homeDir, ".agents", "skills"),
      join(homeDir, ".agent", "skills"),
    ];
    for (const dir of userDirs) {
      scanSkillsDirectory(dir, "user", seen, out);
    }
    scanSkillManifestIfPresent(
      join(homeDir, ".gemini", "antigravity", "skills.json"),
      "user",
      seen,
      out,
    );

    return out;
  }

  private discoverAcpSkills(cwd: string): HarnessSkillEntry[] {
    const homeDir = this.getHomeDir();
    const seen = new Set<string>();
    const out: HarnessSkillEntry[] = [];

    scanSkillsDirectory(join(cwd, ".agents", "skills"), "project", seen, out);
    scanSkillsDirectory(join(homeDir, ".agents", "skills"), "user", seen, out);

    return out;
  }

  private async discoverCodexSkills(cwd: string): Promise<HarnessSkillEntry[]> {
    let rawSkills: readonly Record<string, unknown>[];
    try {
      if (this.listCodexSkillsFn !== undefined) {
        rawSkills = await this.listCodexSkillsFn(cwd);
      } else if (this.codexAdapter !== undefined) {
        rawSkills = await this.codexAdapter.listSkills(cwd);
      } else {
        return [];
      }
    } catch {
      return [];
    }

    const seen = new Set<string>();
    const out: HarnessSkillEntry[] = [];

    for (const raw of rawSkills) {
      const name = typeof raw.name === "string" ? raw.name.trim() : "";
      if (name.length === 0 || seen.has(name)) {
        continue;
      }
      if (raw.enabled === false) {
        continue;
      }
      const rawUserInvocable = raw.userInvocable ?? raw.user_invocable ?? raw["user-invocable"];
      if (rawUserInvocable === false) {
        continue;
      }
      if (typeof rawUserInvocable === "string" && parseYaml11Boolean(rawUserInvocable) === false) {
        continue;
      }

      const rawPath =
        typeof raw.path === "string" && raw.path.trim().length > 0
          ? raw.path.trim()
          : join(cwd, ".agents", "skills", name, "SKILL.md");
      const rawDescription =
        typeof raw.description === "string"
          ? raw.description.trim()
          : typeof raw.shortDescription === "string"
            ? raw.shortDescription.trim()
            : "";

      const rawScope = typeof raw.scope === "string" ? raw.scope.trim().toLowerCase() : "";
      const scope: HarnessSkillScope =
        rawScope === "repo" || rawScope === "project" || isPathInsideDirectory(cwd, rawPath)
          ? "project"
          : "user";

      const rawUserInvocationOnly =
        raw.userInvocationOnly ??
        raw.user_invocation_only ??
        raw.disableModelInvocation ??
        raw.disable_model_invocation ??
        raw["disable-model-invocation"];
      const userInvocationOnly =
        typeof rawUserInvocationOnly === "boolean"
          ? rawUserInvocationOnly
          : typeof rawUserInvocationOnly === "string"
            ? (parseYaml11Boolean(rawUserInvocationOnly) ?? false)
            : false;

      const ui =
        raw.interface && typeof raw.interface === "object"
          ? (raw.interface as Record<string, unknown>)
          : undefined;
      const display = ui?.displayName ?? ui?.display_name ?? raw.displayName;
      seen.add(name);
      out.push({
        name,
        ...(typeof display === "string" && display.trim() ? { displayName: display.trim() } : {}),
        description: rawDescription,
        scope,
        path: rawPath,
        userInvocationOnly,
      });
    }

    return out;
  }
}
