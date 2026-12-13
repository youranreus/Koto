import { randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { dirname, join } from "node:path";
import {
  type MindProviderApiKeyStatus,
  type MindSettingSource,
  type MindSettings,
  type MindSettingsUpdateParams,
  mindSettingsSchema,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";

export const HERMES_MANAGED_LOCKED_KEYS = [
  "gateway.allow_all_users",
  "gateway.auto_multiplex_migration",
  "gateway.profile_routes",
  "webapp.*",
  "dashboard.*",
  "platforms.*",
  "plugins.auto_apply",
  "plugins.disabled",
  "kanban.dispatch_in_gateway",
  "kanban.auto_decompose",
  "kanban.review_dispatch",
  "kanban.notify_in_gateway",
  "security.allow_lazy_installs",
  "security.redact_secrets",
  "security.protected_instruction_files",
  "updates.check",
  "mcp_servers.koto_hub",
] as const;

const MANAGED_KEY_PREFIXES = [
  "gateway.",
  "webapp.",
  "dashboard.",
  "platforms.",
  "plugins.",
  "kanban.",
  "security.",
  "updates.",
  "mcp_servers.koto_hub.",
] as const;

const MANAGED_KEY_EXACT = new Set([
  "gateway",
  "webapp",
  "dashboard",
  "platforms",
  "plugins",
  "kanban",
  "security",
  "updates",
  "mcp_servers.koto_hub",
]);

const PROVIDER_TO_ENV_KEY: Readonly<Record<string, string>> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  google: "GOOGLE_API_KEY",
  gemini: "GOOGLE_API_KEY",
  nous: "NOUS_API_KEY",
  xai: "XAI_API_KEY",
  mistral: "MISTRAL_API_KEY",
  groq: "GROQ_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
};

const ENV_KEY_TO_PROVIDER: Readonly<Record<string, string>> = {
  ANTHROPIC_API_KEY: "anthropic",
  OPENAI_API_KEY: "openai",
  OPENROUTER_API_KEY: "openrouter",
  GOOGLE_API_KEY: "google",
  NOUS_API_KEY: "nous",
  XAI_API_KEY: "xai",
  MISTRAL_API_KEY: "mistral",
  GROQ_API_KEY: "groq",
  DEEPSEEK_API_KEY: "deepseek",
};

interface SeedState {
  displayName?: string;
  seededAt?: string;
  envSeededKeys: string[];
  userModifiedKeys: string[];
  updatedAt?: string;
}

interface ParsedUserYaml {
  model?: string;
  provider?: string;
  reasoningEffort?: string;
  modelOtherLines: string[];
  agentOtherLines: string[];
  otherLines: string[];
}

export function assertUserConfigurableKey(key: string): void {
  const normalized = key.trim().toLowerCase();
  if (
    MANAGED_KEY_EXACT.has(normalized) ||
    MANAGED_KEY_PREFIXES.some((prefix) => normalized.startsWith(prefix))
  ) {
    throw new KotoTransportError(
      createKotoError(
        "forbidden",
        `Setting "${key}" is locked by read-only HERMES_MANAGED_DIR and cannot be modified`,
        false,
        { key },
      ),
    );
  }
}

export function maskApiKey(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return "";
  }
  if (trimmed.length <= 8) {
    return "****";
  }
  return `${trimmed.slice(0, 4)}****${trimmed.slice(-4)}`;
}

export function envKeyForProvider(provider: string): string {
  const normalized = provider.trim().toLowerCase();
  const mapped = PROVIDER_TO_ENV_KEY[normalized];
  if (mapped !== undefined) {
    return mapped;
  }
  const safe = normalized.replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return safe.length > 0 ? `${safe.toUpperCase()}_API_KEY` : "OPENAI_API_KEY";
}

