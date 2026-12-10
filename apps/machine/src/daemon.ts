import { randomBytes, randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync, unlinkSync } from "node:fs";
import {
  type DaemonDiscoveryInfo,
  daemonDiscoveryInfoSchema,
  type EventFrame,
  type JsonObject,
  type JsonValue,
  type MachineDirectorySnapshot,
  type MachineState,
  type MachineStatus,
  machineConfigGetResultSchema,
  machineConfigUpdateResultSchema,
  machineDirectorySnapshotSchema,
  machineStateSchema,
  machineStatusResultSchema,
  machineSubscribeAckResultSchema,
  PROTOCOL_VERSION,
  projectListResultSchema,
  projectRegisterParamsSchema,
  projectRegisterResultSchema,
  projectRemoveParamsSchema,
  projectRemoveResultSchema,
  type ReqFrame,
  type ResFrame,
  resFrameSchema,
  resyncRequiredPayloadSchema,
  type SubFrame,
  type UnsubFrame,
} from "@koto/protocol";
import {
  createKotoError,
  EVENTS_CHANNEL,
  GLOBAL_EVENTS_MAX_CATCHUP_LAG,
  isKotoTransportError,
  KotoTransportError,
  LocalLoopbackAdapter,
  type LocalLoopbackServer,
  type StreamMux,
  type TransportConnection,
  validateSubCursor,
} from "@koto/transport";
import {
  applyRpcConfigPatch,
  DEFAULT_DRAIN_TIMEOUT_MS,
  loadOrCreateMachineConfig,
  type MachineConfig,
} from "./config.ts";
import {
  assertSufficientDiskSpace,
  type DiskSpaceCheckOptions,
  ensureExclusiveSecretFile,
  MachineExitError,
  writeFileAtomic,
} from "./fs-atomic.ts";
import { SingleInstanceLock } from "./instance-lock.ts";
import { ensureMachineDirectories, type MachinePaths, resolveMachinePaths } from "./paths.ts";
import { deriveGitProjectMetadata } from "./repo-identity.ts";
import { type LoginShellCapturer, ShellEnvManager } from "./shell-env.ts";
import { MachineStore } from "./store.ts";

export const MACHINE_DAEMON_CAPABILITIES = ["stream-mux", "local-loopback", "projects"] as const;

export interface MachineDaemonOptions {
  readonly baseDir?: string;
  readonly port?: number;
  readonly drainTimeoutMs?: number;
  readonly shell?: string;
  readonly shellCapturer?: LoginShellCapturer;
  readonly getFreeDiskBytes?: (dir: string) => number;
  readonly minFreeDiskBytes?: number;
  readonly retentionMaxCount?: number;
  readonly retentionMaxAgeMs?: number;
  readonly maxCatchupLag?: number;
  readonly version?: string;
  readonly watchdogIntervalMs?: number;
  readonly onDrainTimeout?: (pendingTurnIds: readonly string[]) => Promise<void> | void;
}

export interface ShutdownResult {
  readonly drained: boolean;
  readonly timedOutTurnIds: readonly string[];
}

interface EventSubscriber {
  readonly connection: TransportConnection;
  readonly mux: StreamMux;
  lastDeliveredSeq: number;
  replaying: boolean;
  readonly pendingLiveEvents: EventFrame[];
}

export class MachineDaemon {
  readonly paths: MachinePaths;
  readonly ownerId: string;

  private readonly options: MachineDaemonOptions;
  private readonly maxCatchupLag: number;
  private readonly version: string;

  private lock: SingleInstanceLock | null = null;
  private shellEnv: ShellEnvManager | null = null;
  private store: MachineStore | null = null;
  private server: LocalLoopbackServer | null = null;
  private config: MachineConfig | null = null;
  private machineId: string | null = null;
  private discovery: DaemonDiscoveryInfo | null = null;
  private startedAt: string | null = null;
  private status: MachineStatus = "offline";

