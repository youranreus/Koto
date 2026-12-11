import { execFile } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import type { MindSidecarHealth, MindSidecarStatus } from "@koto/protocol";
import { createKotoError, isLoopbackHostname, KotoTransportError } from "@koto/transport";
import type { HermesConfigStore } from "./config-store.ts";
import {
  HermesControlSocketClient,
  type HermesIdentifyResult,
  type HermesResolvedEndpoint,
} from "./control-socket.ts";
import { HermesGatewayClient, type HermesGatewayNotification } from "./gateway-client.ts";
import { HermesKanbanBridge, type HermesRawKanbanEvent } from "./kanban-bridge.ts";

export interface HermesSupervisorOptions {
  readonly hermesBin: string;
  readonly ensureArgs?: readonly string[];
  readonly hermesHome: string;
  readonly hermesManagedDir: string;
  readonly gatewaySocketPath?: string;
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
  readonly onKanbanEvent?: (event: HermesRawKanbanEvent) => void;
}

const STRIPPED_HUB_ENV_KEYS = new Set([
  "HUB_ADMIN_TOKEN",
  "KOTO_ADMIN_TOKEN",
  "KOTO_ADMIN_PASSWORD",
  "KOTO_HUB_ADMIN_PASSWORD",
]);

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
    this.controlSocket = new HermesControlSocketClient({
      hermesHome: options.hermesHome,
      ...(options.gatewaySocketPath !== undefined ? { socketPath: options.gatewaySocketPath } : {}),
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
      this.lastError = undefined;
      this.transitionStatus("ready");
      return this.getHealth();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.transitionStatus("degraded");
      throw err;
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.clearRestartTimer();

    this.closeBridges();

    const pid = this.identifyInfo?.pid;
    this.identifyInfo = null;
    this.endpoint = null;

    if (pid !== undefined && pid > 0 && pid !== process.pid && isPidAlive(pid)) {
      await this.terminateGatewayPid(pid);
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

    this.transitionStatus("stopped");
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
    const sourceEnv = this.options.env ?? process.env;
    const childEnv: NodeJS.ProcessEnv = {};
    for (const [key, value] of Object.entries(sourceEnv)) {
      if (value === undefined || STRIPPED_HUB_ENV_KEYS.has(key)) {
        continue;
      }
      childEnv[key] = value;
    }
    childEnv.HERMES_HOME = this.options.hermesHome;
    childEnv.HERMES_MANAGED_DIR = this.options.hermesManagedDir;
    if (this.options.gatewaySocketPath !== undefined) {
      childEnv.KOTO_HERMES_GATEWAY_SOCK = this.options.gatewaySocketPath;
      childEnv.HERMES_GATEWAY_SOCK = this.options.gatewaySocketPath;
    }
    return childEnv;
  }

  private async runGatewayEnsure(): Promise<Record<string, unknown>> {
    const childEnv = this.buildChildEnv();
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
    const identified = await this.controlSocket.identify();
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
    this.identifyInfo = identified;
    this.endpoint = endpoint;

    const gatewayClient = new HermesGatewayClient({
      controlSocket: this.controlSocket,
      endpoint,
      ...(this.options.onGatewayEvent !== undefined
        ? { onEvent: this.options.onGatewayEvent }
        : {}),
      onDisconnect: (reason) => {
        this.handleUnexpectedDisconnect("interactive-ws", reason);
      },
    });
    await gatewayClient.connect();
    this.gatewayClient = gatewayClient;

    const kanbanBridge = new HermesKanbanBridge({
      controlSocket: this.controlSocket,
      endpoint,
      ...(this.options.onKanbanEvent !== undefined
        ? { onKanbanEvent: this.options.onKanbanEvent }
        : {}),
      onEventsDisconnect: (reason) => {
        this.handleUnexpectedDisconnect("kanban-events-ws", reason);
      },
    });
    await kanbanBridge.connectEvents();
    this.kanbanBridge = kanbanBridge;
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
      void this.performRestart();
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
      this.lastError = undefined;
      this.restarting = false;
      this.transitionStatus("ready");
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.restarting = false;
      if (!this.stopping) {
        this.scheduleControlledRestart();
      }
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