function fsyncDirectory(dirPath: string): void {
  let dirFd: number | null = null;
  try {
    dirFd = openSync(dirPath, "r");
    fsyncSync(dirFd);
  } catch {
    // Best-effort on filesystems that do not support directory fsync
  } finally {
    if (dirFd !== null) {
      try {
        closeSync(dirFd);
      } catch {
        // ignore
      }
    }
  }
}

export function atomicWriteFile(filePath: string, content: string, mode: number): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const tmpPath = `${filePath}.tmp.${process.pid}.${randomBytes(6).toString("hex")}`;
  let fd: number | null = null;
  let renamed = false;
  try {
    fd = openSync(tmpPath, "wx", mode);
    writeSync(fd, content, 0, "utf8");
    fsyncSync(fd);
    closeSync(fd);
    fd = null;
    chmodSync(tmpPath, mode);
    renameSync(tmpPath, filePath);
    renamed = true;
    fsyncDirectory(dir);
  } catch (err) {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // ignore close error during cleanup
      }
    }
    if (!renamed) {
      try {
        unlinkSync(tmpPath);
      } catch {
        // ignore unlink error during cleanup
      }
    }
    throw err;
  }
}

function unescapeDoubleQuotedDotEnv(raw: string): string {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed === "string") {
      return parsed;
    }
  } catch {
    // Fallback for non-JSON dotenv escape sequences
  }
  return raw
    .slice(1, -1)
    .replace(/\\n/g, "\n")
    .replace(/\\r/g, "\r")
    .replace(/\\t/g, "\t")
    .replace(/\\"/g, '"')
    .replace(/\\\\/g, "\\");
}

function parseDotEnv(content: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith("#")) {
      continue;
    }
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) {
      continue;
    }
    const key = line.slice(0, eqIndex).trim();
    let val = line.slice(eqIndex + 1).trim();
    if (val.startsWith('"') && val.endsWith('"') && val.length >= 2) {
      val = unescapeDoubleQuotedDotEnv(val);
    } else if (val.startsWith("'") && val.endsWith("'") && val.length >= 2) {
      val = val.slice(1, -1);
    }
    if (key.length > 0) {
      map.set(key, val);
    }
  }
  return map;
}

function serializeDotEnv(entries: Map<string, string>): string {
  const lines: string[] = [];
  const sortedKeys = [...entries.keys()].sort();
  for (const key of sortedKeys) {
    const value = entries.get(key);
    if (value === undefined || value.length === 0) {
      continue;
    }
    const needsQuotes = /[\s#"'\\\r\n]/.test(value);
    const escaped = needsQuotes ? JSON.stringify(value) : value;
    lines.push(`${key}=${escaped}`);
  }
  return lines.length > 0 ? `${lines.join("\n")}\n` : "";
}

function stripUnquotedInlineComment(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return "";
  }
  if (trimmed.startsWith('"')) {
    let escaped = false;
    for (let i = 1; i < trimmed.length; i += 1) {
      const ch = trimmed[i];
      if (escaped) {
        escaped = false;
        continue;
      }
      if (ch === "\\") {
        escaped = true;
        continue;
      }
      if (ch === '"') {
        return trimmed.slice(0, i + 1);
      }
    }
    return trimmed;
  }
  if (trimmed.startsWith("'")) {
    for (let i = 1; i < trimmed.length; i += 1) {
      if (trimmed[i] === "'") {
        if (trimmed[i + 1] === "'") {
          i += 1;
          continue;
        }
        return trimmed.slice(0, i + 1);
      }
    }
    return trimmed;
  }
  const commentIdx = trimmed.search(/\s+#/);
  return commentIdx >= 0 ? trimmed.slice(0, commentIdx).trim() : trimmed;
}

function unquoteYamlScalar(raw: string): string {
  const cleaned = stripUnquotedInlineComment(raw);
  if (cleaned.length >= 2 && cleaned.startsWith('"') && cleaned.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(cleaned);
      if (typeof parsed === "string") {
        return parsed;
      }
    } catch {
      return cleaned.slice(1, -1);
    }
  }
  if (cleaned.length >= 2 && cleaned.startsWith("'") && cleaned.endsWith("'")) {
    return cleaned.slice(1, -1).replace(/''/g, "'");
  }
  return cleaned;
}

