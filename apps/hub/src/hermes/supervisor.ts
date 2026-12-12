import { execFile } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { MindSidecarHealth, MindSidecarStatus } from "@koto/protocol";
import { createKotoError, isLoopbackHostname, KotoTransportError } from "@koto/transport";
import type { HermesConfigStore } from "./config-store.ts";
import {
  HermesControlSocketClient,
  type HermesIdentifyResult,
  type HermesResolvedEndpoint,
} from "./control-socket.ts";
import {
  HermesGatewayClient,
  type HermesGatewayClientOptions,
  type HermesGatewayNotification,
  type HermesServerRequest,
} from "./gateway-client.ts";
import {
  HermesKanbanBridge,
  type HermesKanbanBridgeOptions,
  type HermesRawKanbanEvent,
} from "./kanban-bridge.ts";

export interface HermesInternalLoopbackConfig {
  readonly contextUrl: string;
  readonly mcpUrl: string;
  readonly authToken: string;
  readonly contextTimeoutSeconds?: number;
}

export interface HermesSupervisorOptions {
  readonly hermesBin: string;
  readonly ensureArgs?: readonly string[];
  readonly hermesHome: string;
  readonly hermesManagedDir: string;
  readonly hermesManagedPluginsDir?: string;
  readonly gatewaySocketPath?: string;
  readonly internalLoopback?: HermesInternalLoopbackConfig;
  readonly ensureTimeoutMs?: number;
  readonly stopGraceMs?: number;
  readonly restartInitialBackoffMs?: number;
  readonly restartMaxBackoffMs?: number;
  readonly maxRestartsInWindow?: number;
  readonly restartWindowMs?: number;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly configStore: HermesConfigStore;
  readonly onStatusChange?: (health: MindSidecarHealth) => void;
  readonly onGatewayEvent?: (event: HermesGatewayNotification) => void;
  readonly onServerRequest?: (
    request: HermesServerRequest,
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;
  readonly onGatewayDisconnect?: (source: string, reason: string) => void;
  readonly onKanbanEvent?: (event: HermesRawKanbanEvent) => void;
  readonly onKanbanConnected?: () => void;
  /** Optional dependency injection seams for deterministic supervisor unit tests. */
  readonly controlSocket?: HermesControlSocketClient;
  readonly runGatewayEnsure?: (childEnv: NodeJS.ProcessEnv) => Promise<Record<string, unknown>>;
  readonly createGatewayClient?: (options: HermesGatewayClientOptions) => HermesGatewayClient;
  readonly createKanbanBridge?: (options: HermesKanbanBridgeOptions) => HermesKanbanBridge;
  readonly terminatePid?: (pid: number) => Promise<void>;
}

const ALLOWED_CHILD_ENV_EXACT = new Set([
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "SHELL",
  "LANG",
  "TZ",
  "TMPDIR",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "NODE_EXTRA_CA_CERTS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "VIRTUAL_ENV",
  "HERMES_GATEWAY_PROFILE",
]);

const ALLOWED_CHILD_ENV_PREFIXES = ["LC_", "UV_", "PYTHON", "XDG_"] as const;
const REQUIRED_LOOPBACK_NO_PROXY = ["127.0.0.1", "localhost", "::1"] as const;
const DEFAULT_MANAGED_PLUGIN_NAMES = ["koto-context"] as const;

function mergeLoopbackNoProxy(rawUpper: string | undefined, rawLower: string | undefined): string {
  const merged: string[] = [];
  const seenLower = new Set<string>();

  const pushEntry = (raw: string): void => {
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      return;
    }
    const key = trimmed.toLowerCase();
    if (seenLower.has(key)) {
      return;
    }
    seenLower.add(key);
    merged.push(trimmed);
  };

  for (const rawList of [rawUpper, rawLower]) {
    if (rawList === undefined) {
      continue;
    }
    for (const part of rawList.split(",")) {
      pushEntry(part);
    }
  }
  for (const required of REQUIRED_LOOPBACK_NO_PROXY) {
    pushEntry(required);
  }
  return merged.join(",");
}

