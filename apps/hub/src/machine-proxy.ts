import {
  HUB_PROXY_DEFAULT_TIMEOUT_MS,
  HUB_PROXY_WORKTREE_TIMEOUT_MS,
  type JsonObject,
  type JsonValue,
  type MachineStatus,
} from "@koto/protocol";
import {
  createKotoError,
  isKotoTransportError,
  KotoTransportError,
  type ResponseTiming,
  type StreamMux,
  type TransportConnection,
} from "@koto/transport";
import type { HubStore } from "./store.ts";

/**
 * Machine RPC methods that are strictly local-loopback only and MUST NEVER be
 * forwarded over Hub remote proxy (ADR-0005 / ADR-0009).
 */
export const FORBIDDEN_REMOTE_RPC_METHODS = new Set<string>(["machine.config.update"]);

export const PROXIABLE_MACHINE_RPC_METHODS = new Set<string>([
  "machine.status",
  "machine.config.get",
  "machine.policy.update",
  "harness.catalog.get",
  "harness.catalog.refresh",
  "harness.skills.list",
  "harness.usage.read",
  "harness.auth.start",
  "harness.auth.poll",
  "harness.auth.cancel",
  "harness.auth.logout",
  "project.list",
  "project.register",
  "project.update",
  "project.policy.update",
  "project.remove",
  "project.branches.list",
  "project.search",
  "project.search.cancel",
  "project.directory.watch",
  "project.directory.list",
  "project.file.stat",
  "project.file.asset",
  "project.file.chunk",
  "project.file.read",
  "project.files.search",
  "project.image.thumbnail",
  "project.git.status",
  "project.scripts.update",
  "project.scripts.run",
  "worktree.list",
  "worktree.create",
  "worktree.remove",
  "session.create",
  "session.creation.get",
  "session.handoff",
  "session.list",
  "session.get",
  "session.prompt",
  "session.steer",
  "session.prompt.get",
  "session.compact",
  "session.cancel",
  "session.snapshot",
  "session.events.page",
  "session.strategy.update",
  "session.settle",
  "session.reopen",
  "session.rename",
  "session.delete",
  "session.runtime_request.respond",
  "session.runtime_request.list",
  "session.subagents",
  "session.diff.summary",
  "session.diff.patch",
  "session.diff.chunk",
  "session.git.file_action",
  "session.git.commit_push",
  "session.git.checkout",
  "pty.spawn",
  "pty.attach",
  "pty.history",
  "pty.resize",
  "pty.close",
]);

export interface ConnectedMachineHandle {
  readonly machineId: string;
  readonly connection: TransportConnection;
  readonly mux: StreamMux;
  readonly connectedAt: string;
  status: MachineStatus;
  allowRemoteTerminal: boolean;
}

interface PendingProxyCall {
  readonly method: string;
  readonly rejectDisconnected: () => void;
}

export interface MachineProxyRouterOptions {
  readonly defaultTimeoutMs?: number;
  readonly worktreeTimeoutMs?: number;
  readonly onSecurityDenial?: (event: {
    readonly eventType: "remote_pty.denied" | "runtime_request.proxy_denied" | "policy.denied";
    readonly machineId: string;
    readonly method: string;
    readonly reason: string;
    readonly details?: JsonObject;
  }) => void;
}

export function isPtyRpcMethod(method: string): boolean {
  return (
    method === "pty.spawn" ||
    method === "pty.resize" ||
    method === "pty.close" ||
    method.startsWith("pty.")
  );
}

export function isForbiddenRemoteRpcMethod(method: string): boolean {
  return FORBIDDEN_REMOTE_RPC_METHODS.has(method);
}

export function isProxiableMachineRpcMethod(method: string): boolean {
  return PROXIABLE_MACHINE_RPC_METHODS.has(method) && !FORBIDDEN_REMOTE_RPC_METHODS.has(method);
}

export function isWorktreeProxyMethod(method: string, params?: JsonObject): boolean {
  if (method === "worktree.create") {
    return true;
  }
  if (
    (method === "session.create" ||
      method === "session.handoff" ||
      method === "session.handoff.receive") &&
    params !== undefined
  ) {
    return params.createWorktree !== undefined && params.createWorktree !== null;
  }
  return false;
}

export class MachineProxyRouter {
  private readonly defaultTimeoutMs: number;
  private readonly worktreeTimeoutMs: number;
  private readonly onSecurityDenial?: MachineProxyRouterOptions["onSecurityDenial"];
  private readonly connectedMachines = new Map<string, ConnectedMachineHandle>();
  private readonly pendingByMachine = new Map<string, Set<PendingProxyCall>>();

