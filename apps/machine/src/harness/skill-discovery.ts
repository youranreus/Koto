import {
  type Dirent,
  existsSync,
  readdirSync,
  readFileSync,
  realpathSync,
  type Stats,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import {
  type HarnessId,
  type HarnessSkillEntry,
  type HarnessSkillScope,
  type HarnessSkillsListParams,
  type HarnessSkillsListResult,
  harnessSkillsListResultSchema,
} from "@koto/protocol";
import { CursorFileCredentialStore, resolveCursorCredential } from "./cursor-credentials.ts";
import { asRecord } from "./shared.ts";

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
  readonly surfaces?: readonly string[];
}

export interface CursorEnabledPlugin {
  readonly name: string;
  readonly marketplace: string;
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
  readonly listCursorEnabledPlugins?: () => Promise<readonly CursorEnabledPlugin[]>;
  readonly cursorAuthPath?: string;
  readonly cursorApiEndpoint?: string;
  readonly cursorExchangeEndpoint?: string;
  readonly cursorPluginsFetchFn?: typeof fetch;
  readonly cursorPluginsTimeoutMs?: number;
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
  const surfaces: string[] = [];
  let inMetadata = false;
  let inMetadataSurfaces = false;
  let currentKey: string | null = null;
  let blockStyle: "|" | ">" | null = null;
  let blockLines: string[] = [];

  const parseSurfaceValues = (rawValue: string): void => {
    const trimmed = rawValue.trim();
    if (trimmed.length === 0) return;
    if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
      for (const item of trimmed.slice(1, -1).split(",")) {
        const cleaned = unquoteYamlScalar(item).trim();
        if (cleaned.length > 0) surfaces.push(cleaned);
      }
      return;
    }
    for (const item of unquoteYamlScalar(trimmed).split(",")) {
      const cleaned = item.trim();
      if (cleaned.length > 0) surfaces.push(cleaned);
    }
  };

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
    const isIndented = line.startsWith(" ") || line.startsWith("\t");

    if (blockStyle !== null) {
      if (isIndented || trimmed.length === 0) {
        blockLines.push(line.replace(/^[ \t]+/, ""));
        continue;
      }
      flushBlock();
    }

    if (trimmed.length === 0 || trimmed.startsWith("#")) {
      continue;
    }

    if (isIndented) {
      if (inMetadataSurfaces && trimmed.startsWith("-")) {
        const item = unquoteYamlScalar(trimmed.slice(1)).trim();
        if (item.length > 0) {
          surfaces.push(item);
        }
        continue;
      }
      if (inMetadata) {
        const nestedColonIdx = trimmed.indexOf(":");
        if (nestedColonIdx > 0) {
          const nestedKey = trimmed.slice(0, nestedColonIdx).trim().toLowerCase();
          const nestedValue = trimmed.slice(nestedColonIdx + 1).trim();
          if (nestedKey === "surfaces") {
            inMetadataSurfaces = true;
            if (nestedValue.length > 0) {
              parseSurfaceValues(nestedValue);
            }
          } else {
            inMetadataSurfaces = false;
          }
        }
      }
      continue;
    }

    inMetadata = false;
    inMetadataSurfaces = false;

    const colonIdx = line.indexOf(":");
    if (colonIdx <= 0) {
      continue;
    }
    const rawKey = line.slice(0, colonIdx).trim().toLowerCase();
    const rawValue = line.slice(colonIdx + 1).trim();

    if (rawKey === "metadata" && rawValue.length === 0) {
      inMetadata = true;
      continue;
    }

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
    ...(surfaces.length > 0 ? { surfaces } : {}),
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

const CURSOR_PUBLIC_MARKETPLACE = "cursor-public";
const DEFAULT_CURSOR_PLUGINS_API_ENDPOINT = "https://api2.cursor.sh";
const CURSOR_PLUGINS_TIMEOUT_MS = 3_000;
const CURSOR_MAX_SKILL_DEPTH = 10;
const CURSOR_MAX_SKILL_BYTES = 1_000_000;
const CURSOR_MAX_SCAN_ENTRIES = 10_000;
const CURSOR_MAX_SCAN_STATS = 100_000;
const CURSOR_MAX_SCAN_BYTES = 8_000_000;