function ensureOwnerWritableTree(rootPath: string): void {
  if (!existsSync(rootPath)) {
    return;
  }
  const st = statSync(rootPath);
  if (st.isDirectory()) {
    chmodSync(rootPath, 0o700);
    for (const entry of readdirSync(rootPath)) {
      ensureOwnerWritableTree(join(rootPath, entry));
    }
  } else {
    chmodSync(rootPath, 0o600);
  }
}

/**
 * Copy Koto-managed Hermes plugins (e.g., `koto-context`) from a read-only managed plugins
 * directory into `HERMES_HOME/plugins/<name>` without overwriting unrelated user plugins.
 */
export function syncManagedPlugins(options: {
  readonly managedPluginsDir: string;
  readonly hermesHome: string;
  readonly pluginNames?: readonly string[];
}): void {
  const pluginNames = options.pluginNames ?? DEFAULT_MANAGED_PLUGIN_NAMES;
  const targetPluginsRoot = join(options.hermesHome, "plugins");
  mkdirSync(targetPluginsRoot, { recursive: true, mode: 0o700 });

  for (const pluginName of pluginNames) {
    const sourceDir = join(options.managedPluginsDir, pluginName);
    const manifestPath = join(sourceDir, "plugin.yaml");
    if (!existsSync(manifestPath)) {
      throw new KotoTransportError(
        createKotoError(
          "internal_error",
          `Managed Hermes plugin "${pluginName}" missing plugin.yaml at "${manifestPath}"`,
          false,
          { managedPluginsDir: options.managedPluginsDir, pluginName },
        ),
      );
    }
    const targetDir = join(targetPluginsRoot, pluginName);
    ensureOwnerWritableTree(targetDir);
    rmSync(targetDir, { recursive: true, force: true });
    cpSync(sourceDir, targetDir, {
      recursive: true,
      filter: (src) => {
        const name = basename(src);
        return name !== "__pycache__" && !name.endsWith(".pyc") && !name.endsWith(".pyo");
      },
    });
    ensureOwnerWritableTree(targetDir);
  }
}

function assertLoopbackHttpUrl(rawUrl: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new KotoTransportError(
      createKotoError("forbidden", `Invalid ${label} URL "${rawUrl}"`, false, { label }),
    );
  }
  if (parsed.protocol !== "http:" || !isLoopbackHostname(parsed.hostname)) {
    throw new KotoTransportError(
      createKotoError(
        "forbidden",
        `${label} must be a loopback http:// URL, got "${rawUrl}"`,
        false,
        { label },
      ),
    );
  }
  return rawUrl;
}

/**
 * Construct a strictly allowlisted environment for the managed Hermes child process.
 *
 * Explicitly excludes all `KOTO_*` Hub secrets (`KOTO_APNS_*`, `KOTO_MIND_*`,
 * `KOTO_ADMIN_*`, `HUB_ADMIN_TOKEN`, etc.) and all LLM seed env vars
 * (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `OPENROUTER_API_KEY`, `GEMINI_API_KEY`,
 * `HERMES_MODEL`, `HERMES_PROVIDER`, etc.) so `$HERMES_HOME/.env` and
 * `$HERMES_HOME/config.yaml` remain the sole runtime authority across restarts.
 *
 * When `internalLoopback` is supplied by `HubDaemon`, injects ONLY the validated
 * loopback-only `KOTO_HUB_CONTEXT_URL`, `KOTO_HUB_MCP_URL`, and per-process
 * `KOTO_HUB_INTERNAL_TOKEN` (never read from `sourceEnv`).
 */
