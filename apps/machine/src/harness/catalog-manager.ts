import { existsSync, readFileSync } from "node:fs";
import {
  HARNESS_IDS,
  type HarnessCapabilities,
  type HarnessCatalogEntry,
  type HarnessCatalogSnapshot,
  type HarnessConfigRecord,
  type HarnessCustomModel,
  type HarnessId,
  type HarnessModelInfo,
  type HarnessThinkingOption,
  harnessCatalogEntrySchema,
  harnessCatalogSnapshotSchema,
} from "@koto/protocol";
import type { MachineHarnessConfigs } from "../config.ts";
import { type DiskSpaceCheckOptions, writeFileAtomic } from "../fs-atomic.ts";
import type { HarnessAdapter, HarnessProbeResult } from "./adapter.ts";
import { SubscriptionUsageCache } from "./subscription-usage.ts";

export const DEFAULT_HARNESS_PROBE_TIMEOUT_MS = 12_000;

const HARNESS_DISPLAY_NAMES: Readonly<Record<HarnessId, string>> = {
  antigravity: "Antigravity",
  codex: "Codex",
  claude: "Claude Code",
  cursor: "Grok Build",
  acp: "Custom ACP",
};

function createEmptyHarnessCapabilities(): HarnessCapabilities {
  return {
    resumeSession: false,
    loadSession: false,
    listSessions: false,
    cancelTurn: false,
    steerTurn: false,
    requestPermission: false,
    thinkingStream: false,
    planStream: false,
    diffStream: false,
    imageInput: false,
    embeddedContext: false,
    rewindCheckpoint: false,
  };
}

function mergeCustomModels(
  baseModels: readonly HarnessModelInfo[],
  customModels?: readonly HarnessCustomModel[],
): HarnessModelInfo[] {
  if (customModels === undefined || customModels.length === 0) {
    return [...baseModels];
  }
  const existingIds = new Set(baseModels.map((model) => model.id));
  const merged: HarnessModelInfo[] = [...baseModels];
  for (const custom of customModels) {
    if (existingIds.has(custom.id)) {
      continue;
    }
    existingIds.add(custom.id);
    merged.push({
      id: custom.id,
      name: custom.name ?? custom.id,
      supportedThinkingLevels: [],
    });
  }
  return merged;
}

function stableEnvSignature(env?: Readonly<Record<string, string>>): string {
  if (env === undefined) return "{}";
  const entries = Object.entries(env).sort(([a], [b]) => a.localeCompare(b));
  return JSON.stringify(entries);
}

interface PersistedHarnessCacheFile {
  readonly version: 1;
  readonly updatedAt: string;
  readonly entries: Partial<Record<HarnessId, HarnessCatalogEntry>>;
}

export interface HarnessCatalogManagerOptions {
  readonly cachePath: string;
  readonly adapters: ReadonlyMap<HarnessId, HarnessAdapter>;
  readonly getHarnessConfigs: () => MachineHarnessConfigs;
  readonly probeTimeoutMs?: number;
  readonly diskSpaceCheck?: DiskSpaceCheckOptions;
  readonly onCatalogUpdated?: (catalog: HarnessCatalogSnapshot) => void;
}

export interface ResolvedSessionModelDefaults {
  readonly model?: string;
  readonly thinkingLevel?: string;
  readonly availableThinkingLevels?: readonly HarnessThinkingOption[];
}

export class HarnessCatalogManager {
  private readonly cachePath: string;
  private readonly adapters: ReadonlyMap<HarnessId, HarnessAdapter>;
  private readonly getHarnessConfigs: () => MachineHarnessConfigs;
  private readonly probeTimeoutMs: number;
  private readonly diskSpaceCheck?: DiskSpaceCheckOptions;
  private readonly onCatalogUpdated?: (catalog: HarnessCatalogSnapshot) => void;

  private readonly entries = new Map<HarnessId, HarnessCatalogEntry>();
  private readonly probedModels = new Map<HarnessId, readonly HarnessModelInfo[]>();
  private readonly lastAppliedEnv = new Map<HarnessId, string>();
  private readonly inFlightProbes = new Map<HarnessId, Promise<HarnessCatalogEntry>>();
  private updatedAt: string = new Date().toISOString();
  private loadedFromCache = false;
  private stopped = false;