function parseUserConfigYaml(content: string): ParsedUserYaml {
  const result: ParsedUserYaml = { modelOtherLines: [], agentOtherLines: [], otherLines: [] };
  const lines = content.split(/\r?\n/);
  let currentBlock: "none" | "model" | "agent" = "none";
  let blockSubIndent: number | null = null;
  let legacyModelReasoningEffort: string | undefined;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0) {
      if (currentBlock === "none") {
        result.otherLines.push(rawLine);
      }
      continue;
    }
    const indent = rawLine.length - rawLine.trimStart().length;
    if (indent === 0) {
      if (trimmed.startsWith("#")) {
        currentBlock = "none";
        blockSubIndent = null;
        result.otherLines.push(rawLine);
        continue;
      }
      const colonIdx = trimmed.indexOf(":");
      const topKey = colonIdx > 0 ? trimmed.slice(0, colonIdx).trim() : "";
      if (topKey === "model") {
        currentBlock = "model";
        blockSubIndent = null;
        const rawInline = trimmed.slice(colonIdx + 1).trim();
        if (rawInline.length > 0 && !rawInline.startsWith("#")) {
          const scalar = unquoteYamlScalar(rawInline);
          if (scalar.length > 0) {
            result.model = scalar;
          }
        }
        continue;
      }
      if (topKey === "agent") {
        currentBlock = "agent";
        blockSubIndent = null;
        continue;
      }
      currentBlock = "none";
      blockSubIndent = null;
      result.otherLines.push(rawLine);
      continue;
    }

    if (currentBlock === "model") {
      if (trimmed.startsWith("#")) {
        result.modelOtherLines.push(rawLine);
        continue;
      }
      if (blockSubIndent === null) {
        blockSubIndent = indent;
      }
      if (indent > blockSubIndent) {
        // Nested item under an unknown sub-key inside model:
        result.modelOtherLines.push(rawLine);
        continue;
      }
      const colonIdx = trimmed.indexOf(":");
      if (colonIdx > 0) {
        const subKey = trimmed.slice(0, colonIdx).trim();
        const subVal = unquoteYamlScalar(trimmed.slice(colonIdx + 1));
        if (subKey === "default") {
          if (subVal.length > 0) {
            result.model = subVal;
          }
          continue;
        }
        if (subKey === "provider") {
          if (subVal.length > 0) {
            result.provider = subVal;
          }
          continue;
        }
        if (subKey === "reasoning_effort") {
          // Legacy Koto placement: read as fallback if agent.reasoning_effort is absent,
          // and migrate out of model: into agent.reasoning_effort on next write.
          if (subVal.length > 0) {
            legacyModelReasoningEffort = subVal;
          }
          continue;
        }
      }
      result.modelOtherLines.push(rawLine);
      continue;
    }

    if (currentBlock === "agent") {
      if (trimmed.startsWith("#")) {
        result.agentOtherLines.push(rawLine);
        continue;
      }
      if (blockSubIndent === null) {
        blockSubIndent = indent;
      }
      if (indent > blockSubIndent) {
        result.agentOtherLines.push(rawLine);
        continue;
      }
      const colonIdx = trimmed.indexOf(":");
      if (colonIdx > 0) {
        const subKey = trimmed.slice(0, colonIdx).trim();
        const subVal = unquoteYamlScalar(trimmed.slice(colonIdx + 1));
        if (subKey === "reasoning_effort") {
          if (subVal.length > 0) {
            result.reasoningEffort = subVal;
          }
          continue;
        }
      }
      result.agentOtherLines.push(rawLine);
      continue;
    }

    result.otherLines.push(rawLine);
  }

  if (result.reasoningEffort === undefined && legacyModelReasoningEffort !== undefined) {
    result.reasoningEffort = legacyModelReasoningEffort;
  }

  return result;
}