export function buildHermesChildEnv(input: {
  readonly sourceEnv: Readonly<Record<string, string | undefined>>;
  readonly hermesHome: string;
  readonly hermesManagedDir: string;
  readonly gatewaySocketPath?: string;
  readonly internalLoopback?: HermesInternalLoopbackConfig;
}): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(input.sourceEnv)) {
    if (value === undefined) {
      continue;
    }
    if (
      ALLOWED_CHILD_ENV_EXACT.has(key) ||
      ALLOWED_CHILD_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))
    ) {
      childEnv[key] = value;
    }
  }
  // Always ensure loopback hosts bypass HTTP(S)_PROXY so Hermes's streamable_http MCP
  // client and koto-context hook never leak KOTO_HUB_INTERNAL_TOKEN to an external proxy.
  const mergedNoProxy = mergeLoopbackNoProxy(childEnv.NO_PROXY, childEnv.no_proxy);
  childEnv.NO_PROXY = mergedNoProxy;
  childEnv.no_proxy = mergedNoProxy;

  childEnv.HERMES_HOME = input.hermesHome;
  childEnv.HERMES_MANAGED_DIR = input.hermesManagedDir;
  if (input.gatewaySocketPath !== undefined) {
    childEnv.HERMES_GATEWAY_SOCK = input.gatewaySocketPath;
    childEnv.HERMES_GATEWAY_SOCKET = input.gatewaySocketPath;
  }
  if (input.internalLoopback !== undefined) {
    childEnv.KOTO_HUB_CONTEXT_URL = assertLoopbackHttpUrl(
      input.internalLoopback.contextUrl,
      "KOTO_HUB_CONTEXT_URL",
    );
    childEnv.KOTO_HUB_MCP_URL = assertLoopbackHttpUrl(
      input.internalLoopback.mcpUrl,
      "KOTO_HUB_MCP_URL",
    );
    childEnv.KOTO_HUB_INTERNAL_TOKEN = input.internalLoopback.authToken;
    if (input.internalLoopback.contextTimeoutSeconds !== undefined) {
      childEnv.KOTO_HUB_CONTEXT_TIMEOUT_SECONDS = String(
        input.internalLoopback.contextTimeoutSeconds,
      );
    }
  }
  return childEnv;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    t.unref();
  });
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export class HermesSidecarSupervisor {
  private readonly options: HermesSupervisorOptions;
  private readonly ensureArgs: readonly string[];
  private readonly ensureTimeoutMs: number;
  private readonly stopGraceMs: number;
  private readonly restartInitialBackoffMs: number;
  private readonly restartMaxBackoffMs: number;
  private readonly maxRestartsInWindow: number;
  private readonly restartWindowMs: number;
  private readonly controlSocket: HermesControlSocketClient;

  private status: MindSidecarStatus = "stopped";
  private identifyInfo: HermesIdentifyResult | null = null;
  private endpoint: HermesResolvedEndpoint | null = null;
  private gatewayClient: HermesGatewayClient | null = null;
  private kanbanBridge: HermesKanbanBridge | null = null;
  private restartCount = 0;
  private readonly recentRestartTimestamps: number[] = [];
  private lastError: string | undefined;
  private restartTimer: ReturnType<typeof setTimeout> | null = null;
  private activeRestartPromise: Promise<void> | null = null;
  private restarting = false;
  private stopping = false;

  constructor(options: HermesSupervisorOptions) {
    this.options = options;
    this.ensureArgs = options.ensureArgs ?? ["gateway", "ensure", "--json"];
    this.ensureTimeoutMs = options.ensureTimeoutMs ?? 30_000;
    this.stopGraceMs = options.stopGraceMs ?? 10_000;
    this.restartInitialBackoffMs = options.restartInitialBackoffMs ?? 500;
    this.restartMaxBackoffMs = options.restartMaxBackoffMs ?? 15_000;
    this.maxRestartsInWindow = options.maxRestartsInWindow ?? 5;
    this.restartWindowMs = options.restartWindowMs ?? 60_000;
    this.controlSocket =
      options.controlSocket ??
      new HermesControlSocketClient({
        hermesHome: options.hermesHome,
        ...(options.gatewaySocketPath !== undefined
          ? { socketPath: options.gatewaySocketPath }
          : {}),
      });
  }

  getHealth(): MindSidecarHealth {
    return {
      status: this.status,
      ...(this.identifyInfo !== null ? { pid: this.identifyInfo.pid } : {}),
      ...(this.endpoint !== null
        ? { instanceId: this.endpoint.instanceId, profileId: this.endpoint.profileId }
        : {}),
      restartCount: this.restartCount,
      ...(this.lastError !== undefined ? { lastError: this.lastError } : {}),
    };
  }

  getGatewayClient(): HermesGatewayClient {
    if (this.gatewayClient === null || !this.gatewayClient.connected) {
      throw new KotoTransportError(
        createKotoError("machine_disconnected", "Hermes Mind gateway is not ready", true, {
          sidecarStatus: this.status,
        }),
      );
    }
    return this.gatewayClient;
  }

  getKanbanBridge(): HermesKanbanBridge {
    if (this.kanbanBridge === null) {
      throw new KotoTransportError(
        createKotoError("machine_disconnected", "Hermes Kanban bridge is not ready", true, {
          sidecarStatus: this.status,
        }),
      );
    }
    return this.kanbanBridge;
  }

  getEndpoint(): HermesResolvedEndpoint | null {
    return this.endpoint;
  }

  async start(): Promise<MindSidecarHealth> {
    this.stopping = false;
    this.clearRestartTimer();

    this.validateManagedDirReadOnly();
    this.prepareDirectories();

    // First-boot env seed injection (never overwrites persisted user config in HERMES_HOME).
    this.options.configStore.applyFirstBootEnvSeed(this.options.env ?? process.env);

    this.transitionStatus("starting");
    try {
      await this.ensureAndConnect();
      if (this.stopping) {
        await this.teardownResources();
        return this.getHealth();
      }
      this.lastError = undefined;
      this.transitionStatus("ready");
      return this.getHealth();
    } catch (err) {
      this.closeBridges();
      if (this.stopping) {
        await this.teardownResources();
        return this.getHealth();
      }
      this.lastError = err instanceof Error ? err.message : String(err);
      this.transitionStatus("degraded");
      throw err;
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.clearRestartTimer();

    this.closeBridges();

    if (this.activeRestartPromise !== null) {
      try {
        await this.activeRestartPromise;
      } catch {
        // Ignore restart failure while stopping
      }
    }

    await this.teardownResources();
    this.transitionStatus("stopped");
  }

  private async teardownResources(): Promise<void> {
    this.closeBridges();

    const pid = this.identifyInfo?.pid;
    this.identifyInfo = null;
    this.endpoint = null;

    if (pid !== undefined && pid > 0 && pid !== process.pid) {
      if (this.options.terminatePid !== undefined) {
        await this.options.terminatePid(pid);
      } else if (isPidAlive(pid)) {
        await this.terminateGatewayPid(pid);
      }
    }

    if (
      this.options.gatewaySocketPath !== undefined &&
      existsSync(this.options.gatewaySocketPath)
    ) {
      try {
        rmSync(this.options.gatewaySocketPath, { force: true });
      } catch {
        // Non-fatal cleanup
      }
    }
  }

  private validateManagedDirReadOnly(): void {
    const managedConfig = join(this.options.hermesManagedDir, "config.yaml");
    if (!existsSync(managedConfig)) {
      throw new KotoTransportError(
        createKotoError(
          "internal_error",
          `Read-only HERMES_MANAGED_DIR config missing at "${managedConfig}"`,
          false,
          { hermesManagedDir: this.options.hermesManagedDir },
        ),
      );
    }
  }

  private prepareDirectories(): void {
    this.options.configStore.ensureHomeDirectory();
    if (this.options.hermesManagedPluginsDir !== undefined) {
      syncManagedPlugins({
        managedPluginsDir: this.options.hermesManagedPluginsDir,
        hermesHome: this.options.hermesHome,
      });
    }
    if (this.options.gatewaySocketPath !== undefined) {
      const sockDir = dirname(this.options.gatewaySocketPath);
      mkdirSync(sockDir, { recursive: true, mode: 0o700 });
      try {
        chmodSync(sockDir, 0o700);
      } catch {
        // ignore if tmpfs owned externally
      }
    }
  }

  private buildChildEnv(): NodeJS.ProcessEnv {
    return buildHermesChildEnv({
      sourceEnv: this.options.env ?? process.env,
      hermesHome: this.options.hermesHome,
      hermesManagedDir: this.options.hermesManagedDir,
      ...(this.options.gatewaySocketPath !== undefined
        ? { gatewaySocketPath: this.options.gatewaySocketPath }
        : {}),
      ...(this.options.internalLoopback !== undefined
        ? { internalLoopback: this.options.internalLoopback }
        : {}),
    });
  }

  private async runGatewayEnsure(): Promise<Record<string, unknown>> {
    const childEnv = this.buildChildEnv();
    if (this.options.runGatewayEnsure !== undefined) {
      return await this.options.runGatewayEnsure(childEnv);
    }
    return await new Promise<Record<string, unknown>>((resolve, reject) => {
      execFile(
        this.options.hermesBin,
        [...this.ensureArgs],
        {
          env: childEnv,
          timeout: this.ensureTimeoutMs,
          maxBuffer: 4 * 1024 * 1024,
        },
        (error, stdout, stderr) => {
          if (error !== null) {
            reject(
              new KotoTransportError(
                createKotoError(
                  "internal_error",
                  `hermes gateway ensure failed: ${error.message}${stderr.trim().length > 0 ? ` (${stderr.trim()})` : ""}`,
                  true,
                ),
                { cause: error },
              ),
            );
            return;
          }
          const raw = stdout.trim();
          let parsed: unknown;
          try {
            parsed = JSON.parse(raw);
          } catch {
            reject(
              new KotoTransportError(
                createKotoError(
                  "protocol_error",
                  `hermes gateway ensure returned non-JSON stdout: ${raw.slice(0, 200)}`,
                  true,
                ),
              ),
            );
            return;
          }
          if (typeof parsed !== "object" || parsed === null) {
            reject(
              new KotoTransportError(
                createKotoError(
                  "protocol_error",
                  "hermes gateway ensure returned non-object",
                  true,
                ),
              ),
            );
            return;
          }
          const ensureObj = parsed as Record<string, unknown>;
          if (ensureObj.state !== "ready") {
            reject(
              new KotoTransportError(
                createKotoError(
                  "internal_error",
                  `hermes gateway ensure reported state="${String(ensureObj.state ?? "unknown")}"`,
                  true,
                ),
              ),
            );
            return;
          }
          const ep =
            typeof ensureObj.endpoint === "object" && ensureObj.endpoint !== null
              ? (ensureObj.endpoint as Record<string, unknown>)
              : null;
          const apiOrigin = typeof ep?.api_origin === "string" ? ep.api_origin : "";
          try {
            const parsedUrl = new URL(apiOrigin);
            if (parsedUrl.protocol !== "http:" || !isLoopbackHostname(parsedUrl.hostname)) {
              throw new Error("not loopback");
            }
          } catch {
            reject(
              new KotoTransportError(
                createKotoError(
                  "forbidden",
                  `hermes gateway ensure returned non-loopback api_origin "${apiOrigin}"`,
                  false,
                ),
              ),
            );
            return;
          }
          resolve(ensureObj);
        },
      );
    });
  }

  private async ensureAndConnect(): Promise<void> {
    this.closeBridges();

    await this.runGatewayEnsure();
    if (this.stopping) {
      return;
    }

    const identified = await this.controlSocket.identify();
    this.identifyInfo = identified;
    if (this.stopping) {
      return;
    }

    if (identified.servedProfiles.length > 1) {
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `Expected single-profile Hermes sidecar, got ${identified.servedProfiles.length} profiles`,
          false,
        ),
      );
    }

    const endpoint = await this.controlSocket.resolveProfile(this.options.hermesHome);
    this.endpoint = endpoint;
    if (this.stopping) {
      return;
    }

    const gwOptions: HermesGatewayClientOptions = {
      controlSocket: this.controlSocket,
      endpoint,
      ...(this.options.onGatewayEvent !== undefined
        ? { onEvent: this.options.onGatewayEvent }
        : {}),
      ...(this.options.onServerRequest !== undefined
        ? { onServerRequest: this.options.onServerRequest }
        : {}),
      onDisconnect: (reason) => {
        this.handleUnexpectedDisconnect("interactive-ws", reason);
      },
    };
    const gatewayClient =
      this.options.createGatewayClient !== undefined
        ? this.options.createGatewayClient(gwOptions)
        : new HermesGatewayClient(gwOptions);

    await gatewayClient.connect();
    if (this.stopping) {
      gatewayClient.close();
      return;
    }
    this.gatewayClient = gatewayClient;

    const kbOptions: HermesKanbanBridgeOptions = {
      controlSocket: this.controlSocket,
      endpoint,
      ...(this.options.onKanbanEvent !== undefined
        ? { onKanbanEvent: this.options.onKanbanEvent }
        : {}),
      onEventsDisconnect: (reason) => {
        this.handleUnexpectedDisconnect("kanban-events-ws", reason);
      },
    };
    const kanbanBridge =
      this.options.createKanbanBridge !== undefined
        ? this.options.createKanbanBridge(kbOptions)
        : new HermesKanbanBridge(kbOptions);

    try {
      await kanbanBridge.connectEvents();
    } catch (err) {
      // Ensure the already-open interactive gatewayClient is closed cleanly so no socket leaks.
      kanbanBridge.closeEvents();
      this.closeBridges();
      throw err;
    }

    if (this.stopping) {
      kanbanBridge.closeEvents();
      this.closeBridges();
      return;
    }

    this.kanbanBridge = kanbanBridge;
    try {
      this.options.onKanbanConnected?.();
    } catch {
      // Non-fatal callback error
    }
  }

  private closeBridges(): void {
    const gw = this.gatewayClient;
    this.gatewayClient = null;
    gw?.close();

    const kb = this.kanbanBridge;
    this.kanbanBridge = null;
    kb?.closeEvents();
  }

  private handleUnexpectedDisconnect(source: string, reason: string): void {
    try {
      this.options.onGatewayDisconnect?.(source, reason);
    } catch {
      // Non-fatal callback error
    }
    if (this.stopping || this.restarting) {
      return;
    }
    this.lastError = `${source} disconnected: ${reason}`;
    this.scheduleControlledRestart();
  }

  private scheduleControlledRestart(): void {
    if (this.stopping || this.restartTimer !== null || this.restarting) {
      return;
    }

    const now = Date.now();
    while (
      this.recentRestartTimestamps.length > 0 &&
      now - (this.recentRestartTimestamps[0] ?? 0) > this.restartWindowMs
    ) {
      this.recentRestartTimestamps.shift();
    }

    if (this.recentRestartTimestamps.length >= this.maxRestartsInWindow) {
      this.transitionStatus("degraded");
      return;
    }

    const attempt = this.recentRestartTimestamps.length;
    const delayMs = Math.min(this.restartMaxBackoffMs, this.restartInitialBackoffMs * 2 ** attempt);
    this.transitionStatus("restarting");

    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      this.activeRestartPromise = this.performRestart().finally(() => {
        this.activeRestartPromise = null;
      });
    }, delayMs);
    this.restartTimer.unref();
  }

  private async performRestart(): Promise<void> {
    if (this.stopping || this.restarting) {
      return;
    }
    this.restarting = true;
    this.recentRestartTimestamps.push(Date.now());
    this.restartCount += 1;

    try {
      await this.ensureAndConnect();
      if (this.stopping) {
        await this.teardownResources();
        return;
      }
      this.lastError = undefined;
      this.restarting = false;
      this.transitionStatus("ready");
    } catch (err) {
      this.closeBridges();
      this.lastError = err instanceof Error ? err.message : String(err);
      this.restarting = false;
      if (this.stopping) {
        await this.teardownResources();
        return;
      }
      this.scheduleControlledRestart();
    } finally {
      this.restarting = false;
    }
  }

  private clearRestartTimer(): void {
    if (this.restartTimer !== null) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
  }

  private async terminateGatewayPid(pid: number): Promise<void> {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      return;
    }

    const deadline = Date.now() + this.stopGraceMs;
    while (Date.now() < deadline) {
      if (!isPidAlive(pid)) {
        return;
      }
      await sleep(50);
    }

    if (isPidAlive(pid)) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // already exited
      }
    }
  }

  private transitionStatus(next: MindSidecarStatus): void {
    this.status = next;
    this.options.onStatusChange?.(this.getHealth());
  }
}