  constructor(options: HarnessCatalogManagerOptions) {
    this.cachePath = options.cachePath;
    this.adapters = options.adapters;
    this.getHarnessConfigs = options.getHarnessConfigs;
    this.probeTimeoutMs = options.probeTimeoutMs ?? DEFAULT_HARNESS_PROBE_TIMEOUT_MS;
    if (options.diskSpaceCheck !== undefined) {
      this.diskSpaceCheck = options.diskSpaceCheck;
    }
    if (options.onCatalogUpdated !== undefined) {
      this.onCatalogUpdated = options.onCatalogUpdated;
    }

    this.initializeBaselineEntries();
  }

  private initializeBaselineEntries(): void {
    const configs = this.getHarnessConfigs();
    for (const harnessId of HARNESS_IDS) {
      const cfg = configs[harnessId];
      const adapter = this.adapters.get(harnessId);
      const capabilities = adapter?.getDefaultCapabilities() ?? createEmptyHarnessCapabilities();
      this.applyRuntimeConfigToAdapter(harnessId, cfg);
      this.probedModels.set(harnessId, []);
      this.entries.set(
        harnessId,
        this.overlayConfig(
          harnessCatalogEntrySchema.parse({
            harnessId,
            displayName: HARNESS_DISPLAY_NAMES[harnessId],
            enabled: cfg.enabled,
            status: "not_installed",
            statusMessage: "Not probed yet",
            models: [],
            capabilities,
            fromCache: true,
          }),
          cfg,
          true,
        ),
      );
    }
  }

  private applyRuntimeConfigToAdapter(harnessId: HarnessId, cfg: HarnessConfigRecord): void {
    this.lastAppliedEnv.set(harnessId, stableEnvSignature(cfg.env));
    const adapter = this.adapters.get(harnessId);
    if (adapter?.configureRuntime === undefined) {
      return;
    }
    adapter.configureRuntime({
      ...(cfg.cliPath !== undefined ? { cliPath: cfg.cliPath } : {}),
      ...(cfg.cliArgs !== undefined ? { cliArgs: cfg.cliArgs } : {}),
      ...(cfg.homeDir !== undefined ? { homeDir: cfg.homeDir } : {}),
      ...(cfg.env !== undefined ? { env: cfg.env } : {}),
    });
  }

  /**
   * Synchronously hydrates cached probe entries from `~/.koto/userdata/harness-catalog-cache.json`
   * and overlays the authoritative `config.json` harness preferences.
   */
  loadCachedSync(): HarnessCatalogSnapshot {
    const configs = this.getHarnessConfigs();
    let loadedAny = false;

    if (existsSync(this.cachePath)) {
      try {
        const raw = JSON.parse(readFileSync(this.cachePath, "utf8")) as PersistedHarnessCacheFile;
        if (raw && typeof raw === "object" && raw.entries && typeof raw.entries === "object") {
          if (typeof raw.updatedAt === "string" && raw.updatedAt.length > 0) {
            this.updatedAt = raw.updatedAt;
          }
          for (const harnessId of HARNESS_IDS) {
            const cachedRaw = raw.entries[harnessId];
            if (cachedRaw === undefined) {
              continue;
            }
            const parsed = harnessCatalogEntrySchema.safeParse(cachedRaw);
            if (!parsed.success) {
              continue;
            }
            const cachedCustomIds = new Set(
              (parsed.data.customModels ?? []).map((item) => item.id),
            );
            this.probedModels.set(
              harnessId,
              cachedCustomIds.size > 0
                ? parsed.data.models.filter((model) => !cachedCustomIds.has(model.id))
                : parsed.data.models,
            );
            const merged = this.overlayConfig(parsed.data, configs[harnessId], true);
            this.entries.set(harnessId, merged);
            loadedAny = true;
          }
        }
      } catch {
        // Corrupt or unreadable cache file: gracefully fall back to baseline entries
      }
    }

    this.loadedFromCache = loadedAny;
    return this.getCatalog();
  }

  rememberContextWindow(id: HarnessId, model: string | undefined, value: string) {
    const entry = this.entries.get(id);
    const current = entry?.models.find((m) => m.id === model);
    if (
      !entry ||
      !current?.contextWindows ||
      (current.preferredContextWindow ?? "default") === value
    )
      return;
    this.entries.set(id, {
      ...entry,
      models: entry.models.map((m) =>
        m === current ? { ...m, preferredContextWindow: value } : m,
      ),
    });
    this.updatedAt = new Date().toISOString();
    this.persistCacheBestEffort();
    this.onCatalogUpdated?.(this.getCatalog());
  }