function serializeUserConfigYaml(parsed: ParsedUserYaml): string {
  const out: string[] = [];
  const hasModelFields =
    (parsed.model !== undefined && parsed.model.length > 0) ||
    (parsed.provider !== undefined && parsed.provider.length > 0) ||
    parsed.modelOtherLines.length > 0;

  if (hasModelFields) {
    out.push("model:");
    if (parsed.model !== undefined && parsed.model.length > 0) {
      out.push(`  default: ${JSON.stringify(parsed.model)}`);
    }
    if (parsed.provider !== undefined && parsed.provider.length > 0) {
      out.push(`  provider: ${JSON.stringify(parsed.provider)}`);
    }
    for (const extraLine of parsed.modelOtherLines) {
      out.push(extraLine);
    }
  }

  // Hermes v1.0.0 stores reasoning effort under `agent.reasoning_effort`.
  const hasAgentFields =
    (parsed.reasoningEffort !== undefined && parsed.reasoningEffort.length > 0) ||
    parsed.agentOtherLines.length > 0;
  if (hasAgentFields) {
    if (out.length > 0) {
      out.push("");
    }
    out.push("agent:");
    if (parsed.reasoningEffort !== undefined && parsed.reasoningEffort.length > 0) {
      out.push(`  reasoning_effort: ${JSON.stringify(parsed.reasoningEffort)}`);
    }
    for (const extraLine of parsed.agentOtherLines) {
      out.push(extraLine);
    }
  }

  const trimmedOther = parsed.otherLines.join("\n").trim();
  if (trimmedOther.length > 0) {
    if (out.length > 0) {
      out.push("");
    }
    out.push(trimmedOther);
  }

  return out.length > 0 ? `${out.join("\n")}\n` : "";
}

export interface HermesConfigStoreOptions {
  readonly hermesHome: string;
  readonly now?: () => number;
}

export interface SeedFromEnvResult {
  readonly seeded: boolean;
  readonly appliedFields: readonly string[];
}

export class HermesConfigStore {
  readonly hermesHome: string;
  private readonly now: () => number;

  constructor(options: HermesConfigStoreOptions) {
    this.hermesHome = options.hermesHome;
    this.now = options.now ?? (() => Date.now());
  }

  get configYamlPath(): string {
    return join(this.hermesHome, "config.yaml");
  }

  get dotEnvPath(): string {
    return join(this.hermesHome, ".env");
  }

  get soulPath(): string {
    return join(this.hermesHome, "SOUL.md");
  }

  get seedStatePath(): string {
    return join(this.hermesHome, ".koto-seed-state.json");
  }

  ensureHomeDirectory(): void {
    mkdirSync(this.hermesHome, { recursive: true, mode: 0o700 });
    try {
      chmodSync(this.hermesHome, 0o700);
    } catch {
      // Best-effort permission hardening
    }
  }