  private readonly eventSubscribers = new Map<TransportConnection, EventSubscriber>();
  private readonly activeTurns = new Map<string, Promise<unknown>>();
  private shutdownPromise: Promise<ShutdownResult> | null = null;

  constructor(options: MachineDaemonOptions = {}) {
    this.options = options;
    this.paths = resolveMachinePaths(options.baseDir);
    this.ownerId = randomUUID();
    this.maxCatchupLag = options.maxCatchupLag ?? GLOBAL_EVENTS_MAX_CATCHUP_LAG;
    this.version = options.version ?? "0.1.0";
  }

  getDiscoveryInfo(): DaemonDiscoveryInfo | null {
    return this.discovery;
  }

  getStatus(): MachineStatus {
    return this.status;
  }

  getShellEnv(): Record<string, string> {
    return this.shellEnv?.getEnv() ?? {};
  }

  getChildProcessEnv(extraEnv?: Readonly<Record<string, string | undefined>>): NodeJS.ProcessEnv {
    if (this.shellEnv !== null) {
      return this.shellEnv.buildChildEnv(extraEnv);
    }
    return { ...process.env, ...extraEnv };
  }

  getStore(): MachineStore {
    if (this.store === null) {
      throw new Error("MachineDaemon has not been started");
    }
    return this.store;
  }

  getMachineState(): MachineState {
    if (
      this.config === null ||
      this.store === null ||
      this.machineId === null ||
      this.startedAt === null
    ) {
      throw new Error("MachineDaemon has not been started");
    }
    return machineStateSchema.parse({
      machineId: this.machineId,
      name: this.config.name,
      platform: process.platform,
      arch: process.arch,
      status: this.status,
      epochId: this.store.getEpochId(),
      machineSeq: this.store.getLatestSeq(),
      localCeiling: this.config.localCeiling,
      maxRuntimeMode: this.config.maxRuntimeMode,
      mindMaxRuntimeMode: this.config.mindMaxRuntimeMode,
      allowRemoteTerminal: this.config.allowRemoteTerminal,
      startedAt: this.startedAt,
      version: this.version,
    });
  }

  getDirectorySnapshot(): MachineDirectorySnapshot {
    if (this.store === null) {
      throw new Error("MachineDaemon has not been started");
    }
    return machineDirectorySnapshotSchema.parse({
      epochId: this.store.getEpochId(),
      machineSeq: this.store.getLatestSeq(),
      machine: this.getMachineState(),
      projects: this.store.listProjects(),
      generatedAt: new Date().toISOString(),
    });
  }

  /**
   * Registers an in-flight turn so SIGTERM graceful drain waits for it to finish
   * (up to drainTimeoutMs, default 60s).
   */
  trackActiveTurn<T>(turnId: string, promise: Promise<T>): Promise<T> {
    const tracked = promise.finally(() => {
      if (this.activeTurns.get(turnId) === tracked) {
        this.activeTurns.delete(turnId);
      }
    });
    this.activeTurns.set(turnId, tracked);
    return tracked;
  }

  getActiveTurnCount(): number {
    return this.activeTurns.size;
  }

  private getDiskSpaceCheckOptions(): DiskSpaceCheckOptions {
    return {
      ...(this.options.minFreeDiskBytes !== undefined
        ? { minFreeBytes: this.options.minFreeDiskBytes }
        : {}),
      ...(this.options.getFreeDiskBytes !== undefined
        ? { getFreeBytes: this.options.getFreeDiskBytes }
        : {}),
    };
  }

