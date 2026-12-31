import type { HubDirectorySnapshot, MachineFormFactor, MachineState } from "@koto/protocol";
import type { HubClient } from "./hub.ts";
import type { LocalClient } from "./index.ts";
import type { LocalConnection } from "./types.ts";

interface DualOptions {
  mode: "dual" | "remote";
  local: LocalClient;
  localPaused?: boolean | undefined;
  remote: (hubId: string, machineId: string) => LocalClient;
  localId?: string | undefined;
  localFormFactor?: MachineState["formFactor"];
  hubId?: string | undefined;
  knownRemotes?:
    | readonly { machineId: string; name: string; formFactor?: MachineState["formFactor"] }[]
    | undefined;
}
type OpenHub = (excluded: readonly string[]) => Promise<HubClient>;

// A paused service cannot authenticate. Reserve its last identity for local
// reads while allowing the Hub to connect to the remaining machines.
export class DualClient {
  private readonly options: DualOptions;
  private localId: string | undefined;
  private identified = false;
  private localName: string | undefined;
  private hubLocal: MachineState | undefined;
  private hubId: string | undefined;
  private waiting: OpenHub | undefined;
  private hub: HubClient | undefined;
  private assistantName: string | undefined;
  private generation = 0;
  private closed = false;
  private readonly formFactors = new Map<string, MachineFormFactor>();
  private readonly remoteListeners = new Map<string, () => void>();
  private readonly names = new Map<string, string>();
  private readonly presence = new Map<string, MachineState["status"]>();
  private readonly online = new Map<string, MachineState>();
  private readonly clients = new Map<string, LocalClient>();
  private readonly opening = new Map<string, Promise<LocalClient>>();
  private readonly listeners = new Set<(changedMachine?: string) => void>();
  private readonly unlisten: Set<() => void> = new Set();

