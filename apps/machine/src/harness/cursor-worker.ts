import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { createInterface } from "node:readline";
import type {
  AgentOptions,
  CursorAgentPlatform,
  LocalAgentStore,
  Run,
  RunRecord,
  RunResult,
  SDKAgent,
  SendOptions,
  SteerAckOutcome,
} from "@cursor/sdk";
import {
  type CursorWorkerContextUsage,
  type CursorWorkerMessage,
  type CursorWorkerRequest,
  type CursorWorkerSteerOutcome,
  isCursorCancellationError,
  serializeCursorWorkerError,
} from "./cursor-worker-client.ts";

const CURSOR_SHELL_SPAWN_MARKERS = [
  "dump_zsh_state",
  "dump_bash_state",
  "__CURSOR_SANDBOX_ENV_RESTORE",
] as const;

const APPIMAGE_RUNTIME_KEYS = ["APPIMAGE", "APPDIR", "OWD", "ARGV0", "DESKTOPINTEGRATION"] as const;

const PATH_LIST_KEYS = ["PATH", "LD_LIBRARY_PATH", "XDG_DATA_DIRS", "XDG_CONFIG_DIRS"] as const;

/**
 * Removes Electron Node mode and AppImage runtime mount variables so agent-spawned
 * shells inherit a clean host environment.
 */
export function scrubCursorWorkerEnvironment(env: NodeJS.ProcessEnv): void {
  delete env.ELECTRON_RUN_AS_NODE;
  const appDir = env.APPDIR?.trim();
  for (const key of APPIMAGE_RUNTIME_KEYS) {
    delete env[key];
  }
  if (appDir && appDir.length > 0) {
    for (const listKey of PATH_LIST_KEYS) {
      const value = env[listKey];
      if (typeof value !== "string" || value.length === 0) {
        continue;
      }
      const filtered = value
        .split(delimiter)
        .filter((segment) => segment.length > 0 && !segment.startsWith(appDir));
      if (filtered.length === 0) {
        delete env[listKey];
      } else {
        env[listKey] = filtered.join(delimiter);
      }
    }
  }
}

function isCursorShellSpawnFailure(reason: unknown): boolean {
  if (typeof reason !== "object" || reason === null) {
    return false;
  }
  const syscall = Reflect.get(reason, "syscall");
  const code = Reflect.get(reason, "code");
  const spawnargs = Reflect.get(reason, "spawnargs");
  if (typeof syscall !== "string" || !syscall.startsWith("spawn") || typeof code !== "string") {
    return false;
  }
  if (!Array.isArray(spawnargs)) {
    return false;
  }
  return spawnargs.some(
    (arg) =>
      typeof arg === "string" && CURSOR_SHELL_SPAWN_MARKERS.some((marker) => arg.includes(marker)),
  );
}

function isCursorClosedStreamWrite(reason: unknown): boolean {
  if (!(reason instanceof Error)) {
    return false;
  }
  if (reason.name === "WriteIterableClosedError") {
    return true;
  }
  return (
    reason.name === "ConnectError" &&
    reason.cause instanceof Error &&
    Reflect.get(reason.cause, "code") === "ERR_STREAM_WRITE_AFTER_END"
  );
}

function isCursorStallAbort(reason: unknown): boolean {
  return (
    reason instanceof Error &&
    reason.name === "AbortError" &&
    typeof reason.stack === "string" &&
    /^\s+at (?:\S+\.)?onStall\b/m.test(reason.stack)
  );
}

/**
 * Classifies the 3 known `@cursor/sdk` unawaited promise rejections that must not crash the worker.
 */
export function isKnownCursorUnhandledRejection(reason: unknown): boolean {
  return (
    isCursorShellSpawnFailure(reason) ||
    isCursorClosedStreamWrite(reason) ||
    isCursorStallAbort(reason)
  );
}

export function installCursorUnhandledRejectionGuard(
  onFatalUnhandled?: (reason: unknown) => void,
): () => void {
  const listener = (reason: unknown): void => {
    if (isCursorShellSpawnFailure(reason)) {
      console.error("Cursor shell spawn failed. The worker will keep running.", reason);
      return;
    }
    if (isCursorClosedStreamWrite(reason)) {
      console.error("Cursor SDK wrote to a closed stream. The worker will keep running.");
      return;
    }
    if (isCursorStallAbort(reason)) {
      console.error("Cursor SDK aborted a stalled request. The worker will keep running.");
      return;
    }
    if (process.listenerCount("unhandledRejection") > 1) {
      return;
    }
    if (onFatalUnhandled !== undefined) {
      onFatalUnhandled(reason);
      return;
    }
    console.error(reason);
    process.exit(1);
  };
  process.on("unhandledRejection", listener);
  return () => {
    process.off("unhandledRejection", listener);
  };
}