function normalizeCursorEndpoint(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

function dedupeCursorEnabledPlugins(
  entries: readonly CursorEnabledPlugin[],
): CursorEnabledPlugin[] {
  const seen = new Set<string>();
  const out: CursorEnabledPlugin[] = [];
  for (const entry of entries) {
    const marketplace = entry.marketplace.trim();
    const name = entry.name.trim();
    if (!marketplace || !name) continue;
    const key = `${marketplace}\0${name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ marketplace, name });
  }
  return out;
}

function parsePluginCompositeKey(rawKey: string): CursorEnabledPlugin | undefined {
  const atIndex = rawKey.lastIndexOf("@");
  if (atIndex <= 0 || atIndex >= rawKey.length - 1) {
    return undefined;
  }
  const name = rawKey.slice(0, atIndex).trim();
  const marketplace = rawKey.slice(atIndex + 1).trim();
  if (!name || !marketplace) {
    return undefined;
  }
  return { name, marketplace };
}

function isPluginEntryEnabled(raw: unknown): boolean {
  if (typeof raw === "boolean") {
    return raw;
  }
  if (Array.isArray(raw)) {
    if (raw.length === 0) return false;
    return raw.some((item) => isPluginEntryEnabled(item));
  }
  const rec = asRecord(raw);
  if (rec === null) {
    return false;
  }
  if (rec.isEnabled === false || rec.enabled === false) {
    return false;
  }
  return true;
}

/**
 * Parses Cursor's `GetEffectiveUserPlugins` Connect JSON response into enabled
 * `{ marketplace, name }` pairs, filtering out disabled plugins and `pluginChecks` blocks.
 */
export function parseCursorEffectiveUserPluginsResponse(raw: unknown): CursorEnabledPlugin[] {
  const rec = asRecord(raw);
  if (rec === null) {
    return [];
  }

  const blocked = new Set<string>();
  if (Array.isArray(rec.pluginChecks)) {
    for (const check of rec.pluginChecks) {
      const checkRec = asRecord(check);
      const pluginName = typeof checkRec?.pluginName === "string" ? checkRec.pluginName.trim() : "";
      if (pluginName.length > 0) {
        blocked.add(pluginName.toLowerCase());
      }
    }
  }

  const marketplacesById = new Map<string, string>();
  if (Array.isArray(rec.marketplaces)) {
    for (const candidate of rec.marketplaces) {
      const marketRec = asRecord(candidate);
      const id = marketRec?.id;
      const name = typeof marketRec?.name === "string" ? marketRec.name.trim() : "";
      if ((typeof id === "string" || typeof id === "number") && name.length > 0) {
        marketplacesById.set(String(id), name);
      }
    }
  }

  const enabled: CursorEnabledPlugin[] = [];
  if (Array.isArray(rec.plugins)) {
    for (const item of rec.plugins) {
      const itemRec = asRecord(item);
      if (itemRec?.isEnabled !== true) {
        continue;
      }
      const pluginRec = asRecord(itemRec.plugin);
      const name = typeof pluginRec?.name === "string" ? pluginRec.name.trim() : "";
      const directMarketplace = asRecord(pluginRec?.marketplace);
      const directName =
        typeof directMarketplace?.name === "string" ? directMarketplace.name.trim() : "";
      const marketplaceId = pluginRec?.marketplaceId;
      const marketplace =
        directName ||
        (typeof marketplaceId === "string" || typeof marketplaceId === "number"
          ? (marketplacesById.get(String(marketplaceId)) ?? "")
          : "");
      if (name.length > 0 && marketplace.length > 0 && !blocked.has(name.toLowerCase())) {
        enabled.push({ marketplace, name });
      }
    }
  }

  return dedupeCursorEnabledPlugins(enabled);
}

function parseLocalPluginsStatePayload(raw: unknown): CursorEnabledPlugin[] | undefined {
  if (Array.isArray(raw)) {
    const out: CursorEnabledPlugin[] = [];
    for (const item of raw) {
      const rec = asRecord(item);
      if (rec === null || !isPluginEntryEnabled(rec)) continue;
      const name = typeof rec.name === "string" ? rec.name.trim() : "";
      const marketplace = typeof rec.marketplace === "string" ? rec.marketplace.trim() : "";
      if (name && marketplace) {
        out.push({ name, marketplace });
      }
    }
    return dedupeCursorEnabledPlugins(out);
  }

  const rec = asRecord(raw);
  if (rec === null) {
    return undefined;
  }

  if (Array.isArray(rec.plugins)) {
    return parseLocalPluginsStatePayload(rec.plugins);
  }

  const pluginsMap = asRecord(rec.plugins);
  if (pluginsMap !== null) {
    const out: CursorEnabledPlugin[] = [];
    for (const [key, value] of Object.entries(pluginsMap)) {
      const parsedKey = parsePluginCompositeKey(key);
      if (parsedKey !== undefined && isPluginEntryEnabled(value)) {
        out.push(parsedKey);
      }
    }
    return dedupeCursorEnabledPlugins(out);
  }

  const enabledMap = asRecord(rec.enabledPlugins);
  if (enabledMap !== null) {
    const out: CursorEnabledPlugin[] = [];
    for (const [key, value] of Object.entries(enabledMap)) {
      const parsedKey = parsePluginCompositeKey(key);
      if (parsedKey !== undefined && value === true) {
        out.push(parsedKey);
      }
    }
    return dedupeCursorEnabledPlugins(out);
  }

  return undefined;
}

function readLocalCursorEnabledPlugins(userHome: string): CursorEnabledPlugin[] {
  const pluginsBase = join(userHome, ".cursor", "plugins");

  // 1. Prefer explicit local plugin enablement state when present.
  const stateFiles = [
    join(pluginsBase, "installed_plugins.json"),
    join(pluginsBase, "enabled_plugins.json"),
    join(userHome, ".cursor", "cli-config.json"),
  ];
  for (const statePath of stateFiles) {
    if (!existsSync(statePath)) continue;
    try {
      const raw = JSON.parse(readFileSync(statePath, "utf8")) as unknown;
      const parsed = parseLocalPluginsStatePayload(raw);
      if (parsed !== undefined) {
        return parsed;
      }
    } catch {
      // Malformed state file is ignored; fall through cleanly.
    }
  }

  // 2. Fallback: discover complete cached plugins under ~/.cursor/plugins/cache/<marketplace>/<name>/<ver>/.cache-complete.
  const cacheDir = safeRealpath(join(pluginsBase, "cache"));
  if (cacheDir === undefined) {
    return [];
  }

  const discovered: CursorEnabledPlugin[] = [];
  for (const marketEntry of safeReadDirEntries(cacheDir) ?? []) {
    if (marketEntry.name.startsWith(".") || marketEntry.isFile()) continue;
    const marketDir = safeRealpath(join(cacheDir, marketEntry.name));
    if (marketDir === undefined || !marketDir.startsWith(`${cacheDir}${sep}`)) continue;

    for (const pluginEntry of safeReadDirEntries(marketDir) ?? []) {
      if (pluginEntry.name.startsWith(".") || pluginEntry.isFile()) continue;
      const pluginDir = safeRealpath(join(marketDir, pluginEntry.name));
      if (pluginDir === undefined || !pluginDir.startsWith(`${marketDir}${sep}`)) continue;

      const hasCompleteVersion = (safeReadDirEntries(pluginDir) ?? []).some((verEntry) => {
        if (verEntry.name.startsWith(".") || !verEntry.isDirectory()) return false;
        const verDir = safeRealpath(join(pluginDir, verEntry.name));
        if (verDir === undefined || !verDir.startsWith(`${pluginDir}${sep}`)) return false;
        const complete = safeStat(join(verDir, ".cache-complete"));
        const disabled = safeStat(join(verDir, ".disabled"));
        return complete?.isFile() === true && disabled === undefined;
      });
      if (hasCompleteVersion) {
        discovered.push({
          marketplace: marketEntry.name,
          name: pluginEntry.name,
        });
      }
    }
  }
  return dedupeCursorEnabledPlugins(discovered);
}

export interface ReadCursorEnabledPluginsOptions {
  readonly userHome: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly cursorAuthPath?: string;
  readonly apiEndpoint?: string;
  readonly exchangeEndpoint?: string;
  readonly fetchFn?: typeof fetch;
  readonly timeoutMs?: number;
}

/**
 * Default production enabled-plugins reader for Cursor / Grok Build:
 * 1. Queries Cursor's `GetEffectiveUserPlugins` API (3s timeout) when credentials are available.
 * 2. Falls back safely to local `~/.cursor/plugins/installed_plugins.json` (or `cli-config.json`)
 *    and complete `~/.cursor/plugins/cache/` entries when offline or unauthenticated.
 */
export async function readCursorEnabledPlugins(
  options: ReadCursorEnabledPluginsOptions,
): Promise<CursorEnabledPlugin[]> {
  const env = options.env ?? process.env;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? CURSOR_PLUGINS_TIMEOUT_MS;

  const endpoint = normalizeCursorEndpoint(
    options.apiEndpoint?.trim() ||
      env.CURSOR_API_ENDPOINT?.trim() ||
      DEFAULT_CURSOR_PLUGINS_API_ENDPOINT,
  );
  const exchangeEndpoint = normalizeCursorEndpoint(
    options.exchangeEndpoint?.trim() || DEFAULT_CURSOR_PLUGINS_API_ENDPOINT,
  );

  let token = env.CURSOR_AUTH_TOKEN?.trim() || undefined;
  let apiKey = env.CURSOR_API_KEY?.trim() || undefined;

  if (token === undefined && apiKey === undefined && options.cursorAuthPath !== undefined) {
    try {
      const store = new CursorFileCredentialStore(options.cursorAuthPath, {
        diskSpaceCheck: false,
      });
      const credential = await resolveCursorCredential({ store, processEnv: env });
      if (credential !== null) {
        apiKey = credential.apiKey;
      }
    } catch {
      // Ignore credential read errors; fall back to local cache state.
    }
  }

  const canCallApi = token !== undefined || (apiKey !== undefined && endpoint === exchangeEndpoint);

  if (canCallApi) {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);
    try {
      if (token === undefined && apiKey !== undefined) {
        const exchangeRes = await fetchFn(`${exchangeEndpoint}/auth/exchange_user_api_key`, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${apiKey}`,
          },
          body: "{}",
          signal: controller.signal,
        });
        if (!exchangeRes.ok) {
          throw new Error(`HTTP ${exchangeRes.status}`);
        }
        const exchanged = asRecord((await exchangeRes.json()) as unknown);
        const accessToken =
          typeof exchanged?.accessToken === "string" ? exchanged.accessToken.trim() : "";
        if (!accessToken) {
          throw new Error("Empty accessToken");
        }
        token = accessToken;
      }

      const pluginsRes = await fetchFn(
        `${endpoint}/aiserver.v1.DashboardService/GetEffectiveUserPlugins`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            authorization: `Bearer ${token}`,
            "connect-protocol-version": "1",
          },
          body: JSON.stringify({
            supportsBackendContent: true,
            excludeConfiguredVariables: true,
          }),
          signal: controller.signal,
        },
      );
      if (!pluginsRes.ok) {
        throw new Error(`HTTP ${pluginsRes.status}`);
      }
      return parseCursorEffectiveUserPluginsResponse((await pluginsRes.json()) as unknown);
    } catch {
      // Offline, timeout, or API failure -> fall back to local plugin state/cache below.
    } finally {
      clearTimeout(timer);
    }
  }

  try {
    return readLocalCursorEnabledPlugins(options.userHome);
  } catch {
    return [];
  }
}