  getCatalog(harnessIds?: readonly HarnessId[]): HarnessCatalogSnapshot {
    const targetIds =
      harnessIds !== undefined && harnessIds.length > 0
        ? HARNESS_IDS.filter((id) => harnessIds.includes(id))
        : HARNESS_IDS;

    const harnesses: HarnessCatalogEntry[] = [];
    for (const id of targetIds) {
      const entry = this.entries.get(id);
      if (entry !== undefined) {
        harnesses.push(entry);
      }
    }

    return harnessCatalogSnapshotSchema.parse({
      harnesses,
      updatedAt: this.updatedAt,
      fromCache: this.loadedFromCache,
    });
  }

  private readonly usage = new SubscriptionUsageCache();
  private readonly usageGenerations = new Map<HarnessId, number>();
  private usageIdentity(id: HarnessId) {
    return JSON.stringify([this.usageGenerations.get(id), this.getEntry(id)?.account]);
  }
  private changeUsageIdentity(id: HarnessId) {
    this.usageGenerations.set(id, (this.usageGenerations.get(id) ?? 0) + 1);
    this.usage.clear(id);
  }
  usageListener(id: HarnessId) {
    const identity = this.usageIdentity(id);
    return (quota: import("@koto/protocol").SessionQuotaTelemetry) => {
      if (identity === this.usageIdentity(id)) this.usage.update(id, identity, quota);
    };
  }
  async readSubscriptionUsage(
    id: HarnessId,
    force = false,
    cacheOnly = false,
  ): Promise<import("@koto/protocol").SubscriptionUsage> {
    const adapter = this.adapters.get(id);
    const entry = this.getEntry(id);
    const identity = this.usageIdentity(id);
    const hidden = { status: "hidden" as const, windows: [] };
    if (
      !entry?.enabled ||
      entry.status === "not_authenticated" ||
      entry.status === "not_installed" ||
      !adapter?.readSubscriptionUsage ||
      entry.account?.authType === "apiKey"
    )
      return hidden;
    if (cacheOnly) return this.usage.peek(id, identity);
    const result = await this.usage.read(
      id,
      identity,
      () => adapter.readSubscriptionUsage?.(entry.account) ?? Promise.resolve(null),
      force,
    );
    return identity === this.usageIdentity(id) ? result : hidden;
  }
  getEntry(harnessId: HarnessId): HarnessCatalogEntry | undefined {
    return this.entries.get(harnessId);
  }

  isHarnessEnabled(harnessId: HarnessId): boolean {
    return this.getHarnessConfigs()[harnessId]?.enabled ?? true;
  }

  /**
   * Resolves effective model, thinkingLevel, and availableThinkingLevels for a Coding Session
   * using precedence: explicit request -> user configured default -> probed catalog default.
   */
  resolveSessionModelDefaults(
    harnessId: HarnessId,
    requestedModel?: string,
    requestedThinkingLevel?: string,
  ): ResolvedSessionModelDefaults {
    const cfg = this.getHarnessConfigs()[harnessId];
    const entry = this.entries.get(harnessId);

    const model =
      requestedModel?.trim() ||
      cfg?.defaultModel ||
      entry?.detectedDefaultModel ||
      entry?.models.find((m) => m.isDefault)?.id;

    const modelInfo: HarnessModelInfo | undefined =
      model !== undefined ? entry?.models.find((m) => m.id === model) : undefined;

    const availableThinkingLevels =
      modelInfo !== undefined ? [...modelInfo.supportedThinkingLevels] : undefined;

    let thinkingLevel =
      requestedThinkingLevel?.trim() ||
      cfg?.defaultThinkingLevel ||
      modelInfo?.defaultThinkingLevel ||
      entry?.detectedDefaultThinkingLevel;

    // If we know the exact discrete levels for this model and a default wasn't explicitly requested,
    // make sure inherited defaults stay within the model's supported set.
    if (
      requestedThinkingLevel === undefined &&
      thinkingLevel !== undefined &&
      availableThinkingLevels !== undefined &&
      availableThinkingLevels.length > 0 &&
      !availableThinkingLevels.some((opt) => opt.value === thinkingLevel)
    ) {
      thinkingLevel = modelInfo?.defaultThinkingLevel ?? availableThinkingLevels[0]?.value;
    }

    return {
      ...(model !== undefined ? { model } : {}),
      ...(thinkingLevel !== undefined ? { thinkingLevel } : {}),
      ...(availableThinkingLevels !== undefined ? { availableThinkingLevels } : {}),
    };
  }