  /**
   * First-boot environment seed injection into persistent HERMES_HOME.
   * Never overwrites values that already exist in HERMES_HOME or were modified by the user.
   */
  applyFirstBootEnvSeed(env: Readonly<Record<string, string | undefined>>): SeedFromEnvResult {
    this.ensureHomeDirectory();

    const state = this.readSeedState();
    const userModified = new Set(state.userModifiedKeys);
    const envSeeded = new Set(state.envSeededKeys);
    const appliedFields: string[] = [];

    const yaml = this.readUserYaml();
    const dotEnv = this.readDotEnv();
    let yamlDirty = false;
    let envDirty = false;

    // Seed model & provider ONLY if not already persisted in config.yaml and not user-modified.
    const envProvider = (env.KOTO_MIND_PROVIDER ?? env.HERMES_PROVIDER)?.trim();
    if (
      envProvider !== undefined &&
      envProvider.length > 0 &&
      yaml.provider === undefined &&
      !userModified.has("provider")
    ) {
      yaml.provider = envProvider;
      yamlDirty = true;
      envSeeded.add("provider");
      appliedFields.push("provider");
    }

    const envModel = (env.KOTO_MIND_MODEL ?? env.HERMES_MODEL)?.trim();
    if (
      envModel !== undefined &&
      envModel.length > 0 &&
      yaml.model === undefined &&
      !userModified.has("model")
    ) {
      yaml.model = envModel;
      yamlDirty = true;
      envSeeded.add("model");
      appliedFields.push("model");
    }

    const envReasoning = env.KOTO_MIND_REASONING_EFFORT?.trim();
    if (
      envReasoning !== undefined &&
      envReasoning.length > 0 &&
      yaml.reasoningEffort === undefined &&
      !userModified.has("reasoningEffort")
    ) {
      yaml.reasoningEffort = envReasoning;
      yamlDirty = true;
      envSeeded.add("reasoningEffort");
      appliedFields.push("reasoningEffort");
    }

    // Seed generic KOTO_MIND_API_KEY into the resolved provider's env var if not already persisted.
    const effectiveProvider = yaml.provider ?? envProvider ?? "anthropic";
    const genericApiKey = env.KOTO_MIND_API_KEY?.trim();
    if (genericApiKey !== undefined && genericApiKey.length > 0) {
      const targetEnvKey = envKeyForProvider(effectiveProvider);
      if (!dotEnv.has(targetEnvKey) && !userModified.has(`apiKey:${targetEnvKey}`)) {
        dotEnv.set(targetEnvKey, genericApiKey);
        envDirty = true;
        envSeeded.add(`apiKey:${targetEnvKey}`);
        appliedFields.push(targetEnvKey);
      }
    }

    // Seed provider-specific API keys if not already persisted in HERMES_HOME/.env.
    for (const envKey of Object.keys(ENV_KEY_TO_PROVIDER)) {
      const val = env[envKey]?.trim();
      if (
        val !== undefined &&
        val.length > 0 &&
        !dotEnv.has(envKey) &&
        !userModified.has(`apiKey:${envKey}`)
      ) {
        dotEnv.set(envKey, val);
        envDirty = true;
        envSeeded.add(`apiKey:${envKey}`);
        appliedFields.push(envKey);
      }
    }

    // Seed SOUL.md only if it does not already exist.
    const envSoul = env.KOTO_MIND_SOUL;
    if (
      typeof envSoul === "string" &&
      envSoul.length > 0 &&
      !existsSync(this.soulPath) &&
      !userModified.has("soulMarkdown")
    ) {
      atomicWriteFile(this.soulPath, envSoul, 0o600);
      envSeeded.add("soulMarkdown");
      appliedFields.push("soulMarkdown");
    }

    const nowIso = new Date(this.now()).toISOString();
    if (yamlDirty) {
      atomicWriteFile(this.configYamlPath, serializeUserConfigYaml(yaml), 0o600);
    }
    if (envDirty) {
      atomicWriteFile(this.dotEnvPath, serializeDotEnv(dotEnv), 0o600);
    }

    if (appliedFields.length > 0 || state.seededAt === undefined) {
      const nextState: SeedState = {
        seededAt: state.seededAt ?? nowIso,
        envSeededKeys: [...envSeeded].sort(),
        userModifiedKeys: [...userModified].sort(),
        updatedAt: appliedFields.length > 0 ? nowIso : (state.updatedAt ?? nowIso),
      };
      atomicWriteFile(this.seedStatePath, `${JSON.stringify(nextState, null, 2)}\n`, 0o600);
    }

    return {
      seeded: appliedFields.length > 0,
      appliedFields,
    };
  }

