import {
  type EventFrame,
  type HubDirectorySnapshot,
  type HubEnrollResponse,
  hubDirectorySnapshotSchema,
  hubEnrollRequestSchema,
  hubEnrollResponseSchema,
  hubMachinesListResultSchema,
  hubStatusResultSchema,
  jsonObjectSchema,
  type MachineState,
  machineStateSchema,
  machineStatusResultSchema,
  PROTOCOL_VERSION,
  parseKotoUri,
  sessionEventsPageResultSchema,
  sessionSnapshotSchema,
} from "@koto/protocol";
import {
  createKotoError,
  DEFAULT_RPC_TIMEOUT_MS,
  EVENTS_CHANNEL,
  KotoTransportError,
  type StreamMux,
  WssOutboundAdapter,
} from "@koto/transport";
import { imageReader } from "./attachment-image.ts";
import type { AttachmentInput } from "./attachments.ts";
import { applyDirectoryEvent, sameScope, subscribeDirectory } from "./hub-directory.ts";
import { type HubServices, hubServices, type LocalPresenceUpdate } from "./hub-services.ts";
import { subscriptions } from "./loopback.ts";
import { postAttachment, postFileParts, textInput } from "./pastes.ts";
import { fetchHubTranscriptPage } from "./transcript-paging.ts";
import type { LocalConnection } from "./types.ts";