  /**
   * Updates cached thinking options for a specific model when an adapter (e.g. ACP) reports
   * fresher per-model options dynamically at runtime via `config_option_update`.
   */
  recordDynamicModelThinkingOptions(
    harnessId: HarnessId,
    modelId: string,
    options: readonly HarnessThinkingOption[],
    defaultThinkingLevel?: string,
  ): void {
    const entry = this.entries.get(harnessId);
    if (entry === undefined) {
      return;
    }
    const idx = entry.models.findIndex((m) => m.id === modelId);
    if (idx === -1) {
      return;
    }
    const existingModel = entry.models[idx];
    if (existingModel === undefined) {
      return;
    }
    const updatedModels = [...entry.models];
    updatedModels[idx] = {
      ...existingModel,
      supportedThinkingLevels: [...options],
      ...(defaultThinkingLevel !== undefined ? { defaultThinkingLevel } : {}),
    };
    this.entries.set(
      harnessId,
      harnessCatalogEntrySchema.parse({
        ...entry,
        models: updatedModels,
      }),
    );
  }

  /**
   * Applies updated local `config.json` harness settings immediately to adapters and catalog entries,
   * persists cache, and returns the updated snapshot.
   */
  applyConfig(configs: MachineHarnessConfigs): HarnessCatalogSnapshot {
    for (const harnessId of HARNESS_IDS) {
      const cfg = configs[harnessId];
      const prevEnvSig = this.lastAppliedEnv.get(harnessId) ?? "{}";
      const nextEnvSig = stableEnvSignature(cfg.env);
      this.applyRuntimeConfigToAdapter(harnessId, cfg);
      const current = this.entries.get(harnessId);
      if (current !== undefined) {
        const cliChanged =
          current.cliPath !== cfg.cliPath ||
          JSON.stringify(current.cliArgs ?? []) !== JSON.stringify(cfg.cliArgs ?? []) ||
          current.homeDir !== cfg.homeDir ||
          prevEnvSig !== nextEnvSig;
        if (cliChanged || current.enabled !== cfg.enabled) this.changeUsageIdentity(harnessId);
        if (cliChanged) {
          this.probedModels.set(harnessId, []);
        }
        const nextEntry = this.overlayConfig(
          cliChanged
            ? harnessCatalogEntrySchema.parse({
                harnessId,
                displayName: HARNESS_DISPLAY_NAMES[harnessId],
                enabled: cfg.enabled,
                status: "not_installed",
                statusMessage: "CLI configuration updated; refresh to re-probe",
                models: [],
                capabilities:
                  this.adapters.get(harnessId)?.getDefaultCapabilities() ?? current.capabilities,
                fromCache: false,
              })
            : current,
          cfg,
          cliChanged ? false : (current.fromCache ?? false),
        );
        this.entries.set(harnessId, nextEntry);
      }
    }
    this.updatedAt = new Date().toISOString();
    this.persistCacheBestEffort();
    const snapshot = this.getCatalog();
    this.onCatalogUpdated?.(snapshot);
    return snapshot;
  }

  /**
   * Probes requested harnesses (or all harnesses) in parallel, deduplicating concurrent probes per track.
   * On transient error when cached models exist for the same CLI path, degrades gracefully by retaining
   * cached models (`fromCache: true`) while surfacing `status: "error"` and `statusMessage`.
   */
  async refreshCatalog(harnessIds?: readonly HarnessId[]): Promise<HarnessCatalogSnapshot> {
    const targetIds =
      harnessIds !== undefined && harnessIds.length > 0
        ? HARNESS_IDS.filter((id) => harnessIds.includes(id))
        : [...HARNESS_IDS];

    await Promise.all(targetIds.map((id) => this.probeSingle(id)));

    this.updatedAt = new Date().toISOString();
    this.loadedFromCache = false;
    this.persistCacheBestEffort();

    const fullSnapshot = this.getCatalog();
    this.onCatalogUpdated?.(fullSnapshot);
    return this.getCatalog(harnessIds);
  }

  refreshInBackground(): Promise<void> {
    if (this.stopped) {
      return Promise.resolve();
    }
    return this.refreshCatalog()
      .then(() => undefined)
      .catch(() => undefined);
  }