interface CursorSkillScanBudget {
  remainingEntries: number;
  remainingStats: number;
  remainingBytes: number;
  exhausted: boolean;
}

interface CursorPluginContext {
  readonly name: string;
  readonly directory: string;
  readonly explicitOnly: boolean;
  readonly single: boolean;
}

interface CursorSkillRoot {
  readonly directory: string;
  readonly scope: HarnessSkillScope;
  readonly plugin?: CursorPluginContext;
}

function safeRealpath(target: string): string | undefined {
  try {
    return realpathSync(target);
  } catch {
    return undefined;
  }
}

function safeStat(target: string): Stats | undefined {
  try {
    return statSync(target);
  } catch {
    return undefined;
  }
}

function safeReadDirEntries(target: string): Dirent[] | undefined {
  try {
    return readdirSync(target, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  } catch {
    return undefined;
  }
}

function resolveCursorProjectSkillDirectories(cwd: string, userHome: string): readonly string[] {
  const start = safeRealpath(cwd) ?? resolve(cwd);
  const resolvedUserHome = safeRealpath(userHome) ?? resolve(userHome);

  const ancestors: string[] = [];
  let current = start;
  while (true) {
    ancestors.push(current);
    if (existsSync(join(current, ".git"))) {
      // Keep $HOME skills scoped as "user" when $HOME itself is a dotfiles repo.
      return ancestors.filter((directory, index) => index === 0 || directory !== resolvedUserHome);
    }
    const parent = dirname(current);
    if (parent === current) {
      return [start];
    }
    current = parent;
  }
}

function readCursorPluginSkillPaths(pluginDirectory: string): readonly string[] {
  for (const manifestRel of [
    ".cursor-plugin/plugin.json",
    ".claude-plugin/plugin.json",
    "plugin.json",
  ]) {
    const filePath = join(pluginDirectory, manifestRel);
    const info = safeStat(filePath);
    if (info === undefined) {
      continue;
    }
    if (!info.isFile() || info.size > CURSOR_MAX_SKILL_BYTES) {
      return [];
    }
    const resolved = safeRealpath(filePath);
    if (resolved === undefined || !resolved.startsWith(`${pluginDirectory}${sep}`)) {
      return [];
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
    } catch {
      return [];
    }
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      return [];
    }
    const skillsField = (parsed as Record<string, unknown>).skills;
    if (skillsField === undefined) {
      break;
    }
    const rawEntries =
      typeof skillsField === "string"
        ? [skillsField]
        : Array.isArray(skillsField)
          ? skillsField.filter((entry): entry is string => typeof entry === "string")
          : [];
    return rawEntries.filter(
      (entry) => !entry.includes("..") && !entry.includes("://") && !isAbsolute(entry),
    );
  }
  return ["SKILL.md", "skills"];
}

