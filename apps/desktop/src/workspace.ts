import { createHash, randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { join } from "node:path";
import {
  assistantMediaFiles,
  ConnectionMonitor,
  DualClient,
  FileLocalStorage,
  fetchHubTranscriptPage,
  type HubClient,
  type HubCredentials,
  LocalClient,
  type LocalConnection,
  PrivateJsonFile,
  parseDispatchAction,
  parseProjectRequest,
  parseTaskAction,
} from "@koto/client-core";
import {
  harnessCatalogEntrySchema,
  hubEnrollIssueMachineResultSchema,
  parseKotoUri,
} from "@koto/protocol";
import { collectHtmlResources, htmlBodyLimit } from "@koto/transport/html-preview";
import { type HubStatus, type Intent, type Mode, StatusDenied, type View } from "./access.ts";
import { AssistantDesktop, assistantFailure } from "./assistant.ts";
import { displayAttachment } from "./attachment-display.ts";
import type { AttachmentServices } from "./attachment-input.ts";
import { avatarSettings } from "./avatar-main.ts";
import type { DiffRequest } from "./diff-access.ts";
import type { FileRequest, FileResult } from "./file-access.ts";
import { historyBytes, remoteDirectory } from "./history-cache.ts";
import { readHtmlSnapshot } from "./html-snapshot.ts";
import { LayoutStore } from "./layout-store.ts";
import { LocalDesktop, type LocalDesktopCache } from "./local.ts";
import { PreviewStore } from "./preview-store.ts";
import type { DesktopProfile } from "./profile.ts";
import { ReadProgress } from "./read-progress.ts";
import { ReviewSession } from "./review-session.ts";
import type { ServiceAction, ServiceReport } from "./service-settings.ts";
import { sessionDirectory } from "./session-directory.ts";
import type { SettingsRequest, SettingsResult } from "./settings-access.ts";
import { assistantSettings } from "./settings-main.ts";
import type { FileIntent } from "./system-external.ts";
import { parseDesktopLink } from "./system-routing.ts";
import type { TerminalFrame, TerminalRequest } from "./terminal-access.ts";
import { terminalAction } from "./terminal-actions.ts";
import { TerminalScreens } from "./terminal-screens.ts";

// Only the fields needed to compose a first message. Never retain CLI arguments or account data.
const offlineCatalog = harnessCatalogEntrySchema
  .pick({
    harnessId: true,
    displayName: true,
    customDisplayName: true,
    enabled: true,
    status: true,
    models: true,
    capabilities: true,
    defaultModel: true,
    defaultThinkingLevel: true,
    hiddenModels: true,
    detectedDefaultModel: true,
    detectedDefaultThinkingLevel: true,
  })
  .array();

interface Operations extends AttachmentServices {
  saveAttachment?(name: string, data: Buffer, current: () => boolean): Promise<boolean>;
  localEnrolled?(): boolean;
  terminalWeb?(url: string, current: () => boolean): Promise<unknown>;
  terminalData?(frame: TerminalFrame): void | Promise<void>;
  connect(
    mode: Exclude<Mode, "remote">,
    action: "connect" | "enable" | "takeover",
    offer: (value: boolean) => void,
    isCurrent: () => boolean,
  ): Promise<LocalConnection>;
  open(credentials: HubCredentials): Promise<HubClient>;
  enroll(uri: string): Promise<HubCredentials>;
  pick(): Promise<string | undefined>;
  confirm(origin: string): boolean;
  copyLink?(link: string): Promise<void>;
  clipboard(): string | Promise<string>;
}

function emptyClient() {
  return new LocalClient({
    storage: {
      load: () => undefined,
      save() {
        throw Error("missing_target");
      },
    },
  });
}

export function applicationLocation(executable: string) {
  return executable.replace(/(\.app)\/Contents\/MacOS\/[^/]+$/, "$1");
}

export class DesktopWorkspace {
  private readonly installationPath = applicationLocation(process.execPath);
  private readonly layouts: LayoutStore;
  private readonly root: string;
  private readonly profile: DesktopProfile;
  private readonly io: Operations;
  private readonly publish: (view: View) => void;
  private assistant: AssistantDesktop | undefined;
  private pendingName?: { bindingId: string; displayName: string } | undefined;
  private localEnrolled = false;
  private revision = 0;
  private directoryRefresh: ReturnType<typeof setTimeout> | undefined;
  private sessionNavigationOrigin: string | undefined;
  private key = randomUUID();
  private local!: LocalClient;
  private dual!: DualClient;
  private active!: LocalDesktop;
  private machine: string | undefined;
  private repair = false;
  private incompatibleHub = false;
  private takeover = false;
  private closed = false;
  private pairing = false;
  private connecting: Promise<void> | undefined;
  private linking: Promise<void> | undefined;
  private probingHub: Promise<void> | undefined;
  private localTimer: ReturnType<typeof setTimeout> | undefined;
  private hubTimer: ReturnType<typeof setTimeout> | undefined;
  private localDelay = 1000;
  private hubDelay = 1000;
  private localWanted = false;
  private stopping = false;
  private readonly readProgress = new ReadProgress(() => {
    if (!this.closed) this.publish(this.view());
  });
  private lastTopology = "";
  private failure: string | undefined;
  private readonly machineCaches = new Map<string, LocalDesktopCache>();
  private readonly connections = new Map<string, LocalConnection>();

  constructor(
    root: string,
    profile: DesktopProfile,
    io: Operations,
    publish: (view: View) => void,
  ) {
    this.root = root;
    this.layouts = new LayoutStore(root);
    this.profile = profile;
    this.io = io;
    this.publish = publish;
    this.reset();
  }
  private get mode() {
    return this.profile.current.mode ?? "embedded";
  }
  private get remote() {
    return this.mode === "remote" || !!this.machine;
  }
  private monitor: ConnectionMonitor | undefined;
  connectionEvent(kind: "network" | "suspended") {
    this.monitor?.record(kind);
    if (kind === "suspended") {
      this.probingHub = undefined;
      return;
    }
    if (this.closed) return;
    const status = this.hubStatus();
    if (status === "offline") {
      void this.link();
      return;
    }
    if (status === "connected") {
      void this.probeHub();
    }
  }
  private probeHub() {
    if (this.probingHub || this.linking || this.closed) return this.probingHub;
    const dual = this.dual;
    const task = dual
      .probeHub()
      .catch(() => false)
      .then((healthy) => {
        if (dual !== this.dual || this.closed) return;
        if (!healthy && this.hubStatus() === "offline") void this.link();
      })
      .finally(() => {
        if (this.probingHub === task) this.probingHub = undefined;
      });
    this.probingHub = task;
    return task;
  }
  private reset() {
    this.close();
    this.closed = false;
    this.takeover = false;
    this.failure = undefined;
    this.connecting = undefined;
    this.linking = undefined;
    this.probingHub = undefined;
    this.machineCaches.clear();
    this.connections.clear();
    this.localDelay = this.hubDelay = 1000;
    this.lastTopology = "";
    const { pairing, machines, mode, localId, selected } = this.profile.current;
    this.incompatibleHub = false;
    this.repair = !!pairing && !this.profile.credentials;
    this.localWanted =
      this.mode !== "remote" && !this.profile.current.servicePaused && !!(mode || pairing);
    this.local =
      this.mode === "remote"
        ? emptyClient()
        : new LocalClient({
            independentDrafts: true,
            storage: new FileLocalStorage(
              join(this.root, this.profile.current.localCache ?? "local"),
            ),
          });
    this.dual = new DualClient({
      mode: this.mode === "remote" ? "remote" : "dual",
      local: this.local,
      localPaused: this.profile.current.servicePaused,
      localId,
      hubId: pairing?.hubId,
      localFormFactor: this.profile.current.localFormFactor,
      knownRemotes: machines,
      remote: (hubId, id) => {
        if (!pairing || hubId !== pairing.hubId) throw new StatusDenied();
        return new LocalClient({
          independentDrafts: true,
          storage: new FileLocalStorage(remoteDirectory(this.root, pairing.scope, id)),
          offlineHistory: async (input) => {
            const services = this.dual?.services();
            if (!services?.connected) return undefined;
            return fetchHubTranscriptPage(
              (method, params) => services.request(method, params),
              input,
            );
          },
        });
      },
    });
    this.bind(
      machines.some((m) => m.machineId === selected) && selected !== this.dual.snapshot().localId
        ? selected
        : undefined,
    );
    const auth = this.profile.credentials;
    this.monitor =
      auth && pairing
        ? new ConnectionMonitor(join(this.root, `assistant-${pairing.scope}`))
        : undefined;
    if (auth && pairing) {
      try {
        this.assistant = new AssistantDesktop(
          join(this.root, `assistant-${pairing.scope}`),
          auth.hubId,
          auth.deviceId,
          () => {
            if (!this.closed) this.publish(this.view());
          },
        );
      } catch {
        this.failure = "无法读取本地会话，请检查可用空间与文件权限。";
      }
    }
    this.dual.subscribe((machine) => this.changed(machine));
  }
  start(awaitUpdate = false) {
    if (awaitUpdate && this.mode === "embedded") this.localWanted = false;
    if (this.localWanted) void this.direct("connect");
    if (!this.dual.waitingForLocal) void this.link();
  }
  canRestoreService() {
    return (
      !this.closed &&
      this.mode === "embedded" &&
      !this.profile.current.servicePaused &&
      !this.stopping
    );
  }
  private restoring = false;
  async reconnectAfterUpdate() {
    this.restoring = true;
    clearTimeout(this.localTimer);
    this.localTimer = undefined;
    try {
      const id = this.profile.current.localId;
      for (let attempt = 0; attempt < 2; attempt++) {
        if (!this.canRestoreService()) return false;
        if (!this.local.connected) await this.direct("connect");
        if (this.local.connected)
          return !this.takeover && (!id || this.dual.snapshot().localId === id);
        if (!attempt) await new Promise((resolve) => setTimeout(resolve, 2500));
      }
      this.localWanted = false;
      clearTimeout(this.localTimer);
      this.localTimer = undefined;
      return false;
    } finally {
      this.restoring = false;
    }
  }
  private stopTerminal?: () => void;
  private readonly terminalScopes = new TerminalScreens();
  private terminalTarget: Pick<TerminalRequest, "scope" | "targetKey" | "sessionId"> | undefined;
  close() {
    this.dropSide();
    this.stopTerminal?.();
    this.readProgress.close();
    this.closed = true;
    this.clearRecovery();
    clearTimeout(this.directoryRefresh);
    this.review.close();
    this.stopReading();
    this.searchController?.abort();
    this.assistant?.close();
    this.assistant = undefined;
    clearTimeout(this.localTimer);
    clearTimeout(this.hubTimer);
    this.localTimer = this.hubTimer = undefined;
    this.probingHub = undefined;
    this.active?.close();
    this.connections.clear();
    this.dual?.disconnect();
  }
  private cacheFor(id?: string): LocalDesktopCache {
    const key = id ?? "__local__";
    let entry = this.machineCaches.get(key);
    if (!entry) {
      entry = { workspaceOptions: new Map() };
      const { pairing, localCache } = this.profile.current;
      const directory = id
        ? pairing && remoteDirectory(this.root, pairing.scope, id)
        : join(this.root, localCache ?? "local");
      if (directory) {
        const file = new PrivateJsonFile(directory, "composer-models.json", (value) =>
          offlineCatalog.parse(value),
        );
        entry.saveCatalog = (catalog) => {
          try {
            file.save(catalog);
          } catch {
            /* Cache failure must not block online sends. */
          }
        };
        try {
          entry.catalog = file.load();
        } catch {
          /* Reload on connection. */
        }
      }
      this.machineCaches.set(key, entry);
    }
    return entry;
  }
  private bind(id?: string) {
    this.dropSide();
    this.review.close();
    this.stopReading();
    this.stopTerminal?.();
    this.terminalScopes.clear();
    this.terminalTarget = undefined;
    const client = id ? this.dual.select(id) : this.local;
    this.active?.close();
    this.assistant?.invalidate();
    this.sessionNavigationOrigin = undefined;
    this.key = randomUUID();
    const key = this.key;
    this.machine = id;
    const unsubscribe = client.terminals.subscribe((sid) => {
      if (
        !this.closed &&
        this.key === key &&
        (client.snapshot().session?.sessionId === sid ||
          client.draftWorkspace?.sessionId === sid ||
          this.terminalScopes.has(sid))
      )
        this.publish(this.view());
    });
    const stop = client.terminals.onData((sessionId, id, data, replay) => {
      const scope = this.terminalScopes.scope(sessionId, id);
      if (scope && key === this.key && !this.closed)
        return this.io.terminalData?.({
          targetKey: key,
          scope,
          sessionId,
          id,
          data,
          ...(replay ? { replay } : {}),
        });
    });
    this.stopTerminal = () => {
      unsubscribe();
      stop();
    };
    this.active = new LocalDesktop(
      client,
      {
        localPaths: !this.remote,
        connection: () => (id ? this.dual.connection(id) : this.connections.get("__local__")),
        attachment: async (kind, current) => {
          const active = () => !this.closed && this.key === key && current();
          if (!active()) return;
          const result = await this.io.attachment?.(kind, active);
          return active() ? result : undefined;
        },
        pick: async () => {
          if (this.remote || key !== this.key) throw new StatusDenied();
          const path = await this.io.pick();
          if (key !== this.key || this.closed) throw new StatusDenied();
          return path;
        },
      },
      (view) => {
        if (key === this.key && !this.closed) this.publish(this.wrap(view));
      },
      this.cacheFor(id),
    );
  }
  private hubStatus(): HubStatus {
    if (this.repair) return "reconnect";
    if (!this.profile.credentials) return "unpaired";
    if (this.dual.waitingForLocal) return "waiting";
    return this.dual.snapshot().hubConnected ? "connected" : "offline";
  }
  private get layoutPairing() {
    return this.remote ? this.profile.current.pairing?.scope : undefined;
  }
  private wrap(view: View): View {
    if (this.sideView && this.sideView.parent !== view.sessionId) this.dropSide();
    let workbench: View["workbench"];
    let layoutPreview: View["layoutPreview"];
    try {
      const target = { ...view, remote: this.remote };
      workbench = this.layouts.open(target, this.layoutPairing);
      if (!workbench) layoutPreview = this.layouts.preview(target, this.layoutPairing);
    } catch {
      view = { ...view, error: view.error ?? "无法恢复工作台布局，请检查本机文件权限。" };
    }
    const workspaceId = view.sessionId ?? view.draftWorkspace?.sessionId;
    this.terminalTarget =
      view.connected && workbench && workspaceId && !view.strategy?.settled
        ? { scope: workbench.scope, targetKey: this.key, sessionId: workspaceId }
        : undefined;
    const terminals = this.terminalTarget
      ? this.active.terminals.list(this.terminalTarget.sessionId)
      : undefined;
    const backgroundTerminals = this.terminalScopes.visit(
      workspaceId,
      this.terminalTarget?.scope,
      (sid) => this.active.terminals.list(sid),
      view.strategy?.settled ? undefined : layoutPreview?.scope,
    );
    const { machines, assistantName } = this.dual.snapshot();
    const assistant = this.assistant?.view();
    if (this.pendingName && assistant?.binding?.bindingId === this.pendingName.bindingId) {
      assistant.binding = { ...assistant.binding, displayName: this.pendingName.displayName };
    }
    const machineId = this.machine ?? view.machineId;
    const workspaceOptionsStatus = view.workspaceOptionsStatus;
    return {
      ...view,
      workbench,
      ...(workbench
        ? {
            deletedSessions: (this.machine
              ? this.dual.select(this.machine)
              : this.local
            ).deletedSessions(),
          }
        : {}),
      layoutPreview,
      terminals,
      backgroundTerminals,
      revision: ++this.revision,
      installationPath: this.installationPath,
      editor: this.profile.current.editor ?? "vscode",
      needsSetup: !this.profile.current.setupComplete,
      mode: this.mode,
      targetKey: this.key,
      remote: this.remote,
      hubStatus: this.hubStatus(),
      recovery: this.recovery,
      localEnrolled: this.localEnrolled,
      assistantName: assistant?.binding?.displayName ?? assistantName,
      assistant,
      readProgress: this.readProgress.snapshot(),
      draftLaunchScope:
        !view.sessionId && view.activeDraftId && view.projectId && !view.draftWorkspace
          ? createHash("sha256")
              .update(
                JSON.stringify([
                  this.key,
                  view.activeDraftId,
                  view.projectId,
                  view.composer?.worktreeId,
                  view.composer?.createWorktree,
                ]),
              )
              .digest("hex")
          : undefined,
      sessionDrafts: machines
        .flatMap((m) =>
          this.dual
            .select(m.machineId)
            .draftRows()
            .map((row) => ({
              ...row,
              machineId: m.machineId,
              machine: m.local ? "本机" : m.name,
            })),
        )
        .sort((a, b) => b.updatedAt - a.updatedAt),
      sessionCreations: machines
        .flatMap((m) =>
          this.dual
            .select(m.machineId)
            .creationRows()
            .map((row) => ({
              ...row,
              machineId: m.machineId,
              machine: m.local ? "本机" : m.name,
            })),
        )
        .sort((a, b) => (Date.parse(b.createdAt) || 0) - (Date.parse(a.createdAt) || 0)),
      directory: sessionDirectory(
        machines,
        (id) => this.dual.select(id).sessionDirectory(),
        (machineId, sessionId) => this.dual.select(machineId).creationOrigin(sessionId),
      ),
      machines,
      machineId,
      ...(this.connecting && !this.failure && !machines.some((m) => m.local && m.connected)
        ? { connectingLocal: true }
        : {}),
      ...(workspaceOptionsStatus ? { workspaceOptionsStatus } : {}),
      takeoverAvailable: this.takeover && !this.remote,
      error: view.error ?? this.failure,
    };
  }
  currentView() {
    return this.view();
  }
  private view() {
    return this.wrap(this.active.view());
  }
  private changed(changedMachine?: string) {
    if (this.closed) return;
    const next = this.dual.snapshot();
    const stamp = JSON.stringify(next);
    if (stamp === this.lastTopology) {
      // LocalDesktop publishes the selected Machine. Other connected Machines
      // also contribute rows to the sidebar, even when topology is unchanged.
      if (changedMachine && changedMachine !== (this.machine ?? next.localId))
        this.publish(this.view());
      return;
    }
    this.lastTopology = stamp;
    if (next.hubConnected) this.clearRecovery();
    if (this.machine && !next.machines.some((m) => !m.local && m.machineId === this.machine))
      this.bind();
    if (
      this.machine &&
      this.dual.select(this.machine).connected &&
      !this.active.view().harnesses.length
    )
      void this.active.loadCatalog().catch(() => {});
    const { pairing } = this.profile.current;
    if (next.hubConnected && pairing) {
      for (const { machineId } of this.profile.current.machines) {
        if (next.machines.some((m) => m.machineId === machineId)) continue;
        this.machineCaches.delete(machineId);
        try {
          rmSync(remoteDirectory(this.root, pairing.scope, machineId), {
            recursive: true,
            force: true,
          });
        } catch {
          this.failure = "访问权限已撤销，无法清除部分离线记录，请检查文件权限。";
        }
      }
    }
    const machines = next.machines
      .filter((m) => !m.local)
      .map(({ machineId, name, formFactor }) => ({ machineId, name, formFactor }));
    try {
      this.profile.save({
        ...this.profile.current,
        localId: next.localId ?? this.profile.current.localId,
        localFormFactor: next.localId
          ? next.machines.find((item) => item.local)?.formFactor
          : this.profile.current.localFormFactor,
        machines,
        selected: this.machine,
      });
    } catch {
      this.failure = "无法保存设备列表，请检查可用空间。";
    }
    this.publish(this.view());
    this.retry();
  }
  private recovery: View["recovery"];
  private recoveryTimers: ReturnType<typeof setTimeout>[] = [];
  private clearRecovery() {
    for (const timer of this.recoveryTimers) clearTimeout(timer);
    this.recoveryTimers = [];
    this.recovery = undefined;
  }
  private retry() {
    if (this.closed) return;
    if (
      !this.stopping &&
      !this.restoring &&
      this.localWanted &&
      !this.local.connected &&
      !this.localTimer &&
      !this.connecting
    ) {
      this.localTimer = setTimeout(() => {
        this.localTimer = undefined;
        void this.direct("connect");
      }, this.localDelay);
      this.localDelay = Math.min(30000, this.localDelay * 2);
    }
    const network = this.hubStatus();
    if (network !== "offline") this.clearRecovery();
    else if (!this.recoveryTimers.length) {
      const notify = (stage: View["recovery"]) => {
        this.recovery = stage;
        this.publish(this.view());
      };
      this.recoveryTimers = [
        setTimeout(() => notify("retrying"), 5000),
        setTimeout(() => notify("unreachable"), 30001),
      ];
    }
    if (network === "offline" && !this.incompatibleHub && !this.hubTimer && !this.linking) {
      this.hubTimer = setTimeout(
        () => {
          this.hubTimer = undefined;
          if (this.hubStatus() === "offline") this.monitor?.record("retry");
          void this.link();
        },
        this.hubDelay * (0.75 + Math.random() * 0.25),
      );
      this.hubDelay = Math.min(2000, this.hubDelay * 2);
    }
  }
  private direct(action: "connect" | "enable" | "takeover") {
    if (this.stopping) throw new StatusDenied();
    if (this.connecting) return this.connecting;
    const dual = this.dual;
    const mode = this.mode;
    if (mode === "remote" || this.closed) throw new StatusDenied();
    clearTimeout(this.localTimer);
    this.localTimer = undefined;
    if (!this.profile.current.servicePaused) this.localWanted = true;
    const key = this.key;
    // Passive reconnects follow the local route. An explicit management action
    // also needs the initiating target to remain selected through confirmation.
    const isCurrent = () =>
      dual === this.dual &&
      !this.closed &&
      mode === this.mode &&
      (action === "connect" || key === this.key);
    const task = async () => {
      const connection = await this.io.connect(
        mode,
        action,
        (available) => {
          if (isCurrent()) this.takeover = available;
        },
        isCurrent,
      );
      if (!isCurrent()) {
        connection.close();
        return;
      }
      this.localEnrolled = this.io.localEnrolled?.() ?? false;
      this.connections.set("__local__", connection);
      connection.onClose(() => {
        if (this.connections.get("__local__") === connection) {
          this.connections.delete("__local__");
        }
      });
      await dual.connectLocal(connection);
      if (dual !== this.dual || this.closed) return;
      if (!this.profile.current.mode || this.profile.current.servicePaused)
        this.profile.save({ ...this.profile.current, mode, servicePaused: undefined });
      this.localWanted = true;
      if (!this.remote) this.failure = undefined;
      this.localDelay = 1000;
      if (this.profile.credentials) void this.link();
      if (!this.remote) await this.active.loadCatalog();
      await this.local.requestSessions().catch(() => {});
    };
    this.connecting = task()
      .catch((error) => {
        if (!isCurrent()) return;
        if (dual.snapshot().identified && this.profile.credentials) void this.link();
        const incompatible = error?.code === "protocol_incompatible";
        if (incompatible) this.localWanted = false;
        if (!this.remote)
          this.failure = incompatible
            ? "Koto 与本机后台服务版本不兼容，请升级后重新连接"
            : error?.name === "ManagedError"
              ? error.message
              : "无法连接本机，请确认本机后台服务已启动后重试";
      })
      .finally(() => {
        if (dual !== this.dual || this.closed) return;
        this.connecting = undefined;
        this.publish(this.view());
        this.retry();
      });
    return this.connecting;
  }
  private link() {
    if (this.linking) return this.linking;
    const auth = this.profile.credentials;
    const dual = this.dual;
    if (!auth || this.repair || this.closed || this.dual.waitingForLocal) return;
    clearTimeout(this.hubTimer);
    this.hubTimer = undefined;
    this.incompatibleHub = false;
    const task = async () => {
      if (!dual.snapshot().hubConnected)
        await dual.connectHub(auth.hubId, async () => {
          const hub = await this.io.open(auth);
          hub.onRevoked?.(() => {
            if (
              dual === this.dual &&
              !this.closed &&
              this.profile.credentials === auth &&
              hub.directory().hub.hubId === auth.hubId
            )
              this.revoke();
          });
          if (
            this.monitor &&
            dual === this.dual &&
            !this.closed &&
            hub.directory().hub.hubId === auth.hubId
          )
            hub.monitor?.(this.monitor);
          return hub;
        });
      if (dual !== this.dual || this.closed) return;
      const services = dual.services();
      if (services) this.readProgress.connect(services);
      if (services) this.assistant?.connect(services);
      if (this.mode === "remote" && !this.machine) {
        const first = dual.snapshot().machines[0];
        if (first) this.select(first.machineId);
      }
      if (this.machine) {
        const selected = dual.select(this.machine);
        if (selected.connected) {
          void this.active.loadCatalog().catch(() => {});
        } else {
          selected.ensureOfflineHistory();
        }
      }
      this.hubDelay = 1000;
    };
    this.linking = task()
      .catch((error) => {
        if (dual !== this.dual || this.closed) return;
        if (
          !dual.snapshot().hubConnected &&
          (error?.code === "unauthorized" || error?.code === "forbidden")
        )
          this.repair = true;
        if (error?.code === "protocol_incompatible") {
          this.failure = "Hub 与 Koto 版本不兼容，请升级后重新连接";
          this.incompatibleHub = true;
        }
      })
      .finally(() => {
        if (dual !== this.dual || this.closed) return;
        this.linking = undefined;
        this.publish(this.view());
        this.retry();
      });
    return this.linking;
  }
  private select(id: string, navigationOrigin?: string) {
    const device = this.dual.snapshot().machines.find((m) => m.machineId === id);
    if (!device) throw new StatusDenied();
    const previous = this.machine ? this.dual.select(this.machine) : this.local;
    if (previous.activeDraftId) previous.listDraft(previous.activeDraftId);
    this.bind(device.local ? undefined : id);
    this.sessionNavigationOrigin = navigationOrigin;
    this.profile.save({ ...this.profile.current, selected: this.machine });
    this.publish(this.view());
  }
  private revoke() {
    const { pairing, machines } = this.profile.current;
    if (!pairing || !this.profile.credentials) return;
    this.profile.unpair();
    this.assistant?.close();
    this.assistant = undefined;
    this.monitor = undefined;
    this.readProgress.close();
    this.bind();
    this.dual.forgetHub();
    clearTimeout(this.hubTimer);
    this.hubTimer = undefined;
    this.machineCaches.clear();
    for (const directory of [
      join(this.root, `assistant-${pairing.scope}`),
      ...machines.map((m) => remoteDirectory(this.root, pairing.scope, m.machineId)),
    ]) {
      try {
        rmSync(directory, { recursive: true, force: true });
      } catch {
        this.failure = "访问权限已撤销，无法清除部分离线记录，请检查文件权限。";
      }
    }
    this.publish(this.view());
  }
  private async pairingAction(kind: "copyLink" | "unpair" | "enrollLocal", targetKey: string) {
    if (this.closed || targetKey !== this.key || this.pairing || !this.profile.current.pairing)
      throw new StatusDenied();
    if (kind === "unpair") {
      const { scope } = this.profile.current.pairing;
      const directories = this.profile.current.machines.map(({ machineId }) =>
        remoteDirectory(this.root, scope, machineId),
      );
      const previous = this.assistant;
      this.profile.unpair();
      this.reset();
      try {
        historyBytes(directories, true);
        previous?.historyBytes(true);
      } catch {
        this.failure = "已解除配对，无法清除部分离线记录，请检查文件权限。";
      }
      this.start();
      this.publish(this.view());
      return;
    }
    const auth = this.profile.credentials,
      hub = this.dual.services();
    if (!auth || !hub?.connected || hub.hubId !== auth.hubId || hub.deviceId !== auth.deviceId)
      throw new StatusDenied();
    if (
      kind === "enrollLocal" &&
      (!this.local.connected || this.mode === "remote" || this.io.localEnrolled?.())
    )
      throw new StatusDenied();
    const reply = hubEnrollIssueMachineResultSchema.parse(
      await hub.request(
        "hub.enroll.issue_machine",
        { role: "machine", ttlSeconds: 600 },
        randomUUID(),
      ),
    );
    const route = parseKotoUri(reply.enrollUri);
    const origin = new URL(auth.hubUrl);
    if (
      this.closed ||
      this.key !== targetKey ||
      hub !== this.dual.services() ||
      !hub.connected ||
      reply.role !== "machine" ||
      route.kind !== "enroll" ||
      route.role !== "machine" ||
      route.code !== reply.code ||
      origin.protocol !== "https:" ||
      new URL(route.hub).href !== origin.href ||
      new URL(reply.hubUrl).href !== origin.href ||
      Date.parse(reply.expiresAt) <= Date.now() ||
      reply.ttlSeconds > 600
    )
      throw new StatusDenied();
    if (kind === "enrollLocal") {
      await this.local.enrollDevice(reply.enrollUri, auth.hubId);
      if (!this.closed && this.key === targetKey) {
        this.localEnrolled = true;
        this.publish(this.view());
      }
    } else {
      if (!this.io.copyLink) throw new StatusDenied();
      await this.io.copyLink(reply.enrollUri);
    }
  }
  async projects(raw: unknown) {
    if (
      raw &&
      typeof raw === "object" &&
      Object.keys(raw).length === 2 &&
      "targetKey" in raw &&
      typeof raw.targetKey === "string" &&
      "kind" in raw &&
      (raw.kind === "unpair" || raw.kind === "copyLink" || raw.kind === "enrollLocal")
    ) {
      await this.pairingAction(raw.kind, raw.targetKey);
      return;
    }
    const action = parseProjectRequest(raw);
    const current = () => !this.closed && this.key === action.targetKey;
    const device = this.dual.snapshot().machines.find((m) => m.machineId === action.machineId);
    if (
      !current() ||
      !device ||
      ((action.kind === "ceiling" || action.kind === "renameMachine") && !device.local)
    )
      throw new StatusDenied();
    const client = device.local ? this.local : this.dual.select(device.machineId);
    const result = await client.projectSettings(action, current);
    if (action.kind === "renameMachine" && current()) {
      this.dual.setLocalName(action.name);
    }
    return result;
  }
  async pair(deepLink?: string) {
    if (this.pairing) throw new StatusDenied();
    this.pairing = true;
    const key = this.key;
    try {
      const link = (deepLink ?? (await this.io.clipboard())).trim();
      if (this.closed || this.key !== key) return this.view();
      const parsed = parseDesktopLink(link);
      if (parsed.kind !== "enroll") throw Error();
      if (!this.profile.available())
        return { ...this.view(), error: "无法使用系统钥匙串，请解锁后重试" };
      if (!this.io.confirm(parsed.origin)) return this.view();
      const auth = await this.io.enroll(link);
      if (this.key !== key || this.closed) return this.view();
      this.profile.pair(auth);
      this.reset();
      this.start();
      await this.linking;
      return this.view();
    } catch {
      return { ...this.view(), error: "配对失败，请复制有效的客户端配对链接后重试" };
    } finally {
      this.pairing = false;
    }
  }
  private readonly review = new ReviewSession();
  private async launchDraftTerminal(
    client: LocalClient,
    input: TerminalRequest,
    allowed: () => boolean,
  ) {
    await client.prepareDraftWorkspace();
    const workspace = client.draftWorkspace;
    if (
      this.closed ||
      input.targetKey !== this.key ||
      !allowed() ||
      !workspace ||
      client.activeDraftId !== input.sessionId
    )
      throw new StatusDenied();
    const scope = this.view().workbench?.scope;
    if (!scope) throw new StatusDenied();
    void this.active.loadWorkspaceOptions(workspace.projectId).catch(() => {});
    return this.terminal(
      { kind: "open", targetKey: this.key, scope, sessionId: workspace.sessionId },
      allowed,
    );
  }
  terminal(input: TerminalRequest, allowed = () => true): ReturnType<typeof terminalAction> {
    const key = this.key;
    const client = this.machine ? this.dual.select(this.machine) : this.local;
    if (
      (input.kind === "open" || input.kind === "toggle") &&
      client.activeDraftId === input.sessionId &&
      key === input.targetKey &&
      !this.closed &&
      allowed() &&
      this.view().draftLaunchScope === input.scope
    ) {
      return this.launchDraftTerminal(client, input, allowed);
    }
    const current = () => {
      if (this.closed || key !== this.key || key !== input.targetKey || !allowed()) return false;
      const target = this.terminalTarget;
      return (
        !!target &&
        target.scope === input.scope &&
        input.sessionId === target.sessionId &&
        (client.snapshot().session?.sessionId ?? client.draftWorkspace?.sessionId) ===
          target.sessionId
      );
    };
    if (input.kind === "link") {
      const selected = () => {
        if (!current()) return false;
        const panel = client.terminals.list(input.sessionId);
        return (
          !panel.collapsed &&
          panel.activeId === input.id &&
          panel.items.some((item) => item.id === input.id)
        );
      };
      if (!this.io.terminalWeb || !selected()) throw new StatusDenied();
      return this.io.terminalWeb(input.url, selected).then(() => undefined);
    }
    return terminalAction(client, this.root, this.layoutPairing, input, current);
  }
  diff(input: DiffRequest) {
    const active = this.active;
    const current = () => {
      if (this.closed || this.key !== input.targetKey || this.active !== active) return false;
      const view = this.currentView();
      return (
        (view.sessionId ?? view.draftWorkspace?.sessionId) === input.sessionId &&
        input.scope === view.workbench?.scope &&
        !!view.connected
      );
    };
    return this.review.request(input, () => active.workspaceDiff(input.sessionId), current);
  }
  readonly previews = new PreviewStore();
  private searchController?: AbortController;
  private readonly reads = new Map<
    string,
    {
      request: Extract<FileRequest, { kind: "read" | "media" }>;
      controller: AbortController;
      url?: string;
    }
  >();
  private latestRead: string | undefined;
  private stopReading() {
    for (const job of this.reads.values()) job.controller.abort();
    this.reads.clear();
    this.latestRead = undefined;
    this.displayedFile = undefined;
    this.previews.clear();
  }
  private displayedFile:
    | { scope: string; path: string; revision: string; readId: string }
    | undefined;
  async authorizeFile(input: FileIntent) {
    const displayed = this.displayedFile;
    if (
      !displayed ||
      displayed.path !== input.path ||
      displayed.scope !== input.scope ||
      this.closed ||
      this.remote ||
      this.key !== input.targetKey ||
      this.currentView().workbench?.scope !== input.scope
    )
      throw new StatusDenied();
    await this.active.workspaceFiles(input.sessionId).verify(input.path, displayed.revision);
    if (
      this.closed ||
      this.displayedFile !== displayed ||
      this.key !== input.targetKey ||
      this.remote
    )
      throw new StatusDenied();
  }
  private async attachment(
    input: Extract<FileRequest, { kind: "saveAttachment" | "attachmentImage" }>,
  ): Promise<FileResult> {
    const { id, sessionId, scope, targetKey } = input;
    const save = input.kind === "saveAttachment";
    const assistant = this.assistant;
    const side = scope === "side" ? this.sideView : undefined;
    const active = side?.desktop ?? this.active;
    const current = () => {
      if (this.closed) return false;
      if (scope === "side") {
        const view = active.view();
        return (
          !!side &&
          side === this.sideView &&
          side.key === targetKey &&
          this.active.view().sessionId === side.parent &&
          view.connected &&
          view.sessionId === sessionId
        );
      }
      if (targetKey !== this.key) return false;
      if (scope === "assistant")
        return (
          !!assistant && this.assistant === assistant && assistant.view().sessionId === sessionId
        );
      const view = this.currentView();
      return (
        active === this.active &&
        view.connected &&
        view.sessionId === sessionId &&
        scope === view.workbench?.scope
      );
    };
    if (!current()) throw new StatusDenied();
    try {
      let filename: string | undefined;
      let uri: string | undefined;
      if (scope === "assistant") {
        if (!assistant || (!save && input.thumbnail)) throw new StatusDenied();
        ({ filename, uri } = await assistant.attachment(sessionId, id, save));
      } else {
        if (save)
          filename = active
            .view()
            .rows.flatMap((row) => row.attachments ?? [])
            .find((file) => file.id === id)?.filename;
        uri = await active.attachmentImage(sessionId, id, !save && input.thumbnail, save);
      }
      if (!current()) throw new StatusDenied();
      if (save) {
        if (!uri || !filename || !this.io.saveAttachment) throw Error("missing_file");
        const data = Buffer.from(uri.slice(uri.indexOf(",") + 1), "base64");
        const saved = await this.io.saveAttachment(filename, data, current);
        return { kind: saved ? "saved" : "cancelled" };
      }
      const display = uri && (await displayAttachment(uri, input.previewMaxPixel));
      if (!current()) throw new StatusDenied();
      return { kind: "attachmentImage", uri: display };
    } catch (error) {
      if (error instanceof Error && error.message === "attachment_expired")
        return { kind: "error", expired: true, message: "附件已过期" };
      return { kind: "error", message: save ? "无法保存附件，请重试" : "图片暂不可用" };
    }
  }
  devService(target: import("./file-access.ts").FileTarget, url: string) {
    const { targetKey, sessionId, scope } = target;
    const active = this.desktopFor(targetKey);
    const parentId = active.view().sessionId;
    if (!parentId) throw new StatusDenied();
    const current = () => {
      const view = this.currentView();
      if (
        !sessionId ||
        active !== this.active ||
        this.key !== targetKey ||
        this.closed ||
        !view.connected ||
        parentId !== view.sessionId ||
        scope !== view.workbench?.scope
      )
        throw new StatusDenied();
    };
    current();
    const send = active.devService(parentId, sessionId, url);
    return { current, send };
  }
  private async snapshot({
    sessionId,
    targetKey,
    scope,
    snapshotId,
  }: Extract<FileRequest, { kind: "snapshot" }>): Promise<FileResult> {
    const active = this.desktopFor(targetKey);
    const assistant = scope === "assistant";
    const valid = () => {
      if (this.closed) return false;
      // Child tabs outlive the side transcript lease. Recheck ownership on every chunk.
      if (scope === "side" && targetKey === this.key)
        return active === this.active && active.ownsSide(sessionId);
      if (scope === "side")
        return (
          this.sideView?.key === targetKey &&
          this.active.view().sessionId === this.sideView.parent &&
          active.view().sessionId === sessionId
        );
      return (
        targetKey === this.key &&
        active === this.active &&
        (assistant
          ? this.assistant?.view().sessionId === sessionId
          : scope === "session" && active.view().sessionId === sessionId)
      );
    };
    if (!valid()) throw new StatusDenied();
    const hub = this.dual.services();
    const machineId = this.machine;
    const local = this.connections.get("__local__");
    try {
      const payload = await readHtmlSnapshot({ sessionId, snapshotId }, async (offset) => {
        if (!valid()) throw new StatusDenied();
        const method = "html.snapshot.chunk";
        const params = { sessionId, snapshotId, offset };
        if (assistant) return hub?.request(method, params);
        if (machineId) return hub?.request("hub.machine.proxy", { machineId, method, params });
        if (!this.remote) return local?.request(method, params);
        throw new StatusDenied();
      });
      if (!valid()) throw new StatusDenied();
      return { kind: "html", payload };
    } catch {
      return { kind: "error", message: "无法加载已保存的页面，请检查连接后重试。" };
    }
  }
  async files(input: FileRequest): Promise<FileResult> {
    if (input.kind === "snapshot") return this.snapshot(input);
    if (input.kind === "attachmentImage" || input.kind === "saveAttachment")
      return this.attachment(input);
    if (input.kind === "cancelRead") {
      const job = this.reads.get(input.readId);
      if (
        job &&
        job.request.scope === input.scope &&
        job.request.targetKey === input.targetKey &&
        job.request.sessionId === input.sessionId
      ) {
        this.reads.delete(input.readId);
        job.controller.abort();
        if (job.url) this.previews.release(job.url);
        if (this.displayedFile?.readId === input.readId) this.displayedFile = undefined;
      }
      return { kind: "cancelled" };
    }
    const side = input.scope === "side" ? this.sideView : undefined;
    const active = side?.desktop ?? this.active;
    const current = () => {
      if (this.closed) return false;
      if (input.scope === "side") {
        if (
          !side ||
          this.sideView !== side ||
          input.targetKey !== side.key ||
          input.kind !== "media" ||
          this.active.view().sessionId !== side.parent
        )
          return false;
        const view = active.view();
        return view.sessionId === input.sessionId && view.connected;
      }
      if (this.key !== input.targetKey || this.active !== active) return false;
      if (input.scope === "assistant")
        return input.kind === "media" && this.assistant?.view().sessionId === input.sessionId;
      const view = this.currentView();
      return (
        (view.sessionId ?? view.draftWorkspace?.sessionId) === input.sessionId &&
        input.scope === view.workbench?.scope &&
        !!view.connected
      );
    };
    if (!current()) throw new StatusDenied();
    if ((input.kind === "media" || input.kind === "read") && this.reads.has(input.readId))
      throw new StatusDenied();
    if (input.kind === "read") {
      this.latestRead = input.readId;
      this.displayedFile = undefined;
    }
    try {
      if (input.kind === "media" || input.kind === "read") {
        const web = input.kind === "media" && /^https?:\/\//i.test(input.path);
        const client = web
          ? undefined
          : input.scope === "assistant"
            ? assistantMediaFiles(
                async (params) =>
                  this.dual
                    .services()
                    ?.request("mind.media.chunk", { sessionId: input.sessionId, ...params }),
                () => {
                  if (!current()) throw new StatusDenied();
                },
              )
            : active.workspaceFiles(input.sessionId);
        const controller = new AbortController();
        this.reads.set(input.readId, { request: input, controller });
        const valid = () => current() && !controller.signal.aborted;
        try {
          const doc = await this.previews.open(
            client,
            input.path,
            {
              signal: controller.signal,
              ...(input.kind === "read" && input.revision ? { revision: input.revision } : {}),
            },
            valid,
            input.kind === "media",
          );
          if (!valid()) throw new StatusDenied();
          if ("url" in doc)
            this.reads.set(input.readId, { request: input, controller, url: doc.url });
          if (input.kind === "read" && !this.remote && this.latestRead === input.readId)
            this.displayedFile = {
              scope: input.scope,
              path: doc.path,
              revision: doc.revision,
              readId: input.readId,
            };
          return { kind: "read", document: doc };
        } catch (error) {
          if (this.reads.get(input.readId)?.controller === controller)
            this.reads.delete(input.readId);
          throw error;
        }
      }
      const client = active.workspaceFiles(input.sessionId);
      if (input.kind === "html") {
        const entry = input.path;
        const bytes = await client.readResource(entry, htmlBodyLimit).catch((error: unknown) => {
          if (error instanceof Error && error.message.includes("50 MiB"))
            throw Error("HTML 内容超过 2 MiB。");
          throw error;
        });
        const html = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        const resources = await collectHtmlResources(html, entry, async (path, remaining) => {
          if (!current()) throw new StatusDenied();
          return client.readResource(path, remaining);
        });
        if (!current()) throw new StatusDenied();
        return {
          kind: "html",
          payload: { entry, title: entry.split("/").at(-1) ?? entry, html, resources },
        };
      }
      if (input.kind === "watch") {
        await client.watch();
        if (!current()) throw new StatusDenied();
        return { kind: "invalidate" };
      }
      if (input.kind === "stat") {
        const revision = await client.revision(input.path);
        if (!current()) throw new StatusDenied();
        return { kind: "stat", revision };
      }
      if (input.kind === "list") {
        const { entries } = await client.list(input.path);
        if (!current()) throw new StatusDenied();
        return { kind: "list", entries };
      }
      if (input.kind === "search") {
        this.searchController?.abort();
        const job = new AbortController();
        this.searchController = job;
        const result = await client.search(input.query, input.mode, job.signal);
        if (!current() || job.signal.aborted || result.cancelled) throw new StatusDenied();
        return { kind: "search", matches: result.matches, truncated: result.truncated };
      }
      throw new StatusDenied();
    } catch (error) {
      if (!current() || error instanceof StatusDenied) throw new StatusDenied();
      if (
        input.kind === "stat" &&
        (error as { kotoError?: { code?: string } })?.kotoError?.code === "not_found"
      )
        return { kind: "stat", revision: null };
      if (
        input.kind === "read" &&
        error instanceof Error &&
        "code" in error &&
        error.code === "EFBIG"
      )
        return { kind: "error", message: "文件太大，无法在此设备上预览。" };
      const issue = error instanceof Error ? error.message : "";
      if (input.kind === "html")
        return {
          kind: "error",
          message:
            issue === "HTML 内容超过 2 MiB。" || issue === "页面和资源总计超过 50 MiB。"
              ? issue
              : "无法加载页面，请确认设备在线，且引用的文件都在项目内。",
        };
      const message =
        issue === "unsupported_file" || issue === "invalid_preview"
          ? "文件损坏或不支持预览。"
          : input.kind === "read" && input.revision
            ? "无法恢复原版本，请检查文件和权限后重新打开。"
            : "无法读取，请检查文件是否存在以及访问权限。";
      return { kind: "error", message };
    }
  }
  async subscriptionUsage(input: import("./access.ts").UsageRequest) {
    const active = this.desktopFor(input.targetKey);
    const result = await active.subscriptionUsage(input);
    if (active !== this.desktopFor(input.targetKey)) throw new StatusDenied();
    return result;
  }
  private sideView:
    | {
        key: string;
        lease: string;
        parent: string;
        desktop: LocalDesktop;
        release: () => void;
        pending: number;
        closed: boolean;
      }
    | undefined;
  private opening: string | undefined;
  dropSide() {
    const side = this.sideView;
    this.opening = undefined;
    this.sideView = undefined;
    if (!side) return;
    side.closed = true;
    if (!side.pending) side.release();
  }
  async side({ targetKey, sessionId, draftId, lease, close }: import("./access.ts").SideQuery) {
    if (this.closed || this.key !== targetKey) throw new StatusDenied();
    if (close) {
      if (this.opening === lease || this.sideView?.lease === lease) this.dropSide();
      return;
    }
    this.dropSide();
    this.opening = lease;
    const key = randomUUID();
    const cache = createHash("sha256")
      .update(
        JSON.stringify([
          this.profile.current.pairing?.scope,
          this.machine ?? this.active.view().machineId,
          sessionId,
          draftId,
        ]),
      )
      .digest("hex");
    const result = await this.active.side(
      sessionId,
      draftId,
      new FileLocalStorage(join(this.root, "side-" + cache)),
      (v) => {
        if (this.sideView?.key === key) this.publish({ ...v, targetKey: key, sideLease: lease });
      },
    );
    if (
      this.opening !== lease ||
      this.closed ||
      this.key !== targetKey ||
      this.active.view().sessionId !== sessionId
    ) {
      result.release();
      return;
    }
    this.sideView = { ...result, parent: sessionId, lease, key, pending: 0, closed: false };
    return { ...result.desktop.view(), targetKey: key, sideLease: lease };
  }
  private desktopFor(targetKey: string) {
    if (this.closed) throw new StatusDenied();
    if (targetKey === this.key) return this.active;
    if (targetKey === this.sideView?.key) return this.sideView.desktop;
    throw new StatusDenied();
  }
  async subagents({
    targetKey,
    sessionId,
    threadId,
  }: ReturnType<typeof import("./access.ts").parseChildQuery>) {
    const desktop = this.desktopFor(targetKey);
    const result = await desktop.subagents(sessionId, threadId);
    this.desktopFor(targetKey);
    return result;
  }
  async complete(input: import("./access.ts").CompletionQuery) {
    const active = this.desktopFor(input.targetKey);
    const results = await active.complete(input);
    return this.desktopFor(input.targetKey) === active ? results : [];
  }
  async settings(
    input: SettingsRequest,
    current = () => true,
    manage?: (
      action: ServiceAction,
      current: () => boolean,
      prepareReset: () => void,
    ) => Promise<ServiceReport>,
    update?: (
      action: import("./update-feed.ts").UpdateCommand,
      current: () => boolean,
      embedded: boolean,
    ) => Promise<ServiceReport>,
    pickToolPath?: (field: "cliPath" | "homeDir") => Promise<string | null>,
  ): Promise<SettingsResult> {
    const valid = () => !this.closed && input.targetKey === this.key && current();
    if (!valid()) throw new StatusDenied();
    if (input.kind === "update") {
      if (!update) throw new StatusDenied();
      if (input.action !== "install" && input.action !== "local")
        return { update: await update(input.action, valid, this.mode === "embedded") };
      if (this.stopping || this.connecting) throw new StatusDenied();
      this.stopping = true;
      clearTimeout(this.localTimer);
      this.localTimer = undefined;
      const mode = this.mode;
      try {
        return {
          update: await update(
            input.action,
            () => valid() && this.mode === mode,
            mode === "embedded",
          ),
        };
      } finally {
        this.stopping = false;
        if (!this.closed) this.retry();
      }
    }
    if (
      input.kind === "avatarGet" ||
      input.kind === "avatarRead" ||
      input.kind === "petList" ||
      input.kind === "petImport"
    ) {
      const result = await avatarSettings(input, this.dual.services());
      if (!valid()) throw new StatusDenied();
      return result;
    }
    if (input.kind === "editor") {
      this.profile.save({ ...this.profile.current, editor: input.editor });
      this.publish(this.view());
      return { editor: input.editor };
    }
    if (
      input.kind === "assistant" ||
      input.kind === "updateAssistant" ||
      input.kind === "pairAssistant" ||
      input.kind === "disconnectAssistant"
    ) {
      const hub = this.dual.services();
      if (!hub) throw new StatusDenied();
      const bindingId = this.assistant?.view().binding?.bindingId;
      const rename =
        bindingId && input.kind === "updateAssistant" && "displayName" in input.patch
          ? { bindingId, displayName: input.patch.displayName.trim() || "助理" }
          : undefined;
      if (rename) {
        if (this.pendingName) throw new StatusDenied();
        this.pendingName = rename;
        this.publish(this.view());
      }
      try {
        const result = await assistantSettings(hub, input, this.profile.credentials?.hubUrl);
        if (!valid() || hub !== this.dual.services()) throw new StatusDenied();
        if (input.kind === "updateAssistant" && "assistant" in result) {
          if (rename && result.assistant.bindingId !== rename.bindingId) throw new StatusDenied();
          this.assistant?.bindingUpdated(hub, result.assistant);
        }
        return result;
      } finally {
        if (rename) {
          this.pendingName = undefined;
          if (!this.closed) this.publish(this.view());
        }
      }
    }
    if (input.kind === "harnessAuth") {
      const active = this.active;
      const result = await active.harnessAuth(input);
      if (!valid() || active !== this.active) throw new StatusDenied();
      return result;
    }
    if (this.remote) throw new StatusDenied();
    if (input.kind === "pickToolPath") {
      if (!pickToolPath) throw new StatusDenied();
      const pickedPath = await pickToolPath(input.field);
      if (!valid() || this.remote) throw new StatusDenied();
      return { pickedPath };
    }
    if (input.kind === "service") {
      if (!manage) throw new StatusDenied();
      const stopping = input.action === "reset" || input.action === "disable";
      if (stopping && (this.stopping || this.connecting || this.mode !== "embedded"))
        throw new StatusDenied();
      const active = () => valid() && !this.remote;
      if (stopping) {
        this.stopping = true;
        clearTimeout(this.localTimer);
        this.localTimer = undefined;
      }
      try {
        let prepared = false;
        const service = await manage(input.action, active, () => {
          if (!active() || input.action !== "reset" || prepared) throw new StatusDenied();
          this.localWanted = false;
          this.profile.save({
            ...this.profile.current,
            servicePaused: true,
            localId: undefined,
            localFormFactor: undefined,
            selected: undefined,
            localCache: `local-${randomUUID()}`,
          });
          prepared = true;
        });
        if (!active()) throw new StatusDenied();
        if (prepared || (stopping && service.ok)) {
          this.localWanted = false;
          this.failure = undefined;
          if (!prepared) this.profile.save({ ...this.profile.current, servicePaused: true });
          this.reset();
          this.start();
          this.publish(this.view());
        }
        return { service };
      } finally {
        if (stopping) {
          this.stopping = false;
          if (!this.closed) this.retry();
        }
      }
    }
    const tools = await this.local.toolSettings(input.kind === "tool" ? input.patch : undefined);
    if (!valid()) throw new StatusDenied();
    if (input.kind !== "tools") {
      const needsProbe =
        input.kind === "probe" ||
        (input.kind === "tool" &&
          (input.patch.cliPath !== undefined ||
            input.patch.cliArgs !== undefined ||
            input.patch.homeDir !== undefined ||
            input.patch.env !== undefined));
      try {
        await this.active.loadCatalog(needsProbe);
      } catch (error) {
        if (!valid()) throw new StatusDenied();
        if (input.kind !== "tool") throw error;
        return { tools, catalogStale: true };
      }
      if (!valid()) throw new StatusDenied();
      if (input.kind === "probe") {
        // Auto-disable undetected (not_installed) harnesses that have no custom CLI path configured.
        const customCliIds = new Set(
          tools.filter((t) => Boolean(t.cliPath?.trim())).map((t) => t.harnessId),
        );
        const toDisable = this.active
          .view()
          .harnesses.filter(
            (h) =>
              h.id !== "acp" &&
              h.status === "not_installed" &&
              h.enabled !== false &&
              !customCliIds.has(h.id as import("@koto/protocol").HarnessId),
          );
        if (toDisable.length > 0) {
          let updatedTools = tools;
          for (const item of toDisable) {
            try {
              updatedTools = await this.local.toolSettings({
                harnessId: item.id as import("@koto/protocol").HarnessId,
                enabled: false,
              });
            } catch {
              // Best-effort auto-disable; keep probe result intact.
            }
          }
          if (!valid()) throw new StatusDenied();
          await this.active.loadCatalog(false).catch(() => {});
          if (!valid()) throw new StatusDenied();
          this.publish(this.view());
          return { tools: updatedTools };
        }
      }
      this.publish(this.view());
    }
    return { tools };
  }
  async run(intent: Intent, dropped?: readonly string[]): Promise<View> {
    if (
      this.closed ||
      (dropped !== undefined &&
        intent.kind !== "attachFile" &&
        !(intent.kind === "assistant" && intent.action.kind === "attachFile"))
    )
      throw new StatusDenied();
    if (intent.kind === "read") return this.view();
    const { targetKey, ...action } = intent;
    const side = this.sideView;
    if (side && side.key === targetKey) {
      if (
        ![
          "prompt",
          "retryTurn",
          "draft",
          "send",
          "answer",
          "stop",
          "strategy",
          "compact",
          "attachFile",
          "pasteAttachment",
          "removeAttachment",
          "retryAttachment",
          "retryFailed",
          "discardFailed",
          "editFailed",
          "refresh",
          "loadOlderHistory",
          "returnToDraft",
        ].includes(action.kind)
      )
        throw new StatusDenied();
      side.pending++;
      try {
        const result = {
          ...(await side.desktop.run(action, dropped)),
          targetKey,
          sideLease: side.lease,
        };
        if (!side.closed) this.publish(result);
        return result;
      } finally {
        if (!--side.pending && side.closed) side.release();
      }
    }
    // Several clicks can leave the same rendered view before a new binding reaches it.
    // Only explicit, directory-validated session routes may continue that sequence.
    const continuing =
      ((action.kind === "openProject" && action.sessionId) || action.kind === "openCreation") &&
      targetKey &&
      targetKey === this.sessionNavigationOrigin;
    if (targetKey !== this.key && !continuing) throw new StatusDenied();
    if (action.kind === "markRead") {
      const view = this.active.view();
      if (
        view.sessionId !== action.sessionId ||
        !view.machineId ||
        !view.sessionEpoch ||
        view.completedSeq !== action.seq ||
        view.detail !== "ready"
      )
        throw new StatusDenied();
      await this.readProgress.mark(view.machineId, action.sessionId, view.sessionEpoch, action.seq);
      return this.view();
    }
    if (action.kind === "assistant" || action.kind === "task" || action.kind === "dispatch") {
      const assistant = this.assistant;
      if (!assistant) throw new StatusDenied();
      if (action.kind === "task") action.action = parseTaskAction(action.action);
      if (action.kind === "dispatch") {
        action.action = parseDispatchAction(action.action);
        if (
          action.action.kind === "preview" ||
          action.action.kind === "handoff" ||
          action.action.kind === "prepare" ||
          action.action.kind === "options"
        ) {
          const source =
            action.action.kind === "preview" ? action.action : assistant.view().dispatch.preview;
          const active = this.active.view();
          if (
            !source ||
            !active.connected ||
            source.machineId !== (this.machine ?? active.machineId) ||
            source.sessionId !== active.sessionId
          )
            throw new StatusDenied();
        }
      }
      const current = () => this.assistant === assistant && !this.closed && targetKey === this.key;
      try {
        await assistant.run(action, this.io, current, dropped);
      } catch (error) {
        if (!current()) throw new StatusDenied();
        return { ...this.view(), assistantError: assistantFailure(error) };
      }
      if (!current()) throw new StatusDenied();
      return this.view();
    }
    if (
      action.kind === "draftAction" ||
      action.kind === "moveDraft" ||
      action.kind === "chooseTree"
    ) {
      const client = this.machine ? this.dual.select(this.machine) : this.local;
      try {
        if (action.kind === "draftAction") {
          const { id, action: op } = action;
          if (op === "prepare" || op === "reset" || op === "list") {
            if (client.activeDraftId !== id) throw new StatusDenied();
            if (op === "list") client.listDraft(id);
            if (op === "reset") await client.releaseDraftWorkspace(id);
            if (op === "prepare") {
              await client.prepareDraftWorkspace();
              const project = client.snapshot().project;
              if (project) await this.active.loadWorkspaceOptions(project.projectId);
            }
          } else if (op === "undo") {
            for (const m of this.dual.snapshot().machines)
              this.dual.select(m.machineId).undoDiscard(id);
          } else {
            const row = this.view().sessionDrafts?.find((d) => d.id === id);
            if (!row) throw new StatusDenied();
            const owner = this.dual.select(row.machineId);
            if (op === "resume") {
              if (!owner.connected && owner !== this.local) throw Error("offline");
              if (this.closed || targetKey !== this.key) throw new StatusDenied();
              owner.startSession(row.projectId, id);
              if (client !== owner) this.select(row.machineId, targetKey);
              void this.active.loadCatalog().catch(() => {});
              void this.active.loadWorkspaceOptions(row.projectId).catch(() => {});
            } else await owner.discardDraft(id, op === "confirmDiscard");
          }
        } else if (action.kind === "moveDraft") {
          const target = this.dual.select(action.machineId);
          if (!target.connected || this.closed || this.key !== targetKey) throw new StatusDenied();
          const projects = target.sessionDirectory().projects;
          const current = client.snapshot().project;
          const project = action.projectId
            ? projects.find((p) => p.projectId === action.projectId)
            : (projects.find((p) => p.rootPath === current?.rootPath) ??
              projects.find((p) => p.name === current?.name) ??
              projects[0]);
          if (!project) return { ...this.view(), error: "该设备上还没有项目。" };
          await client.moveDraftTo(target, project.projectId);
          if (target !== client) this.select(action.machineId, targetKey);
          void this.active.loadCatalog().catch(() => {});
          void this.active.loadWorkspaceOptions(project.projectId).catch(() => {});
        } else {
          const project = client.snapshot().project;
          if (!project) throw new StatusDenied();
          if (client.snapshot().session) client.startSession(project.projectId);
          await client.chooseDraftTree(action.branch, action.path);
          await this.active.loadWorkspaceOptions(project.projectId);
        }
        return this.view();
      } catch (error) {
        if (error instanceof Error && error.message === "draft_workspace_unsupported")
          return { ...this.view(), error: "请更新所选设备上的 Koto 后再使用草稿工作台。" };
        return { ...this.view(), error: "无法更新草稿，请检查设备连接和工作目录后重试。" };
      }
    }
    if (action.kind === "layout") {
      this.layouts.save(
        { ...this.active.view(), remote: this.remote },
        this.layoutPairing,
        action.scope,
        action.layout,
      );
      const client = this.machine ? this.dual.select(this.machine) : this.local;
      client.trackDraftTabs(Boolean(action.layout.pinned.length || action.layout.selected));
      return this.view();
    }
    if (action.kind !== "connectionDetails" && action.kind !== "cacheUsage")
      this.failure = undefined;
    switch (action.kind) {
      case "finishSetup":
        this.profile.save({ ...this.profile.current, setupComplete: true });
        return this.view();
      case "mode":
        this.profile.save({
          ...this.profile.current,
          mode: action.mode,
          selected: undefined,
          servicePaused: undefined,
        });
        this.reset();
        this.start();
        return this.view();
      case "pair":
        return this.pair();
      case "cacheUsage":
      case "clearCache": {
        const { localCache, pairing, machines } = this.profile.current;
        const directories = [join(this.root, localCache ?? "local")];
        if (pairing)
          for (const machine of machines)
            directories.push(remoteDirectory(this.root, pairing.scope, machine.machineId));
        const clear = action.kind === "clearCache";
        const cacheBytes =
          historyBytes(directories, clear) + (this.assistant?.historyBytes(clear) ?? 0);
        return { ...this.view(), cacheBytes };
      }
      case "connectionDetails": {
        const monitor = this.monitor;
        if (!monitor) return this.view();
        const services = this.dual.services();
        const view = this.view();
        const diagnostics = await monitor.read(
          services,
          view.machines?.map((m) => m.machineId) ?? [],
          !!view.assistant?.binding?.bindingId,
        );
        if (
          monitor !== this.monitor ||
          this.closed ||
          targetKey !== this.key ||
          services !== this.dual.services()
        )
          throw new StatusDenied();
        return { ...this.view(), diagnostics };
      }
      case "reconnectHub": {
        await this.link();
        const view = this.view();
        if (!view.error && view.hubStatus === "offline")
          return { ...view, error: "无法连接 Hub，请检查网络后重试。" };
        if (!view.error && view.hubStatus === "reconnect")
          return { ...view, error: "配对信息已失效，请在设置中重新配对。" };
        return view;
      }
      case "loadSessions": {
        const dual = this.dual;
        await Promise.allSettled(
          dual.snapshot().machines.map(async ({ machineId, local }) => {
            const client = local ? this.local : dual.select(machineId);
            if (!client.connected || dual !== this.dual || this.key !== targetKey || this.closed)
              return;
            await client.requestSessions();
            if (dual === this.dual && this.key === targetKey && !this.closed)
              this.publish(this.view());
          }),
        );
        return this.view();
      }
      case "startMachineSession": {
        const { machineId } = action;
        const device = this.dual.snapshot().machines.find((m) => m.machineId === machineId);
        if (!device || device.local) throw new StatusDenied();
        const client = this.dual.select(machineId);
        if (!client.connected) {
          return { ...this.view(), error: "设备离线，请重新连接。" };
        }
        const current = this.active.view();
        const currentProject = current.projects.find((p) => p.id === current.projectId);
        const projects = client
          .sessionDirectory()
          .projects.filter((p) => p.machineId === machineId);
        const project =
          (currentProject ? projects.find((p) => p.rootPath === currentProject.path) : undefined) ??
          (currentProject ? projects.find((p) => p.name === currentProject.name) : undefined) ??
          projects[0];
        if (!project) return { ...this.view(), error: "该设备上还没有项目。" };
        return this.run({
          kind: "startSession",
          targetKey,
          machineId,
          projectId: project.projectId,
          projectPath: project.rootPath,
        });
      }
      case "startSession": {
        const { machineId, projectId, projectPath } = action;
        const device = this.dual.snapshot().machines.find((m) => m.machineId === machineId);
        if (!device) return { ...this.view(), error: "设备尚未同步，请刷新后重试。" };
        try {
          const client = this.dual.select(machineId);
          if (
            !client
              .sessionDirectory()
              .projects.some((p) => p.projectId === projectId && p.rootPath === projectPath)
          ) {
            return { ...this.view(), error: "项目尚未同步，请刷新后重试。" };
          }
          if (!client.connected || client.snapshot().machineId !== machineId)
            return { ...this.view(), error: "设备离线，请重新连接。" };
          const switchedMachine = this.machine !== (device.local ? undefined : machineId);
          client.startSession(projectId);
          if (switchedMachine) this.select(machineId, targetKey);
          const active = this.active;
          if (switchedMachine || !active.view().harnesses.length) {
            void active.loadCatalog().catch(() => {});
          }
          void active.loadWorkspaceOptions(projectId).catch(() => {});
          return this.view();
        } catch (error) {
          if (error instanceof StatusDenied) throw error;
          return { ...this.view(), error: "无法打开链接，请稍后重试。" };
        }
      }
      case "openCreation": {
        const { machineId, actionId } = action;
        const device = this.dual.snapshot().machines.find((m) => m.machineId === machineId);
        if (!device) return { ...this.view(), error: "设备尚未同步，请刷新后重试。" };
        try {
          const client = this.dual.select(machineId);
          client.openCreation(actionId);
          const switched = this.machine !== (device.local ? undefined : machineId);
          if (switched) this.select(machineId, targetKey);
          else this.sessionNavigationOrigin = targetKey;
          if (client.connected) {
            if (client.snapshot().session) void client.refreshSession().catch(() => {});
            if (switched || !this.active.view().harnesses.length)
              void this.active.loadCatalog().catch(() => {});
          }
          return this.view();
        } catch (error) {
          if (error instanceof StatusDenied) throw error;
          return { ...this.view(), error: "无法打开该会话，请刷新后重试。" };
        }
      }
      case "openProject": {
        const { machineId, projectId } = action;
        const sessionId = action.sessionId;
        const device = this.dual.snapshot().machines.find((m) => m.machineId === machineId);
        if (!device) return { ...this.view(), error: "设备尚未同步，请刷新后重试。" };
        try {
          const client = this.dual.select(machineId);
          if (this.closed || (this.key !== targetKey && !continuing)) throw new StatusDenied();
          if ((!client.connected && !sessionId) || client.snapshot().machineId !== machineId)
            return { ...this.view(), error: "设备离线，请重新连接。" };
          // Validate the complete route against this device before persisting either selection.
          if (sessionId) {
            if (
              !client
                .sessionDirectory()
                .sessions.some(
                  (s) =>
                    s.machineId === machineId &&
                    s.projectId === projectId &&
                    s.sessionId === sessionId &&
                    !s.sideChat &&
                    s.status !== "archived",
                )
            )
              throw Error("session_not_synced");
            client.activateSession(sessionId);
            const switched = this.machine !== (device.local ? undefined : machineId);
            if (switched) this.select(machineId, targetKey);
            else this.sessionNavigationOrigin = targetKey;
            if (client.connected) {
              void client.refreshSession().catch(() => {});
              // Keep the foreground subscription immediate. Only the final
              // selection in a burst needs a background directory refresh.
              clearTimeout(this.directoryRefresh);
              const key = this.key;
              this.directoryRefresh = setTimeout(() => {
                if (!this.closed && this.key === key && client.connected)
                  void client.requestSessions().catch(() => {});
              }, 120);
              if (switched || !this.active.view().harnesses.length)
                void this.active.loadCatalog().catch(() => {});
            } else if (!device.local) {
              client.ensureOfflineHistory();
            }
            return this.view();
          } else client.selectProject(projectId);
          if (this.machine !== (device.local ? undefined : machineId)) {
            this.select(machineId);
            await this.active.loadCatalog().catch(() => {});
          }
          return this.view();
        } catch (error) {
          if (error instanceof StatusDenied) throw error;
          if (error instanceof Error && error.message === "session_not_synced")
            return { ...this.view(), error: "会话尚未同步，请刷新后重试。" };
          if (error instanceof Error && error.message === "cannot_select")
            return { ...this.view(), error: "项目尚未同步，请刷新后重试。" };
          return { ...this.view(), error: "无法打开链接，请稍后重试。" };
        }
      }
      case "switch": {
        this.select(action.machineId);
        const client = this.machine ? this.dual.select(this.machine) : this.local;
        if (client.connected) await this.active.loadCatalog().catch(() => {});
        else if (this.machine) client.ensureOfflineHistory();
        return this.view();
      }
      case "connect":
      case "takeover":
      case "enable":
        if (
          action.kind !== "connect" &&
          (this.mode !== "embedded" ||
            this.remote ||
            (action.kind === "takeover" && !this.takeover))
        )
          throw new StatusDenied();
        if (this.remote) {
          await this.link();
        } else await this.direct(action.kind);
        return this.view();
      case "pick": {
        if (this.mode === "remote") throw new StatusDenied();
        if (this.machine) {
          if (!this.local.snapshot().connected)
            return { ...this.view(), error: "本机服务未连接。" };
          const root = await this.io.pick();
          if (this.closed || targetKey !== this.key) throw new StatusDenied();
          if (root) {
            try {
              const project = await this.local.registerProject(root);
              if (this.closed || targetKey !== this.key) throw new StatusDenied();
              this.bind();
              this.profile.save({ ...this.profile.current, selected: undefined });
              await this.active.loadCatalog().catch(() => {});
              await this.active.loadWorkspaceOptions(project.projectId).catch(() => {});
            } catch (error) {
              if (error instanceof StatusDenied) throw error;
              return { ...this.view(), error: "当前无法添加项目，请稍后重试。" };
            }
          }
          return this.view();
        }
        break;
      }
    }
    if (this.remote && !this.machine) throw new StatusDenied();
    const result = await this.active.run(action, dropped);
    return targetKey === this.key
      ? this.wrap({ ...this.active.view(), error: result.error, notice: result.notice })
      : this.view();
  }
}