  async start(): Promise<DaemonDiscoveryInfo> {
    if (this.discovery !== null) {
      return this.discovery;
    }

    const diskSpaceCheck = this.getDiskSpaceCheckOptions();
    ensureMachineDirectories(this.paths);
    assertSufficientDiskSpace(this.paths.userdataDir, diskSpaceCheck);

    // 1. Acquire kernel-backed SQLite BEGIN EXCLUSIVE single-instance lock FIRST
    this.lock = SingleInstanceLock.acquire({
      dbPath: this.paths.daemonOwnerDbPath,
      ownerId: this.ownerId,
      ...(this.options.watchdogIntervalMs !== undefined
        ? { watchdogIntervalMs: this.options.watchdogIntervalMs }
        : {}),
      onLockLost: () => {
        void this.shutdown({ reason: "lock_lost", drainTimeoutMs: 5_000 });
      },
    });

    try {
      // 2. Zero-blocking shell env cache load + background login shell refresh
      this.shellEnv = new ShellEnvManager({
        cachePath: this.paths.shellEnvCachePath,
        serviceEnvPath: this.paths.serviceEnvPath,
        ...(this.options.shell !== undefined ? { shell: this.options.shell } : {}),
        ...(this.options.shellCapturer !== undefined
          ? { capturer: this.options.shellCapturer }
          : {}),
        diskSpaceCheck,
      });
      this.shellEnv.loadCachedSync();
      void this.shellEnv.refreshInBackground();

      // 3. Load config.json and cold-start exclusive machine-id secret
      this.config = loadOrCreateMachineConfig(this.paths.configPath, undefined, diskSpaceCheck);
      this.machineId = ensureExclusiveSecretFile(
        this.paths.machineIdPath,
        () => randomUUID(),
        0o600,
        diskSpaceCheck,
      );

      // 4. Open machine.db & run schema migrations
      this.store = new MachineStore({
        dbPath: this.paths.machineDbPath,
        machineId: this.machineId,
        ...(this.options.retentionMaxCount !== undefined
          ? { retentionMaxCount: this.options.retentionMaxCount }
          : {}),
        ...(this.options.retentionMaxAgeMs !== undefined
          ? { retentionMaxAgeMs: this.options.retentionMaxAgeMs }
          : {}),
        appVersion: this.version,
        diskSpaceCheck,
      });

      // 5. Start LocalLoopbackServer on 127.0.0.1 with one-time Bearer token
      const loopbackToken = randomBytes(32).toString("hex");
      const port = this.options.port ?? this.config.loopbackPort;

      this.server = LocalLoopbackAdapter.createServer({
        port,
        auth: { token: loopbackToken },
        handshake: {
          role: "machine",
          epochId: this.store.getEpochId(),
          allowedPeerRoles: ["client"],
          capabilities: [...MACHINE_DAEMON_CAPABILITIES],
        },
      });

      this.server.onConnection((conn) => {
        this.attachConnection(conn);
      });

      const listenResult = await this.server.listen();
      this.startedAt = new Date().toISOString();
      this.status = "online";

      // 6. Publish userdata/daemon.json ONLY AFTER listener & DB migrations are ready
      const discovery = daemonDiscoveryInfoSchema.parse({
        ownerId: this.ownerId,
        machineId: this.machineId,
        pid: process.pid,
        host: listenResult.host,
        port: listenResult.port,
        wsUrl: listenResult.url,
        loopbackToken,
        epochId: this.store.getEpochId(),
        protocolVersion: PROTOCOL_VERSION,
        startedAt: this.startedAt,
      });

      writeFileAtomic(this.paths.daemonJsonPath, `${JSON.stringify(discovery, null, 2)}\n`, {
        mode: 0o600,
        diskSpaceCheck,
      });
      this.discovery = discovery;
      return discovery;
    } catch (err) {
      await this.cleanupResources();
      throw err;
    }
  }