  stop(): void {
    this.stopped = true;
  }

  private probeSingle(harnessId: HarnessId): Promise<HarnessCatalogEntry> {
    const existing = this.inFlightProbes.get(harnessId);
    if (existing !== undefined) {
      return existing;
    }

    const promise = this.executeProbeSingle(harnessId).finally(() => {
      if (this.inFlightProbes.get(harnessId) === promise) {
        this.inFlightProbes.delete(harnessId);
      }
    });
    this.inFlightProbes.set(harnessId, promise);
    return promise;
  }

  private async executeProbeSingle(harnessId: HarnessId): Promise<HarnessCatalogEntry> {
    const cfg = this.getHarnessConfigs()[harnessId];
    this.applyRuntimeConfigToAdapter(harnessId, cfg);
    const previous = this.entries.get(harnessId);
    const adapter = this.adapters.get(harnessId);
    const nowIso = new Date().toISOString();

    if (adapter === undefined || adapter.probe === undefined) {
      this.probedModels.set(harnessId, []);
      const fallback = this.overlayConfig(
        harnessCatalogEntrySchema.parse({
          harnessId,
          displayName: HARNESS_DISPLAY_NAMES[harnessId],
          enabled: cfg.enabled,
          status: "not_installed",
          statusMessage: `Adapter "${harnessId}" does not support probing`,
          models: [],
          capabilities: adapter?.getDefaultCapabilities() ?? createEmptyHarnessCapabilities(),
          probedAt: nowIso,
          fromCache: false,
        }),
        cfg,
        false,
      );
      this.entries.set(harnessId, fallback);
      return fallback;
    }

    let result: HarnessProbeResult;
    try {
      result = await adapter.probe({ timeoutMs: this.probeTimeoutMs });
    } catch (err) {
      result = {
        status: "error",
        statusMessage: err instanceof Error ? err.message : String(err),
        models: [],
        capabilities: adapter.getDefaultCapabilities(),
      };
    }

    // Graceful degradation: on transient "error", keep previously cached models for the same CLI path
    const previousProbedModels = this.probedModels.get(harnessId) ?? previous?.models ?? [];
    const canRetainCachedModels =
      result.status === "error" &&
      result.models.length === 0 &&
      previous !== undefined &&
      previousProbedModels.length > 0 &&
      previous.cliPath === cfg.cliPath;

    const effectiveModels = canRetainCachedModels ? previousProbedModels : result.models;
    this.probedModels.set(harnessId, effectiveModels);
    const detectedDefaultModel = canRetainCachedModels
      ? previous.detectedDefaultModel
      : result.detectedDefaultModel;
    const detectedDefaultThinkingLevel = canRetainCachedModels
      ? previous.detectedDefaultThinkingLevel
      : result.detectedDefaultThinkingLevel;

    const probedEntry = harnessCatalogEntrySchema.parse({
      harnessId,
      displayName: HARNESS_DISPLAY_NAMES[harnessId],
      enabled: cfg.enabled,
      status: result.status,
      ...(result.statusMessage !== undefined ? { statusMessage: result.statusMessage } : {}),
      ...(result.installHint !== undefined ? { installHint: result.installHint } : {}),
      ...(result.resolvedCliPath !== undefined
        ? { resolvedCliPath: result.resolvedCliPath }
        : previous?.resolvedCliPath !== undefined && canRetainCachedModels
          ? { resolvedCliPath: previous.resolvedCliPath }
          : {}),
      ...(result.detectedHomeDir !== undefined
        ? { detectedHomeDir: result.detectedHomeDir }
        : previous?.detectedHomeDir !== undefined && canRetainCachedModels
          ? { detectedHomeDir: previous.detectedHomeDir }
          : {}),
      ...(result.version !== undefined
        ? { version: result.version }
        : previous?.version !== undefined && canRetainCachedModels
          ? { version: previous.version }
          : {}),
      ...(result.authSource !== undefined
        ? { authSource: result.authSource }
        : previous?.authSource !== undefined && canRetainCachedModels
          ? { authSource: previous.authSource }
          : {}),
      ...(result.account !== undefined
        ? { account: result.account }
        : previous?.account !== undefined && canRetainCachedModels
          ? { account: previous.account }
          : {}),
      ...(detectedDefaultModel !== undefined ? { detectedDefaultModel } : {}),
      ...(detectedDefaultThinkingLevel !== undefined ? { detectedDefaultThinkingLevel } : {}),
      models: effectiveModels,
      capabilities: result.capabilities,
      probedAt: nowIso,
      fromCache: canRetainCachedModels,
    });

    const nextEntry = this.overlayConfig(probedEntry, cfg, canRetainCachedModels);
    if (
      nextEntry.status === "not_authenticated" ||
      nextEntry.status === "not_installed" ||
      JSON.stringify(previous?.account) !== JSON.stringify(nextEntry.account)
    )
      this.changeUsageIdentity(harnessId);
    this.entries.set(harnessId, nextEntry);
    return nextEntry;
  }

