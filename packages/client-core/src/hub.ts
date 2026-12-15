import {
  type HubDirectorySnapshot,
  type HubEnrollResponse,
  hubDirectorySnapshotSchema,
  hubEnrollRequestSchema,
  hubEnrollResponseSchema,
  hubResyncRequiredPayloadSchema,
  jsonObjectSchema,
  type MachineState,
  machineStateSchema,
  machineStatusResultSchema,
  PROTOCOL_VERSION,
  parseKotoUri,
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
  directory(): HubDirectorySnapshot;
  onDirectory(listener: (snapshot: HubDirectorySnapshot) => void): () => void;
  openMachine(machineId: string): Promise<LocalConnection>;
  onClose(listener: () => void): () => void;
  close(): void;
}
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
function subscribe(mux: StreamMux, excludeMachineIds: string[]) {
  const id = crypto.randomUUID();
  return new Promise<HubDirectorySnapshot>((resolve, reject) => {
    const timer = setTimeout(() => fail(Error("hub_subscription_timeout")), DEFAULT_RPC_TIMEOUT_MS);
    const offClose = mux.onClose(() => fail(Error("hub_disconnected")));
    const off = mux.onControlFrame((frame) => {
      if (frame.type !== "res" || frame.id !== id) return;
      cleanup();
      if (frame.error?.code !== "resync_required") return reject(invalid());
      const result = hubResyncRequiredPayloadSchema.safeParse(frame.error.details);
      if (
        !result.success ||
        result.data.expectedEpochId !== result.data.snapshot.epochId ||
        result.data.latestHubSeq !== result.data.snapshot.hubSeq
      )
        return reject(invalid());
      resolve(result.data.snapshot);
    });
    function cleanup() {
      clearTimeout(timer);
      offClose();
      off();
    }
    function fail(error: unknown) {
      cleanup();
      reject(error);
    }
    void mux
      .subscribe({
        id,
        channel: EVENTS_CHANNEL,
        ...(excludeMachineIds.length ? { excludeMachineIds } : {}),
      })
      .catch(fail);
  });
}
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
    autoReconnect: false,
  });
  try {
    const connection = await adapter.connect();
    if (connection.handshake?.peerRole !== "hub") throw invalid();
    const mux = connection.createStreamMux();
    const excluded = new Set(options.excludeMachineIds);
    let latest = 0;
    let reload = () => {};
    const members = new Set<LocalConnection>();
    mux.onEvent((frame) => {
      if (
        frame.channel !== EVENTS_CHANNEL ||
        frame.epochId !== connection.handshake?.epochId ||
        frame.seq <= latest
      )
        return;
      latest = frame.seq;
      const machine = machineStateSchema.safeParse(frame.payload.machine);
      if (
        machine.success &&
        (frame.event === "machine.connected" || machine.data.status !== "online")
      ) {
        for (const member of members)
          if (member.machineId === machine.data.machineId) member.close();
      }
      reload();
    });
    let snapshot = await subscribe(mux, [...excluded]);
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
    let closed = false;
    const close = () => {
      if (closed) return;
      closed = true;
      for (const member of members) member.close();
      listeners.clear();
      void adapter.close();
    };
    connection.onClose(close);
    const verify = (next: HubDirectorySnapshot) => {
      const scope = new Set(next.excludedMachineIds);
      if (
        next.hub.hubId !== auth.hubId ||
        next.hub.protocolVersion !== PROTOCOL_VERSION ||
        scope.size !== excluded.size ||
        [...scope].some((id) => !excluded.has(id)) ||
        new Set(next.machines.map((m) => m.machineId)).size !== next.machines.length ||
        next.epochId !== snapshot.epochId ||
        next.hub.epochId !== next.epochId ||
        next.hubSeq < snapshot.hubSeq ||
        next.machines.some((m) => excluded.has(m.machineId)) ||
        next.projects.some((p) => excluded.has(p.machineId)) ||
        next.sessions?.some((s) => excluded.has(s.machineId))
      )
        throw invalid();
    };
    verify(snapshot);
    latest = Math.max(latest, snapshot.hubSeq);
    let loading = false;
    async function refresh() {
      if (loading || closed) return;
      loading = true;
      try {
        do {
          const requested = latest;
          const next = hubDirectorySnapshotSchema.parse(
            await mux.request("hub.directory.snapshot", { excludeMachineIds: [...excluded] }),
          );
          if (closed) return;
          verify(next);
          if (next.hubSeq < requested) throw invalid();
          latest = Math.max(latest, next.hubSeq);
          snapshot = next;
          for (const member of members) if (!member.connected) member.close();
          for (const listener of listeners) listener(structuredClone(snapshot));
        } while (latest > snapshot.hubSeq);
      } catch {
        close();
      } finally {
        loading = false;
      }
    }
    reload = () => {
      void refresh();
    };
    if (latest > snapshot.hubSeq) reload();
    return {
      directory: () => structuredClone(snapshot),
      onDirectory(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      async openMachine(machineId) {
        const target = snapshot.machines.find((m) => m.machineId === machineId);
        if (target?.status !== "online" || excluded.has(machineId) || closed) throw invalid();
        const current = () =>
          !closed && mux.state === "open" && snapshot.machines.some((m) => sameMachine(m, target));
        const member = await remoteMachine(mux, target, current, auth, options.refreshMs ?? 80);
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
    if (!connected() || Object.hasOwn(params, "machineId")) throw invalid();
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
  async function uploadText(text: string, filename: string) {
    if (!connected()) throw invalid();
    const res = await fetch(new URL("/api/v1/attachments", auth.hubUrl), {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.timeout(30000),
      headers: {
        Authorization: `Bearer ${auth.credential}`,
        "Content-Type": "text/plain",
        "X-Koto-Attachment-Source": "paste_text",
        "X-Koto-Filename": encodeURIComponent(filename),
      },
      body: text,
    });
    if (res.status !== 201) throw Error("hub_upload_failed");
    const uploaded: unknown = await res.json();
    if (!connected()) throw invalid();
    return uploaded;
  }
  const subscribe: LocalConnection["subscribe"] = async (
    sessionId,
    _onFrame,
    onSnapshot,
    afterSeq,
  ) => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let running = false;
    let dirty = false;
    let seq = afterSeq ?? 0;
    let previous: string | undefined;
    const off = mux.onEvent((frame) => {
      if (frame.channel !== EVENTS_CHANNEL || !frame.event.startsWith("session.")) return;
      const session = frame.payload.session;
      if (
        session &&
        typeof session === "object" &&
        !Array.isArray(session) &&
        (session.machineId !== machineId || session.sessionId !== sessionId)
      )
        return;
      if (frame.payload.sessionId !== undefined && frame.payload.sessionId !== sessionId) return;
      schedule();
    });
    function stop() {
      stopped = true;
      off();
      clearTimeout(timer);
      listeners.delete(stop);
    }
    listeners.add(stop);
    function schedule() {
      if (stopped || timer) return;
      if (running) {
        dirty = true;
        return;
      }
      timer = setTimeout(() => {
        timer = undefined;
        void refresh().catch(() => {
          if (!stopped) close();
        });
      }, refreshMs);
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
        snapshot.session.sessionId !== sessionId ||
        snapshot.sessionSeq < seq
      )
        throw invalid();
      seq = snapshot.sessionSeq;
      const revision = JSON.stringify([
        seq,
        snapshot.session.activeTurnId,
        snapshot.draftSnapshot?.chunkIndex,
        snapshot.draftSnapshot?.updatedAt,
      ]);
      if (previous !== revision) onSnapshot(snapshot);
      previous = revision;
      running = false;
      // The Hub only broadcasts durable directory events. Sample during an active
      // turn so ephemeral output is visible even when no new event has been stored.
      if (dirty || snapshot.session.activeTurnId) {
        dirty = false;
        schedule();
      }
    }
    try {
      await refresh();
      return stop;
    } catch (error) {
      stop();
      throw error;
    }
  };
  return {
    machineId,
    epochId,
    get connected() {
      return connected();
    },
    request,
    uploadText,
    subscribe,
    onClose(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close,
  };
}