function resolveCursorPluginSkillRoots(
  userHome: string,
  enabledPlugins: readonly CursorEnabledPlugin[],
): CursorSkillRoot[] {
  const base = join(userHome, ".cursor", "plugins");
  const plugins: Array<{
    readonly name: string;
    readonly directory: string;
    readonly explicitOnly: boolean;
  }> = [];

  const localDir = safeRealpath(join(base, "local"));
  if (localDir !== undefined) {
    for (const entry of safeReadDirEntries(localDir) ?? []) {
      if (entry.name.startsWith(".") || entry.isFile()) {
        continue;
      }
      const directory = safeRealpath(join(localDir, entry.name));
      if (directory?.startsWith(`${localDir}${sep}`)) {
        plugins.push({ name: entry.name, directory, explicitOnly: false });
      }
    }
  }

  const cacheDir = safeRealpath(join(base, "cache"));
  if (cacheDir !== undefined && enabledPlugins.length > 0) {
    const segment = (raw: string) => raw.replace(/[^a-zA-Z0-9_-]/g, "_");
    for (const { name, marketplace } of enabledPlugins) {
      const parent = join(cacheDir, segment(marketplace), segment(name));
      const versions = safeReadDirEntries(parent);
      let latest: { directory: string; time: number } | undefined;
      for (const version of versions ?? []) {
        if (!version.isDirectory()) {
          continue;
        }
        const directory = safeRealpath(join(parent, version.name));
        if (directory === undefined || !directory.startsWith(`${cacheDir}${sep}`)) {
          continue;
        }
        const marker = safeStat(join(directory, ".cache-complete"));
        if (marker === undefined || !marker.isFile()) {
          continue;
        }
        const time = marker.mtimeMs;
        if (latest === undefined || time > latest.time) {
          latest = { directory, time };
        }
      }
      if (latest !== undefined) {
        plugins.push({
          name,
          directory: latest.directory,
          explicitOnly: marketplace !== CURSOR_PUBLIC_MARKETPLACE,
        });
      }
    }
  }

  const roots: CursorSkillRoot[] = [];
  let remaining = CURSOR_MAX_SCAN_ENTRIES;
  for (const plugin of plugins) {
    const skillPaths = readCursorPluginSkillPaths(plugin.directory);
    for (const entry of new Set(skillPaths)) {
      if (remaining === 0) return roots;
      remaining -= 1;
      const target = join(plugin.directory, entry);
      const single = basename(target) === "SKILL.md";
      const info = safeStat(target);
      if (info === undefined || (single ? !info.isFile() : !info.isDirectory())) {
        continue;
      }
      roots.push({
        directory: single ? dirname(target) : target,
        scope: "user",
        plugin: { ...plugin, single },
      });
    }
  }
  return roots;
}