  constructor(options: DualOptions) {
    this.options = options;
    this.hubId = options.hubId;
    if (options.mode === "dual") {
      const restored = options.local.snapshot().machineId;
      if (restored && options.localId && restored !== options.localId)
        throw Error("wrong_local_cache");
      this.localId = restored ?? options.localId;
      if (options.localId && options.localFormFactor)
        this.formFactors.set(options.localId, options.localFormFactor);
      this.unlisten.add(options.local.subscribe(() => this.publish(this.localId)));
    }
    if (this.hubId)
      for (const { machineId, name, formFactor } of options.knownRemotes ?? []) {
        if (machineId === this.localId) continue;
        if (formFactor) this.formFactors.set(machineId, formFactor);
        this.names.set(machineId, name);
      }
  }
  get waitingForLocal() {
    return this.options.mode === "dual" && !this.options.localPaused && !this.identified;
  }
  services() {
    return this.hub?.services;
  }
  subscribe(fn: (changedMachine?: string) => void) {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private publish(changedMachine?: string) {
    for (const listener of this.listeners) listener(changedMachine);
  }
  setLocalName(name: string) {
    const trimmed = name.trim();
    if (!trimmed || this.localName === trimmed) return;
    this.localName = trimmed;
    this.publish(this.localId);
  }
  snapshot() {
    const machines = [...this.names].map(([machineId, name]) => ({
      machineId,
      name,
      formFactor: this.formFactors.get(machineId),
      local: false,
      hubPresence: this.presence.get(machineId) ?? ("unknown" as const),
      presence: this.hub
        ? (this.presence.get(machineId) ?? ("unknown" as const))
        : ("disconnected" as const),
      connected: this.clients.get(machineId)?.connected ?? false,
    }));
    if (this.localId)
      machines.unshift({
        machineId: this.localId,
        name: this.localName ?? this.hubLocal?.name ?? "",
        hubPresence: this.hubLocal?.status ?? "unknown",
        formFactor: this.formFactors.get(this.localId) ?? this.hubLocal?.formFactor,
        local: true,
        presence: this.options.local.connected ? "online" : "offline",
        connected: this.options.local.connected,
      });
    return {
      mode: this.options.mode,
      identified: this.identified,
      localId: this.localId,
      hubId: this.hubId,
      hubConnected: !!this.hub,
      assistantName: this.assistantName,
      machines,
    };
  }
  async connectLocal(connection: LocalConnection) {
    if (
      this.closed ||
      this.options.mode !== "dual" ||
      (this.localId && this.localId !== connection.machineId)
    ) {
      connection.close();
      throw Error("wrong_local_target");
    }
    // Loopback authentication precedes project discovery. Exclude the verified
    // identity even if the local project index is slow or unavailable.
    if (!connection.connected || !connection.machineId || !connection.epochId) {
      connection.close();
      throw Error("offline");
    }
    // A resumed service may be the first to establish an identity after reset.
    // Invalidate Hub opens made without that exclusion before binding it locally.
    if (!this.localId && this.options.localPaused) this.disconnectHub();
    this.localId = connection.machineId;
    this.localName = connection.machineName;
    if (connection.formFactor) this.formFactors.set(this.localId, connection.formFactor);
    this.identified = true;
    this.clients.get(this.localId)?.disconnect();
    this.clients.delete(this.localId);
    this.names.delete(this.localId);
    this.publish();
    // An unavailable Hub must not delay local readiness.
    if (this.waiting && this.hubId)
      void this.connectHub(this.hubId, this.waiting).catch(() => this.publish());
    await this.options.local.connect(connection);
    if (this.closed || !connection.connected) throw Error("offline");
  }
  async connectHub(hubId: string, open: OpenHub) {
    if (this.closed || !hubId || (this.hubId && this.hubId !== hubId)) throw Error("wrong_hub");
    this.hubId = hubId;
    this.disconnectHub();
    if (this.waitingForLocal) {
      this.waiting = open;
      return;
    }
    const generation = this.generation;
    const hub = await open(this.localId ? [this.localId] : []);
    if (generation !== this.generation || hub.directory().hub.hubId !== hubId) {
      hub.close();
      throw Error("wrong_hub");
    }
    this.hub = hub;
    hub.onClose(() => {
      if (this.hub === hub) this.disconnectHub();
    });
    hub.onDirectory((directory) => {
      if (this.hub === hub) this.receive(directory);
    });
    this.receive(hub.directory());
    if (this.localId)
      hub.onLocalPresence?.(this.localId, (machine) => {
        if (this.hub !== hub || (machine && machine.machineId !== this.localId)) return;
        this.hubLocal = machine;
        this.publish();
      });
    hub.onAssistantName?.((name) => {
      if (this.hub !== hub || this.assistantName === name) return;
      this.assistantName = name;
      this.publish();
    });
  }
  private receive(directory: HubDirectorySnapshot) {
    if (directory.hub.hubId !== this.hubId) {
      this.disconnectHub();
      return;
    }
    const previous = new Map(this.online);
    this.presence.clear();
    this.online.clear();
    for (const machine of directory.machines) {
      if (machine.machineId === this.localId) {
        this.hubLocal = machine;
        continue;
      }
      this.names.set(machine.machineId, machine.name);
      if (machine.formFactor) this.formFactors.set(machine.machineId, machine.formFactor);
      this.presence.set(machine.machineId, machine.status);
      if (machine.status === "online") {
        // Preserve the identity of this uninterrupted presence. Even an identical
        // handshake after an offline transition must invalidate pending opens.
        const old = previous.get(machine.machineId);
        this.online.set(
          machine.machineId,
          old && old.epochId === machine.epochId && old.startedAt === machine.startedAt
            ? old
            : { ...machine },
        );
      }
    }
    // Directory snapshots include offline peers. Only absence from a complete
    // snapshot revokes a route. Transport closure never runs this reconciliation.
    for (const id of this.names.keys()) {
      if (this.presence.has(id)) continue;
      this.remoteListeners.get(id)?.();
      this.remoteListeners.delete(id);
      this.names.delete(id);
      this.formFactors.delete(id);
      this.opening.delete(id);
      this.clients.get(id)?.disconnect();
      this.clients.delete(id);
    }
    for (const [id, before] of previous) {
      const after = this.online.get(id);
      if (after !== before) {
        this.opening.delete(id);
        this.clients.get(id)?.disconnect();
      }
    }
    this.publish();
  }
  select(machineId: string) {
    if (this.closed) throw Error("closed");
    if (this.localId === machineId) return this.options.local;
    if (!this.hubId || !this.names.has(machineId)) throw Error("unknown_machine");
    let client = this.clients.get(machineId);
    if (!client) {
      client = this.options.remote(this.hubId, machineId);
      const current = client.snapshot();
      if (
        client === this.options.local ||
        current.connected ||
        (current.machineId && current.machineId !== machineId)
      )
        throw Error("wrong_machine_cache");
      this.clients.set(machineId, client);
      this.remoteListeners.set(
        machineId,
        client.subscribe(() => this.publish(machineId)),
      );
    }
    return client;
  }
  async open(machineId: string) {
    const client = this.select(machineId);
    const opening = this.opening.get(machineId);
    if (opening) return opening;
    if (client.connected) return client;
    const hub = this.hub;
    const machine = this.online.get(machineId);
    if (machineId === this.localId || !hub || !machine) throw Error("offline");
    const request = this.attach(client, hub, machine);
    this.opening.set(machineId, request);
    try {
      return await request;
    } finally {
      if (this.opening.get(machineId) === request) this.opening.delete(machineId);
    }
  }
  private async attach(client: LocalClient, hub: HubClient, machine: MachineState) {
    const { machineId, epochId } = machine;
    const connection = await hub.openMachine(machineId);
    const target = this.online.get(machineId);
    if (
      this.hub !== hub ||
      target !== machine ||
      connection.machineId !== machineId ||
      connection.epochId !== epochId
    ) {
      connection.close();
      throw Error("wrong_machine");
    }
    // Older Hubs omit the field from their directory but still proxy machine.status.
    if (connection.formFactor) this.formFactors.set(machineId, connection.formFactor);
    await client.connect(connection);
    if (this.hub !== hub || !connection.connected) throw Error("offline");
    return client;
  }
  forgetHub() {
    this.disconnectHub();
    this.hubId = undefined;
    for (const off of this.remoteListeners.values()) off();
    this.remoteListeners.clear();
    this.clients.clear();
    this.names.clear();
    this.presence.clear();
    this.publish();
  }
  disconnectHub() {
    this.generation++;
    this.waiting = undefined;
    const previous = this.hub;
    this.hub = undefined;
    this.hubLocal = undefined;
    this.assistantName = undefined;
    this.opening.clear();
    this.online.clear();
    for (const client of this.clients.values()) client.disconnect();
    previous?.close();
    if (previous) this.publish();
  }
  async probeHub(): Promise<boolean> {
    const hub = this.hub;
    if (this.closed || !hub) return false;
    if (!hub.probe) return true;
    const healthy = await hub.probe();
    if (!healthy && this.hub === hub) this.disconnectHub();
    return healthy;
  }
  disconnect() {
    this.closed = true;
    for (const off of this.remoteListeners.values()) off();
    this.remoteListeners.clear();
    for (const off of this.unlisten) off();
    this.unlisten.clear();
    this.listeners.clear();
    this.disconnectHub();
    if (this.options.mode === "dual") this.options.local.disconnect();
  }
}