  constructor(options: MachineProxyRouterOptions = {}) {
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? HUB_PROXY_DEFAULT_TIMEOUT_MS;
    this.worktreeTimeoutMs = options.worktreeTimeoutMs ?? HUB_PROXY_WORKTREE_TIMEOUT_MS;
    if (options.onSecurityDenial !== undefined) {
      this.onSecurityDenial = options.onSecurityDenial;
    }
  }

  registerMachine(handle: ConnectedMachineHandle): ConnectedMachineHandle | undefined {
    const previous = this.connectedMachines.get(handle.machineId);
    this.connectedMachines.set(handle.machineId, handle);
    return previous;
  }

  getConnectedMachine(machineId: string): ConnectedMachineHandle | undefined {
    return this.connectedMachines.get(machineId);
  }

  getConnectedMachineCount(): number {
    return this.connectedMachines.size;
  }

  updateMachineRuntimeFlags(
    machineId: string,
    patch: { readonly status?: MachineStatus; readonly allowRemoteTerminal?: boolean },
  ): void {
    const entry = this.connectedMachines.get(machineId);
    if (entry === undefined) {
      return;
    }
    if (patch.status !== undefined) {
      entry.status = patch.status;
    }
    if (patch.allowRemoteTerminal !== undefined) {
      entry.allowRemoteTerminal = patch.allowRemoteTerminal;
    }
  }

  /**
   * Unregisters a disconnected Machine ONLY if `connection` matches the currently active handle,
   * and immediately rejects all in-flight proxied RPCs with `machine_disconnected`.
   */
  unregisterMachineIfCurrent(machineId: string, connection: TransportConnection): boolean {
    const current = this.connectedMachines.get(machineId);
    if (current === undefined || current.connection !== connection) {
      return false;
    }
    this.connectedMachines.delete(machineId);
    this.abortAllPendingForMachine(machineId);
    return true;
  }

  clearAll(): void {
    for (const machineId of [...this.connectedMachines.keys()]) {
      this.abortAllPendingForMachine(machineId);
    }
    this.connectedMachines.clear();
  }

  resolveTargetMachineId(
    store: HubStore,
    params?: JsonObject,
  ): { readonly machineId: string; readonly forwardedParams: JsonObject } {
    const raw = params ?? {};
    let machineId =
      typeof raw.machineId === "string" && raw.machineId.trim().length > 0
        ? raw.machineId.trim()
        : undefined;

    if (machineId === undefined && typeof raw.sessionId === "string" && raw.sessionId.length > 0) {
      machineId = store.getSessionMachineId(raw.sessionId);
    }
    if (machineId === undefined && typeof raw.projectId === "string" && raw.projectId.length > 0) {
      machineId = store.getProjectMachineId(raw.projectId);
    }
    if (
      machineId === undefined &&
      typeof raw.targetProjectId === "string" &&
      raw.targetProjectId.length > 0
    ) {
      machineId = store.getProjectMachineId(raw.targetProjectId);
    }
    if (
      machineId === undefined &&
      typeof raw.sourceSessionId === "string" &&
      raw.sourceSessionId.length > 0
    ) {
      machineId = store.getSessionMachineId(raw.sourceSessionId);
    }

    if (machineId === undefined) {
      throw new KotoTransportError(
        createKotoError(
          "invalid_request",
          "Target machineId could not be resolved; pass params.machineId or a known sessionId/projectId/targetProjectId/sourceSessionId",
          false,
        ),
      );
    }

    const { machineId: _stripped, ...rest } = raw;
    return {
      machineId,
      forwardedParams: rest as JsonObject,
    };
  }