function scanCursorSkillsInRoot(
  root: CursorSkillRoot,
  budget: CursorSkillScanBudget,
  scannedRoots: Set<string>,
): HarnessSkillEntry[] {
  const skills: HarnessSkillEntry[] = [];
  if (budget.exhausted) return skills;

  const rootDirectory = safeRealpath(root.directory);
  if (rootDirectory === undefined) return skills;

  const plugin = root.plugin;
  if (
    plugin !== undefined &&
    rootDirectory !== plugin.directory &&
    !rootDirectory.startsWith(`${plugin.directory}${sep}`)
  ) {
    return skills;
  }

  const scanKey = plugin?.single ? join(rootDirectory, "SKILL.md") : rootDirectory;
  if (scannedRoots.has(scanKey)) return skills;
  scannedRoots.add(scanKey);

  const visitedDirectories = new Set<string>();

  const visit = (directory: string, depth: number, knownRealPath?: string): void => {
    if (budget.exhausted) return;
    const resolvedDirectory = knownRealPath ?? safeRealpath(directory);
    if (resolvedDirectory === undefined || visitedDirectories.has(resolvedDirectory)) {
      return;
    }
    visitedDirectories.add(resolvedDirectory);

    const insideRoot =
      resolvedDirectory === rootDirectory || resolvedDirectory.startsWith(`${rootDirectory}${sep}`);

    if (budget.remainingStats === 0) {
      budget.exhausted = true;
      return;
    }
    budget.remainingStats -= 1;

    const skillPath = join(directory, "SKILL.md");
    const isPluginRoot = plugin !== undefined && resolvedDirectory === plugin.directory;
    const skillInfo = isPluginRoot && !plugin.single ? undefined : safeStat(skillPath);

    if (skillInfo?.isFile()) {
      if (plugin !== undefined) {
        const realSkill = safeRealpath(skillPath);
        if (realSkill === undefined || !realSkill.startsWith(`${plugin.directory}${sep}`)) {
          return;
        }
      }

      let parsed: ParsedSkillFrontmatter | undefined =
        plugin !== undefined
          ? undefined
          : { description: "", userInvocable: true, disableModelInvocation: false };
      if (skillInfo.size <= CURSOR_MAX_SKILL_BYTES && skillInfo.size <= budget.remainingBytes) {
        try {
          const contents = readFileSync(skillPath, "utf8");
          budget.remainingBytes -= skillInfo.size;
          parsed = parseSkillFrontmatter(contents);
        } catch {
          // Unreadable SKILL.md falls back to default or skips for plugin.
        }
      }

      if (parsed?.userInvocable) {
        const cliVisible =
          parsed.surfaces === undefined ||
          parsed.surfaces.length === 0 ||
          parsed.surfaces.some((s) => s.trim().toLowerCase() === "cli");
        if (cliVisible) {
          const folder = isPluginRoot ? plugin.name : basename(directory).trim();
          const name =
            plugin !== undefined
              ? (parsed.name ?? folder)
                  .toLowerCase()
                  .replace(/\s+/g, "-")
                  .replace(/[^a-z0-9.-]/g, "")
              : folder;
          if (name.length > 0) {
            skills.push({
              name,
              ...(parsed.name !== undefined && parsed.name !== name
                ? { displayName: parsed.name }
                : {}),
              description: parsed.description,
              scope: root.scope,
              path: skillPath,
              userInvocationOnly: parsed.disableModelInvocation || plugin?.explicitOnly === true,
            });
          }
        }
      }
    }

    if (
      !insideRoot ||
      (plugin !== undefined && (plugin.single || depth > 0 || skillInfo?.isFile() === true))
    ) {
      return;
    }

    const entries = safeReadDirEntries(directory);
    if (entries === undefined) {
      return;
    }

    for (const entry of entries) {
      if (entry.name === "node_modules") continue;
      if (budget.remainingStats === 0) {
        budget.exhausted = true;
        return;
      }
      budget.remainingStats -= 1;
      if (entry.isFile()) continue;

      const child = join(directory, entry.name);
      const isDir =
        entry.isDirectory() || (entry.isSymbolicLink() && safeStat(child)?.isDirectory() === true);
      if (!isDir) continue;
      if (depth >= CURSOR_MAX_SKILL_DEPTH) continue;
      if (budget.remainingEntries === 0) {
        budget.exhausted = true;
        return;
      }
      budget.remainingEntries -= 1;

      const knownChildPath = entry.isDirectory() ? join(resolvedDirectory, entry.name) : undefined;
      visit(child, depth + 1, knownChildPath);
    }
  };

  visit(rootDirectory, 0, rootDirectory);
  return skills;
}