  /**
   * Executes graceful drain (up to 60s default) for active turns, then cleanly tears down
   * daemon.json (only if owned by this instance), WebSocket server, machine.db, and instance lock.
   */
  shutdown(options?: {
    readonly reason?: string;
    readonly drainTimeoutMs?: number;
  }): Promise<ShutdownResult> {
    if (this.shutdownPromise !== null) {
      return this.shutdownPromise;
    }

    const drainTimeoutMs =
      options?.drainTimeoutMs ??
      this.options.drainTimeoutMs ??
      this.config?.drainTimeoutMs ??
      DEFAULT_DRAIN_TIMEOUT_MS;

    this.shutdownPromise = (async (): Promise<ShutdownResult> => {
      let drained = true;
      let timedOutTurnIds: string[] = [];

      if (this.status === "online") {
        this.status = "draining";
        if (this.store !== null) {
          try {
            const ev = this.store.appendEvent("machine.status_changed", {
              machine: this.getMachineState() as unknown as JsonObject,
            });
            this.broadcastEvent(ev);
          } catch {
            // Do not block graceful shutdown if disk is full while emitting draining status.
          }
        }
      }

      if (this.activeTurns.size > 0) {
        const drainResult = await this.waitForActiveTurns(drainTimeoutMs);
        drained = drainResult.drained;
        timedOutTurnIds = drainResult.timedOutTurnIds;
        if (!drained && this.options.onDrainTimeout !== undefined) {
          await this.options.onDrainTimeout(timedOutTurnIds);
        }
      }

      await this.cleanupResources();
      this.status = "offline";
      return { drained, timedOutTurnIds };
    })();

    return this.shutdownPromise;
  }

  private async waitForActiveTurns(
    timeoutMs: number,
  ): Promise<{ readonly drained: boolean; readonly timedOutTurnIds: string[] }> {
    const deadline = Date.now() + timeoutMs;

    while (this.activeTurns.size > 0) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) {
        return {
          drained: false,
          timedOutTurnIds: [...this.activeTurns.keys()],
        };
      }