/**
 * Reads `~/.cursor/cli-config.json` (honoring `CURSOR_CONFIG_DIR` / `XDG_CONFIG_HOME`)
 * for `network.useHttp1ForAgent`, which proxies without HTTP/2 require and the SDK
 * does not read automatically.
 */
export function readCursorCliUseHttp1ForAgent(
  env: NodeJS.ProcessEnv = process.env,
  userHome: string = homedir(),
): boolean {
  const cursorConfigDir = env.CURSOR_CONFIG_DIR?.trim();
  const xdgConfigHome = env.XDG_CONFIG_HOME?.trim();
  const configDir = cursorConfigDir
    ? cursorConfigDir
    : xdgConfigHome
      ? join(xdgConfigHome, "cursor")
      : join(userHome, ".cursor");
  const configPath = join(configDir, "cli-config.json");
  if (!existsSync(configPath)) {
    return false;
  }
  try {
    const raw = JSON.parse(readFileSync(configPath, "utf8")) as unknown;
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      return false;
    }
    const network = Reflect.get(raw, "network");
    if (typeof network !== "object" || network === null || Array.isArray(network)) {
      return false;
    }
    return Reflect.get(network, "useHttp1ForAgent") === true;
  } catch {
    return false;
  }
}

type CursorSdkModule = typeof import("@cursor/sdk");
type CursorSqliteModule = typeof import("@cursor/sdk/sqlite");

interface DisposableLocalStore extends LocalAgentStore {
  persistRunEvents?: boolean;
  dispose(): Promise<void>;
}

function isDisposableLocalStore(value: unknown): value is DisposableLocalStore {
  return (
    typeof value === "object" &&
    value !== null &&
    "agents" in value &&
    "runs" in value &&
    "checkpoints" in value &&
    "runEvents" in value &&
    typeof Reflect.get(value, "dispose") === "function"
  );
}

function isActiveRunConflict(cause: unknown): boolean {
  return cause instanceof Error && /already has active run/i.test(cause.message);
}

function normalizeSteerOutcome(outcome: SteerAckOutcome | undefined): CursorWorkerSteerOutcome {
  if (outcome === "complete_delivered") {
    return "complete_delivered";
  }
  if (typeof outcome === "object" && outcome !== null && outcome.outcome === "queued") {
    return "queued";
  }
  return "revert_to_followup";
}

function parseCheckpointContextUsage(checkpoint: unknown): CursorWorkerContextUsage | null {
  if (typeof checkpoint !== "object" || checkpoint === null || Array.isArray(checkpoint)) {
    return null;
  }
  const tokenDetails = Reflect.get(checkpoint, "tokenDetails");
  if (typeof tokenDetails !== "object" || tokenDetails === null || Array.isArray(tokenDetails)) {
    return null;
  }
  const usedTokens = Reflect.get(tokenDetails, "usedTokens");
  const maxTokens = Reflect.get(tokenDetails, "maxTokens");
  if (
    typeof usedTokens !== "number" ||
    !Number.isFinite(usedTokens) ||
    usedTokens < 0 ||
    typeof maxTokens !== "number" ||
    !Number.isFinite(maxTokens) ||
    maxTokens <= 0
  ) {
    return null;
  }
  return { usedTokens: Math.trunc(usedTokens), maxTokens: Math.trunc(maxTokens) };
}

interface WorkspaceStoreLease {
  readonly store: DisposableLocalStore;
  users: number;
}

interface OpenSessionRecord {
  readonly sessionId: number;
  readonly agent: SDKAgent;
  readonly cwd: string | undefined;
  readonly storeCwd: string | undefined;
  readonly storeWorkspace: string | undefined;
  readonly storeLease: WorkspaceStoreLease | undefined;
  readonly storePlatform: CursorAgentPlatform | undefined;
  readonly effectiveStore: LocalAgentStore | undefined;
  abandonedRunRecoveryAvailable: boolean;
  storeReleased: boolean;
}