export type HubCredentials = HubEnrollResponse & { role: "client" };
interface PairOptions {
  allowInsecureLoopback?: boolean;
}
export interface HubOptions extends PairOptions {
  excludeMachineIds?: readonly string[];
  refreshMs?: number;
}
export interface HubClient {
  onRevoked?(listener: () => void): void;
  monitor?(monitor: import("./connection-monitor.ts").ConnectionMonitor): void;
  readonly services?: HubServices;
  onAssistantName?(listener: (name: string | undefined) => void): void;
  directory(): HubDirectorySnapshot;
  onLocalPresence?(id: string, listener: (machine: MachineState | undefined) => void): void;
  onDirectory(listener: (snapshot: HubDirectorySnapshot) => void): () => void;
  probe?(options?: { timeoutMs?: number }): Promise<boolean>;
  openMachine(machineId: string): Promise<LocalConnection>;
  onClose(listener: () => void): () => void;
  close(): void;
}
const HUB_PROBE_TIMEOUT_MS = 850;
const HUB_PROBE_ATTEMPTS = 2;
function invalid() {
  return new KotoTransportError(
    createKotoError("protocol_error", "Invalid Hub identity or endpoint", false),
  );
}
function origin(raw: string, options: PairOptions) {
  const url = new URL(raw);
  const local =
    options.allowInsecureLoopback === true &&
    url.protocol === "http:" &&
    url.hostname === "127.0.0.1";
  if (
    (!local && url.protocol !== "https:") ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.pathname !== "/"
  )
    throw invalid();
  return url.origin;
}
function credentials(raw: unknown, options: PairOptions): HubCredentials {
  const parsed = hubEnrollResponseSchema.safeParse(raw);
  if (!parsed.success || parsed.data.role !== "client") throw invalid();
  const endpoint = new URL("/ws", origin(parsed.data.hubUrl, options));
  endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
  if (parsed.data.wsUrl !== endpoint.href) throw invalid();
  return { ...parsed.data, role: "client" };
}
export async function enrollHub(
  uri: string,
  deviceName: string,
  options: PairOptions = {},
): Promise<HubCredentials> {
  const parsed = (() => {
    try {
      return parseKotoUri(uri.trim());
    } catch {
      throw invalid();
    }
  })();
  if (parsed.kind !== "enroll" || parsed.role !== "client") throw invalid();
  const url = origin(parsed.hub, options);
  const body = hubEnrollRequestSchema.parse({
    role: "client",
    deviceName: deviceName.trim(),
    code: parsed.code,
    platform: process.platform,
    arch: process.arch,
  });
  const response = await fetch(new URL("/api/v1/enroll", url), {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(DEFAULT_RPC_TIMEOUT_MS),
  });
  if (!response.ok)
    throw new KotoTransportError(createKotoError("unauthorized", "Hub pairing failed", false));
  const result = credentials(await response.json(), options);
  if (origin(result.hubUrl, options) !== url) throw invalid();
  return result;
}
// Reuse only an authenticated, in-memory baseline from this pairing. Cold
// starts and replacement credentials always obtain a new filtered snapshot.
const baselines = new WeakMap<HubCredentials, HubDirectorySnapshot>();
export async function connectHub(
  input: HubCredentials,
  options: HubOptions = {},
): Promise<HubClient> {
  const auth = credentials(input, options);
  const adapter = new WssOutboundAdapter({
    url: auth.wsUrl,
    allowInsecureLoopbackWs: options.allowInsecureLoopback === true,
    deviceId: auth.deviceId,
    token: auth.credential,
    role: "client",
    capabilities: ["sessionResumeV2", "readProgressV1"],
    autoReconnect: false,
  });
  try {
    const connection = await adapter.connect();
    if (connection.handshake?.peerRole !== "hub") throw invalid();
    const mux = connection.createStreamMux();
    const streams = connection.handshake.negotiatedCapabilities.includes("sessionResumeV2")
      ? new Map<string, () => void>()
      : undefined;
    const excluded = new Set(options.excludeMachineIds);
    let latest = 0;
    let committed = 0;
    const invalidations = new Map<string, number>();
    let reload: (frame: EventFrame) => void = () => {};
    const members = new Set<LocalConnection>();
    mux.onEvent((frame) => {
      if (frame.channel !== EVENTS_CHANNEL) return;
      if (frame.epochId !== connection.handshake?.epochId) return connection.close();
      if (frame.seq <= committed) return;
      // An earlier missing disconnect can arrive in replay after we have
      // already seen a newer live event. Revoke even an in-flight open.

      const machine = machineStateSchema.safeParse(frame.payload.machine);
      if (
        machine.success &&
        (frame.event === "machine.connected" || machine.data.status !== "online")
      ) {
        invalidations.set(machine.data.machineId, frame.seq);
        for (const member of members)
          if (member.machineId === machine.data.machineId) member.close();
      }
      if (frame.seq <= latest) return;
      latest = frame.seq;
      reload(frame);
    });
    const saved = baselines.get(input);
    const baseline =
      saved &&
      saved.hub.hubId === auth.hubId &&
      saved.epochId === connection.handshake.epochId &&
      sameScope(saved.excludedMachineIds, excluded)
        ? saved
        : undefined;
    let snapshot = await subscribeDirectory(mux, excluded, baseline);
    if (snapshot.hub.protocolVersion !== PROTOCOL_VERSION)
      throw new KotoTransportError(
        createKotoError("protocol_incompatible", "Incompatible Hub", false),
      );
    if (
      snapshot.epochId !== connection.handshake.epochId ||
      snapshot.hub.hubId !== auth.hubId ||
      snapshot.hub.epochId !== snapshot.epochId
    )
      throw invalid();
    const listeners = new Set<(snapshot: HubDirectorySnapshot) => void>();
    const localPresenceListeners = new Set<(update: LocalPresenceUpdate) => void>();
    let closed = false;
    let activeProbe: Promise<boolean> | undefined;
    const close = () => {
      if (closed) return;
      closed = true;
      for (const member of members) member.close();
      listeners.clear();
      localPresenceListeners.clear();
      void adapter.close();
    };
    connection.onClose(close);
    const verify = (next: HubDirectorySnapshot) => {
      if (
        next.hub.hubId !== auth.hubId ||
        next.hub.protocolVersion !== PROTOCOL_VERSION ||
        !sameScope(next.excludedMachineIds, excluded) ||
        next.hub.hubSeq !== next.hubSeq ||
        new Set(next.machines.map((m) => m.machineId)).size !== next.machines.length ||
        next.epochId !== snapshot.epochId ||
        next.hub.epochId !== next.epochId ||
        next.hubSeq < snapshot.hubSeq ||
        next.hubSeq < (baseline?.hubSeq ?? 0) ||
        next.machines.some((m) => excluded.has(m.machineId)) ||
        next.projects.some((p) => excluded.has(p.machineId)) ||
        next.sessions?.some((s) => excluded.has(s.machineId))
      )
        throw invalid();
    };
    verify(snapshot);
    committed = snapshot.hubSeq;
    baselines.set(input, snapshot);
    latest = Math.max(latest, snapshot.hubSeq);
    let loading = false;
    function publish(next: HubDirectorySnapshot) {
      verify(next);
      latest = Math.max(latest, next.hubSeq);
      snapshot = next;
      committed = snapshot.hubSeq;
      baselines.set(input, snapshot);
      for (const member of members) if (!member.connected) member.close();
      for (const listener of listeners) listener(structuredClone(snapshot));
    }
    async function refresh(replay: boolean) {
      if (loading || closed) return;
      loading = true;
      try {
        do {
          const requested = latest;
          const next = replay
            ? await subscribeDirectory(mux, excluded, snapshot)
            : hubDirectorySnapshotSchema.parse(
                await mux.request("hub.directory.snapshot", { excludeMachineIds: [...excluded] }),
              );
          if (closed) return;
          if (next.hubSeq < requested) throw invalid();
          publish(next);
          replay = true;
        } while (latest > snapshot.hubSeq);
      } catch {
        close();
      } finally {
        loading = false;
      }
    }
    reload = (frame) => {
      if (loading || closed) return;
      if (frame.seq !== snapshot.hubSeq + 1) return void refresh(true);
      try {
        const next = applyDirectoryEvent(snapshot, frame);
        if (next) publish(next);
        else void refresh(false);
      } catch {
        close();
      }
    };
    if (latest > snapshot.hubSeq) void refresh(true);
    return {
      onRevoked: (listener) => {
        connection.onClose((event) => {
          if (
            event.initiatedBy === "remote" &&
            event.code === 4001 &&
            event.reason === "device_revoked"
          ) {
            baselines.delete(input);
            listener();
          }
        });
      },
      monitor: (monitor) => monitor.attach(mux),
      services: hubServices(
        mux,
        auth,
        snapshot.epochId,
        () => !closed,
        connection.handshake.negotiatedCapabilities.includes("readProgressV1"),
        (listener) => {
          if (closed) return () => {};
          localPresenceListeners.add(listener);
          return () => localPresenceListeners.delete(listener);
        },
      ),
      onAssistantName(listener) {
        // Read settings without blocking machine discovery. A live change takes
        // precedence over any older response. Only the label leaves this scope.
        let seen = snapshot.hubSeq;
        let revision = 0;
        function apply(raw: unknown) {
          if (closed) return;
          const result = jsonObjectSchema.safeParse(raw);
          const label =
            result.success && typeof result.data.displayName === "string"
              ? result.data.displayName.trim()
              : undefined;
          if (!label || /[\p{Cc}]/u.test(label)) return listener(undefined);
          // Retain a recognizable name even above the system IPC text limit.
          if (label.length <= 8192) return listener(label);
          const prefix = label.slice(0, 8191).replace(/[\uD800-\uDBFF]$/, "");
          listener(`${prefix}…`);
        }
        async function read() {
          const request = ++revision;
          try {
            const result = await mux.request("mind.binding.get", {});
            if (revision === request) apply(result);
          } catch {
            if (revision === request) apply(undefined);
          }
        }
        const off = mux.onEvent((frame) => {
          if (
            closed ||
            frame.channel !== EVENTS_CHANNEL ||
            frame.epochId !== snapshot.epochId ||
            frame.seq <= seen
          )
            return;
          const gap = frame.seq !== seen + 1;
          seen = frame.seq;
          if (frame.event === "mind.settings.updated") {
            void read();
          } else if (gap) void read();
        });
        connection.onClose(off);
        void read();
      },
      // The directory subscription excludes loopback, including its events.
      // Read only the machine list, keeping local projects out of remote routing.
      onLocalPresence(id, listener) {
        if (!excluded.has(id)) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let polled = false;
        let last: MachineState | undefined;
        async function refreshPresence() {
          let local: MachineState | undefined;
          let valid = false;
          try {
            const result = hubMachinesListResultSchema.parse(
              await mux.request("hub.machines.list", {}),
            );
            if (result.epochId === snapshot.epochId) {
              local = result.machines.find((m) => m.machineId === id);
              valid = true;
            }
          } catch {
            /* A failed read leaves the link unknown. */
          }
          if (closed) return;
          listener(local);
          if (valid) {
            const changed =
              !polled ||
              local?.machineId !== last?.machineId ||
              local?.status !== last?.status ||
              local?.panicLocked !== last?.panicLocked ||
              local?.name !== last?.name ||
              local?.formFactor !== last?.formFactor ||
              local?.epochId !== last?.epochId;
            polled = true;
            last = local;
            if (changed) {
              for (const notify of localPresenceListeners)
                notify({ machineId: id, machine: local ? structuredClone(local) : undefined });
            }
          }
          timer = setTimeout(refreshPresence, 15000);
          timer.unref();
        }
        connection.onClose(() => clearTimeout(timer));
        void refreshPresence();
      },
      directory: () => structuredClone(snapshot),
      onDirectory(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      probe(probeOptions) {
        if (closed || mux.state !== "open") return Promise.resolve(false);
        if (activeProbe) return activeProbe;
        const timeoutMs = probeOptions?.timeoutMs ?? HUB_PROBE_TIMEOUT_MS;
        const task = (async () => {
          for (let attempt = 0; attempt < HUB_PROBE_ATTEMPTS; attempt++) {
            if (closed || mux.state !== "open") return false;
            try {
              const raw = await mux.request("hub.status", {}, { timeoutMs });
              if (closed || mux.state !== "open") return false;
              const parsed = hubStatusResultSchema.safeParse(raw);
              if (!parsed.success) continue;
              if (
                parsed.data.hub.hubId !== auth.hubId ||
                parsed.data.hub.epochId !== snapshot.epochId
              ) {
                close();
                return false;
              }
              if (parsed.data.hub.hubSeq > snapshot.hubSeq) {
                latest = Math.max(latest, parsed.data.hub.hubSeq);
                void refresh(true);
              }
              return true;
            } catch {
              // Retry once before declaring the Hub socket dead.
            }
          }
          close();
          return false;
        })().finally(() => {
          if (activeProbe === task) activeProbe = undefined;
        });
        activeProbe = task;
        return task;
      },
      async openMachine(machineId) {
        const target = snapshot.machines.find((m) => m.machineId === machineId);
        if (target?.status !== "online" || excluded.has(machineId) || closed || loading)
          throw invalid();
        const presence = invalidations.get(machineId);
        const current = () =>
          presence === invalidations.get(machineId) &&
          !closed &&
          mux.state === "open" &&
          snapshot.machines.some((m) => sameMachine(m, target));
        const member = await remoteMachine(
          mux,
          target,
          current,
          auth,
          options.refreshMs ?? 80,
          snapshot.epochId,
          () => !loading,
          streams,
        );
        if (!current()) {
          member.close();
          throw invalid();
        }
        members.add(member);
        member.onClose(() => members.delete(member));
        return member;
      },
      onClose: (listener) => connection.onClose(listener),
      close,
    };
  } catch (error) {
    await adapter.close();
    throw error;
  }
}
function sameMachine(a: MachineState, b: MachineState) {
  return (
    a.status === "online" &&
    a.machineId === b.machineId &&
    a.epochId === b.epochId &&
    a.startedAt === b.startedAt
  );
}
async function remoteMachine(
  mux: StreamMux,
  target: MachineState,
  current: () => boolean,
  auth: HubCredentials,
  refreshMs: number,
  hubEpoch: string,
  synchronized: () => boolean,
  streams: Map<string, () => void> | undefined,
): Promise<LocalConnection> {
  const { machineId, epochId } = target;
  let closed = false;
  const listeners = new Set<() => void>();
  const connected = () => !closed && current();
  function close() {
    if (closed) return;
    closed = true;
    for (const listener of listeners) listener();
    listeners.clear();
  }
  async function request(method: string, params: Record<string, unknown>, clientActionId?: string) {
    if (!connected() || (clientActionId && !synchronized()) || Object.hasOwn(params, "machineId"))
      throw invalid();
    try {
      const result = await mux.request(
        "hub.machine.proxy",
        { machineId, method, params: jsonObjectSchema.parse(params) },
        {
          ...(clientActionId ? { clientActionId } : {}),
          timeoutMs: params.createWorktree ? 65000 : 20000,
        },
      );
      if (!connected()) throw invalid();
      return result;
    } catch (error) {
      if (error instanceof KotoTransportError && error.code === "machine_disconnected") close();
      throw error;
    }
  }
  const { machine } = machineStatusResultSchema.parse(await request("machine.status", {}));
  if (!sameMachine(machine, target)) throw invalid();
  async function uploadAttachment(input: AttachmentInput) {
    if (!connected() || !synchronized()) throw invalid();
    const uploaded: unknown = await postAttachment(auth.hubUrl, auth.credential, input);
    if (!connected() || !synchronized()) throw invalid();
    return uploaded;
  }
  const subscribe: LocalConnection["subscribe"] = async (
    sessionId,
    onFrame,
    onSnapshot,
    afterSeq,
  ) => {
    const controller = new AbortController();
    streams?.get(sessionId)?.();
    streams?.set(sessionId, stop);
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let dirty = false;
    let seq = afterSeq ?? 0;
    let previous: string | undefined;
    let draftIndex = 0;
    let draftTurn: string | undefined;
    let lastEvent = -1;
    let delay = refreshMs;
    let sampling = false;
    const off = mux.onEvent((frame) => {
      if (
        frame.channel !== EVENTS_CHANNEL ||
        frame.epochId !== hubEpoch ||
        frame.seq <= lastEvent ||
        (!frame.event.startsWith("session.") && frame.event !== "sync.resync_required")
      )
        return;
      if (frame.payload.machineId !== undefined && frame.payload.machineId !== machineId) return;
      const session = frame.payload.session;
      if (
        session &&
        typeof session === "object" &&
        !Array.isArray(session) &&
        (session.machineId !== machineId || session.sessionId !== sessionId)
      )
        return;
      if (frame.payload.sessionId !== undefined && frame.payload.sessionId !== sessionId) return;
      // A gap can deliver a newer live event for B before replaying A.
      // Only matching notifications advance this subscription's cursor.
      lastEvent = frame.seq;
      delay = refreshMs;
      if (sampling) {
        clearTimeout(timer);
        timer = undefined;
      }
      schedule(false);
    });
    function stop() {
      if (stopped) return;
      stopped = true;
      if (streams?.get(sessionId) === stop) streams.delete(sessionId);
      controller.abort();
      off();
      clearTimeout(timer);
      listeners.delete(stop);
    }
    listeners.add(stop);
    function schedule(sample: boolean) {
      if (stopped || timer) return;
      if (running) {
        dirty = true;
        return;
      }
      sampling = sample;
      timer = setTimeout(
        () => {
          sampling = false;
          timer = undefined;
          void refresh().catch(() => {
            if (!stopped) close();
          });
        },
        sample ? delay : refreshMs,
      );
    }
    async function refresh() {
      running = true;
      const snapshot = sessionSnapshotSchema.parse(
        await request("session.snapshot", { sessionId }),
      );
      if (stopped || !connected()) return;
      if (
        snapshot.epochId !== epochId ||
        snapshot.session.machineId !== machineId ||
        snapshot.session.sessionId !== sessionId
      )
        throw invalid();
      // A delta can overtake the snapshot RPC. Never replace newer state with an older response.
      if (
        snapshot.sessionSeq < seq ||
        (streams &&
          snapshot.sessionSeq === seq &&
          draftTurn !== undefined &&
          draftTurn === snapshot.session.activeTurnId &&
          (snapshot.draftSnapshot?.chunkIndex ?? 0) < draftIndex)
      ) {
        if (!streams || !previous) throw invalid();
        running = false;
        dirty = false;
        schedule(false);
        return;
      }
      seq = snapshot.sessionSeq;
      draftTurn = snapshot.session.activeTurnId;
      draftIndex = snapshot.draftSnapshot?.chunkIndex ?? 0;
      // Renames update session metadata without appending a session event.
      const revision = JSON.stringify([
        seq,
        snapshot.session,
        snapshot.draftSnapshot?.chunkIndex,
        snapshot.draftSnapshot?.updatedAt,
      ]);
      if (previous !== revision) onSnapshot(snapshot);
      delay = previous === revision ? Math.min(2000, delay * 2) : refreshMs;
      previous = revision;
      running = false;
      // Older Hubs only broadcast directory changes and require draft sampling.
      if (dirty) {
        dirty = false;
        schedule(false);
      } else if (!streams && snapshot.session.activeTurnId) schedule(true);
    }
    try {
      await refresh();
      if (streams) {
        const resume = subscriptions(mux, machineId, epochId, true, controller.signal);
        const receive: Parameters<typeof resume>[1] = (frame) => {
          if (stopped || !connected()) return;
          if (frame.type === "ephemeral" && frame.event === "session.resync_required") {
            schedule(false);
            return;
          }
          if (frame.type === "event") {
            seq = Math.max(seq, frame.seq);
          } else if (
            typeof frame.payload.turnId === "string" &&
            typeof frame.payload.chunkIndex === "number"
          ) {
            if (draftTurn !== frame.payload.turnId) {
              draftTurn = frame.payload.turnId;
              draftIndex = 0;
            }
            if (frame.event !== "turn_draft_snapshot" && frame.payload.chunkIndex > draftIndex + 1)
              schedule(false);
            draftIndex = Math.max(draftIndex, frame.payload.chunkIndex);
          }
          onFrame(frame);
        };
        try {
          await resume(sessionId, receive, onSnapshot, seq);
        } catch (error) {
          if (stopped || !(error instanceof KotoTransportError) || error.code !== "resync_required")
            throw error;
          await refresh();
          await resume(sessionId, receive, onSnapshot, seq);
        }
      }
      return stop;
    } catch (error) {
      stop();
      throw error;
    }
  };
  return {
    machineId,
    formFactor: machine.formFactor,
    epochId,
    get connected() {
      return connected();
    },
    onSessionUpdate(listener) {
      return mux.onChannelEvent(EVENTS_CHANNEL, (frame) => {
        if (
          !connected() ||
          frame.epochId !== hubEpoch ||
          (frame.event !== "session.updated" &&
            frame.event !== "session.created" &&
            frame.event !== "session.deleted")
        )
          return;
        const seq = frame.payload.machineSeq;
        listener(frame, typeof seq === "number" && Number.isSafeInteger(seq) ? seq : undefined);
      });
    },
    preupload: true,
    terminalScope: JSON.stringify([auth.hubUrl, auth.hubId, auth.deviceId]),
    openPty: (id) => mux.claimPty(id),
    request,
    async loadOlderEvents(sessionId, beforeSeq, limit = 500) {
      try {
        const result = sessionEventsPageResultSchema.parse(
          await request("session.events.page", { sessionId, beforeSeq, limit }),
        );
        if (result.sessionId !== sessionId || result.epochId !== epochId) throw invalid();
        return {
          epochId: result.epochId,
          events: result.events,
          hasMore: result.hasMore,
        };
      } catch (error) {
        const unsupportedMethod =
          error instanceof KotoTransportError &&
          (error.code === "invalid_request" ||
            ((error.code === "not_found" || error.code === "forbidden") &&
              error.kotoError.details?.method === "session.events.page"));
        if (!unsupportedMethod) {
          throw error;
        }
        // Rolling upgrade fallback: older Hubs or remote Machines without `session.events.page`
        // transparently read older pages from the Hub transcript index.
        const fallback = await fetchHubTranscriptPage(
          (method, params) => mux.request(method, jsonObjectSchema.parse(params)),
          {
            sessionId,
            machineId,
            epochId,
            beforeSeq,
            limit: Math.min(limit, 200),
          },
        );
        if (!connected()) throw invalid();
        return (
          fallback ?? {
            epochId,
            events: [],
            hasMore: false,
            incomplete: beforeSeq > 1,
          }
        );
      }
    },
    attachmentImage: imageReader(auth.hubUrl, auth.credential),
    uploadAttachment,
    uploadFileParts: postFileParts(auth.hubUrl, auth.credential),
    uploadText: (text, filename, signal) =>
      uploadAttachment({ ...textInput(text, filename), ...(signal ? { signal } : {}) }),
    subscribe,
    onClose(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close,
  };
}