export class HarnessSkillDiscoveryService {
  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly getHomeDir: () => string;
  private readonly hasCustomHomeDir: boolean;
  private readonly claudeManagedDirs?: readonly string[];
  private readonly codexAdapter?: CodexSkillsLister;
  private readonly listCodexSkillsFn?: (cwd: string) => Promise<readonly Record<string, unknown>[]>;
  private readonly listCursorEnabledPluginsFn?: () => Promise<readonly CursorEnabledPlugin[]>;
  private readonly cursorAuthPath?: string;
  private readonly cursorApiEndpoint?: string;
  private readonly cursorExchangeEndpoint?: string;
  private readonly cursorPluginsFetchFn?: typeof fetch;
  private readonly cursorPluginsTimeoutMs?: number;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, CachedSkillList>();

  constructor(options: HarnessSkillDiscoveryOptions = {}) {
    this.getEnv = options.getEnv ?? (() => process.env);
    this.getHomeDir = options.getHomeDir ?? homedir;
    this.hasCustomHomeDir = options.getHomeDir !== undefined;
    if (options.claudeManagedDirs !== undefined) {
      this.claudeManagedDirs = options.claudeManagedDirs;
    }
    if (options.codexAdapter !== undefined) {
      this.codexAdapter = options.codexAdapter;
    }
    if (options.listCodexSkills !== undefined) {
      this.listCodexSkillsFn = options.listCodexSkills;
    }
    if (options.listCursorEnabledPlugins !== undefined) {
      this.listCursorEnabledPluginsFn = options.listCursorEnabledPlugins;
    }
    if (options.cursorAuthPath !== undefined) {
      this.cursorAuthPath = options.cursorAuthPath;
    }
    if (options.cursorApiEndpoint !== undefined) {
      this.cursorApiEndpoint = options.cursorApiEndpoint;
    }
    if (options.cursorExchangeEndpoint !== undefined) {
      this.cursorExchangeEndpoint = options.cursorExchangeEndpoint;
    }
    if (options.cursorPluginsFetchFn !== undefined) {
      this.cursorPluginsFetchFn = options.cursorPluginsFetchFn;
    }
    if (options.cursorPluginsTimeoutMs !== undefined) {
      this.cursorPluginsTimeoutMs = options.cursorPluginsTimeoutMs;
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
        return this.discoverCursorSkills(cwd);
    }
  }