export interface CursorWorkerRuntimeDeps {
  readonly useHttp1ForAgent?: boolean;
  readonly loadSdk?: () => Promise<CursorSdkModule>;
  readonly loadSqlite?: () => Promise<CursorSqliteModule>;
  readonly onShutdown?: () => void;
}

export interface CursorWorkerRuntime {
  handleRequest(req: CursorWorkerRequest, emit: (msg: CursorWorkerMessage) => void): Promise<void>;
  closeAll(): Promise<void>;
}

const DEFAULT_CURSOR_BACKEND_URLS = new Set(["https://api.cursor.com", "https://api2.cursor.sh"]);

function applyCustomCursorBackendUrl(backendUrl: string | undefined): void {
  const normalized = backendUrl?.trim().replace(/\/+$/, "");
  if (normalized && !DEFAULT_CURSOR_BACKEND_URLS.has(normalized.toLowerCase())) {
    process.env.CURSOR_BACKEND_URL = normalized;
  }
}

/**
 * Pure RPC runtime executed inside the dedicated Cursor Node worker process
 * (and directly unit-testable with injected SDK/SQLite modules).
 */
export function createCursorWorkerRuntime(deps: CursorWorkerRuntimeDeps = {}): CursorWorkerRuntime {
  const useHttp1ForAgent = deps.useHttp1ForAgent ?? readCursorCliUseHttp1ForAgent();
  const loadSdkModule = deps.loadSdk ?? (() => import("@cursor/sdk"));
  const loadSqliteModule = deps.loadSqlite ?? (() => import("@cursor/sdk/sqlite"));

  let sdkPromise: Promise<CursorSdkModule> | null = null;
  let http1Configured = false;
  let shuttingDown = false;

  const getSdk = async (): Promise<CursorSdkModule> => {
    if (sdkPromise === null) {
      sdkPromise = loadSdkModule().then((mod) => {
        if (useHttp1ForAgent && !http1Configured) {
          mod.Cursor.configure({ local: { useHttp1ForAgent: true } });
          http1Configured = true;
        }
        return mod;
      });
    }
    return sdkPromise;
  };

  // Prewarm sandbox once before any full-access run (sandbox support is cached per-process by SDK).
  let sandboxPrewarmPromise: Promise<void> | null = null;
  const prewarmSandboxOnce = async (options: AgentOptions): Promise<void> => {
    if (sandboxPrewarmPromise !== null) {
      return sandboxPrewarmPromise;
    }
    sandboxPrewarmPromise = (async () => {
      try {
        const sdk = await getSdk();
        const cwd = typeof options.local?.cwd === "string" ? options.local.cwd : undefined;
        const platform = await sdk.createAgentPlatform(
          cwd === undefined ? {} : { workspaceRef: cwd },
        );
        const release = await platform.prewarmLocalWorkspace({
          ...(options.apiKey !== undefined ? { apiKey: options.apiKey } : {}),
          local: {
            ...(cwd !== undefined ? { cwd } : {}),
            settingSources: [],
            sandboxOptions: { enabled: true },
          },
        });
        await release();
      } catch {
        // Best-effort optimization; failures are ignored per SDK contract.
      }
    })();
    return sandboxPrewarmPromise;
  };

  // Ref-counted SqliteLocalAgentStore per workspace with async lock serialization.
  const workspaceStores = new Map<string, WorkspaceStoreLease>();
  let storeLockChain = Promise.resolve();
  const withStoreLock = async <T>(fn: () => Promise<T>): Promise<T> => {
    const prev = storeLockChain;
    let release!: () => void;
    storeLockChain = new Promise<void>((resolve) => {
      release = resolve;
    });
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  };

  const acquireWorkspaceStore = (workspaceRef: string): Promise<WorkspaceStoreLease | undefined> =>
    withStoreLock(async () => {
      const existing = workspaceStores.get(workspaceRef);
      if (existing !== undefined) {
        existing.users += 1;
        return existing;
      }
      const sqliteMod = await loadSqliteModule();
      const candidate = await sqliteMod.SqliteLocalAgentStore.open({ workspaceRef });
      if (!isDisposableLocalStore(candidate)) {
        return undefined;
      }
      const store = Object.assign(candidate, { persistRunEvents: false });
      const lease: WorkspaceStoreLease = { store, users: 1 };
      workspaceStores.set(workspaceRef, lease);
      return lease;
    });

  const releaseWorkspaceStore = (workspaceRef: string, lease: WorkspaceStoreLease): Promise<void> =>
    withStoreLock(async () => {
      lease.users -= 1;
      if (lease.users > 0) {
        return;
      }
      if (workspaceStores.get(workspaceRef) === lease) {
        workspaceStores.delete(workspaceRef);
      }
      try {
        await lease.store.dispose();
      } catch {
        // Ignore disposal error.
      }
    });

  const sessions = new Map<number, OpenSessionRecord>();
  const openingSessionIds = new Set<number>();
  const pendingClosedSessionIds = new Set<number>();
  const startingSends = new Map<
    number,
    { readonly sessionId: number; readonly controller: AbortController }
  >();
  const activeRuns = new Map<number, { readonly sessionId: number; readonly run: Run }>();
  const textGenerations = new Map<number, AbortController>();

  const releaseSessionStore = async (record: OpenSessionRecord): Promise<void> => {
    if (
      record.storeReleased ||
      record.storeLease === undefined ||
      record.storeWorkspace === undefined
    ) {
      return;
    }
    record.storeReleased = true;
    await releaseWorkspaceStore(record.storeWorkspace, record.storeLease);
  };

  const closeSessionInternal = async (sessionId: number): Promise<void> => {
    if (openingSessionIds.has(sessionId)) {
      pendingClosedSessionIds.add(sessionId);
    }
    const record = sessions.get(sessionId);
    sessions.delete(sessionId);

    for (const start of startingSends.values()) {
      if (start.sessionId === sessionId) {
        start.controller.abort();
      }
    }
    for (const [sendId, entry] of activeRuns.entries()) {
      if (entry.sessionId === sessionId) {
        activeRuns.delete(sendId);
        void entry.run.cancel().catch(() => undefined);
      }
    }

    if (record === undefined) {
      return;
    }
    try {
      record.agent.close();
    } finally {
      await releaseSessionStore(record);
    }
  };

  const getStoreView = async (record: OpenSessionRecord): Promise<CursorAgentPlatform> => {
    if (record.storePlatform !== undefined) {
      return record.storePlatform;
    }
    const sdk = await getSdk();
    return sdk.createAgentPlatform({
      ...(record.cwd !== undefined ? { workspaceRef: record.cwd } : {}),
      ...(record.effectiveStore !== undefined ? { localStore: record.effectiveStore } : {}),
    });
  };

  const closeAll = async (): Promise<void> => {
    shuttingDown = true;
    for (const controller of textGenerations.values()) {
      controller.abort();
    }
    textGenerations.clear();
    const ids = Array.from(new Set([...sessions.keys(), ...openingSessionIds]));
    await Promise.allSettled(ids.map((id) => closeSessionInternal(id)));
    if (http1Configured && sdkPromise !== null) {
      try {
        const sdk = await sdkPromise;
        sdk.Cursor.configure({ local: { useHttp1ForAgent: null } });
        http1Configured = false;
      } catch {
        // Ignore shutdown reset failure.
      }
    }
  };

  const handleRequest = async (
    req: CursorWorkerRequest,
    emit: (msg: CursorWorkerMessage) => void,
  ): Promise<void> => {
    if (shuttingDown && req.type !== "close") {
      emit({
        type: "response",
        id: req.id,
        ok: false,
        error: serializeCursorWorkerError(new Error("Cursor SDK worker is shutting down.")),
      });
      return;
    }

    try {
      switch (req.type) {
        case "open": {
          openingSessionIds.add(req.id);
          let storeWorkspace: string | undefined;
          let storeLease: WorkspaceStoreLease | undefined;
          try {
            applyCustomCursorBackendUrl(req.backendUrl);
            const sdk = await getSdk();
            if (req.options.local?.sandboxOptions?.enabled === false) {
              await prewarmSandboxOnce(req.options);
            }

            const cwd =
              typeof req.options.local?.cwd === "string" ? req.options.local.cwd : undefined;
            const storeCwd = req.storeCwd;
            storeWorkspace = req.operation === "resume" && storeCwd !== undefined ? storeCwd : cwd;

            if (req.options.local?.store === undefined && storeWorkspace !== undefined) {
              storeLease = await acquireWorkspaceStore(storeWorkspace);
            }
            const effectiveStore = storeLease?.store ?? req.options.local?.store;
            const effectiveOptions: AgentOptions =
              effectiveStore === undefined || effectiveStore === req.options.local?.store
                ? req.options
                : {
                    ...req.options,
                    local: {
                      ...req.options.local,
                      store: effectiveStore,
                    },
                  };

            const storePlatform =
              req.operation === "resume" && storeCwd !== undefined && storeCwd !== cwd
                ? await sdk.createAgentPlatform({
                    workspaceRef: storeCwd,
                    ...(effectiveStore !== undefined ? { localStore: effectiveStore } : {}),
                  })
                : undefined;

            let agent: SDKAgent;
            if (req.operation === "create") {
              agent = await sdk.Agent.create(effectiveOptions);
            } else {
              if (!req.agentId) {
                throw new Error("Cursor resume requires an agentId.");
              }
              agent =
                storePlatform !== undefined
                  ? await storePlatform.resumeAgent(req.agentId, effectiveOptions)
                  : await sdk.Agent.resume(req.agentId, effectiveOptions);
            }

            if (pendingClosedSessionIds.delete(req.id)) {
              try {
                agent.close();
              } finally {
                if (storeLease !== undefined && storeWorkspace !== undefined) {
                  await releaseWorkspaceStore(storeWorkspace, storeLease);
                }
              }
              const aborted = new Error("Cursor session was closed while opening.");
              aborted.name = "AbortError";
              emit({
                type: "response",
                id: req.id,
                ok: false,
                error: serializeCursorWorkerError(aborted),
              });
              return;
            }

            const record: OpenSessionRecord = {
              sessionId: req.id,
              agent,
              cwd,
              storeCwd,
              storeWorkspace,
              storeLease,
              storePlatform,
              effectiveStore,
              abandonedRunRecoveryAvailable: req.operation === "resume",
              storeReleased: false,
            };
            sessions.set(req.id, record);
            emit({
              type: "response",
              id: req.id,
              ok: true,
              result: { agentId: agent.agentId },
            });
          } catch (err) {
            pendingClosedSessionIds.delete(req.id);
            if (storeLease !== undefined && storeWorkspace !== undefined) {
              await releaseWorkspaceStore(storeWorkspace, storeLease);
            }
            emit({
              type: "response",
              id: req.id,
              ok: false,
              error: serializeCursorWorkerError(err),
            });
          } finally {
            openingSessionIds.delete(req.id);
          }
          return;
        }

        case "send":
        case "summarize": {
          const record = sessions.get(req.sessionId);
          if (record === undefined) {
            emit({
              type: "response",
              id: req.id,
              ok: false,
              error: serializeCursorWorkerError(new Error("Cursor SDK session is not open.")),
            });
            return;
          }

          const startController = new AbortController();
          startingSends.set(req.id, { sessionId: req.sessionId, controller: startController });

          const startOnce = async (): Promise<Run> => {
            if (req.type === "summarize") {
              return record.agent.summarize();
            }
            const sendOptions: SendOptions = {
              ...(req.options ?? {}),
              signal: startController.signal,
              onDelta: async ({ update }) => {
                if (sessions.has(req.sessionId) && !startController.signal.aborted) {
                  emit({ type: "delta", sendId: req.id, update });
                }
              },
            };
            return record.agent.send(req.message, sendOptions);
          };

          let run: Run;
          try {
            try {
              run = await startOnce();
            } catch (err) {
              if (
                req.type === "send" &&
                record.abandonedRunRecoveryAvailable &&
                isActiveRunConflict(err)
              ) {
                record.abandonedRunRecoveryAvailable = false;
                const sdk = await getSdk();
                const runOptions = {
                  runtime: "local" as const,
                  ...(record.cwd !== undefined ? { cwd: record.cwd } : {}),
                  ...(record.effectiveStore !== undefined ? { store: record.effectiveStore } : {}),
                };
                // Local stores list runs oldest-first; read every page to find the active run.
                let activeRun: Run | undefined;
                let cursor: string | undefined;
                do {
                  const page =
                    record.storePlatform !== undefined
                      ? await record.storePlatform.listRuns(
                          record.agent.agentId,
                          cursor !== undefined ? { cursor } : {},
                        )
                      : await sdk.Agent.listRuns(record.agent.agentId, {
                          ...runOptions,
                          ...(cursor !== undefined ? { cursor } : {}),
                        });
                  for (let i = page.items.length - 1; i >= 0; i -= 1) {
                    const candidate = page.items[i];
                    if (candidate?.status === "running") {
                      activeRun = candidate;
                      break;
                    }
                  }
                  cursor = page.nextCursor;
                } while (cursor !== undefined);

                if (activeRun === undefined) {
                  throw err;
                }
                if (record.storePlatform !== undefined) {
                  await record.storePlatform.cancelRun(activeRun.id);
                } else {
                  await sdk.Agent.cancelRun(activeRun.id, runOptions);
                }
                run = await startOnce();
              } else {
                throw err;
              }
            }
            record.abandonedRunRecoveryAvailable = false;
          } catch (err) {
            startingSends.delete(req.id);
            emit({
              type: "response",
              id: req.id,
              ok: false,
              error: serializeCursorWorkerError(err),
            });
            return;
          } finally {
            startingSends.delete(req.id);
          }

          if (!sessions.has(req.sessionId) || startController.signal.aborted) {
            await run.cancel().catch(() => undefined);
            const aborted = new Error("Cursor run was cancelled while starting.");
            aborted.name = "AbortError";
            emit({
              type: "response",
              id: req.id,
              ok: false,
              error: serializeCursorWorkerError(aborted),
            });
            return;
          }

          activeRuns.set(req.id, { sessionId: req.sessionId, run });
          emit({
            type: "response",
            id: req.id,
            ok: true,
            result: { runId: run.id, agentId: run.agentId },
          });

          void run.wait().then(
            (result) => {
              activeRuns.delete(req.id);
              emit({ type: "runDone", sendId: req.id, ok: true, result });
            },
            (err) => {
              activeRuns.delete(req.id);
              emit({
                type: "runDone",
                sendId: req.id,
                ok: false,
                error: serializeCursorWorkerError(err),
              });
            },
          );
          return;
        }

        case "steer": {
          const entry = activeRuns.get(req.sendId);
          if (entry?.run.steer === undefined) {
            emit({ type: "response", id: req.id, ok: true, result: "revert_to_followup" });
            return;
          }
          const outcome = await entry.run.steer(req.text);
          emit({
            type: "response",
            id: req.id,
            ok: true,
            result: normalizeSteerOutcome(outcome),
          });
          return;
        }

        case "cancel": {
          const entry = activeRuns.get(req.sendId);
          if (entry === undefined) {
            startingSends.get(req.sendId)?.controller.abort();
            emit({ type: "response", id: req.id, ok: true, result: null });
            return;
          }
          try {
            await entry.run.cancel();
          } catch (err) {
            if (!isCursorCancellationError(err)) {
              throw err;
            }
          }
          emit({ type: "response", id: req.id, ok: true, result: null });
          return;
        }

        case "readContextUsage": {
          const record = sessions.get(req.sessionId);
          if (record === undefined) {
            emit({ type: "response", id: req.id, ok: true, result: null });
            return;
          }
          const view = await getStoreView(record);
          const checkpoint = await view.checkpointStore.loadLatest(record.agent.agentId);
          emit({
            type: "response",
            id: req.id,
            ok: true,
            result: parseCheckpointContextUsage(checkpoint),
          });
          return;
        }

        case "runCheckpointed": {
          const record = sessions.get(req.sessionId);
          if (record === undefined) {
            emit({ type: "response", id: req.id, ok: true, result: false });
            return;
          }
          const view = await getStoreView(record);
          let run: RunRecord | null | undefined;
          if (req.runId !== undefined) {
            run = await view.store.getRun(record.agent.agentId, req.runId);
          } else {
            let cursor: string | undefined;
            do {
              const page = await view.store.listRuns(
                record.agent.agentId,
                cursor !== undefined ? { cursor } : {},
              );
              for (const candidate of page.items) {
                if (!run || candidate.turnNumber >= run.turnNumber) {
                  run = candidate;
                }
              }
              cursor = page.nextCursor;
            } while (cursor !== undefined);
          }
          const checkpoint = run?.latestCheckpointRef?.blobId;
          const checkpointed =
            checkpoint !== undefined && checkpoint !== run?.startCheckpointRef?.blobId;
          emit({ type: "response", id: req.id, ok: true, result: checkpointed });
          return;
        }

        case "closeSession": {
          await closeSessionInternal(req.sessionId);
          emit({ type: "response", id: req.id, ok: true, result: null });
          return;
        }

        case "textGenerate": {
          const controller = new AbortController();
          textGenerations.set(req.id, controller);
          let agent: SDKAgent | undefined;
          try {
            applyCustomCursorBackendUrl(req.backendUrl);
            const sdk = await getSdk();
            const agentOptions: AgentOptions = {
              apiKey: req.apiKey,
              model: req.model,
              tools: [],
              local: {
                cwd: req.cwd,
                autoReview: false,
                settingSources: [],
                sandboxOptions: { enabled: false },
              },
            };
            await prewarmSandboxOnce(agentOptions);
            agent = await sdk.Agent.create(agentOptions);
            const run = await agent.send(req.prompt, { signal: controller.signal });
            const result: RunResult = await run.wait();
            emit({ type: "response", id: req.id, ok: true, result });
          } catch (err) {
            emit({
              type: "response",
              id: req.id,
              ok: false,
              error: serializeCursorWorkerError(err),
            });
          } finally {
            textGenerations.delete(req.id);
            try {
              agent?.close();
            } catch {
              // Ignore cleanup errors.
            }
          }
          return;
        }

        case "cancelTextGenerate": {
          textGenerations.get(req.textGenerateId)?.abort();
          emit({ type: "response", id: req.id, ok: true, result: null });
          return;
        }

        case "close": {
          await closeAll();
          emit({ type: "response", id: req.id, ok: true, result: null });
          deps.onShutdown?.();
          return;
        }
      }
    } catch (err) {
      emit({
        type: "response",
        id: req.id,
        ok: false,
        error: serializeCursorWorkerError(err),
      });
    }
  };

  return {
    handleRequest,
    closeAll,
  };
}