  private overlayConfig(
    entry: HarnessCatalogEntry,
    cfg: HarnessConfigRecord,
    fromCache: boolean,
  ): HarnessCatalogEntry {
    const baseModels = this.probedModels.get(entry.harnessId) ?? entry.models;
    const remembered = new Map(
      (this.entries.get(entry.harnessId)?.models ?? []).map(
        (model) => [model.id, model.preferredContextWindow] as const,
      ),
    );
    const next: Record<string, unknown> = {
      harnessId: entry.harnessId,
      displayName: cfg.displayName ?? HARNESS_DISPLAY_NAMES[entry.harnessId],
      enabled: cfg.enabled,
      status: entry.status,
      models: mergeCustomModels(baseModels, cfg.customModels).map((model) => {
        const saved = remembered.get(model.id) ?? model.preferredContextWindow;
        return saved && model.contextWindows?.some((w) => w.value === saved)
          ? { ...model, preferredContextWindow: saved }
          : model;
      }),
      capabilities: entry.capabilities,
      fromCache,
    };
    if (cfg.displayName !== undefined) {
      next.customDisplayName = cfg.displayName;
    }
    if (entry.statusMessage !== undefined) {
      next.statusMessage = entry.statusMessage;
    }
    if (entry.installHint !== undefined) {
      next.installHint = entry.installHint;
    }
    if (cfg.cliPath !== undefined) {
      next.cliPath = cfg.cliPath;
    }
    if (cfg.cliArgs !== undefined) {
      next.cliArgs = cfg.cliArgs;
    }
    if (entry.resolvedCliPath !== undefined) {
      next.resolvedCliPath = entry.resolvedCliPath;
    }
    if (cfg.homeDir !== undefined) {
      next.homeDir = cfg.homeDir;
    }
    if (entry.detectedHomeDir !== undefined) {
      next.detectedHomeDir = entry.detectedHomeDir;
    }
    if (entry.version !== undefined) {
      next.version = entry.version;
    }
    if (entry.authSource !== undefined) {
      next.authSource = entry.authSource;
    }
    if (entry.account !== undefined) {
      next.account = entry.account;
    }
    if (cfg.defaultModel !== undefined) {
      next.defaultModel = cfg.defaultModel;
    }
    if (cfg.defaultThinkingLevel !== undefined) {
      next.defaultThinkingLevel = cfg.defaultThinkingLevel;
    }
    if (entry.detectedDefaultModel !== undefined) {
      next.detectedDefaultModel = entry.detectedDefaultModel;
    }
    if (entry.detectedDefaultThinkingLevel !== undefined) {
      next.detectedDefaultThinkingLevel = entry.detectedDefaultThinkingLevel;
    }
    if (cfg.hiddenModels !== undefined && cfg.hiddenModels.length > 0) {
      next.hiddenModels = cfg.hiddenModels;
    }
    if (cfg.customModels !== undefined && cfg.customModels.length > 0) {
      next.customModels = cfg.customModels;
    }
    if (entry.probedAt !== undefined) {
      next.probedAt = entry.probedAt;
    }
    return harnessCatalogEntrySchema.parse(next);
  }

  private persistCacheBestEffort(): void {
    const payload: PersistedHarnessCacheFile = {
      version: 1,
      updatedAt: this.updatedAt,
      entries: Object.fromEntries(this.entries.entries()) as Partial<
        Record<HarnessId, HarnessCatalogEntry>
      >,
    };
    try {
      writeFileAtomic(this.cachePath, `${JSON.stringify(payload, null, 2)}\n`, {
        mode: 0o600,
        ...(this.diskSpaceCheck !== undefined ? { diskSpaceCheck: this.diskSpaceCheck } : {}),
      });
    } catch {
      // Cache persistence is best-effort; never crash daemon or block read-only probes
    }
  }
}