  getSettings(): MindSettings {
    const state = this.readSeedState();
    const userModified = new Set(state.userModifiedKeys);
    const envSeeded = new Set(state.envSeededKeys);
    const yaml = this.readUserYaml();
    const dotEnv = this.readDotEnv();
    const soulMarkdown = this.readSoulMarkdown();

    const provider = yaml.provider ?? this.inferProviderFromDotEnv(dotEnv) ?? "";
    const model = yaml.model ?? "";
    const primaryEnvKey = provider.length > 0 ? envKeyForProvider(provider) : "ANTHROPIC_API_KEY";
    const primaryRawKey = dotEnv.get(primaryEnvKey);

    const resolveKeySource = (envKey: string, hasValue: boolean): MindSettingSource => {
      if (!hasValue) {
        return "unset";
      }
      if (userModified.has(`apiKey:${envKey}`)) {
        return "user";
      }
      if (envSeeded.has(`apiKey:${envKey}`)) {
        return "env_seed";
      }
      return "user";
    };

    const providerKeys: MindProviderApiKeyStatus[] = [];
    const seenProviders = new Set<string>();
    for (const [envKey, prov] of Object.entries(ENV_KEY_TO_PROVIDER)) {
      if (seenProviders.has(prov)) {
        continue;
      }
      seenProviders.add(prov);
      const raw = dotEnv.get(envKey);
      const configured = raw !== undefined && raw.trim().length > 0;
      if (configured || prov === provider) {
        providerKeys.push({
          provider: prov,
          configured,
          ...(configured ? { maskedKey: maskApiKey(raw) } : {}),
          source: resolveKeySource(envKey, configured),
        });
      }
    }

    const apiKeyConfigured = primaryRawKey !== undefined && primaryRawKey.trim().length > 0;

    return mindSettingsSchema.parse({
      ...(state.displayName !== undefined ? { displayName: state.displayName } : {}),
      model,
      provider,
      ...(yaml.reasoningEffort !== undefined ? { reasoningEffort: yaml.reasoningEffort } : {}),
      apiKeyConfigured,
      ...(apiKeyConfigured ? { apiKeyMasked: maskApiKey(primaryRawKey) } : {}),
      apiKeySource: resolveKeySource(primaryEnvKey, apiKeyConfigured),
      providerKeys,
      soulMarkdown,
      managedProfile: "default",
      managedLockedKeys: [...HERMES_MANAGED_LOCKED_KEYS],
      updatedAt: state.updatedAt ?? state.seededAt ?? new Date(this.now()).toISOString(),
    });
  }