export async function runCursorWorkerMain(): Promise<void> {
  scrubCursorWorkerEnvironment(process.env);

  // Reserve fd 1 exclusively for NDJSON frames; redirect stray SDK logs to stderr.
  const rawStdoutWrite = process.stdout.write.bind(process.stdout);
  const stderrWrite = process.stderr.write.bind(process.stderr);
  process.stdout.on("error", () => {});
  process.stderr.on("error", () => {});
  process.stdout.write = stderrWrite as typeof process.stdout.write;
  console.log = console.info = console.debug = console.warn = console.error;

  const uninstallGuard = installCursorUnhandledRejectionGuard();

  let writeChain = Promise.resolve();
  const emit = (msg: CursorWorkerMessage): void => {
    const line = `${JSON.stringify(msg)}\n`;
    writeChain = writeChain.then(
      () =>
        new Promise<void>((resolve) => {
          try {
            rawStdoutWrite(line, () => resolve());
          } catch {
            resolve();
          }
        }),
    );
  };

  let resolveExit!: () => void;
  const exitPromise = new Promise<void>((resolve) => {
    resolveExit = resolve;
  });

  const runtime = createCursorWorkerRuntime({
    onShutdown: () => resolveExit(),
  });

  const onSignal = () => {
    resolveExit();
  };
  process.on("SIGTERM", onSignal);
  process.on("SIGINT", onSignal);

  const rl = createInterface({ input: process.stdin });
  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      return;
    }
    let parsed: CursorWorkerRequest;
    try {
      parsed = JSON.parse(trimmed) as CursorWorkerRequest;
    } catch (err) {
      console.error("Invalid Cursor worker frame:", err);
      return;
    }
    void runtime.handleRequest(parsed, emit);
  });
  rl.once("close", () => {
    resolveExit();
  });

  await exitPromise;
  rl.close();
  process.off("SIGTERM", onSignal);
  process.off("SIGINT", onSignal);
  await runtime.closeAll();
  await writeChain;
  uninstallGuard();
  process.exit(0);
}

const isMainModule =
  process.argv[1] !== undefined &&
  (process.argv[1].endsWith("/cursor-worker.ts") ||
    process.argv[1].endsWith("/cursor-worker.js") ||
    process.argv[1].endsWith("\\cursor-worker.ts") ||
    process.argv[1].endsWith("\\cursor-worker.js"));

if (isMainModule) {
  void runCursorWorkerMain();
}