      const currentBatch = [...this.activeTurns.values()];
      let timer: ReturnType<typeof setTimeout> | null = null;
      const timedOut = await Promise.race([
        Promise.allSettled(currentBatch).then(() => false),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(true), remaining);
          timer.unref();
        }),
      ]);
      if (timer !== null) {
        clearTimeout(timer);
      }
      if (timedOut && this.activeTurns.size > 0) {
        return {
          drained: false,
          timedOutTurnIds: [...this.activeTurns.keys()],
        };
      }
    }

    return { drained: true, timedOutTurnIds: [] };
  }

  private async cleanupResources(): Promise<void> {
    this.removeOwnDaemonJson();
    this.eventSubscribers.clear();

    if (this.server !== null) {
      const server = this.server;
      this.server = null;
      try {
        await server.close();
      } catch {
        // ignore
      }
    }

    if (this.shellEnv !== null) {
      this.shellEnv.stop();
      this.shellEnv = null;
    }

    if (this.store !== null) {
      const store = this.store;
      this.store = null;
      try {
        store.close();
      } catch {
        // ignore
      }
    }

    if (this.lock !== null) {
      const lock = this.lock;
      this.lock = null;
      lock.release();
    }

    this.discovery = null;
  }

  private removeOwnDaemonJson(): void {
    if (!existsSync(this.paths.daemonJsonPath)) {
      return;
    }
    try {
      const raw = JSON.parse(readFileSync(this.paths.daemonJsonPath, "utf8")) as {
        ownerId?: unknown;
      };
      if (raw.ownerId === this.ownerId) {
        unlinkSync(this.paths.daemonJsonPath);
      }
    } catch {
      // Do not remove if unreadable or owned by another instance
    }
  }

  private attachConnection(connection: TransportConnection): void {
    const mux = connection.createStreamMux();

    mux.onRequest((req) => this.handleRpcRequest(req));
    mux.onSubscribe((sub) => {
      void this.handleSubscribe(connection, mux, sub);
    });
    mux.onUnsubscribe((unsub) => {
      this.handleUnsubscribe(connection, unsub);
    });
    connection.onClose(() => {
      this.eventSubscribers.delete(connection);
    });
  }

  private async handleRpcRequest(req: ReqFrame): Promise<JsonValue | undefined> {
    if (this.store === null || this.config === null) {
      throw new KotoTransportError(
        createKotoError("internal_error", "Machine daemon is not initialized", true),
      );
    }

    try {
      switch (req.method) {
        case "machine.status": {
          return machineStatusResultSchema.parse({
            machine: this.getMachineState(),
          }) as unknown as JsonObject;
        }

        case "machine.config.get": {
          return machineConfigGetResultSchema.parse({
            config: {
              name: this.config.name,
              localCeiling: this.config.localCeiling,
              maxRuntimeMode: this.config.maxRuntimeMode,
              mindMaxRuntimeMode: this.config.mindMaxRuntimeMode,
              allowRemoteTerminal: this.config.allowRemoteTerminal,
            },
          }) as unknown as JsonObject;
        }

        case "machine.config.update": {
          const patch = req.params ?? {};
          this.config = applyRpcConfigPatch(
            this.paths.configPath,
            this.config,
            patch,
            this.getDiskSpaceCheckOptions(),
          );
          return machineConfigUpdateResultSchema.parse({
            config: {
              name: this.config.name,
              localCeiling: this.config.localCeiling,
              maxRuntimeMode: this.config.maxRuntimeMode,
              mindMaxRuntimeMode: this.config.mindMaxRuntimeMode,
              allowRemoteTerminal: this.config.allowRemoteTerminal,
            },
          }) as unknown as JsonObject;
        }

        case "machine.directory.snapshot": {
          return this.getDirectorySnapshot() as unknown as JsonObject;
        }

        case "project.list": {
          return projectListResultSchema.parse({
            projects: this.store.listProjects(),
            epochId: this.store.getEpochId(),
            machineSeq: this.store.getLatestSeq(),
          }) as unknown as JsonObject;
        }

        case "project.register": {
          this.assertAcceptingMutations();
          const parsed = projectRegisterParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }

          const resolvedPath = this.validateProjectRootPath(parsed.data.rootPath);
          const gitMeta = deriveGitProjectMetadata(resolvedPath, {
            env: this.getChildProcessEnv(),
          });
          const outcome = this.store.registerProject({
            rootPath: resolvedPath,
            ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
            ...(gitMeta.repoIdentity !== undefined ? { repoIdentity: gitMeta.repoIdentity } : {}),
            ...(gitMeta.defaultBranch !== undefined
              ? { defaultBranch: gitMeta.defaultBranch }
              : {}),
            ...(req.clientActionId !== undefined ? { clientActionId: req.clientActionId } : {}),
          });

          if (!outcome.deduplicated && outcome.event !== undefined) {
            this.broadcastEvent(outcome.event);
          }

          return projectRegisterResultSchema.parse({
            project: outcome.project,
            epochId: outcome.epochId,
            machineSeq: outcome.machineSeq,
          }) as unknown as JsonObject;
        }

        case "project.remove": {
          this.assertAcceptingMutations();
          const parsed = projectRemoveParamsSchema.safeParse(req.params ?? {});
          if (!parsed.success) {
            throw new KotoTransportError(
              createKotoError("invalid_request", parsed.error.message, false),
            );
          }

          const outcome = this.store.removeProject({
            projectId: parsed.data.projectId,
            ...(req.clientActionId !== undefined ? { clientActionId: req.clientActionId } : {}),
          });

          if (!outcome.deduplicated && outcome.event !== undefined) {
            this.broadcastEvent(outcome.event);
          }

          return projectRemoveResultSchema.parse({
            projectId: outcome.projectId,
            removed: true,
            epochId: outcome.epochId,
            machineSeq: outcome.machineSeq,
          });
        }

        default:
          throw new KotoTransportError(
            createKotoError("not_found", `Unknown RPC method "${req.method}"`, false, {
              method: req.method,
            }),
          );
      }
    } catch (err) {
      if (err instanceof MachineExitError && err.reason === "insufficient_disk_space") {
        throw new KotoTransportError(
          createKotoError("internal_error", err.message, true, {
            reason: err.reason,
          }),
        );
      }
      throw err;
    }
  }

  private assertAcceptingMutations(): void {
    if (this.status === "draining") {
      throw new KotoTransportError(
        createKotoError("conflict", "Machine daemon is draining and not accepting mutations", true),
      );
    }
  }

  private validateProjectRootPath(rawPath: string): string {
    if (!existsSync(rawPath)) {
      throw new KotoTransportError(
        createKotoError("not_found", `Project rootPath does not exist: ${rawPath}`, false, {
          rootPath: rawPath,
        }),
      );
    }
    let resolved: string;
    try {
      resolved = realpathSync(rawPath);
      if (!statSync(resolved).isDirectory()) {
        throw new KotoTransportError(
          createKotoError(
            "invalid_request",
            `Project rootPath is not a directory: ${rawPath}`,
            false,
            {
              rootPath: rawPath,
            },
          ),
        );
      }
    } catch (err) {
      if (isKotoTransportError(err)) {
        throw err;
      }
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          `Cannot access project rootPath "${rawPath}": ${err instanceof Error ? err.message : String(err)}`,
          false,
        ),
      );
    }
    return resolved;
  }

  private async handleSubscribe(
    connection: TransportConnection,
    mux: StreamMux,
    sub: SubFrame,
  ): Promise<void> {
    if (this.store === null || mux.state !== "open") {
      return;
    }

    if (sub.channel !== EVENTS_CHANNEL) {
      const errRes: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: false,
        error: createKotoError(
          "not_found",
          `Unsupported subscription channel "${sub.channel}"`,
          false,
          { channel: sub.channel },
        ),
      });
      await mux.sendControlFrame(errRes).catch(() => {});
      return;
    }

    // Prune expired events (>7 days / >10,000 rows) before evaluating catch-up windows
    this.store.pruneEvents();

    const currentEpochId = this.store.getEpochId();
    const latestSeq = this.store.getLatestSeq();
    const oldestRetainedSeq = this.store.getOldestRetainedSeq();

    let evaluation = validateSubCursor(sub, {
      currentEpochId,
      latestSeq,
      ...(oldestRetainedSeq !== undefined ? { oldestRetainedSeq } : {}),
      maxLag: this.maxCatchupLag,
    });

    // If all retained events aged out while latestSeq > 0, incremental catch-up is impossible.
    if (evaluation.mode === "incremental" && oldestRetainedSeq === undefined && latestSeq > 0) {
      evaluation = {
        mode: "resync_required",
        reason: "history_pruned",
        error: createKotoError(
          "resync_required",
          `All retained event history up to seq ${latestSeq} has been pruned`,
          true,
          {
            reason: "history_pruned",
            afterSeq: sub.afterSeq ?? 0,
            latestSeq,
          },
        ),
      };
    }

    if (evaluation.mode === "up_to_date") {
      const subscriber: EventSubscriber = {
        connection,
        mux,
        lastDeliveredSeq: latestSeq,
        replaying: true,
        pendingLiveEvents: [],
      };
      this.eventSubscribers.set(connection, subscriber);

      const ackResult = machineSubscribeAckResultSchema.parse({
        status: "subscribed",
        mode: "up_to_date",
        epochId: currentEpochId,
        machineSeq: latestSeq,
      });
      const ackRes: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: true,
        result: ackResult as unknown as JsonObject,
      });
      try {
        await mux.sendControlFrame(ackRes);
      } catch {
        if (this.eventSubscribers.get(connection) === subscriber) {
          this.eventSubscribers.delete(connection);
        }
        return;
      }
      await this.drainSubscriberQueue(connection, subscriber);
      return;
    }

    if (evaluation.mode === "incremental") {
      const events = this.store.getEventsAfter(sub.afterSeq ?? 0);
      const lastSeq = events.length > 0 ? (events[events.length - 1]?.seq ?? latestSeq) : latestSeq;
      const subscriber: EventSubscriber = {
        connection,
        mux,
        lastDeliveredSeq: lastSeq,
        replaying: true,
        pendingLiveEvents: [],
      };
      this.eventSubscribers.set(connection, subscriber);

      const ackResult = machineSubscribeAckResultSchema.parse({
        status: "subscribed",
        mode: "incremental",
        epochId: currentEpochId,
        machineSeq: lastSeq,
        replayCount: events.length,
      });
      const ackRes: ResFrame = resFrameSchema.parse({
        type: "res",
        id: sub.id,
        ok: true,
        result: ackResult as unknown as JsonObject,
      });
      try {
        await mux.sendControlFrame(ackRes);
      } catch {
        if (this.eventSubscribers.get(connection) === subscriber) {
          this.eventSubscribers.delete(connection);
        }
        return;
      }

      for (const frame of events) {
        if (mux.state !== "open" || this.eventSubscribers.get(connection) !== subscriber) {
          return;
        }
        try {
          await mux.sendEvent(frame);
        } catch {
          if (this.eventSubscribers.get(connection) === subscriber) {
            this.eventSubscribers.delete(connection);
          }
          return;
        }
      }

      await this.drainSubscriberQueue(connection, subscriber);
      return;
    }

    // resync_required: return compact directory snapshot and subscribe at snapshot.machineSeq
    const snapshot = this.getDirectorySnapshot();
    const payload = resyncRequiredPayloadSchema.parse({
      reason: evaluation.reason,
      expectedEpochId: snapshot.epochId,
      ...(sub.epochId !== undefined ? { requestedEpochId: sub.epochId } : {}),
      latestMachineSeq: snapshot.machineSeq,
      snapshot,
    });

    const subscriber: EventSubscriber = {
      connection,
      mux,
      lastDeliveredSeq: snapshot.machineSeq,
      replaying: true,
      pendingLiveEvents: [],
    };
    this.eventSubscribers.set(connection, subscriber);

    const resyncRes: ResFrame = resFrameSchema.parse({
      type: "res",
      id: sub.id,
      ok: false,
      error: createKotoError(
        "resync_required",
        evaluation.error.message,
        true,
        payload as unknown as JsonObject,
      ),
    });
    try {
      await mux.sendControlFrame(resyncRes);
    } catch {
      if (this.eventSubscribers.get(connection) === subscriber) {
        this.eventSubscribers.delete(connection);
      }
      return;
    }
    await this.drainSubscriberQueue(connection, subscriber);
  }

  private async drainSubscriberQueue(
    connection: TransportConnection,
    subscriber: EventSubscriber,
  ): Promise<void> {
    while (subscriber.pendingLiveEvents.length > 0) {
      if (subscriber.mux.state !== "open" || this.eventSubscribers.get(connection) !== subscriber) {
        return;
      }
      const next = subscriber.pendingLiveEvents.shift();
      if (next === undefined || next.seq <= subscriber.lastDeliveredSeq) {
        continue;
      }
      subscriber.lastDeliveredSeq = next.seq;
      try {
        await subscriber.mux.sendEvent(next);
      } catch {
        if (this.eventSubscribers.get(connection) === subscriber) {
          this.eventSubscribers.delete(connection);
        }
        return;
      }
    }
    subscriber.replaying = false;
  }

  private handleUnsubscribe(connection: TransportConnection, unsub: UnsubFrame): void {
    if (unsub.channel === undefined || unsub.channel === EVENTS_CHANNEL) {
      this.eventSubscribers.delete(connection);
    }
  }

  private broadcastEvent(frame: EventFrame): void {
    for (const [conn, subscriber] of [...this.eventSubscribers]) {
      if (subscriber.mux.state !== "open") {
        this.eventSubscribers.delete(conn);
        continue;
      }
      if (subscriber.replaying) {
        if (frame.seq > subscriber.lastDeliveredSeq) {
          subscriber.pendingLiveEvents.push(frame);
        }
        continue;
      }
      if (frame.seq <= subscriber.lastDeliveredSeq) {
        continue;
      }
      subscriber.lastDeliveredSeq = frame.seq;
      void subscriber.mux.sendEvent(frame).catch(() => {
        if (this.eventSubscribers.get(conn) === subscriber) {
          this.eventSubscribers.delete(conn);
        }
      });
    }
  }
}