  private async discoverCursorSkills(cwd: string): Promise<HarnessSkillEntry[]> {
    const env = this.getEnv();
    const userHome = this.hasCustomHomeDir
      ? this.getHomeDir()
      : env.HOME?.trim() || env.USERPROFILE?.trim() || this.getHomeDir();
    let enabledPlugins: readonly CursorEnabledPlugin[] = [];
    if (this.listCursorEnabledPluginsFn !== undefined) {
      try {
        enabledPlugins = await this.listCursorEnabledPluginsFn();
      } catch {
        enabledPlugins = [];
      }
    } else {
      enabledPlugins = await readCursorEnabledPlugins({
        userHome,
        env,
        ...(this.cursorAuthPath !== undefined ? { cursorAuthPath: this.cursorAuthPath } : {}),
        ...(this.cursorApiEndpoint !== undefined ? { apiEndpoint: this.cursorApiEndpoint } : {}),
        ...(this.cursorExchangeEndpoint !== undefined
          ? { exchangeEndpoint: this.cursorExchangeEndpoint }
          : {}),
        ...(this.cursorPluginsFetchFn !== undefined ? { fetchFn: this.cursorPluginsFetchFn } : {}),
        ...(this.cursorPluginsTimeoutMs !== undefined
          ? { timeoutMs: this.cursorPluginsTimeoutMs }
          : {}),
      });
    }

    const rootsBelow = (base: string, scope: HarnessSkillScope): CursorSkillRoot[] => [
      { directory: join(base, ".cursor", "skills"), scope },
      { directory: join(base, ".agents", "skills"), scope },
      { directory: join(base, ".codex", "skills"), scope },
      { directory: join(base, ".claude", "skills"), scope },
    ];

    const projectDirectories = resolveCursorProjectSkillDirectories(cwd, userHome);
    const roots: CursorSkillRoot[] = [
      ...projectDirectories.flatMap((dir) => rootsBelow(dir, "project")),
      ...rootsBelow(userHome, "user"),
      { directory: join(userHome, ".cursor", "skills-cursor"), scope: "user" },
      ...resolveCursorPluginSkillRoots(userHome, enabledPlugins),
    ];

    const skillsByName = new Map<string, HarnessSkillEntry>();
    const budget: CursorSkillScanBudget = {
      remainingEntries: CURSOR_MAX_SCAN_ENTRIES,
      remainingStats: CURSOR_MAX_SCAN_STATS,
      remainingBytes: CURSOR_MAX_SCAN_BYTES,
      exhausted: false,
    };
    const scannedRoots = new Set<string>();

    for (const root of roots) {
      if (budget.exhausted) break;
      for (const skill of scanCursorSkillsInRoot(root, budget, scannedRoots)) {
        if (!skillsByName.has(skill.name)) {
          skillsByName.set(skill.name, skill);
        }
      }
    }

    return [...skillsByName.values()].sort((a, b) => a.name.localeCompare(b.name));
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