  async forwardRpc(options: {
    readonly timing?: ResponseTiming;
    readonly store: HubStore;
    readonly machineId: string;
    readonly method: string;
    readonly params?: JsonObject;
    readonly clientActionId?: string;
    readonly timeoutMs?: number;
  }): Promise<JsonValue | undefined> {
    const {
      store,
      machineId,
      method,
      params,
      clientActionId,
      timeoutMs: customTimeoutMs,
    } = options;

    // Defense-in-depth: strictly local-loopback methods are forbidden over Hub remote proxy (ADR-0005 / ADR-0009)
    if (isForbiddenRemoteRpcMethod(method)) {
      this.onSecurityDenial?.({
        eventType: "policy.denied",
        machineId,
        method,
        reason: "forbidden_remote_rpc_method",
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          `${method} is strictly forbidden over Hub remote proxy`,
          false,
          { machineId, method },
        ),
      );
    }

    // Two-layer permission decoupling red line (Hub side): Mind may NEVER proxy-approve Runtime Requests (ADR-0005)
    if (
      method === "session.runtime_request.respond" &&
      params !== undefined &&
      (params.actor === "mind" ||
        params.origin === "mind" ||
        params.mindDispatch !== undefined ||
        params.sourceMindSessionId !== undefined ||
        params.sourceDispatchProposalId !== undefined)
    ) {
      this.onSecurityDenial?.({
        eventType: "runtime_request.proxy_denied",
        machineId,
        method,
        reason: "mind_runtime_request_proxy_forbidden",
      });
      throw new KotoTransportError(
        createKotoError(
          "forbidden",
          "Mind is strictly forbidden from approving or responding to Harness Runtime Requests (ADR-0005)",
          false,
          { machineId, method, reason: "mind_runtime_request_proxy_forbidden" },
        ),
      );
    }

    // Dual-side remote PTY hard block (Hub proxy side; Machine daemon enforces independently too)
    if (isPtyRpcMethod(method)) {
      const live = this.connectedMachines.get(machineId);
      const stored = store.getMachine(machineId);
      const allowRemoteTerminal =
        live !== undefined ? live.allowRemoteTerminal : (stored?.allowRemoteTerminal ?? false);
      if (!allowRemoteTerminal) {
        this.onSecurityDenial?.({
          eventType: "remote_pty.denied",
          machineId,
          method,
          reason: "remote_terminal_disabled",
          details: { allowRemoteTerminal: false },
        });
        throw new KotoTransportError(
          createKotoError(
            "forbidden",
            `Remote interactive PTY is disabled on machine "${machineId}" (allowRemoteTerminal=false)`,
            false,
            { machineId, method, allowRemoteTerminal: false },
          ),
        );
      }
    }

    const handle = this.connectedMachines.get(machineId);
    if (handle === undefined || handle.mux.state !== "open" || handle.status === "offline") {
      throw new KotoTransportError(
        createKotoError(
          "machine_disconnected",
          `Target machine "${machineId}" is offline; cannot execute "${method}"`,
          true,
          { machineId, method },
        ),
      );
    }

    const timeoutMs =
      customTimeoutMs ??
      (isWorktreeProxyMethod(method, params) ? this.worktreeTimeoutMs : this.defaultTimeoutMs);

    return await new Promise<JsonValue | undefined>((resolve, reject) => {
      let settled = false;

      const finishResolve = (val: JsonValue | undefined): void => {
        if (settled) {
          return;
        }
        settled = true;
        this.removePending(machineId, pending);
        resolve(val);
      };

      const finishReject = (err: unknown): void => {
        if (settled) {
          return;
        }
        settled = true;
        this.removePending(machineId, pending);
        reject(err);
      };

      const pending: PendingProxyCall = {
        method,
        rejectDisconnected: () => {
          finishReject(
            new KotoTransportError(
              createKotoError(
                "machine_disconnected",
                `Target machine "${machineId}" disconnected mid-request while executing "${method}"`,
                true,
                { machineId, method, midRequest: true },
              ),
            ),
          );
        },
      };

      let set = this.pendingByMachine.get(machineId);
      if (set === undefined) {
        set = new Set();
        this.pendingByMachine.set(machineId, set);
      }
      set.add(pending);

      void handle.mux
        .request(method, params, {
          onTiming: ({ totalMs, machineMs }) => {
            if (!options.timing) return;
            options.timing.targetMachineId = machineId;
            options.timing.hubMs = totalMs;
            if (machineMs !== undefined) options.timing.machineMs = machineMs;
          },
          timeoutMs,
          ...(clientActionId !== undefined ? { clientActionId } : {}),
        })
        .then(finishResolve, (err) => {
          if (isKotoTransportError(err) && err.kotoError.code === "machine_disconnected") {
            finishReject(
              new KotoTransportError(
                createKotoError(
                  "machine_disconnected",
                  `Target machine "${machineId}" disconnected while executing "${method}"`,
                  true,
                  { machineId, method, midRequest: true },
                ),
                { cause: err },
              ),
            );
            return;
          }
          finishReject(err);
        });
    });
  }

  private removePending(machineId: string, call: PendingProxyCall): void {
    const set = this.pendingByMachine.get(machineId);
    if (set === undefined) {
      return;
    }
    set.delete(call);
    if (set.size === 0) {
      this.pendingByMachine.delete(machineId);
    }
  }

  private abortAllPendingForMachine(machineId: string): void {
    const set = this.pendingByMachine.get(machineId);
    if (set === undefined) {
      return;
    }
    this.pendingByMachine.delete(machineId);
    for (const call of [...set]) {
      call.rejectDisconnected();
    }
  }
}