  updateSettings(params: MindSettingsUpdateParams): {
    readonly settings: MindSettings;
    readonly changedApiKeyEnvKey?: string;
    readonly changedApiKeyProvider?: string;
  } {
    this.ensureHomeDirectory();

    const state = this.readSeedState();
    const userModified = new Set(state.userModifiedKeys);
    const envSeeded = new Set(state.envSeededKeys);
    const yaml = this.readUserYaml();
    const dotEnv = this.readDotEnv();

    let yamlDirty = false;
    let envDirty = false;
    let changedApiKeyEnvKey: string | undefined;
    let changedApiKeyProvider: string | undefined;

    let nextDisplayName = state.displayName;
    if (params.displayName !== undefined) {
      const trimmed = params.displayName.trim();
      if (trimmed.length === 0) {
        nextDisplayName = undefined;
      } else {
        nextDisplayName = trimmed;
      }
      userModified.add("displayName");
      envSeeded.delete("displayName");
    }
    if (params.provider !== undefined) {
      yaml.provider = params.provider.trim();
      userModified.add("provider");
      envSeeded.delete("provider");
      yamlDirty = true;
    }

    if (params.model !== undefined) {
      yaml.model = params.model.trim();
      userModified.add("model");
      envSeeded.delete("model");
      yamlDirty = true;
    }

    if (params.reasoningEffort !== undefined) {
      const trimmed = params.reasoningEffort.trim();
      if (trimmed.length === 0) {
        delete yaml.reasoningEffort;
      } else {
        yaml.reasoningEffort = trimmed;
      }
      userModified.add("reasoningEffort");
      envSeeded.delete("reasoningEffort");
      yamlDirty = true;
    }

    if (params.apiKey !== undefined) {
      const targetProvider = params.apiKeyProvider?.trim() || yaml.provider?.trim() || "anthropic";
      const envKey = envKeyForProvider(targetProvider);
      const trimmedKey = params.apiKey.trim();
      if (trimmedKey.length === 0) {
        dotEnv.delete(envKey);
      } else {
        dotEnv.set(envKey, trimmedKey);
      }
      userModified.add(`apiKey:${envKey}`);
      envSeeded.delete(`apiKey:${envKey}`);
      envDirty = true;
      changedApiKeyEnvKey = envKey;
      changedApiKeyProvider = targetProvider;
    }

    if (params.soulMarkdown !== undefined) {
      atomicWriteFile(this.soulPath, params.soulMarkdown, 0o600);
      userModified.add("soulMarkdown");
      envSeeded.delete("soulMarkdown");
    }

    if (yamlDirty) {
      atomicWriteFile(this.configYamlPath, serializeUserConfigYaml(yaml), 0o600);
    }
    if (envDirty) {
      atomicWriteFile(this.dotEnvPath, serializeDotEnv(dotEnv), 0o600);
    }

    const nowIso = new Date(this.now()).toISOString();
    const nextState: SeedState = {
      ...(nextDisplayName !== undefined ? { displayName: nextDisplayName } : {}),
      seededAt: state.seededAt ?? nowIso,
      envSeededKeys: [...envSeeded].sort(),
      userModifiedKeys: [...userModified].sort(),
      updatedAt: nowIso,
    };
    atomicWriteFile(this.seedStatePath, `${JSON.stringify(nextState, null, 2)}\n`, 0o600);

    return {
      settings: this.getSettings(),
      ...(changedApiKeyEnvKey !== undefined ? { changedApiKeyEnvKey } : {}),
      ...(changedApiKeyProvider !== undefined ? { changedApiKeyProvider } : {}),
    };
  }

  private inferProviderFromDotEnv(dotEnv: Map<string, string>): string | undefined {
    for (const [envKey, provider] of Object.entries(ENV_KEY_TO_PROVIDER)) {
      const val = dotEnv.get(envKey);
      if (val !== undefined && val.trim().length > 0) {
        return provider;
      }
    }
    return undefined;
  }

  private readUserYaml(): ParsedUserYaml {
    if (!existsSync(this.configYamlPath)) {
      return { modelOtherLines: [], agentOtherLines: [], otherLines: [] };
    }
    return parseUserConfigYaml(readFileSync(this.configYamlPath, "utf8"));
  }

  private readDotEnv(): Map<string, string> {
    if (!existsSync(this.dotEnvPath)) {
      return new Map();
    }
    return parseDotEnv(readFileSync(this.dotEnvPath, "utf8"));
  }

  private readSoulMarkdown(): string {
    if (!existsSync(this.soulPath)) {
      return "";
    }
    return readFileSync(this.soulPath, "utf8");
  }

  private readSeedState(): SeedState {
    if (!existsSync(this.seedStatePath)) {
      return { envSeededKeys: [], userModifiedKeys: [] };
    }
    try {
      const parsed = JSON.parse(readFileSync(this.seedStatePath, "utf8")) as Partial<SeedState>;
      return {
        ...(typeof parsed.displayName === "string" && parsed.displayName.trim().length > 0
          ? { displayName: parsed.displayName.trim() }
          : {}),
        ...(typeof parsed.seededAt === "string" ? { seededAt: parsed.seededAt } : {}),
        envSeededKeys: Array.isArray(parsed.envSeededKeys)
          ? parsed.envSeededKeys.filter((v): v is string => typeof v === "string")
          : [],
        userModifiedKeys: Array.isArray(parsed.userModifiedKeys)
          ? parsed.userModifiedKeys.filter((v): v is string => typeof v === "string")
          : [],
        ...(typeof parsed.updatedAt === "string" ? { updatedAt: parsed.updatedAt } : {}),
      };
    } catch {
      return { envSeededKeys: [], userModifiedKeys: [] };
    }
  }
}
