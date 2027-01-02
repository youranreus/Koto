import { randomUUID } from "node:crypto";
import {
  attachmentMetadataSchema,
  type CodingSession,
  codingSessionSchema,
  type EventFrame,
  type HarnessConfigPatch,
  harnessCatalogGetResultSchema,
  harnessConfigPatchSchema,
  harnessSkillsListResultSchema,
  machineConfigGetResultSchema,
  machineConfigUpdateResultSchema,
  machineEnrollResultSchema,
  type Project,
  type PromptDeliveryMode,
  projectBranchesListResultSchema,
  projectFilesSearchResultSchema,
  projectListResultSchema,
  projectRegisterResultSchema,
  RUNTIME_MODES,
  type RuntimeMode,
  type SessionHandoffParams,
  type SessionHandoffPreviewParams,
  type SessionStrategyUpdateParams,
  sessionCancelResultSchema,
  sessionCompactResultSchema,
  sessionCreateParamsSchema,
  sessionCreateResultSchema,
  sessionDeleteResultSchema,
  sessionGitCheckoutResultSchema,
  sessionHandoffPreviewResultSchema,
  sessionHandoffResultSchema,
  sessionListResultSchema,
  sessionPromptParamsSchema,
  sessionPromptResultSchema,
  sessionSnapshotSchema,
  sessionStrategyUpdateParamsSchema,
  sessionStrategyUpdateResultSchema,
  sessionTurnUpdateResultSchema,
  sideChatActionId,
  subscriptionUsageSchema,
  worktreeCreateResultSchema,
  worktreeListResultSchema,
  worktreeRemoveResultSchema,
} from "@koto/protocol";
import { KotoTransportError } from "@koto/transport";
import { z } from "zod";
import type { AttachmentInput, AttachmentRef } from "./attachments.ts";
import { DraftUploads } from "./draft-uploads.ts";
import { pasteUploadId } from "./paste-upload-id.ts";
import { requiresConfirmation } from "./waiting.ts";

export * from "./attachments.ts";

import { Terminals } from "./terminals.ts";

export type { TerminalItem, TerminalLayout } from "./terminals.ts";

import { configureProjects, type ProjectRequest } from "./project-settings.ts";

export {
  type ProjectRequest,
  type ProjectSettingsData,
  parseProjectRequest,
} from "./project-settings.ts";

import { subagents } from "./subagents.ts";

export type { SubagentReader } from "./subagents.ts";

import { workspaceDiff } from "./workspace-diff.ts";

export type { WorkspaceDiff } from "./workspace-diff.ts";

import { workspaceFiles } from "./workspace-files.ts";

export type { WorkspaceDocument, WorkspaceFiles, WorkspaceMedia } from "./workspace-files.ts";
export { assistantMediaFiles, mediaMime } from "./workspace-files.ts";

import { uploadPastes } from "./pastes.ts";
import { findReceipt, matchesCreation } from "./receipts.ts";
import {
  allAttachments,
  createFields,
  editableDraftSchema,
  type History,
  type LocalCreate,
  type LocalDraft,
  type LocalRecord,
  type LocalStorage,
  localDraftSchema,
  localRecordSchema,
  type PendingCreate,
  transcriptEvent,
  wirePrompt,
} from "./record.ts";
import {
  answerSchema,
  cancelActive,
  prepareAnswer,
  type RuntimeAnswer,
  sendAnswer,
  type TurnTarget,
  targetSchema,
} from "./runtime.ts";

export type { RuntimeRequest } from "@koto/protocol";
export {
  isAsyncQuestion,
  permissionDecisions,
  type RuntimeAnswer,
  type RuntimeQuestion,
  runtimeQuestions,
  type TurnTarget,
} from "./runtime.ts";

export { orderedSessionFrames } from "./session.ts";

import { draftOrder, SessionFeed } from "./session.ts";
import { SessionStrategies } from "./strategy.ts";
import type { TranscriptPageResult } from "./transcript-paging.ts";
import type { LocalConnection } from "./types.ts";

const PERSISTED_HISTORY_MAX_EVENTS = 500;

const sessionPromptReceiptSchema = z.object({
  status: z.enum(["pending", "accepted", "unknown"]),
});

function isPreWireError(error: unknown): boolean {
  return error instanceof KotoTransportError && error.details?.preWire === true;
}

export type OfflineHistoryReader = (input: {
  readonly sessionId: string;
  readonly machineId: string;
  readonly epochId?: string | undefined;
  readonly beforeSeq?: number | undefined;
  readonly expectedSessionSeq?: number | undefined;
  readonly limit?: number | undefined;
}) => Promise<TranscriptPageResult | undefined>;

export { preflightLocalStop, requestLocalStop } from "./local-stop.ts";
export { connectLoopback } from "./loopback.ts";
export type {
  LocalCreate,
  LocalDraft,
  LocalRecord,
  LocalStorage,
  PendingCreate,
} from "./record.ts";
export type { LocalConnection } from "./types.ts";

type DraftTarget = Pick<LocalDraft, "projectId" | "sessionId">;
function worktreeCreationFailed(
  error: KotoTransportError,
  projectId: string,
  requestedBranch?: string,
) {
  const { details, code } = error;
  if (!details) return false;
  if (typeof details.setupCommand === "string") {
    return (
      (code === "internal_error" && typeof details.exitCode === "number") ||
      (code === "timeout" && typeof details.timeoutMs === "number")
    );
  }
  return (
    code === "internal_error" &&
    !error.retryable &&
    details.projectId === projectId &&
    typeof details.branch === "string" &&
    !!details.branch.trim() &&
    (!requestedBranch?.trim() || requestedBranch.trim() === details.branch) &&
    typeof details.path === "string" &&
    !!details.path &&
    typeof details.stderr === "string"
  );
}

function otherDrafts({ drafts, project, session, activeDraftId }: LocalRecord) {
  return (
    drafts?.filter(
      ({ value, rootPath, id }) =>
        (!session && id !== activeDraftId) ||
        value.projectId !== project.projectId ||
        rootPath !== project.rootPath ||
        value.sessionId !== session?.sessionId,
    ) ?? []
  );
}

export interface LocalClientOptions {
  independentDrafts?: boolean;
  storage: LocalStorage;
  now?: () => number;
  newId?: () => string;
  offlineHistory?: OfflineHistoryReader | undefined;
}
function creationTitle(pending: Pick<PendingCreate, "input">) {
  const explicit = pending.input.title?.trim();
  if (explicit) return explicit;
  const firstLine = pending.input.prompt
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find(Boolean);
  if (!firstLine) return "新会话";
  return firstLine.length > 60 ? `${firstLine.slice(0, 60)}…` : firstLine;
}

export type CreationRow = {
  id: string;
  projectId: string;
  project: string;
  projectPath: string;
  cwd: string;
  harnessId: LocalCreate["harnessId"];
  title: string;
  createdAt: string;
  status: "starting" | "queued" | "attention";
  selected: boolean;
  sessionId?: string | undefined;
  worktreeId?: string | undefined;
};

function restoreNextFailure(record: LocalRecord) {
  if (record.session || record.pending || record.failed || !record.otherFailures) return record;
  const index = record.otherFailures.findIndex(
    ({ projectId, rootPath, failed }) =>
      !failed.sessionId &&
      projectId === record.project.projectId &&
      rootPath === record.project.rootPath,
  );
  if (index >= 0) record.failed = record.otherFailures.splice(index, 1)[0]?.failed;
  return record;
}

export function sideChats(sessions: readonly CodingSession[], parentSessionId: string) {
  return sessions
    .filter((s) => s.sideChat?.parentSessionId === parentSessionId)
    .sort((a, b) => b.lastActivityAt.localeCompare(a.lastActivityAt));
}

type SideView = { client: LocalClient; refs: number; ready: Promise<void> };
type UpdateListener = Parameters<NonNullable<LocalConnection["onSessionUpdate"]>>[0];
class ExpiredMessage extends Error {}

export class LocalClient {
  private sideOrigin: LocalCreate["sideChat"];
  private readonly sideViews = new Map<string, SideView>();
  private readonly updates = new Set<UpdateListener>();

  // A panel owns a selection and draft, but never the transport or its status subscription.
  private async attachSide(client: LocalClient) {
    const origin = client.sideOrigin;
    if (!origin) throw Error("wrong_session");
    const parent = this.sessions.find((s) => s.sessionId === origin.parentSessionId);
    if (!parent || parent.sideChat) throw Error("wrong_session");
    const connection = this.connection;
    const restored = client.record;
    if (
      restored &&
      (restored.project.projectId !== parent.projectId ||
        restored.project.machineId !== parent.machineId ||
        restored.sideDraftKey !== sideChatActionId(origin) ||
        (restored.session &&
          (restored.session.sideChat?.draftId !== origin.draftId ||
            restored.session.sideChat.parentSessionId !== parent.sessionId)))
    )
      throw Error("wrong_session");
    if (connection?.connected) {
      await client.connect({
        ...connection,
        get connected() {
          return connection.connected;
        },
        close() {},
        onSessionUpdate: (fn) => {
          this.updates.add(fn);
          return () => this.updates.delete(fn);
        },
      });
      await client.requestSessions();
    } else {
      client.sessions = structuredClone(this.sessions);
      client.projects = structuredClone(this.projects);
      client.directoryIdentity =
        this.directoryIdentity ??
        (this.record ? { machineId: parent.machineId, epochId: this.record.epochId } : undefined);
    }
    const existing = sideChats(client.sessions, parent.sessionId).find(
      (s) => s.sideChat?.draftId === origin.draftId,
    );
    if (client.record?.pending || client.record?.failed) return;
    if (existing) {
      if (client.record?.session?.sessionId !== existing.sessionId)
        await client.selectSession(existing.sessionId);
    } else if (!client.record) client.startSession(parent.projectId);
    else if (client.record.session) throw Error("wrong_session");
  }
  async openSideChat(parentSessionId: string, draftId: string, storage?: LocalStorage) {
    if (this.sideOrigin || !draftId) throw Error("wrong_session");
    const origin = { parentSessionId, draftId };
    const key = sideChatActionId(origin);
    let view = this.sideViews.get(key);
    if (!view) {
      const client = new LocalClient({
        storage: storage ?? { load: () => undefined, save: () => {} },
        offlineHistory: this.offlineHistory,
      });
      client.sideOrigin = origin;
      view = { client, refs: 0, ready: this.attachSide(client) };
      this.sideViews.set(key, view);
    }
    const lease = view;
    lease.refs++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      if (--lease.refs === 0) {
        this.sideViews.delete(key);
        lease.client.disconnect();
      }
    };
    try {
      await lease.ready;
      return { client: lease.client, release };
    } catch (error) {
      release();
      throw error;
    }
  }

  private readonly storage: LocalStorage;
  private readonly now: () => number;
  private readonly offlineHistory: OfflineHistoryReader | undefined;
  private readonly listeners = new Set<(snapshot: LocalSnapshot) => void>();
  private detail: "idle" | "loading" | "ready" | "failed" = "idle";
  private historyLoading = false;
  private historyError: string | undefined;
  private historyExhausted = false;
  private historyIncomplete = false;
  private historyRequestId = 0;
  private feed: SessionFeed | undefined;
  private readonly recent = new Map<
    string,
    {
      feed: SessionFeed;
      history: History | undefined;
      historyExhausted: boolean;
      historyIncomplete: boolean;
      generation: number;
      close: () => void;
    }
  >();
  private retainRecent() {
    const feed = this.feed,
      stop = this.unsubscribe;
    if (!feed || !stop || this.detail !== "ready" || !this.connected) return;
    const id = feed.session.sessionId;
    this.recent.get(id)?.close();
    const close = () => {
      clearTimeout(timer);
      this.recent.delete(id);
      stop();
    };
    const timer = setTimeout(close, 5 * 60_000);
    timer.unref?.();
    this.recent.set(id, {
      feed,
      history: this.savedHistory,
      historyExhausted: this.historyExhausted,
      historyIncomplete: this.historyIncomplete,
      generation: this.generation,
      close,
    });
    this.unsubscribe = undefined;
    if (this.recent.size > 2) this.recent.values().next().value?.close();
  }
  private unsubscribe: (() => void) | undefined;
  private generation = 0;
  private selection = 0;
  private registering = false;
  private readonly newId: () => string;
  private connection: LocalConnection | undefined;
  private ready = false;
  private directoryIdentity: Pick<LocalConnection, "machineId" | "epochId"> | undefined;
  private sessions: CodingSession[] = [];
  private directoryGeneration = 0;
  private syncedDirectory = false;
  private projects: Project[] = [];
  private machineMaxRuntimeMode: RuntimeMode | undefined;
  private record: LocalRecord | undefined;
  private savedHistory: History | undefined;
  private readonly sending = new Map<string, LocalConnection>();
  private readonly pollingCreations = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly checkedPendingIds = new Set<string>();
  private readonly creationSessions = new Map<string, string>();
  private readonly creationOrigins = new Map<string, { actionId: string; createdAt: string }>();
  private receiptCheck = 0;
  private checkedPending: LocalRecord["pending"];
  private stopUpdates: (() => void) | undefined;
  private readonly deletions = new Map<string, CodingSession["sideChat"]>();
  private readonly revisions = new Map<string, number>();
  private readonly optimistic = new Map<
    string,
    { id: string; patch: Partial<Pick<CodingSession, "status" | "title">> }
  >();
  private visibleSession(session: CodingSession) {
    const edit = this.optimistic.get(session.sessionId);
    return edit ? { ...session, ...edit.patch } : session;
  }
  private stopClose: (() => void) | undefined;
  readonly terminals: Terminals;
  private readonly independentDrafts: boolean;
  constructor(options: LocalClientOptions) {
    this.independentDrafts = !!options.independentDrafts;
    this.storage = options.storage;
    this.terminals = new Terminals((sessionId) => {
      const [, session] = this.workspaceTarget(sessionId);
      if (session.status === "settled" || session.status === "archived")
        throw Error("wrong_session");
      return session;
    }, options.storage.terminals);
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? randomUUID;
    this.offlineHistory = options.offlineHistory;
    const record = this.storage.load();
    this.record =
      record === undefined ? undefined : restoreNextFailure(localRecordSchema.parse(record));
    if (this.record && this.independentDrafts) {
      this.identifyDrafts(this.record);
      if (this.record.drafts?.some((d) => d.discarded))
        this.persist({ ...this.record, drafts: this.record.drafts.filter((d) => !d.discarded) });
    }
    this.sessions = this.record?.sessions ?? [];
    this.projects = this.record?.directory ?? (this.record ? [this.record.project] : []);
    if (!this.record) {
      const cached = this.storage.directoryCache?.load();
      if (cached) {
        const { machineId, epochId, projects, sessions } = cached;
        this.directoryIdentity = { machineId, epochId };
        this.projects = projects;
        this.sessions = sessions;
      }
    }
    this.restoreHistory();
  }
  private restoreHistory() {
    const target = this.record?.session;
    if (target) {
      try {
        const history = this.storage.history?.load(target.sessionId);
        if (
          history &&
          history.epochId === this.record?.epochId &&
          history.session.sessionId === target.sessionId &&
          history.session.machineId === target.machineId &&
          history.session.projectId === target.projectId &&
          history.session.cwd === target.cwd &&
          history.session.harnessId === target.harnessId &&
          history.session.worktreeId === target.worktreeId
        )
          this.savedHistory = history;
      } catch {
        // The replaceable transcript cannot prevent recovery of a pending write.
      }
    }
  }
  subscribe(listener: (snapshot: LocalSnapshot) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private cacheFeed() {
    const feed = this.feed;
    if (
      !this.storage.history ||
      !feed ||
      this.record?.session?.sessionId !== feed.session.sessionId
    )
      return;
    const { session, events } = feed;
    const bounded =
      events.length > PERSISTED_HISTORY_MAX_EVENTS
        ? events.slice(-PERSISTED_HISTORY_MAX_EVENTS)
        : events;
    if (
      this.savedHistory?.session.sessionId === session.sessionId &&
      this.savedHistory.session.sessionSeq === session.sessionSeq &&
      this.savedHistory.events.length === bounded.length &&
      this.savedHistory.events[0]?.seq === bounded[0]?.seq
    )
      return;
    const history = {
      epochId: this.record.epochId,
      session: { ...session },
      events: bounded.map(transcriptEvent),
      plan: feed.plan,
      generationSpeed: feed.finalSpeed,
    };
    try {
      this.storage.history.save(history);
      this.savedHistory = history;
    } catch {
      // Never turn a confirmed send into an unknown write because a cache update failed.
    }
  }
  private bridgeReceipt(
    sessionId: string,
    pending: PendingCreate,
    sessionSeq = Number.POSITIVE_INFINITY,
  ) {
    const existing = this.confirmedPrompts.get(sessionId) ?? [];
    if (existing.some((item) => item.clientActionId === pending.clientActionId)) return;
    // Receipt reads don't include a reliable event cursor. Wait for the matching user event.
    existing.push({ ...pending, sessionSeq });
    this.confirmedPrompts.set(sessionId, existing);
  }
  private readonly confirmedPrompts = new Map<
    string,
    Array<PendingCreate & { sessionSeq: number; steered?: boolean }>
  >();
  private pendingConfirmedPrompts(
    sessionId: string,
    events: readonly EventFrame[],
    sessionSeq?: number,
  ) {
    const list = this.confirmedPrompts.get(sessionId);
    if (!list?.length) return [];
    const delivered = new Set<string>();
    for (const frame of events) {
      if (frame.event !== "session.user_message") continue;
      if (frame.clientActionId) delivered.add(frame.clientActionId);
      if (typeof frame.payload.clientActionId === "string")
        delivered.add(frame.payload.clientActionId);
    }
    return list.filter(
      (item) =>
        !delivered.has(item.clientActionId) &&
        (sessionSeq === undefined || sessionSeq < item.sessionSeq),
    );
  }
  private pruneConfirmedPrompts(
    sessionId: string,
    events: readonly EventFrame[],
    sessionSeq?: number,
  ) {
    if (!this.confirmedPrompts.has(sessionId)) return;
    const remaining = this.pendingConfirmedPrompts(sessionId, events, sessionSeq);
    if (remaining.length) this.confirmedPrompts.set(sessionId, remaining);
    else this.confirmedPrompts.delete(sessionId);
  }
  private visibleConfirmedPrompts(
    sessionId: string | undefined,
    events: readonly EventFrame[],
  ): Array<PendingCreate & { steered?: boolean }> {
    if (!sessionId) return [];
    const currentSeq =
      this.feed?.session.sessionId === sessionId ? this.feed.session.sessionSeq : undefined;
    return this.pendingConfirmedPrompts(sessionId, events, currentSeq).map(
      ({ sessionSeq: _sessionSeq, ...rest }) => rest,
    );
  }
  private readonly uploads = new DraftUploads();
  private selectedComposer() {
    return this.record?.drafts?.find(
      ({ rootPath, value, id }) =>
        (!!value.sessionId || id === this.record?.activeDraftId) &&
        rootPath === this.record?.project.rootPath &&
        value.projectId === this.record.project.projectId &&
        value.sessionId === this.record.session?.sessionId,
    )?.value;
  }
  retryAttachment(target: DraftTarget, id: string) {
    const draft = this.draft(target);
    if (
      !draft.attachments?.some((a) => a.id === id) &&
      !draft.pastedTexts?.some((_, i) => id === pasteUploadId(i))
    )
      throw Error("missing_attachment");
    this.uploads.retry(id);
    this.publish();
  }
  private promptPoll?: ReturnType<typeof setTimeout> | undefined;
  private scheduleReceiptChecks() {
    const connection = this.connection;
    if (!connection?.connected || !this.ready || !this.record) return;
    const pending = this.record.pending;
    if (
      pending &&
      !pending.unsent &&
      !this.sending.has(pending.clientActionId) &&
      !this.promptPoll &&
      pending.sessionId &&
      this.record.epochId === connection.epochId
    ) {
      const timer = setTimeout(() => {
        void this.checkReceipt(pending.clientActionId)
          .catch(() => {})
          .finally(() => {
            if (this.promptPoll !== timer) return;
            this.promptPoll = undefined;
            this.scheduleReceiptChecks();
          });
      }, 5000);
      timer.unref?.();
      this.promptPoll = timer;
    }
    for (const entry of [this.record, ...(this.record.inactive ?? [])]) {
      const op = entry.pending;
      if (
        op &&
        !entry.session &&
        !op.sessionId &&
        !op.unsent &&
        entry.epochId === connection.epochId &&
        !this.sending.has(op.clientActionId) &&
        !this.pollingCreations.has(op.clientActionId)
      )
        this.scheduleCreationPoll(connection, op.clientActionId);
    }
  }
  private publish() {
    this.scheduleReceiptChecks();
    this.uploads.sync(
      this.connected ? this.connection : undefined,
      this.storage.attachments,
      this.selectedComposer()?.attachments ?? [],
      this.selectedComposer()?.pastedTexts ?? [],
      () => this.publish(),
    );
    const active = this.feed?.session;
    if (active?.status === "settled") this.terminals.suspend(active.sessionId);
    if (active?.status === "archived") this.terminals.release(active.sessionId);
    this.cacheFeed();
    for (const listener of this.listeners) listener(this.snapshot());
  }
  private commit(next: LocalRecord) {
    this.storage.save(next);
    try {
      const retained = allAttachments(next);
      const keys = new Set(retained.map((file) => file.id));
      for (const id of this.pathChips.keys()) {
        if (!keys.has(id)) this.pathChips.delete(id);
      }
      this.storage.attachments?.releaseUnused(allAttachments(this.record), retained);
    } catch {
      // Cleanup cannot undo a committed write or invalidate a confirmed receipt.
    }
  }
  private identifyDrafts(record: LocalRecord) {
    for (const d of record.drafts ?? []) {
      if (d.value.sessionId || d.id) continue;
      d.id = randomUUID();
      d.listed = true;
      if (
        !record.session &&
        !record.activeDraftId &&
        d.value.projectId === record.project.projectId &&
        d.rootPath === record.project.rootPath
      )
        record.activeDraftId = d.id;
    }
    if (!record.session && !record.pending && !record.failed) record.activeDraftId ??= randomUUID();
    else record.activeDraftId = undefined;
  }
  private persist(record: LocalRecord) {
    const checked = restoreNextFailure(
      localRecordSchema.parse({
        ...record,
        directory: this.projects,
        sessions: this.sessions,
      }),
    );
    if (this.independentDrafts) this.identifyDrafts(checked);
    this.commit(checked);
    this.checkedPending = record.pending === this.checkedPending ? checked.pending : undefined;
    this.record = checked;
  }
  private save(record: LocalRecord) {
    this.persist(record);
    this.publish();
  }
  get connected() {
    return this.ready && this.connection?.connected === true;
  }
  // A new service history cannot prove what happened in the old one. Bind
  // manual confirmation to both histories so an open dialog cannot cross a reset.
  private manualReturnId() {
    const record = this.record;
    const connection = this.connection;
    if (
      !record?.pending ||
      !this.connected ||
      !connection ||
      record.epochId === connection.epochId ||
      !this.listed(record)
    )
      return undefined;
    return JSON.stringify([record.pending.clientActionId, record.epochId, connection.epochId]);
  }
  private effectiveMaxRuntimeMode(): RuntimeMode | undefined {
    const machineMode = this.machineMaxRuntimeMode;
    const projectMode = this.record?.project.maxRuntimeMode;
    if (!machineMode) return projectMode;
    if (!projectMode) return machineMode;
    return RUNTIME_MODES.indexOf(machineMode) <= RUNTIME_MODES.indexOf(projectMode)
      ? machineMode
      : projectMode;
  }
  snapshot() {
    const events = this.feed?.events ?? this.savedHistory?.events ?? [];
    const cached = this.savedHistory?.session;
    const target = this.record?.session;
    const session =
      this.feed?.session ??
      (cached && (!target || cached.sessionSeq > target.sessionSeq) ? cached : target);
    const snapshot = structuredClone({
      sessionEpoch: this.connection?.epochId ?? this.record?.epochId,
      machineId:
        this.connection?.machineId ??
        this.record?.project.machineId ??
        this.directoryIdentity?.machineId,
      connected: this.connected,
      maxRuntimeMode: this.effectiveMaxRuntimeMode(),
      projects:
        this.projects.length || !this.record || this.ready ? this.projects : [this.record.project],
      sessions: this.sessions.map((s) => this.visibleSession(s)),
      composerTarget: this.record
        ? { projectId: this.record.project.projectId, sessionId: this.record.session?.sessionId }
        : undefined,
      composer: this.selectedComposer(),
      ...(this.importing.has(this.selection)
        ? { importingAttachments: this.importing.get(this.selection) }
        : {}),
      attachmentUploads: this.uploads.statuses(
        this.selectedComposer()?.attachments ?? [],
        this.selectedComposer()?.pastedTexts ?? [],
      ),
      project: this.record?.project,
      session: session ? this.strategies.visible(this.visibleSession(session)) : undefined,
      queuedTurns: [...(this.feed?.queued ?? [])],
      pendingCreations:
        this.record?.inactive?.flatMap(({ project, pending }) =>
          pending &&
          !pending.sessionId &&
          project.projectId === this.record?.project.projectId &&
          project.rootPath === this.record.project.rootPath
            ? [{ id: pending.clientActionId, prompt: pending.input.prompt.slice(0, 60) }]
            : [],
        ) ?? [],
      pending: this.record?.pending,
      confirmedPrompts: this.visibleConfirmedPrompts(session?.sessionId, events),
      pendingId: this.record?.pending?.clientActionId,
      pendingSending: Boolean(
        this.record?.pending &&
          !this.record.pending.unsent &&
          (this.sending.has(this.record.pending.clientActionId) ||
            this.pollingCreations.has(this.record.pending.clientActionId)),
      ),
      manualReturnId: this.manualReturnId(),
      returnableId:
        this.ready &&
        this.connection?.connected &&
        this.record?.pending &&
        (this.record.pending === this.checkedPending ||
          this.checkedPendingIds.has(this.record.pending.clientActionId))
          ? this.record.pending.clientActionId
          : undefined,
      failed: this.record?.failed,
      runtimeRequests: [...(this.feed?.runtime.values() ?? [])],
      events,
      generationSpeed: this.feed
        ? (this.feed.finalSpeed ?? this.feed.draft?.generationSpeed)
        : this.savedHistory?.session.sessionSeq === session?.sessionSeq
          ? this.savedHistory?.generationSpeed
          : undefined,
      plan: this.feed ? this.feed.plan : this.savedHistory?.plan,
      oldestSeq: events[0]?.seq,
      historyTruncated:
        !this.historyExhausted &&
        (session?.sessionSeq ?? 0) > 0 &&
        (events[0]?.seq !== undefined
          ? events[0].seq > 1
          : events.length < (session?.sessionSeq ?? 0)),
      historyLoading: this.historyLoading,
      historyError: this.historyError,
      historyIncomplete: this.historyIncomplete,
      order: this.feed?.order ?? [],
      draft: this.feed?.draft,
      detail: this.detail,
    });
    // Desktop consumes the full projection directly. Only materialize the
    // compact active ordering when a reader explicitly asks for it.
    return {
      ...snapshot,
      get order() {
        return snapshot.draft?.messages
          ? draftOrder(snapshot.events, snapshot.draft)
          : snapshot.order;
      },
    };
  }
  private async projectDirectory(connection: LocalConnection) {
    const result = projectListResultSchema.parse(await connection.request("project.list", {}));
    if (
      this.connection !== connection ||
      !connection.connected ||
      result.epochId !== connection.epochId ||
      result.projects.some((p) => p.machineId !== connection.machineId)
    )
      throw new Error("local_directory_mismatch");
    return result.projects;
  }
  private async loadDirectory(connection: LocalConnection) {
    const projects = await this.projectDirectory(connection);
    if (this.connection !== connection || !connection.connected) throw Error("disconnected");
    this.directoryGeneration++;
    this.sessions = this.sessions.filter(
      (s) =>
        (this.directoryIdentity?.epochId ?? this.record?.epochId) === connection.epochId &&
        projects.some(
          (p) =>
            p.projectId === s.projectId &&
            this.projects.some(
              (old) => old.projectId === p.projectId && old.rootPath === p.rootPath,
            ),
        ),
    );
    this.projects = projects;
    this.directoryIdentity = { machineId: connection.machineId, epochId: connection.epochId };
  }
  async requestMachineConfig() {
    const connection = this.online();
    const cfg = machineConfigGetResultSchema.parse(
      await connection.request("machine.config.get", {}),
    );
    if (this.online() === connection) {
      this.machineMaxRuntimeMode = cfg.config.maxRuntimeMode;
      this.publish();
    }
    return cfg.config;
  }
  async refreshWorkspace() {
    const connection = this.online();
    const target = this.record;
    await this.loadDirectory(connection);
    if (connection !== this.online()) throw Error("disconnected");
    this.publish();
    if (
      target &&
      target === this.record &&
      (target.pending || target.session || target.failed?.sessionId)
    )
      await this.refreshSession(this.snapshot().historyTruncated);
  }
  private applyEpochTransition(connection: LocalConnection) {
    const selected = this.record;
    if (selected && selected.epochId !== connection.epochId) {
      if (this.feed)
        this.savedHistory = {
          session: this.feed.session,
          events: this.feed.events,
          plan: this.feed.plan,
          generationSpeed: this.feed.finalSpeed,
          epochId: selected.epochId,
        };
      this.feed = undefined;
      this.confirmedPrompts.clear();
      this.detail = "idle";
      if (
        !selected.pending &&
        !selected.session &&
        !selected.failed?.sessionId &&
        this.listed(selected)
      )
        this.save({ ...selected, epochId: connection.epochId });
    }
  }
  private attachSessionUpdates(connection: LocalConnection) {
    return connection.onSessionUpdate?.((event, revision) => {
      if (this.connection !== connection) return;
      for (const fn of this.updates) fn(event, revision);
      if (event.event === "session.deleted") {
        const { machineId, sessionId } = event.payload;
        if (machineId !== connection.machineId || typeof sessionId !== "string") return;
        this.confirmDeletion(sessionId);
        this.recent.get(sessionId)?.close();
        this.sessions = this.sessions.filter((s) => s.sessionId !== sessionId);
        if (this.feed?.session.sessionId === sessionId) {
          this.clearFeed();
          this.detail = "failed";
        }
        this.publish();
        return;
      }
      const parsed = codingSessionSchema.safeParse(event.payload.session);
      if (!parsed.success || parsed.data.machineId !== connection.machineId) return;
      const next = parsed.data;
      const id = next.sessionId;
      if (this.revisions.get(id) === Number.POSITIVE_INFINITY) return;
      const known = this.sessions.find((s) => s.sessionId === id);
      if (known && (known.projectId !== next.projectId || next.sessionSeq < known.sessionSeq))
        return;
      if (!known && !this.projects.some((project) => project.projectId === next.projectId)) {
        if (event.event === "session.created") void this.requestSessions().catch(() => {});
        return;
      }
      if (revision !== undefined) {
        if (revision <= (this.revisions.get(id) ?? -1)) return;
        this.revisions.set(id, revision);
      } else if (known && next.updatedAt < known.updatedAt) return;
      if (event.clientActionId && this.optimistic.get(id)?.id === event.clientActionId)
        this.optimistic.delete(id);
      if (event.event === "session.created" && event.clientActionId) {
        const hasMatchingCreation =
          (this.record &&
            !this.record.session &&
            (this.record.pending?.clientActionId === event.clientActionId ||
              this.record.failed?.clientActionId === event.clientActionId)) ||
          this.record?.inactive?.some(
            (item) =>
              !item.session &&
              (item.pending?.clientActionId === event.clientActionId ||
                item.failed?.clientActionId === event.clientActionId),
          );
        if (hasMatchingCreation) this.creationSessions.set(event.clientActionId, id);
      }
      if (known) this.sessions[this.sessions.indexOf(known)] = next;
      else this.sessions.push(next);
      this.syncSelectedFeedMetadata(next);
      this.publish();
    });
  }
  private syncSelectedFeedMetadata(updated: CodingSession | undefined) {
    const selected = this.feed?.session;
    if (!selected || !updated || selected.sessionId !== updated.sessionId) return;
    if (updated.sessionSeq < selected.sessionSeq) return;
    selected.title = updated.title;
    selected.updatedAt = updated.updatedAt;
    selected.harnessLoaded = updated.harnessLoaded;
    if (!updated.activeTurnId && !selected.activeTurnId) {
      selected.status = updated.status;
    }
  }
  private persistDirectoryCache(connection: LocalConnection) {
    if (this.record) {
      this.storage.save({ ...this.record, directory: this.projects, sessions: this.sessions });
    } else {
      this.storage.directoryCache?.save({
        machineId: connection.machineId,
        epochId: connection.epochId,
        projects: this.projects,
        sessions: this.sessions,
      });
    }
  }
  connectDirect(
    connection: LocalConnection,
    directory: {
      readonly projects: readonly Project[];
      readonly sessions?: readonly CodingSession[];
    },
  ) {
    this.disconnect();
    if (
      !connection.connected ||
      !connection.machineId ||
      !connection.epochId ||
      (this.directoryIdentity && this.directoryIdentity.machineId !== connection.machineId) ||
      (this.record && this.record.project.machineId !== connection.machineId)
    ) {
      connection.close();
      throw new Error("local_identity_mismatch");
    }
    this.connection = connection;
    this.stopClose = connection.onClose(() => {
      if (this.connection === connection) this.disconnect();
    });
    const projects = directory.projects.filter((p) => p.machineId === connection.machineId);
    const projectIds = new Set(projects.map((p) => p.projectId));
    const sessions = (directory.sessions ?? []).filter(
      (s) => s.machineId === connection.machineId && projectIds.has(s.projectId),
    );
    this.directoryGeneration++;
    this.projects = projects;
    this.sessions = sessions;
    this.directoryIdentity = { machineId: connection.machineId, epochId: connection.epochId };
    this.syncedDirectory = true;
    this.applyEpochTransition(connection);
    this.persistDirectoryCache(connection);
    this.ready = true;
    this.stopUpdates = this.attachSessionUpdates(connection);
    this.terminals.connect(connection);
    this.publish();
    void this.finishDirectConnect(connection);
  }
  syncDirectory(directory: {
    readonly projects: readonly Project[];
    readonly sessions?: readonly CodingSession[];
  }) {
    const connection = this.connection;
    if (!connection || !this.ready) return;
    const projects = directory.projects.filter((p) => p.machineId === connection.machineId);
    const projectIds = new Set(projects.map((p) => p.projectId));
    const rawSessions = (directory.sessions ?? []).filter(
      (s) =>
        s.machineId === connection.machineId &&
        projectIds.has(s.projectId) &&
        this.revisions.get(s.sessionId) !== Number.POSITIVE_INFINITY,
    );
    const nextSessions = rawSessions.map((row) => {
      const existing = this.sessions.find((s) => s.sessionId === row.sessionId);
      if (existing && existing.projectId === row.projectId && existing.sessionSeq > row.sessionSeq)
        return existing;
      return row;
    });
    const changed =
      !this.syncedDirectory ||
      JSON.stringify(this.projects) !== JSON.stringify(projects) ||
      JSON.stringify(this.sessions) !== JSON.stringify(nextSessions);
    if (!changed) return;
    this.projects = projects;
    this.sessions = nextSessions;
    this.syncedDirectory = true;
    this.syncListedSession(this.feed?.session);
    const selected = this.feed?.session;
    if (selected) {
      this.syncSelectedFeedMetadata(this.sessions.find((s) => s.sessionId === selected.sessionId));
    }
    this.persistDirectoryCache(connection);
    const record = this.record;
    if (record?.session && (!this.sessionListed(record.session) || !this.listed(record))) {
      this.endSubscription();
      this.detail = "failed";
    }
    this.publish();
  }
  private attachSideViews() {
    for (const view of this.sideViews.values()) {
      view.ready = this.attachSide(view.client);
      void view.ready.catch(() => view.client.disconnect());
    }
  }
  private async resumeAfterConnect(
    connection: LocalConnection,
    options: { ignoreRefreshError?: boolean } = {},
  ) {
    const parked =
      this.record?.inactive?.filter((item) => item.pending?.unsent || item.pending?.sessionId) ??
      [];
    const parkedCreations =
      this.record?.inactive?.filter(
        (item) =>
          !item.session &&
          item.pending &&
          !item.pending.unsent &&
          !item.pending.sessionId &&
          !this.sending.has(item.pending.clientActionId),
      ) ?? [];
    if (this.record?.pending?.unsent) {
      await this.resumeMessage().catch(() => {});
      if (
        this.record?.session &&
        this.record.epochId === connection.epochId &&
        this.detail !== "ready" &&
        this.connection === connection &&
        connection.connected
      ) {
        await this.subscribeSession(false).catch(() => {});
      }
    } else if (!this.record?.pending && (this.record?.session || this.record?.failed?.sessionId)) {
      if (options.ignoreRefreshError) {
        await this.refreshSession().catch(() => {});
      } else {
        await this.refreshSession();
      }
    } else if (
      this.record?.pending &&
      this.record?.session &&
      this.record.epochId === connection.epochId
    ) {
      await this.subscribeSession(false).catch(() => {});
    }
    for (const item of parked) {
      if (this.connection !== connection || !connection.connected) break;
      await this.resumeParked(connection, item).catch(() => {});
    }
    for (const item of parkedCreations) {
      if (this.connection !== connection || !connection.connected) break;
      const actionId = item.pending?.clientActionId;
      if (actionId) await this.reconcileParkedCreation(connection, actionId).catch(() => {});
    }
  }
  private async finishDirectConnect(connection: LocalConnection) {
    if (this.connection !== connection || !connection.connected) return;
    if (this.record?.pending && !this.record.pending.unsent) {
      await this.reconcile(connection).catch(() => {});
    }
    if (this.connection !== connection || !connection.connected) return;
    if (this.sideViews.size) {
      this.attachSideViews();
    }
    await this.resumeAfterConnect(connection, { ignoreRefreshError: true });
  }
  async connect(connection: LocalConnection) {
    this.disconnect();
    this.connection = connection;
    this.stopClose = connection.onClose(() => {
      if (this.connection === connection) this.disconnect();
    });
    try {
      if (
        !connection.connected ||
        !connection.machineId ||
        !connection.epochId ||
        (this.directoryIdentity && this.directoryIdentity.machineId !== connection.machineId) ||
        (this.record && this.record.project.machineId !== connection.machineId)
      )
        throw new Error("local_identity_mismatch");
      await this.loadDirectory(connection);
      if (this.connection !== connection || !connection.connected) throw Error("disconnected");
      this.applyEpochTransition(connection);
      if (this.record?.pending && !this.record.pending.unsent) await this.reconcile(connection);
      if (this.connection !== connection || !connection.connected) throw new Error("disconnected");
      this.ready = true;
      this.stopUpdates = this.attachSessionUpdates(connection);
      this.terminals.connect(connection);
      if (this.sideViews.size) {
        await this.requestSessions();
        this.attachSideViews();
      }
      this.publish();
      await this.resumeAfterConnect(connection);
    } catch (error) {
      if (this.connection === connection) this.disconnect();
      throw error;
    }
  }
  disconnect() {
    for (const view of this.sideViews.values()) view.client.disconnect();
    for (const parked of this.recent.values()) parked.close();
    for (const timer of this.pollingCreations.values()) clearTimeout(timer);
    this.pollingCreations.clear();
    clearTimeout(this.promptPoll);
    this.promptPoll = undefined;
    const previous = this.connection;
    this.connection = undefined;
    this.ready = false;
    this.syncedDirectory = false;
    this.checkedPending = undefined;
    this.checkedPendingIds.clear();
    this.confirmedPrompts.clear();
    this.historyRequestId++;
    this.historyLoading = false;
    this.historyError = undefined;
    this.endSubscription();
    this.stopUpdates?.();
    this.stopUpdates = undefined;
    this.revisions.clear();
    this.deletions.clear();
    this.optimistic.clear();
    this.stopClose?.();
    this.stopClose = undefined;
    this.terminals.disconnect();
    previous?.close();
    if (previous) this.publish();
  }
  private listed(record: LocalRecord) {
    return this.projects.some(
      (p) => p.projectId === record.project.projectId && p.rootPath === record.project.rootPath,
    );
  }
  private online() {
    if (!this.ready || !this.connection?.connected) throw new Error("offline");
    return this.connection;
  }
  private sessionListed(session: CodingSession) {
    return (
      !this.syncedDirectory ||
      this.sessions.some(
        (item) =>
          item.sessionId === session.sessionId &&
          item.projectId === session.projectId &&
          item.machineId === session.machineId &&
          item.cwd === session.cwd &&
          item.harnessId === session.harnessId &&
          item.worktreeId === session.worktreeId,
      )
    );
  }
  private confirmDeletion(
    sessionId: string,
    session = this.sessions.find((s) => s.sessionId === sessionId),
  ) {
    this.revisions.set(sessionId, Number.POSITIVE_INFINITY);
    if (session || !this.deletions.has(sessionId)) this.deletions.set(sessionId, session?.sideChat);
  }

  deletedSessions() {
    return Array.from(this.deletions, ([sessionId, side]) => ({
      sessionId,
      ...(side ? { parentSessionId: side.parentSessionId, draftId: side.draftId } : {}),
    }));
  }

  sessionDirectory() {
    const suppressed = new Set<string>();
    for (const row of this.creationRows()) {
      const sid = row.sessionId ?? this.creationSessions.get(row.id);
      if (sid) suppressed.add(sid);
    }
    return structuredClone({
      projects: this.projects,
      sessions: this.sessions
        .filter((s) => !suppressed.has(s.sessionId))
        .map((s) => this.visibleSession(s)),
    });
  }
  creationOrigin(sessionId: string) {
    return this.creationOrigins.get(sessionId);
  }
  creationRows(): CreationRow[] {
    if (this.sideOrigin || !this.record) return [];
    const items: {
      item: Pick<LocalRecord, "project" | "session" | "pending" | "failed">;
      selected: boolean;
    }[] = [
      { item: this.record, selected: true },
      ...(this.record.inactive ?? []).map((item) => ({ item, selected: false })),
    ];
    const seen = new Set<string>();
    const rows: CreationRow[] = [];
    for (const { item, selected } of items) {
      if (item.session) continue;
      const pending = item.pending && !item.pending.sessionId ? item.pending : undefined;
      const failed = !pending ? item.failed : undefined;
      const entry = pending ?? failed;
      if (!entry || entry.input.sideChat) continue;
      if (seen.has(entry.clientActionId)) continue;
      seen.add(entry.clientActionId);
      const listedProject = this.projects.find(
        (p) => p.projectId === item.project.projectId && p.rootPath === item.project.rootPath,
      );
      if (this.ready && !listedProject) continue;
      const project = listedProject ?? item.project;
      const workspace = this.pendingWorkspaces.get(entry.clientActionId);
      let status: CreationRow["status"];
      if (failed) {
        status = "attention";
      } else if (pending?.unsent) {
        status = requiresConfirmation(Date.parse(pending.createdAt), this.now())
          ? "attention"
          : "queued";
      } else {
        status = "starting";
      }
      rows.push({
        id: entry.clientActionId,
        projectId: project.projectId,
        project: project.name,
        projectPath: project.rootPath,
        cwd: workspace?.cwd ?? project.rootPath,
        harnessId: entry.input.harnessId,
        title: creationTitle(entry),
        createdAt: entry.createdAt,
        status,
        selected,
        ...(entry.sessionId
          ? { sessionId: entry.sessionId }
          : this.creationSessions.get(entry.clientActionId)
            ? { sessionId: this.creationSessions.get(entry.clientActionId) }
            : {}),
        ...(entry.input.worktreeId ? { worktreeId: entry.input.worktreeId } : {}),
      });
    }
    return rows;
  }
  async requestSessions() {
    const connection = this.online();
    const generation = ++this.directoryGeneration;
    const [projects, { sessions, epochId, machineSeq }] = await Promise.all([
      this.projectDirectory(connection),
      connection.request("session.list", {}).then((r) => sessionListResultSchema.parse(r)),
    ]);
    if (
      this.online() !== connection ||
      generation !== this.directoryGeneration ||
      epochId !== connection.epochId ||
      new Set(sessions.map((s) => s.sessionId)).size !== sessions.length ||
      sessions.some(
        (s) =>
          s.machineId !== connection.machineId ||
          !projects.some((p) => p.projectId === s.projectId),
      )
    )
      throw Error("wrong_session_list");
    for (let i = sessions.length - 1; i >= 0; i--)
      if (this.revisions.get(sessions[i]?.sessionId ?? "") === Number.POSITIVE_INFINITY)
        sessions.splice(i, 1);
    for (const [index, row] of sessions.entries()) {
      if ((this.revisions.get(row.sessionId) ?? 0) > machineSeq) {
        const live = this.sessions.find((s) => s.sessionId === row.sessionId);
        if (live) sessions[index] = live;
      } else this.revisions.set(row.sessionId, machineSeq);
    }
    // A session created after the list snapshot may not appear in it at all.
    const listed = new Set(sessions.map((s) => s.sessionId));
    for (const live of this.sessions) {
      if (
        !listed.has(live.sessionId) &&
        (this.revisions.get(live.sessionId) ?? 0) > machineSeq &&
        projects.some((p) => p.projectId === live.projectId)
      )
        sessions.push(live);
    }
    // A directory-only refresh must not supersede a pending upload or an
    // explicit return-to-editor confirmation bound to the same record.
    if (this.record) this.storage.save({ ...this.record, directory: projects, sessions });
    else
      this.storage.directoryCache?.save({
        machineId: connection.machineId,
        epochId,
        projects,
        sessions,
      });
    this.projects = projects;
    this.sessions = sessions;
    this.syncListedSession(this.feed?.session);
    this.syncedDirectory = true;
    const record = this.record;
    if (record?.session && (!this.sessionListed(record.session) || !this.listed(record))) {
      this.endSubscription();
      this.detail = "failed";
    }
    this.publish();
    return structuredClone(sessions);
  }
  private readonly draftWorkspaces = new Map<
    string,
    {
      sessionId: string;
      machineId: string;
      projectId: string;
      cwd: string;
      status: "idle";
    }
  >();
  private readonly draftTabs = new Set<string>();
  private readonly pendingWorkspaces = new Map<
    string,
    {
      sessionId: string;
      machineId: string;
      projectId: string;
      cwd: string;
      status: "idle";
    }
  >();
  private readonly pendingTabs = new Set<string>();
  get activeDraftId() {
    return !this.record?.session && !this.record?.pending && !this.record?.failed
      ? this.record?.activeDraftId
      : undefined;
  }
  get draftWorkspace() {
    const record = this.record;
    if (record && !record.session) {
      if (record.pending && !record.pending.sessionId)
        return this.pendingWorkspaces.get(record.pending.clientActionId);
      if (record.failed && !record.failed.sessionId)
        return this.pendingWorkspaces.get(record.failed.clientActionId);
    }
    return this.activeDraftId ? this.draftWorkspaces.get(this.activeDraftId) : undefined;
  }
  draftRows() {
    return (this.record?.drafts ?? []).flatMap(({ id, value, rootPath, listed, updatedAt }) => {
      if (
        !id ||
        this.undoDrafts.has(id) ||
        value.sessionId ||
        (!listed && this.activeDraftId === id)
      )
        return [];
      const project = this.projects.find(
        (p) => p.projectId === value.projectId && p.rootPath === rootPath,
      );
      if (!project) return [];
      const sid = this.draftWorkspaces.get(id)?.sessionId;
      const terminals = sid ? this.terminals.list(sid).items : [];
      const text =
        value.prompt.trim() ||
        value.pastedTexts?.[0]?.trim() ||
        value.attachments?.[0]?.filename ||
        value.references?.[0]?.text;
      if (!text && !terminals.length && !this.draftTabs.has(id)) return [];
      return [
        {
          id,
          updatedAt: updatedAt ?? 0,
          project: project.name,
          projectId: project.projectId,
          text: text?.slice(0, 180) || (terminals.length ? "终端" : "工作台"),
          running: terminals.some((t) => t.status !== "expired"),
        },
      ];
    });
  }
  trackDraftTabs(open: boolean) {
    const record = this.record;
    if (record && !record.session) {
      const actionId =
        (!record.pending?.sessionId && record.pending?.clientActionId) ||
        (!record.failed?.sessionId && record.failed?.clientActionId) ||
        undefined;
      if (actionId) {
        if (open) this.pendingTabs.add(actionId);
        else this.pendingTabs.delete(actionId);
        return;
      }
    }
    const id = this.activeDraftId;
    if (!id) return;
    if (open) this.draftTabs.add(id);
    else this.draftTabs.delete(id);
  }
  private async releasePendingWorkspace(actionId: string) {
    const workspace = this.pendingWorkspaces.get(actionId);
    this.pendingWorkspaces.delete(actionId);
    this.pendingTabs.delete(actionId);
    if (!workspace) return;
    const sid = workspace.sessionId;
    for (const item of this.terminals.list(sid).items)
      await this.terminals.close(sid, item.id).catch(() => {});
    this.terminals.release(sid);
    this.terminals.promoteDraft(sid);
  }
  async releaseDraftWorkspace(id: string) {
    if (this.preparing.has(id)) throw Error("draft_in_use");
    const workspace = this.draftWorkspaces.get(id);
    if (!workspace) return;
    const sid = workspace.sessionId;
    for (const item of this.terminals.list(sid).items) await this.terminals.close(sid, item.id);
    this.terminals.release(sid);
    this.terminals.promoteDraft(sid);
    this.draftWorkspaces.delete(id);
    this.draftTabs.delete(id);
  }
  private readonly undoDrafts = new Map<string, ReturnType<typeof setTimeout>>();
  undoDiscard(id: string) {
    const timer = this.undoDrafts.get(id);
    if (!timer) return;
    clearTimeout(timer);
    this.undoDrafts.delete(id);
    if (this.record)
      this.save({
        ...this.record,
        drafts: this.record.drafts?.map((d) => (d.id === id ? { ...d, discarded: undefined } : d)),
      });
  }
  async discardDraft(id: string, confirmed: boolean) {
    if (
      !this.record ||
      (this.record.pending && this.activeDraftId === id) ||
      !this.draftRows().some((row) => row.id === id && (!row.running || confirmed))
    )
      throw Error("wrong_draft_target");
    if (!confirmed) {
      const active = this.activeDraftId === id;
      this.persist({
        ...this.record,
        ...(active ? { activeDraftId: randomUUID() } : {}),
        drafts: this.record.drafts?.map((d) => (d.id === id ? { ...d, discarded: true } : d)),
      });
      this.undoDrafts.set(
        id,
        setTimeout(() => {
          this.undoDrafts.delete(id);
          void this.discardDraft(id, true).catch(() => this.publish());
        }, 6000),
      );
      this.publish();
      return;
    }
    await this.releaseDraftWorkspace(id);
    const active = this.activeDraftId === id;
    this.save({
      ...this.record,
      drafts: this.record.drafts?.filter((d) => d.id !== id),
      ...(active ? { activeDraftId: randomUUID() } : {}),
    });
  }
  listDraft(id: string) {
    if (this.record && this.activeDraftId === id)
      this.save({
        ...this.record,
        drafts: this.record.drafts?.map((d) => (d.id === id ? { ...d, listed: true } : d)),
      });
  }
  async moveDraftTo(target: LocalClient, projectId: string) {
    const id = this.activeDraftId;
    if (
      !id ||
      !this.record ||
      this.record.pending ||
      this.record.failed ||
      this.importing.has(this.selection) ||
      !target.projects.some((p) => p.projectId === projectId)
    )
      throw Error("wrong_draft_target");
    await this.releaseDraftWorkspace(id);
    if (this.activeDraftId !== id) throw Error("wrong_draft_target");
    const draft = this.selectedComposer();
    const moved = {
      ...draft,
      projectId,
      prompt: draft?.prompt ?? "",
      worktreeId: undefined,
      createWorktree: undefined,
    };
    if (this !== target && moved.attachments?.length) {
      const vault = target.vault();
      moved.attachments = moved.attachments.map((file) => {
        const copy = vault.copyFrom(this.vault(), file);
        moved.prompt = moved.prompt.replaceAll("#att-" + file.id, "#att-" + copy.id);
        return copy;
      });
    }
    const previous = this.record.drafts?.find((d) => d.id === id);
    target.startSession(projectId, id);
    const next = target.record!;
    target.save({
      ...next,
      drafts: [
        ...(next.drafts ?? []).filter((d) => d.id !== id),
        {
          id,
          rootPath: next.project.rootPath,
          value: moved,
          listed: previous?.listed,
          updatedAt: this.now(),
        },
      ],
    });
    if (target !== this)
      this.save({
        ...this.record,
        activeDraftId: randomUUID(),
        drafts: this.record.drafts?.filter((d) => d.id !== id),
      });
  }
  private readonly preparing = new Map<string, Promise<void>>();
  async prepareDraftWorkspace() {
    const id = this.activeDraftId;
    if (!id) throw Error("wrong_draft_target");
    const previous = this.preparing.get(id);
    if (previous) return previous;
    const task = this.reserveDraft().finally(() => this.preparing.delete(id));
    this.preparing.set(id, task);
    return task;
  }
  private async reserveDraft() {
    const id = this.activeDraftId;
    const record = this.record;
    if (!id || !record || record.pending || !this.listed(record)) throw Error("wrong_draft_target");
    if (this.draftWorkspace) return;
    const connection = this.online();
    const { projectId, rootPath } = record.project;
    const value = this.selectedComposer() ?? { projectId, prompt: "" };
    const check = () => {
      if (
        this.activeDraftId !== id ||
        this.online() !== connection ||
        this.record?.project.rootPath !== rootPath
      )
        throw Error("wrong_draft_target");
    };
    if (value.createWorktree) {
      const { worktree } = worktreeCreateResultSchema.parse(
        await connection.request(
          "worktree.create",
          { projectId, ...value.createWorktree },
          randomUUID(),
        ),
      );
      check();
      this.replaceDraft({
        ...this.selectedComposer(),
        projectId,
        prompt: this.selectedComposer()?.prompt ?? "",
        worktreeId: worktree.worktreeId,
        createWorktree: undefined,
      });
    } else if (!this.selectedComposer()) this.replaceDraft(value);
    const worktreeId = this.selectedComposer()?.worktreeId;
    const result = worktreeListResultSchema.parse(
      await connection.request("worktree.list", {
        projectId,
        includeDirtyStatus: false,
        prepareDraft: true,
        ...(worktreeId ? { draftWorktreeId: worktreeId } : {}),
      }),
    );
    check();
    const sessionId = result.draftWorkspaceId;
    const cwd = worktreeId
      ? result.worktrees.find(
          (t) =>
            t.worktreeId === worktreeId &&
            t.status === "active" &&
            t.projectId === projectId &&
            t.machineId === connection.machineId,
        )?.path
      : rootPath;
    if (!sessionId) throw Error("draft_workspace_unsupported");
    if (
      !cwd ||
      result.epochId !== connection.epochId ||
      this.selectedComposer()?.worktreeId !== worktreeId
    )
      throw Error("wrong_workspace");
    this.terminals.markDraft(sessionId);
    this.draftWorkspaces.set(id, {
      sessionId,
      projectId,
      cwd,
      machineId: connection.machineId,
      status: "idle",
    });
    this.publish();
  }
  async chooseDraftTree(branch: string, existingPath?: string) {
    const id = this.activeDraftId;
    const project = this.record?.project;
    if (!id || !project) throw Error("wrong_draft_target");
    const { projectId, rootPath } = project;
    const options = await this.requestWorkspaceOptions(projectId);
    const entry = options.branches.branches.find((b) => b.name === branch && !b.isRemote);
    if (!entry || entry.worktreePath !== existingPath) throw Error("wrong_workspace");
    const tree =
      existingPath && existingPath !== rootPath
        ? (options.worktrees.find((t) => t.path === existingPath)?.worktreeId ??
          (await this.registerExternalTree(projectId, branch, existingPath)))
        : undefined;
    if (this.activeDraftId !== id) throw Error("wrong_draft_target");
    await this.releaseDraftWorkspace(id);
    if (this.activeDraftId !== id) throw Error("wrong_draft_target");
    this.replaceDraft({
      projectId,
      prompt: "",
      ...this.selectedComposer(),
      worktreeId: tree,
      createWorktree: undefined,
    });
  }
  private async registerExternalTree(projectId: string, branch: string, existingPath: string) {
    const connection = this.online();
    const result = worktreeCreateResultSchema.parse(
      await connection.request(
        "worktree.create",
        { projectId, branch, existingPath, createBranch: false, runSetupCommand: false },
        randomUUID(),
      ),
    );
    if (
      connection !== this.online() ||
      result.worktree.path !== existingPath ||
      result.worktree.projectId !== projectId
    )
      throw Error("wrong_workspace");
    return result.worktree.worktreeId;
  }
  startSession(projectId: string, draftId?: string) {
    const project = this.projects.find((p) => p.projectId === projectId);
    const epochId =
      this.connection?.epochId ?? this.directoryIdentity?.epochId ?? this.record?.epochId;
    if (!project || !epochId || this.registering || (this.connection && !this.connected))
      throw Error("cannot_select");
    this.activateProject(
      project,
      epochId,
      null,
      undefined,
      draftId ?? (this.independentDrafts ? randomUUID() : undefined),
    );
  }
  reviewCreation(projectId: string, actionId: string) {
    const record = this.record;
    if (
      !record ||
      record.project.projectId !== projectId ||
      record.session ||
      record.pending ||
      record.failed ||
      !this.listed(record) ||
      !this.connected
    )
      throw Error("wrong_pending_target");
    this.activateProject(record.project, this.online().epochId, null, actionId);
  }
  openCreation(actionId: string) {
    const current = this.record;
    if (
      current &&
      !current.session &&
      (current.pending?.clientActionId === actionId || current.failed?.clientActionId === actionId)
    )
      return;
    const matched = current?.inactive?.find(
      (item) =>
        item.pending?.clientActionId === actionId || item.failed?.clientActionId === actionId,
    );
    if (!matched) {
      const confirmedSessionId = this.creationSessions.get(actionId);
      if (confirmedSessionId && this.sessions.some((s) => s.sessionId === confirmedSessionId)) {
        this.activateSession(confirmedSessionId);
        return;
      }
      throw Error("wrong_pending_target");
    }
    const epochId =
      this.connection?.epochId ??
      this.directoryIdentity?.epochId ??
      matched.epochId ??
      current?.epochId;
    if (!epochId || this.registering) throw Error("wrong_pending_target");
    this.activateProject(matched.project, epochId, null, actionId, undefined, true);
  }
  async selectSession(sessionId: string) {
    this.activateSession(sessionId);
    if (this.connected) await this.refreshSession();
  }
  activateSession(sessionId: string) {
    const session = this.sessions.find((s) => s.sessionId === sessionId);
    const project = this.projects.find((p) => p.projectId === session?.projectId);
    // During a handshake only the cached directory establishes the identity.
    // connect() validates the current selection before subscribing.
    const epochId = this.directoryIdentity?.epochId ?? this.record?.epochId;
    if (!session || !project || !epochId || this.registering) throw Error("wrong_session");
    this.activateProject(project, epochId, session);
  }
  async attachmentImage(sessionId: string, id: string, thumbnail: boolean, save = false) {
    const [connection, , assertCurrent] = this.workspaceTarget(sessionId);
    for (const frame of this.feed?.events ?? []) {
      if (
        (frame.event !== "session.user_message" && frame.event !== "session.assistant_message") ||
        !Array.isArray(frame.payload.attachments)
      )
        continue;
      for (const raw of frame.payload.attachments) {
        const parsed = attachmentMetadataSchema.safeParse(raw);
        if (!parsed.success || parsed.data.attachmentId !== id) continue;
        if (!connection.attachmentImage) throw Error("image_unavailable");
        const result = await connection.attachmentImage(parsed.data, thumbnail, save);
        assertCurrent();
        return result;
      }
    }
    throw Error("missing_image");
  }
  private transcriptTarget(parentId: string, sessionId: string) {
    const [connection, session, current] = this.workspaceTarget(parentId);
    const check = () => {
      current();
      if (
        parentId !== sessionId &&
        !this.sessions.some(
          (s) =>
            s.sessionId === sessionId &&
            s.machineId === session.machineId &&
            s.sideChat?.parentSessionId === parentId,
        )
      )
        throw Error("wrong_session");
    };
    check();
    return [connection, session, check] as const;
  }
  devService(parentId: string, url: string, sessionId = parentId) {
    const [connection, session, check] = this.transcriptTarget(parentId, sessionId);
    return async (command: import("@koto/protocol/dev-service").ServiceCommand) => {
      if (command.op !== "close") check();
      const response = await connection.request("dev.service", {
        sessionId,
        expectedMachineId: session.machineId,
        url,
        ...command,
      });
      if (command.op !== "close") check();
      if (!response || typeof response !== "object" || Array.isArray(response))
        throw Error("Invalid service response");
      return response as Record<string, unknown>;
    };
  }
  workspaceFiles(sessionId: string) {
    const [connection, session, check] = this.workspaceTarget(sessionId);
    return workspaceFiles(connection, session, check);
  }
  subagents(parentId: string, sessionId = parentId) {
    const [connection, , check] = this.transcriptTarget(parentId, sessionId);
    return subagents(connection, { sessionId }, check);
  }
  workspaceDiff(sessionId: string) {
    const [connection, session, check] = this.workspaceTarget(sessionId);
    return workspaceDiff(connection, session, check);
  }
  private workspaceTarget(sessionId: string) {
    const connection = this.online();
    const draft = this.draftWorkspace;
    if (draft && draft.sessionId === sessionId) {
      const check = () => {
        if (
          this.online() !== connection ||
          this.draftWorkspace !== draft ||
          !this.record ||
          !this.listed(this.record) ||
          this.record.epochId !== connection.epochId ||
          draft.machineId !== connection.machineId ||
          draft.projectId !== this.record.project.projectId
        )
          throw Error("wrong_workspace");
      };
      check();
      return [connection, draft, check] as const;
    }
    const session = this.feed?.session;
    const generation = this.generation;
    if (!session || session.sessionId !== sessionId) throw Error("wrong_session");
    const assertCurrent = () => {
      const record = this.record;
      if (
        this.online() !== connection ||
        generation !== this.generation ||
        this.detail !== "ready" ||
        connection.machineId !== session.machineId ||
        record?.epochId !== connection.epochId ||
        record.session?.sessionId !== sessionId ||
        record.session.cwd !== session.cwd ||
        record.project.projectId !== session.projectId ||
        !this.listed(record) ||
        !this.sessionListed(session)
      )
        throw Error("wrong_workspace");
    };
    assertCurrent();
    return [connection, session, assertCurrent] as const;
  }
  async requestWorkspaceOptions(projectId: string) {
    const connection = this.online();
    const generation = this.generation;
    if (this.record?.project.projectId !== projectId || !this.listed(this.record))
      throw Error("wrong_project");
    const [branches, list] = await Promise.all([
      connection
        .request("project.branches.list", { projectId })
        .then((r) => projectBranchesListResultSchema.parse(r)),
      connection
        .request("worktree.list", { projectId })
        .then((r) => worktreeListResultSchema.parse(r)),
    ]);
    if (
      this.online() !== connection ||
      generation !== this.generation ||
      branches.projectId !== projectId ||
      list.epochId !== connection.epochId ||
      list.worktrees.some((w) => w.machineId !== connection.machineId || w.projectId !== projectId)
    )
      throw Error("wrong_project");
    return { branches, worktrees: list.worktrees.filter((w) => w.status === "active") };
  }
  async subscriptionUsage(sessionId: string, force: boolean, cacheOnly = false) {
    const connection = this.online();
    const session = this.snapshot().session;
    if (!session || session.sessionId !== sessionId) throw Error("wrong_session");
    const result = await connection.request("harness.usage.read", {
      cacheOnly,
      harnessId: session.harnessId,
      force,
    });
    if (connection !== this.online() || this.snapshot().session?.sessionId !== sessionId)
      throw Error("wrong_session");
    return subscriptionUsageSchema.parse(result);
  }
  async complete(
    input: {
      projectId: string;
      sessionId?: string;
      worktreeId?: string;
      harnessId?: string;
      kind: "skill" | "file" | "slash" | "catalog";
      query: string;
    },
    commands: readonly string[] = [],
  ): Promise<
    Array<{
      label: string;
      displayName?: string;
      detail: string;
      token: string;
      kind?: "file" | "directory" | "skill" | "command" | undefined;
      path?: string | undefined;
      directory?: string | undefined;
      prefix?: string | undefined;
      scope?: "project" | "user" | undefined;
    }>
  > {
    const connection = this.online();
    const generation = this.generation;
    const { project, session, composer } = this.snapshot();
    if (
      !this.record ||
      !this.listed(this.record) ||
      project?.projectId !== input.projectId ||
      session?.sessionId !== input.sessionId ||
      (!session && composer?.worktreeId !== input.worktreeId)
    )
      throw Error("wrong_project");
    const current = () => {
      if (
        this.online() !== connection ||
        this.generation !== generation ||
        (!session && this.snapshot().composer?.worktreeId !== input.worktreeId)
      )
        throw Error("wrong_project");
    };
    let cwd = session?.cwd ?? project.rootPath;
    if (!session && input.worktreeId) {
      const { worktrees } = await this.requestWorkspaceOptions(input.projectId);
      const tree = worktrees.find((w) => w.worktreeId === input.worktreeId);
      if (!tree) throw Error("wrong_worktree");
      cwd = tree.path;
      current();
    }
    const { query } = input;
    if (input.kind === "file") {
      const result = projectFilesSearchResultSchema.parse(
        await connection.request("project.files.search", {
          cwd,
          query,
          limit: 50,
          includeDirectories: true,
        }),
      );
      current();
      if (result.cwd !== cwd || result.query !== query) throw Error("wrong_directory");
      return result.files
        .filter(
          (f) =>
            !f.relativePath.startsWith("/") &&
            !f.relativePath.split("/").includes("..") &&
            !/[\r\n]/.test(f.relativePath),
        )
        .slice(0, 50)
        .map(({ basename, relativePath, isDirectory }) => {
          const slash = relativePath.lastIndexOf("/");
          const directory = slash > 0 ? relativePath.slice(0, slash) : undefined;
          const displayLabel = isDirectory ? `${basename}/` : basename;
          const displayDetail = isDirectory ? `${relativePath}/` : relativePath;
          const encodedPath = displayDetail
            .replaceAll("%", "%25")
            .replaceAll(" ", "%20")
            .replaceAll("(", "%28")
            .replaceAll(")", "%29");
          return {
            label: displayLabel,
            detail: displayDetail,
            token: `[${displayLabel.replaceAll("]", "\\]")}](${encodedPath})`,
            kind: isDirectory ? ("directory" as const) : ("file" as const),
            path: relativePath,
            ...(directory ? { directory } : {}),
          };
        });
    }
    const harnessId = session?.harnessId ?? input.harnessId;
    if (!harnessId || input.harnessId !== harnessId) return [];
    const result = harnessSkillsListResultSchema.parse(
      await connection.request("harness.skills.list", { cwd, harnessId }),
    );
    current();
    if (result.cwd !== cwd || result.harnessId !== harnessId) throw Error("wrong_directory");
    const needle = query.toLowerCase().replace(/^skill:/, "");
    type CompletionChoice = {
      label: string;
      displayName?: string;
      detail: string;
      token: string;
      kind: "skill" | "command";
      prefix?: string;
      scope?: "project" | "user";
      project: boolean;
    };
    const choices: CompletionChoice[] = result.skills
      .filter(
        (s) =>
          !/\s/.test(s.name) &&
          `${s.name} ${s.displayName ?? ""} ${s.description}`.toLowerCase().includes(needle),
      )
      .map(({ name, description, scope, displayName }) => ({
        ...(displayName ? { displayName } : {}),
        label: name,
        detail: input.kind === "catalog" ? description : description.slice(0, 160),
        token: `$${name}`,
        kind: "skill" as const,
        prefix: input.kind === "slash" ? "/skill:" : "$",
        scope: scope === "project" ? "project" : "user",
        project: scope === "project",
      }));
    if (input.kind === "slash") {
      for (const name of commands) {
        if (name.toLowerCase().includes(needle))
          choices.push({
            label: name,
            detail: "命令",
            token: `/${name}`,
            kind: "command",
            prefix: "/",
            project: false,
          });
      }
    }
    function score(label: string) {
      const name = label.toLowerCase();
      return name === needle ? 2 : Number(name.startsWith(needle));
    }
    choices.sort(
      (a, b) =>
        score(b.label) - score(a.label) ||
        Number(b.project) - Number(a.project) ||
        a.label.localeCompare(b.label),
    );
    const unique = new Map<
      string,
      {
        label: string;
        displayName?: string;
        detail: string;
        token: string;
        kind: "file" | "skill" | "command";
        path?: string;
        directory?: string;
        prefix?: string;
        scope?: "project" | "user";
      }
    >();
    for (const { label, displayName, detail, token, kind, prefix, scope } of choices) {
      if (!unique.has(token))
        unique.set(token, {
          ...(displayName ? { displayName } : {}),
          label,
          detail,
          token,
          kind,
          ...(prefix ? { prefix } : {}),
          ...(scope ? { scope } : {}),
        });
      if (input.kind !== "catalog" && unique.size === 50) break;
    }
    return [...unique.values()];
  }
  async toolSettings(patch?: HarnessConfigPatch) {
    const connection = this.online();
    const { config } = patch
      ? machineConfigUpdateResultSchema.parse(
          await connection.request(
            "machine.config.update",
            { harnesses: [harnessConfigPatchSchema.strict().parse(patch)] },
            this.newId(),
          ),
        )
      : machineConfigGetResultSchema.parse(await connection.request("machine.config.get", {}));
    if (this.online() !== connection || !config.harnesses) throw Error("wrong_configuration");
    return config.harnesses;
  }
  async requestCatalog(refresh = false) {
    const connection = this.online();
    const { catalog, epochId } = harnessCatalogGetResultSchema.parse(
      await connection.request(refresh ? "harness.catalog.refresh" : "harness.catalog.get", {}),
    );
    if (this.online() !== connection || epochId !== connection.epochId)
      throw Error("wrong_catalog");
    return catalog.harnesses;
  }
  async enrollDevice(enrollUri: string, hubId: string) {
    const connection = this.online();
    const result = machineEnrollResultSchema.parse(
      await connection.request("machine.enroll", { enrollUri }, this.newId()),
    );
    if (
      connection !== this.online() ||
      result.machineId !== connection.machineId ||
      result.hubId !== hubId
    )
      throw Error("wrong_device");
  }
  async projectSettings(action: ProjectRequest, current: () => boolean) {
    const connection = this.online();
    const result = await configureProjects(
      connection,
      action,
      () => current() && connection === this.online(),
    );
    if (action.kind === "remove" || action.kind === "edit" || action.kind === "policy") {
      await this.loadDirectory(connection);
      this.publish();
    }
    return result;
  }
  async registerProject(rootPath: string) {
    const connection = this.online();
    if (this.registering || this.record?.pending || !rootPath.startsWith("/"))
      throw new Error("cannot_register");
    this.registering = true;
    try {
      const result = projectRegisterResultSchema.parse(
        await connection.request("project.register", { rootPath }, this.newId()),
      );
      if (
        this.online() !== connection ||
        result.epochId !== connection.epochId ||
        result.project.machineId !== connection.machineId
      )
        throw new Error("wrong_project");
      this.directoryGeneration++;
      this.projects = [
        ...this.projects.filter((p) => p.projectId !== result.project.projectId),
        result.project,
      ];
      this.activateProject(result.project, connection.epochId);
      return result.project;
    } finally {
      this.registering = false;
    }
  }
  selectProject(projectId: string, expectedSessionId?: string) {
    const epochId =
      this.connection?.epochId ?? this.directoryIdentity?.epochId ?? this.record?.epochId;
    const project = this.projects.find((p) => p.projectId === projectId);
    if (!project || !epochId || this.registering || (this.connection && !this.connected))
      throw new Error("cannot_select");
    if (expectedSessionId) {
      const session = this.sessions.find(
        (s) =>
          s.sessionId === expectedSessionId &&
          s.machineId === project.machineId &&
          s.projectId === projectId,
      );
      const current = this.record;
      const cached =
        current &&
        [current, ...(current.inactive ?? [])].find(
          (item) =>
            item.epochId === epochId &&
            item.project.projectId === projectId &&
            item.project.rootPath === project.rootPath &&
            item.session?.sessionId === expectedSessionId &&
            item.session.machineId === project.machineId,
        );
      const target = session ?? (!this.syncedDirectory ? cached?.session : undefined);
      if (!target) throw Error("session_not_synced");
      if (
        current?.session?.sessionId === expectedSessionId &&
        current.project.rootPath === project.rootPath &&
        current.project.projectId === projectId
      )
        return;
      this.activateProject(project, epochId, target);
      if (this.connected) void this.refreshSession().catch(() => {});
      return;
    }
    if (
      this.record?.project.projectId === projectId &&
      this.record.project.rootPath === project.rootPath
    )
      return;
    this.activateProject(project, epochId);
  }
  private activateProject(
    project: Project,
    epochId: string,
    target?: CodingSession | null,
    reviewId?: string,
    draftId?: string,
    parkOnReview = false,
  ) {
    if (
      this.sideOrigin &&
      target &&
      (target.sideChat?.draftId !== this.sideOrigin.draftId ||
        target.sideChat?.parentSessionId !== this.sideOrigin.parentSessionId)
    )
      throw Error("wrong_session");
    const previous = this.record;
    const inactive = [...(previous?.inactive ?? [])];
    if (previous) {
      const { project: old, session, pending, failed, epochId: oldEpoch } = previous;
      if ((!reviewId || parkOnReview) && (!this.independentDrafts || session || pending || failed))
        inactive.push({ project: old, session, pending, failed, epochId: oldEpoch });
    }
    const matches = (p: Pick<Project, "projectId" | "rootPath">) =>
      p.projectId === project.projectId && p.rootPath === project.rootPath;
    const selected = inactive.findLastIndex((item) => {
      if (!matches(item.project)) return false;
      if (reviewId)
        return (
          (!item.session && item.pending?.clientActionId === reviewId && !item.pending.sessionId) ||
          item.failed?.clientActionId === reviewId
        );
      if (target === undefined) return true;
      // A new composer must never implicitly resume an uncertain creation.
      if (target === null)
        return (
          !item.session && (!item.pending || !!item.pending.sessionId) && (!draftId || !item.failed)
        );
      return (
        (item.session?.sessionId ?? item.failed?.sessionId ?? item.pending?.sessionId) ===
        target.sessionId
      );
    });
    if (reviewId && selected < 0) throw Error("wrong_pending_target");
    const stored = selected < 0 ? undefined : inactive.splice(selected, 1)[0];
    this.retainRecent();
    this.clearFeed();
    this.persist({
      version: 1,
      ...(this.sideOrigin ? { sideDraftKey: sideChatActionId(this.sideOrigin) } : {}),
      epochId:
        stored && (stored.pending || stored.session || stored.failed?.sessionId)
          ? stored.epochId
          : epochId,
      project,
      session: stored?.pending || stored?.failed ? stored.session : (target ?? stored?.session),
      pending: stored?.pending,
      failed: stored?.failed,
      activeDraftId: draftId,
      drafts: previous?.drafts?.map((d) =>
        d.id && d.id === previous.activeDraftId && d.id !== draftId ? { ...d, listed: true } : d,
      ),
      inactive,
      otherFailures: previous?.otherFailures,
    });
    const recent = target && this.recent.get(target.sessionId);
    if (recent && target) {
      recent.close();
      const prior = recent.feed.session;
      if (
        !stored?.pending &&
        !stored?.failed &&
        this.connection?.epochId === epochId &&
        prior.machineId === target.machineId &&
        prior.projectId === target.projectId &&
        prior.harnessId === target.harnessId &&
        prior.worktreeId === target.worktreeId &&
        prior.cwd === target.cwd
      ) {
        this.feed = recent.feed;
        this.savedHistory = recent.history;
        this.historyExhausted = recent.historyExhausted;
        this.historyIncomplete = recent.historyIncomplete;
      }
    }
    if (!this.feed) this.restoreHistory();
    this.publish();
    if (
      !this.connected &&
      this.offlineHistory &&
      this.record?.session &&
      !this.savedHistory?.events.length
    ) {
      void this.loadOlderHistory().catch(() => {});
    }
    const skipAutoReconcile =
      parkOnReview &&
      Boolean(stored?.pending && !stored.pending.unsent && !stored.pending.sessionId);
    if (
      !target &&
      !skipAutoReconcile &&
      this.connected &&
      (stored?.pending || stored?.session || this.record?.failed?.sessionId)
    )
      void this.refreshSession().catch(() => {});
    else if (parkOnReview && this.connected && (stored?.session || this.record?.failed?.sessionId))
      void this.refreshSession().catch(() => {});
  }
  private draft(target: DraftTarget): LocalDraft {
    const record = this.record;
    if (
      !record ||
      record.project.projectId !== target.projectId ||
      record.session?.sessionId !== target.sessionId
    )
      throw Error("wrong_draft_target");
    return (
      record.drafts?.find(
        ({ rootPath, value, id }) =>
          (!!value.sessionId || id === record.activeDraftId) &&
          rootPath === record.project.rootPath &&
          value.projectId === target.projectId &&
          value.sessionId === target.sessionId,
      )?.value ?? { projectId: target.projectId, sessionId: target.sessionId, prompt: "" }
    );
  }
  // Keep local path identity out of the persisted attachment format and the wire.
  private readonly pathChips = new Map<string, string>();
  async draftImage(id: string) {
    const image = this.snapshot().composer?.attachments?.find((file) => file.id === id);
    if (image) return this.vault().previewImage(image);
  }
  attachmentChip(id: string) {
    return this.pathChips.get(id);
  }
  private draftRevision = 0;
  private readonly importing = new Map<number, number>();
  stageAttachment(target: DraftTarget, path: string) {
    return this.stageAttachments(target, [{ path }]);
  }
  async stageAttachments(
    target: DraftTarget,
    entries: readonly (
      | { path: string; inlineToken?: string | undefined }
      | { inlineToken: string }
    )[],
  ) {
    this.draft(target);
    const vault = this.vault();
    const selection = this.selection;
    const generation = this.uploadGeneration;
    const current = () => selection === this.selection && generation === this.uploadGeneration;
    const paths = entries.flatMap((entry) => ("path" in entry ? [entry.path] : []));
    this.importing.set(selection, (this.importing.get(selection) ?? 0) + paths.length);
    this.publish();
    try {
      const refs = await vault.importFiles(paths, current);
      if (!current()) {
        vault.releaseUnused(refs, []);
        throw Error("invalid_upload_target");
      }
      let index = 0;
      this.attach(
        target,
        entries.map((entry) => ({
          inlineToken: entry.inlineToken,
          ref: "path" in entry ? refs[index++] : undefined,
        })),
      );
    } finally {
      const count = (this.importing.get(selection) ?? paths.length) - paths.length;
      if (count) this.importing.set(selection, count);
      else this.importing.delete(selection);
      this.publish();
    }
  }
  private replaceDraft(input: LocalDraft) {
    const record = this.record;
    if (!record) throw Error("wrong_draft_target");
    const value = localDraftSchema.parse(input);

    this.draftRevision++;
    this.save({
      ...record,
      drafts: [
        ...otherDrafts(record),
        {
          ...(!record.session && record.activeDraftId
            ? {
                id: record.activeDraftId,
                updatedAt: this.now(),
                listed: record.drafts?.find((d) => d.id === record.activeDraftId)?.listed,
              }
            : {}),
          rootPath: record.project.rootPath,
          value,
        },
      ],
    });
  }
  saveDraft(input: LocalDraft) {
    const value = editableDraftSchema.parse(input);
    const { attachments, references } = this.draft(value);
    this.replaceDraft({ ...value, attachments, references });
  }
  private vault() {
    if (!this.storage.attachments) throw Error("attachment_storage_unavailable");
    return this.storage.attachments;
  }
  private attach(
    target: DraftTarget,
    entries: readonly { ref?: AttachmentRef | undefined; inlineToken?: string | undefined }[],
  ) {
    const vault = this.vault();
    const staged = entries.flatMap(({ ref }) => (ref ? [ref] : []));
    try {
      // A single snapshot prevents an interim placeholder chip or a partially
      // sendable draft. Re-read the text after staging to retain concurrent edits.
      const draft = this.draft(target);
      let prompt = draft.prompt;
      const attachments = [...(draft.attachments ?? [])];
      for (const { ref, inlineToken } of entries) {
        if (inlineToken && !prompt.includes(inlineToken)) {
          const separator = prompt && !/\s$/.test(prompt) ? " " : "";
          prompt += `${separator}${inlineToken} `;
        }
        if (!ref) continue;
        const index = inlineToken
          ? attachments.findIndex((item) => this.pathChips.get(item.id) === inlineToken)
          : -1;
        if (index >= 0 && attachments[index]?.sha256 === ref.sha256) {
          vault.releaseUnused([ref], []);
          continue;
        }
        if (inlineToken) this.pathChips.set(ref.id, inlineToken);
        attachments[index < 0 ? attachments.length : index] = ref;
      }
      this.replaceDraft({ ...draft, prompt, ...(attachments.length ? { attachments } : {}) });
    } catch (error) {
      for (const ref of staged) this.pathChips.delete(ref.id);
      // A directory fsync may have failed after rename. Check durable state before deletion.
      try {
        vault.releaseUnused(staged, allAttachments(this.storage.load()));
      } catch {}
      throw error;
    }
  }
  attachFile(target: DraftTarget, absolutePath: string, mimeType?: string) {
    this.draft(target);
    this.attach(target, [{ ref: this.vault().importFile(absolutePath, mimeType) }]);
  }
  attachBytes(target: DraftTarget, input: AttachmentInput) {
    this.draft(target);
    this.attach(target, [{ ref: this.vault().importBytes(input) }]);
  }
  removeAttachment(target: DraftTarget, id: string) {
    const draft = this.draft(target);
    if (!draft.attachments?.some((a) => a.id === id)) throw Error("missing_attachment");
    const token = this.pathChips.get(id);
    const prompt = token ? draft.prompt.replace(token, "") : draft.prompt;
    this.replaceDraft({
      ...draft,
      prompt,
      attachments: draft.attachments.filter((a) => a.id !== id),
    });
  }
  quoteMessage(target: DraftTarget, seq: number) {
    const draft = this.draft(target);
    const sessionId = target.sessionId;
    const event = (this.feed?.events ?? this.savedHistory?.events)?.find((e) => e.seq === seq);
    if (
      !sessionId ||
      !event ||
      event.epochId !== this.record?.epochId ||
      event.channel !== `session:${sessionId}` ||
      !["session.user_message", "session.assistant_message"].includes(event.event) ||
      typeof event.payload.text !== "string" ||
      !event.payload.text.trim()
    )
      throw Error("invalid_reference");
    if (draft.references?.some((r) => r.seq === seq)) return;
    this.replaceDraft({
      ...draft,
      references: [...(draft.references ?? []), { seq, sessionId, text: event.payload.text }],
    });
  }
  removeReference(target: DraftTarget, seq: number) {
    const draft = this.draft(target);
    if (!draft.references?.some((r) => r.seq === seq)) throw Error("invalid_reference");
    this.replaceDraft({ ...draft, references: draft.references.filter((r) => r.seq !== seq) });
  }
  private readonly managing = new Set<string>();
  private requireSession(sessionId: string, editingStrategy = false) {
    const connection = this.online();
    const record = this.record;
    const session = this.feed?.session;
    if (
      !record ||
      record.session?.sessionId !== sessionId ||
      session?.sessionId !== sessionId ||
      this.detail !== "ready" ||
      !this.listed(record) ||
      record.epochId !== connection.epochId ||
      (this.managing.has(sessionId) && !(editingStrategy && this.strategies.saving(sessionId))) ||
      record.pending
    )
      throw Error("wrong_session");
    return { connection, record, session };
  }
  private remember(session: CodingSession) {
    if (this.revisions.get(session.sessionId) === Number.POSITIVE_INFINITY) return;
    this.directoryGeneration++;
    const index = this.sessions.findIndex((s) => s.sessionId === session.sessionId);
    if (index < 0) this.sessions.push({ ...session });
    else this.sessions[index] = { ...session };
  }
  private syncListedSession(session: CodingSession | undefined) {
    if (!session) return;
    const index = this.sessions.findIndex(
      (s) => s.sessionId === session.sessionId && s.machineId === session.machineId,
    );
    if (index < 0) return;
    const existing = this.sessions[index];
    if (!existing || session.sessionSeq < existing.sessionSeq) return;
    const updated: CodingSession = {
      ...existing,
      status: session.status,
      pendingRuntimeRequestCount: session.pendingRuntimeRequestCount,
      title: session.title,
      lastActivityAt: session.lastActivityAt,
      sessionSeq: session.sessionSeq,
      ...(session.activeTurnId !== undefined ? { activeTurnId: session.activeTurnId } : {}),
      ...(session.branch !== undefined ? { branch: session.branch } : {}),
    };
    if (session.activeTurnId === undefined) delete updated.activeTurnId;
    if (session.branch === undefined) delete updated.branch;
    this.sessions[index] = updated;
  }
  renameSession(sessionId: string, title: string) {
    const trimmed = title.trim();
    if (!trimmed) return Promise.reject(Error("invalid_title"));
    if (
      this.record?.session?.sessionId === sessionId &&
      this.feed?.session.sessionId === sessionId
    ) {
      return this.changeSession("session.rename", sessionId, { title: trimmed });
    }
    return this.mutateListedSession("session.rename", sessionId, { title: trimmed });
  }
  settleSession(sessionId: string) {
    return this.mutateListedSession("session.settle", sessionId);
  }
  reopenSession(sessionId: string) {
    return this.mutateListedSession("session.reopen", sessionId);
  }
  private async requestEdit(
    connection: LocalConnection,
    method: string,
    sessionId: string,
    params: Record<string, unknown>,
  ) {
    const id = this.newId();
    if (method !== "session.strategy.update") {
      const patch: Partial<Pick<CodingSession, "title" | "status">> =
        method === "session.rename"
          ? { title: String(params.title) }
          : { status: method === "session.settle" ? "settled" : "idle" };
      this.optimistic.set(sessionId, { id, patch });
      this.publish();
    }
    const send = () => connection.request(method, { sessionId, ...params }, id);
    try {
      return await send();
    } catch (error) {
      if (
        error instanceof KotoTransportError &&
        error.code === "timeout" &&
        this.connection === connection &&
        connection.connected
      )
        return await send();
      throw error;
    } finally {
      if (this.optimistic.get(sessionId)?.id === id) this.optimistic.delete(sessionId);
    }
  }
  private async mutateListedSession(
    method: "session.settle" | "session.reopen" | "session.rename",
    sessionId: string,
    params: Record<string, unknown> = {},
  ) {
    if (
      this.record?.session?.sessionId === sessionId &&
      this.feed?.session.sessionId === sessionId
    ) {
      return this.changeSession(method, sessionId, params);
    }
    const connection = this.online();
    const target = this.sessions.find(
      (s) => s.sessionId === sessionId && s.machineId === connection.machineId,
    );
    if (!target || this.managing.has(sessionId)) throw Error("wrong_session");
    this.managing.add(sessionId);
    try {
      const result = sessionStrategyUpdateResultSchema.parse(
        await this.requestEdit(connection, method, sessionId, params),
      );
      const next = result.session;
      if (
        this.online() !== connection ||
        result.epochId !== connection.epochId ||
        next.sessionId !== sessionId ||
        next.machineId !== connection.machineId ||
        next.projectId !== target.projectId ||
        result.sessionSeq !== next.sessionSeq
      )
        throw Error("wrong_session");
      if (result.machineSeq < (this.revisions.get(sessionId) ?? 0)) return next;
      this.revisions.set(sessionId, result.machineSeq);
      const known = this.sessions.find((s) => s.sessionId === sessionId);
      if (next.sessionSeq >= (known?.sessionSeq ?? target.sessionSeq)) {
        this.remember(next);
        if (this.record) {
          const hasInactive = this.record.inactive?.some(
            (entry) => entry.session?.sessionId === sessionId,
          );
          this.save({
            ...this.record,
            ...(hasInactive
              ? {
                  inactive: this.record.inactive?.map((entry) =>
                    entry.session?.sessionId === sessionId ? { ...entry, session: next } : entry,
                  ),
                }
              : {}),
          });
        } else {
          this.publish();
        }
      }
      return next;
    } finally {
      this.managing.delete(sessionId);
      this.publish();
    }
  }
  private readonly strategies = new SessionStrategies();
  async checkoutBranch(sessionId: string, branch: string) {
    const { connection, session } = this.requireSession(sessionId);
    if (session.activeTurnId || session.status === "settled") throw Error("wrong_session");
    const { branches } = await this.requestWorkspaceOptions(session.projectId);
    if (
      !branches.isGitRepository ||
      !branches.branches.some((b) => !b.isRemote && b.name === branch) ||
      this.requireSession(sessionId).connection !== connection ||
      this.feed?.session.activeTurnId
    )
      throw Error("wrong_session");
    const result = sessionGitCheckoutResultSchema.parse(
      await connection.request("session.git.checkout", { sessionId, branch }, this.newId()),
    );
    if (
      result.epochId !== connection.epochId ||
      result.sessionId !== sessionId ||
      result.cwd !== session.cwd ||
      result.branch !== branch
    )
      throw Error("wrong_session");
    if (this.online() === connection && this.feed?.session.sessionId === sessionId)
      await this.refreshSession();
  }
  async updateStrategy(input: SessionStrategyUpdateParams) {
    const { sessionId, ...patch } = sessionStrategyUpdateParamsSchema.strict().parse(input);
    const { connection, record, session } = this.requireSession(sessionId, true);
    if (session.sideChat) {
      delete patch.runtimeMode;
      delete patch.interactionMode;
    }
    if (patch.interactionMode === "plan" || !Object.keys(patch).length)
      throw Error("wrong_session");
    // Capture the original route and workspace before the first write. Changing
    // the visible session must neither redirect nor cancel queued edits.
    const binding = { connection, project: record.project, session: { ...session } };
    return this.strategies.update(
      sessionId,
      patch,
      (values) => this.changeSession("session.strategy.update", sessionId, values, binding),
      () => this.publish(),
    );
  }
  private async changeSession(
    method: "session.rename" | "session.settle" | "session.reopen" | "session.strategy.update",
    sessionId: string,
    params: Record<string, unknown> = {},
    strategy?: { connection: LocalConnection; project: Project; session: CodingSession },
  ) {
    const { connection, session: target } = strategy ?? this.requireSession(sessionId);
    const validStrategyTarget = () =>
      !strategy ||
      (this.online() === connection &&
        this.projects.some(
          (p) =>
            p.machineId === connection.machineId &&
            p.projectId === strategy.project.projectId &&
            p.rootPath === strategy.project.rootPath,
        ) &&
        this.sessionListed(target));
    if (!validStrategyTarget() || this.managing.has(sessionId)) throw Error("wrong_session");
    const generation = this.generation;
    if (method === "session.rename" && !params.title) throw Error("invalid_title");
    this.managing.add(sessionId);
    try {
      // All four methods return the same full, Machine-confirmed session envelope.
      const result = sessionStrategyUpdateResultSchema.parse(
        await this.requestEdit(connection, method, sessionId, params),
      );
      const next = result.session;
      if (
        this.online() !== connection ||
        result.epochId !== connection.epochId ||
        next.sessionId !== sessionId ||
        next.machineId !== connection.machineId ||
        next.projectId !== target.projectId ||
        next.cwd !== target.cwd ||
        next.worktreeId !== target.worktreeId ||
        next.harnessId !== target.harnessId ||
        result.sessionSeq !== next.sessionSeq ||
        !validStrategyTarget() ||
        !this.record
      )
        throw Error("wrong_session");
      if (!strategy) {
        if (result.machineSeq < (this.revisions.get(sessionId) ?? 0)) return next;
        this.revisions.set(sessionId, result.machineSeq);
      }
      const session = this.feed?.session;
      if (strategy && this.record.session?.sessionId !== sessionId) {
        const item = this.record.inactive?.find((entry) => entry.session?.sessionId === sessionId);
        if (
          !item?.session ||
          item.epochId !== connection.epochId ||
          item.project.rootPath !== strategy.project.rootPath
        )
          throw Error("wrong_session");
        const known = this.sessions.find((s) => s.sessionId === sessionId);
        if (next.sessionSeq >= (known?.sessionSeq ?? item.session.sessionSeq)) {
          this.remember(next);
          this.save({
            ...this.record,
            inactive: this.record.inactive?.map((entry) =>
              entry === item ? { ...entry, session: next } : entry,
            ),
          });
        }
        return next;
      }
      if (
        (!strategy && this.generation !== generation) ||
        session?.sessionId !== sessionId ||
        this.record.session?.sessionId !== sessionId
      )
        throw Error("wrong_session");
      // Never advance the live cursor past unseen transcript events.
      const cursor = session.sessionSeq;
      if (next.sessionSeq >= cursor) Object.assign(session, next, { sessionSeq: cursor });
      this.remember(session);
      this.save({ ...this.record, session });
      if (next.sessionSeq > cursor) await this.refreshSession();
      return next;
    } finally {
      this.managing.delete(sessionId);
      this.publish();
    }
  }
  async deleteSession(
    sessionId: string,
    confirmation: { confirmed: true; confirmedWorktreeId?: string },
  ) {
    const worktree = confirmation.confirmedWorktreeId;
    const isActive =
      this.record?.session?.sessionId === sessionId && this.feed?.session.sessionId === sessionId;
    let connection: LocalConnection;
    let session: CodingSession;
    if (isActive) {
      const req = this.requireSession(sessionId);
      connection = req.connection;
      session = req.session;
      if (req.record.failed) throw Error("wrong_session");
    } else {
      connection = this.online();
      const target = this.sessions.find(
        (s) => s.sessionId === sessionId && s.machineId === connection.machineId,
      );
      if (!target || this.managing.has(sessionId)) throw Error("wrong_session");
      session = target;
    }
    if (
      confirmation.confirmed !== true ||
      (worktree !== undefined && (!worktree || session.worktreeId !== worktree))
    )
      throw Error("wrong_session");
    this.managing.add(sessionId);
    try {
      const result = sessionDeleteResultSchema.parse(
        await connection.request(
          "session.delete",
          { sessionId, removeWorktree: !!worktree },
          this.newId(),
        ),
      );
      const current = this.record;
      if (
        this.online() !== connection ||
        !result.deleted ||
        result.sessionId !== sessionId ||
        result.epochId !== connection.epochId ||
        (result.worktreeRemoved && (!worktree || worktree !== result.removedWorktreeId))
      )
        throw Error("wrong_session");
      this.directoryGeneration++;
      this.terminals.release(sessionId);
      this.confirmDeletion(sessionId, session);
      this.sessions = this.sessions.filter((s) => s.sessionId !== sessionId);
      if (!current) {
        this.publish();
        return result;
      }
      const selected = current.session?.sessionId === sessionId;
      const inactive =
        current.inactive?.filter((item) => item.session?.sessionId !== sessionId) ?? [];
      const draftIndex = selected
        ? inactive.findIndex(
            (item) =>
              !item.session &&
              item.project.projectId === current.project.projectId &&
              item.project.rootPath === current.project.rootPath,
          )
        : -1;
      const draft = draftIndex < 0 ? undefined : inactive.splice(draftIndex, 1)[0];
      if (selected) this.clearFeed();
      this.save({
        ...current,
        ...(selected
          ? {
              session: undefined,
              pending: draft?.pending,
              failed: draft?.failed,
              epochId: draft?.epochId ?? current.epochId,
            }
          : {}),
        inactive,
        drafts: current.drafts?.filter((d) => d.value.sessionId !== sessionId),
      });
      if (selected && (draft?.pending || draft?.failed?.sessionId))
        void this.refreshSession().catch(() => {});
      return result;
    } finally {
      this.managing.delete(sessionId);
    }
  }
  // Reuse the same validation and receipt transition as a visible composer.
  // A parked message has no right to change the selection or take over a live subscription.
  private async resumeParked(
    connection: LocalConnection,
    item: NonNullable<LocalRecord["inactive"]>[number],
  ) {
    const id = item.pending?.clientActionId;
    if (!id || !this.record?.inactive?.some((entry) => entry.pending?.clientActionId === id))
      return;
    const worker = new LocalClient({
      now: this.now,
      storage: {
        ...(this.storage.attachments ? { attachments: this.storage.attachments } : {}),
        load: () => ({ version: 1, ...item }),
        save: ({ session, pending, failed }) => {
          const record = this.record;
          if (!record || this.connection !== connection || !connection.connected)
            throw Error("disconnected");
          const current = record.inactive?.find((entry) => entry.pending?.clientActionId === id);
          if (!current) {
            if (record.pending?.clientActionId !== id || record.pending.unsent)
              throw Error("wrong_session");
            this.save({ ...record, session, pending, failed });
            return;
          }
          this.save({
            ...record,
            inactive: record.inactive?.map((entry) =>
              entry === current ? { ...entry, session, pending, failed } : entry,
            ),
          });
        },
      },
    });
    try {
      await worker.connect({
        ...connection,
        get connected() {
          return connection.connected;
        },
        close() {},
        onSessionUpdate: () => () => {},
        subscribe: async (sessionId, _, receive) => {
          // Reading a receipt never needs a second snapshot of a parked session.
          if (!item.pending?.unsent) return () => {};
          receive(
            sessionSnapshotSchema.parse(
              await connection.request("session.snapshot", { sessionId }),
            ),
          );
          return () => {};
        },
      });
    } finally {
      worker.disconnect();
    }
  }
  queueCreation(input: LocalCreate, pastedTexts?: readonly string[]) {
    const record = this.record;
    if (
      this.connected ||
      !record ||
      record.session ||
      record.pending ||
      record.failed ||
      this.sideOrigin ||
      input.sideChat ||
      input.createWorktree ||
      input.attachmentIds ||
      this.importing.has(this.selection)
    )
      throw Error("cannot_create");
    const draft = this.selectedComposer();
    const clientActionId = this.newId();
    const draftId = this.activeDraftId;
    if (draftId) {
      const ws = this.draftWorkspaces.get(draftId);
      if (ws) {
        this.pendingWorkspaces.set(clientActionId, ws);
        this.draftWorkspaces.delete(draftId);
      }
      if (this.draftTabs.delete(draftId)) this.pendingTabs.add(clientActionId);
    }
    this.save({
      ...record,
      drafts: otherDrafts(record),
      pending: {
        unsent: {},
        clientActionId,
        createdAt: new Date(this.now()).toISOString(),
        input: createFields.parse(input),
        attachments: draft?.attachments,
        pastedTexts: pastedTexts ? [...pastedTexts] : draft?.pastedTexts,
      },
    });
  }
  queueMessage(
    input: Pick<
      LocalCreate,
      "prompt" | "model" | "runtimeMode" | "interactionMode" | "thinkingLevel"
    > & { sessionId: string; deliveryMode?: PromptDeliveryMode },
    pastedTexts?: readonly string[],
  ) {
    const record = this.record;
    const session = record?.session;
    if (
      this.connected ||
      !record ||
      !session ||
      record.pending ||
      record.failed ||
      session.sessionId !== input.sessionId ||
      session.sideChat ||
      this.importing.has(this.selection)
    )
      throw Error("wrong_session");
    const { sessionId, deliveryMode, ...options } = input;
    const { attachments, references, pastedTexts: saved } = this.selectedComposer() ?? {};
    const active = this.feed?.session ?? this.savedHistory?.session ?? session;
    const expectedTurnId = deliveryMode === "steer" ? active.activeTurnId : undefined;
    if (deliveryMode === "steer" && !expectedTurnId) throw Error("expired_turn");
    this.save({
      ...record,
      drafts: otherDrafts(record),
      pending: {
        unsent: { expectedTurnId },
        clientActionId: this.newId(),
        createdAt: new Date(this.now()).toISOString(),
        sessionId,
        input: createFields.parse({
          ...options,
          harnessId: session.harnessId,
          ...(session.worktreeId ? { worktreeId: session.worktreeId } : {}),
        }),
        attachments,
        references,
        pastedTexts: pastedTexts ? [...pastedTexts] : saved,
      },
    });
  }
  private async resumeMessage() {
    try {
      await this.submitWaitingMessage();
    } catch (error) {
      // Uploads may cross the expiry boundary. Keep the original editable message.
      if (!(error instanceof ExpiredMessage)) throw error;
    }
  }
  private async submitWaitingMessage() {
    const record = this.record;
    const pending = record?.pending;
    if (
      !pending?.unsent ||
      !record ||
      record.epochId !== this.online().epochId ||
      !this.listed(record)
    )
      return;
    if (!pending.sessionId) {
      if (
        requiresConfirmation(Date.parse(pending.createdAt), this.now()) ||
        record.session ||
        pending.input.createWorktree ||
        pending.input.sideChat
      )
        return;
      await this.submit(pending.input, pending.pastedTexts, undefined, pending);
      return;
    }
    await this.subscribeSession(true);
    const session = this.feed?.session;

    const turn = pending.unsent.expectedTurnId;
    if (
      !session ||
      this.detail !== "ready" ||
      this.record?.pending?.clientActionId !== pending.clientActionId ||
      session.sessionId !== pending.sessionId ||
      session.machineId !== record.project.machineId ||
      session.projectId !== record.project.projectId ||
      session.cwd !== record.session?.cwd ||
      session.worktreeId !== record.session.worktreeId ||
      session.harnessId !== record.session.harnessId ||
      requiresConfirmation(Date.parse(pending.createdAt), this.now()) ||
      (turn && (!session.capabilities.steerTurn || session.activeTurnId !== turn))
    )
      return;
    await this.submit(
      pending.input,
      pending.pastedTexts,
      pending.sessionId,
      pending,
      turn ? "steer" : "queue",
      turn,
    );
  }
  async promptSession(
    input: Pick<
      LocalCreate,
      "prompt" | "runtimeMode" | "interactionMode" | "model" | "thinkingLevel" | "attachmentIds"
    > & { sessionId: string; deliveryMode?: PromptDeliveryMode; standalone?: boolean },
    pastedTexts?: readonly string[],
  ) {
    const expectedTurnId =
      input.deliveryMode === "steer" ? this.feed?.session.activeTurnId : undefined;
    if (input.deliveryMode === "steer" && !expectedTurnId) throw Error("expired_turn");
    if (this.strategies.saving(input.sessionId)) {
      const selection = this.selection;
      const revision = this.draftRevision;
      const destination = this.uploadGeneration;
      const connection = this.online();
      await this.strategies.waitForSave(input.sessionId);
      if (this.draftRevision !== revision || this.uploadGeneration !== destination)
        throw Error("wrong_draft_target");
      if (this.online() !== connection || selection !== this.selection)
        throw Error("wrong_session");
    }
    const session = this.record?.session;
    if (this.managing.has(input.sessionId)) throw Error("session_busy");
    if (
      !session ||
      session.sessionId !== input.sessionId ||
      this.detail !== "ready" ||
      this.feed?.session.sessionId !== input.sessionId
    )
      throw Error("wrong_session");
    return this.submit(
      {
        prompt: input.prompt,
        ...(input.attachmentIds?.length ? { attachmentIds: [...input.attachmentIds] } : {}),
        ...(!session.sideChat && input.runtimeMode ? { runtimeMode: input.runtimeMode } : {}),
        ...(!session.sideChat && input.interactionMode
          ? { interactionMode: input.interactionMode }
          : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.thinkingLevel ? { thinkingLevel: input.thinkingLevel } : {}),
        harnessId: session.harnessId,
        ...(session.sideChat
          ? {
              sideChat: {
                parentSessionId: session.sideChat.parentSessionId,
                draftId: session.sideChat.draftId,
              },
            }
          : {}),
        ...(session.worktreeId ? { worktreeId: session.worktreeId } : {}),
      },
      pastedTexts,
      session.sessionId,
      undefined,
      input.deliveryMode,
      expectedTurnId,
      input.standalone,
    );
  }
  async updateQueuedTurn(sessionId: string, turnId: string, prompt: string) {
    const connection = this.online();
    const feed = this.feed;
    if (
      this.detail !== "ready" ||
      !feed ||
      feed.session.sessionId !== sessionId ||
      !feed.queued.some((t) => t.turnId === turnId)
    )
      throw Error("expired_turn");
    const result = sessionTurnUpdateResultSchema.parse(
      await connection.request("session.turn.update", { sessionId, turnId, prompt }, this.newId()),
    );
    if (this.feed === feed && this.connection === connection) {
      const idx = feed.queued.findIndex((t) => t.turnId === turnId);
      if (idx >= 0) feed.queued[idx] = result.turn;
      this.publish();
    }
    return result.turn;
  }
  async compactSession(sessionId: string): Promise<void> {
    const connection = this.online();
    sessionCompactResultSchema.parse(
      await connection.request("session.compact", { sessionId }, this.newId()),
    );
  }
  async cancelQueuedTurn(sessionId: string, turnId: string) {
    const connection = this.online();
    const feed = this.feed;
    if (
      this.detail !== "ready" ||
      !feed ||
      feed.session.sessionId !== sessionId ||
      !feed.queued.some((t) => t.turnId === turnId)
    )
      throw Error("expired_turn");
    const existing = feed.queued.find((t) => t.turnId === turnId);
    const result = sessionCancelResultSchema.parse(
      await connection.request("session.cancel", { sessionId, turnId }, this.newId()),
    );
    if (this.feed === feed && this.connection === connection) {
      const idx = feed.queued.findIndex((t) => t.turnId === turnId);
      if (idx >= 0) {
        feed.queued.splice(idx, 1);
        feed.session.queuedTurnCount = feed.queued.length;
      }
      this.publish();
    }
    return { result, cancelledTurn: existing };
  }
  async removeWorktree(projectId: string, worktreeId: string, force = false) {
    const connection = this.online();
    if (!this.projects.some((p) => p.projectId === projectId)) throw Error("wrong_project");
    const result = worktreeRemoveResultSchema.parse(
      await connection.request("worktree.remove", { worktreeId, force }, this.newId()),
    );
    if (result.epochId !== connection.epochId) throw Error("wrong_project");
    return result;
  }
  async previewHandoff(params: SessionHandoffPreviewParams) {
    const connection = this.online();
    const result = sessionHandoffPreviewResultSchema.parse(
      await connection.request("session.handoff.preview", params),
    );
    if (result.epochId !== connection.epochId) throw Error("wrong_session");
    return result;
  }
  async handoffSession(params: SessionHandoffParams) {
    const connection = this.online();
    const result = sessionHandoffResultSchema.parse(
      await connection.request("session.handoff", params, this.newId()),
    );
    if (this.online() !== connection || result.epochId !== connection.epochId)
      throw Error("wrong_session");
    this.remember(result.session);
    const targetProject =
      this.projects.find((p) => p.projectId === result.session.projectId) ?? this.record?.project;
    if (targetProject) {
      await this.selectSession(result.session.sessionId);
    }
    return result;
  }
  async createSession(input: LocalCreate, pastedTexts?: readonly string[]) {
    const { done } = await this.startCreateSession(input, pastedTexts);
    return done;
  }
  async startCreateSession(input: LocalCreate, pastedTexts?: readonly string[]) {
    if (this.record?.session) throw Error("cannot_create");
    return this.prepareAndSubmit(input, pastedTexts);
  }
  async retryFailed(clientActionId: string) {
    const { done } = await this.startRetryFailed(clientActionId);
    return done;
  }
  async startRetryFailed(clientActionId: string) {
    const record = this.record;
    const failed = record?.failed;
    if (
      !failed ||
      failed.clientActionId !== clientActionId ||
      (record.session && failed.sessionId !== record.session.sessionId)
    )
      throw Error("wrong_failed_target");
    const { attachmentIds, ...input } = failed.input;
    if (
      attachmentIds?.length &&
      attachmentIds.length !== (failed.attachments?.length ?? 0) + (failed.pastedTexts?.length ?? 0)
    )
      throw Error("missing_attachment");
    if (
      record.session &&
      (this.detail !== "ready" || this.feed?.session.sessionId !== record.session.sessionId)
    )
      throw Error("wrong_session");
    if (failed.steerTurnId && failed.steerTurnId !== this.feed?.session.activeTurnId)
      throw Error("expired_turn");
    return this.prepareAndSubmit(
      input,
      failed.pastedTexts,
      record.session?.sessionId,
      failed,
      failed.steerTurnId ? "steer" : undefined,
      failed.steerTurnId,
    );
  }
  editFailed(clientActionId: string) {
    const record = this.record;
    const failed = record?.failed;
    const sessionId = record?.session?.sessionId;
    if (
      !failed ||
      failed.clientActionId !== clientActionId ||
      failed.unconfirmed ||
      record.pending ||
      (sessionId && failed.sessionId !== sessionId)
    )
      throw Error("wrong_failed_target");
    const { attachmentIds, ...input } = failed.input;
    const { attachments, references, pastedTexts } = failed;
    if (
      attachmentIds?.length &&
      attachmentIds.length !== (attachments?.length ?? 0) + (pastedTexts?.length ?? 0)
    )
      throw Error("missing_attachment");
    let base = record;
    let targetSessionId = sessionId;
    if (!sessionId && failed.sessionId) {
      const session = this.feed?.session;
      if (!session || session.sessionId !== failed.sessionId || this.detail !== "ready")
        throw Error("wrong_session");
      base = this.confirmed(record, session);
      targetSessionId = session.sessionId;
    }
    const targetDraftId = !targetSessionId
      ? (base.activeDraftId ?? (this.independentDrafts ? randomUUID() : undefined))
      : undefined;
    const existing = base.drafts?.find(
      ({ value, rootPath, id }) =>
        (!!value.sessionId || id === targetDraftId) &&
        value.projectId === base.project.projectId &&
        rootPath === base.project.rootPath &&
        value.sessionId === targetSessionId,
    )?.value;
    if (
      existing &&
      (existing.prompt.trim() ||
        existing.attachments?.length ||
        existing.references?.length ||
        existing.pastedTexts?.length)
    )
      throw Error("draft_in_use");
    const drafts = otherDrafts(base);
    drafts.push({
      ...(!targetSessionId && targetDraftId ? { id: targetDraftId } : {}),
      rootPath: base.project.rootPath,
      value: {
        projectId: base.project.projectId,
        ...(targetSessionId ? { sessionId: targetSessionId } : {}),
        ...input,
        attachments,
        references,
        pastedTexts,
      },
    });
    if (targetDraftId) {
      const ws = this.pendingWorkspaces.get(clientActionId);
      if (ws) {
        this.draftWorkspaces.set(targetDraftId, ws);
        this.pendingWorkspaces.delete(clientActionId);
      }
      if (this.pendingTabs.delete(clientActionId)) this.draftTabs.add(targetDraftId);
    }
    this.checkedPendingIds.delete(clientActionId);
    this.creationSessions.delete(clientActionId);
    this.save({
      ...base,
      ...(targetDraftId ? { activeDraftId: targetDraftId } : {}),
      drafts,
      failed: undefined,
    });
  }
  discardFailed(clientActionId: string) {
    const record = this.record;
    if (!record?.failed || record.failed.clientActionId !== clientActionId)
      throw Error("wrong_failed_target");
    this.checkedPendingIds.delete(clientActionId);
    this.creationSessions.delete(clientActionId);
    if (record.failed.sessionId && !record.session) {
      const session = this.feed?.session;
      if (!session || session.sessionId !== record.failed.sessionId || this.detail !== "ready")
        throw Error("wrong_session");
      this.save(this.confirmed(record, session));
    } else {
      if (!record.session && !record.failed.sessionId) {
        void this.releasePendingWorkspace(clientActionId).catch(() => {});
      }
      this.save({
        ...record,
        ...(!record.session && this.independentDrafts ? { activeDraftId: randomUUID() } : {}),
        failed: undefined,
      });
    }
  }
  private uploadGeneration = 0;
  invalidateUploads() {
    this.uploadGeneration++;
    this.uploads.clear();
  }
  private async submit(
    input: LocalCreate,
    pastedTexts?: readonly string[],
    followUp?: string,
    failed?: PendingCreate,
    deliveryMode?: PromptDeliveryMode,
    expectedTurnId?: string,
    standalone?: boolean,
  ) {
    const { done } = await this.prepareAndSubmit(
      input,
      pastedTexts,
      followUp,
      failed,
      deliveryMode,
      expectedTurnId,
      standalone,
    );
    return done;
  }
  private async prepareAndSubmit(
    input: LocalCreate,
    pastedTexts?: readonly string[],
    followUp?: string,
    failed?: PendingCreate,
    deliveryMode?: PromptDeliveryMode,
    expectedTurnId?: string,
    standalone?: boolean,
  ): Promise<{ actionId: string; done: Promise<CodingSession> }> {
    const connection = this.online();
    if (this.activeDraftId && this.preparing.has(this.activeDraftId)) throw Error("draft_in_use");
    if (this.importing.has(this.selection)) throw Error("attachments_not_ready");
    if (input.worktreeId && input.createWorktree) throw Error("ambiguous_worktree");
    const record = this.record;
    const retry = followUp ?? record?.failed?.sessionId;
    if (
      !record ||
      (record.pending &&
        !(failed?.unsent && record.pending.clientActionId === failed.clientActionId)) ||
      record.epochId !== connection.epochId ||
      (record.session && !retry) ||
      (!followUp &&
        retry &&
        (this.detail !== "ready" ||
          this.feed?.session.sessionId !== retry ||
          input.harnessId !== record.failed?.input.harnessId ||
          input.model !== record.failed?.input.model)) ||
      this.registering ||
      !this.listed(record) ||
      (record.session && !this.sessionListed(record.session))
    )
      throw new Error("cannot_create");
    if (
      !failed &&
      record.failed &&
      (record.failed.unconfirmed ||
        record.failed.attachments?.length ||
        record.failed.references?.length ||
        record.failed.pastedTexts?.length ||
        otherDrafts(record).length !== (record.drafts?.length ?? 0))
    )
      throw Error("unresolved_failure");
    const bypassDraft = !failed && (standalone === true || Boolean(input.attachmentIds?.length));
    const selection = bypassDraft
      ? { attachments: undefined, references: undefined, pastedTexts: undefined }
      : (failed ??
        this.draft({ projectId: record.project.projectId, sessionId: record.session?.sessionId }));
    const { attachments, references } = selection;
    if (references?.some((r) => r.sessionId !== retry)) throw Error("invalid_reference");
    pastedTexts ??= selection.pastedTexts;
    if (attachments?.length || pastedTexts?.length) {
      if (input.attachmentIds?.length) throw new Error("mixed_attachments");
      const generation = this.uploadGeneration;
      const current = () =>
        generation === this.uploadGeneration &&
        this.online() === connection &&
        this.record === record &&
        this.listed(record) &&
        (!record.session || this.sessionListed(record.session)) &&
        !this.registering;
      const attachmentIds = attachments?.length
        ? connection.preupload && !failed
          ? this.uploads.receipts(connection, attachments)
          : await this.vault().upload(connection, attachments, current)
        : [];
      if (pastedTexts?.length)
        attachmentIds.push(
          ...(connection.preupload && !failed
            ? this.uploads.pasted(connection, pastedTexts)
            : await uploadPastes(connection, pastedTexts, current)),
        );
      if (new Set(attachmentIds).size !== attachmentIds.length)
        throw Error("invalid_upload_response");
      if (!current()) throw new Error("invalid_upload_target");
      input = { ...input, attachmentIds };
    }
    if (failed?.unsent && requiresConfirmation(Date.parse(failed.createdAt), this.now()))
      throw new ExpiredMessage();
    if (!retry && this.sideOrigin)
      input = {
        prompt: input.prompt,
        ...(input.attachmentIds ? { attachmentIds: input.attachmentIds } : {}),
        ...(input.model !== undefined ? { model: input.model } : {}),
        ...(input.thinkingLevel !== undefined ? { thinkingLevel: input.thinkingLevel } : {}),
        ...(input.contextWindow ? { contextWindow: input.contextWindow } : {}),
        ...(input.fastMode !== undefined ? { fastMode: input.fastMode } : {}),
        sideChat: this.sideOrigin,
      };
    const pending = {
      ...(expectedTurnId ? { steerTurnId: expectedTurnId } : {}),
      ...(retry ? { sessionId: retry } : {}),
      ...(pastedTexts?.length ? { pastedTexts: [...pastedTexts] } : {}),
      clientActionId: failed?.unsent
        ? failed.clientActionId
        : !retry && input.sideChat
          ? sideChatActionId(input.sideChat)
          : this.newId(),
      createdAt: failed?.unsent ? failed.createdAt : new Date(this.now()).toISOString(),
      input: createFields.parse(input),
      ...(attachments?.length ? { attachments } : {}),
      ...(references?.length ? { references } : {}),
    };
    const reservation = !retry && this.draftWorkspace;
    const expectedWorktreeId = failed
      ? failed.input.worktreeId
      : this.selectedComposer()?.worktreeId;
    if (
      reservation &&
      (input.createWorktree || (input.worktreeId ?? undefined) !== expectedWorktreeId)
    )
      throw Error("wrong_workspace");
    if (this.connection !== connection || !connection.connected) throw new Error("disconnected");
    const wire = { ...pending.input, prompt: wirePrompt(pending) };
    let retrySession: NonNullable<LocalRecord["session"]> | undefined;
    let promptParams: ReturnType<typeof sessionPromptParamsSchema.parse> | undefined;
    let createParams: ReturnType<typeof sessionCreateParamsSchema.parse> | undefined;
    if (retry) {
      if (!this.feed || this.feed.session.sessionId !== retry) throw new Error("wrong_session");
      retrySession = this.feed.session;
      promptParams = sessionPromptParamsSchema.parse({
        ...wire,
        sessionId: retry,
        ...(deliveryMode ? { deliveryMode } : {}),
        ...(expectedTurnId ? { expectedTurnId } : {}),
      });
    } else {
      createParams = sessionCreateParamsSchema.parse({
        ...wire,
        projectId: record.project.projectId,
        ...(reservation ? { draftWorkspaceId: reservation.sessionId } : {}),
      });
    }
    if (!retry) {
      const sourceDraftId = !failed ? this.activeDraftId : undefined;
      if (reservation) {
        if (sourceDraftId) {
          this.draftWorkspaces.delete(sourceDraftId);
          if (this.draftTabs.delete(sourceDraftId)) this.pendingTabs.add(pending.clientActionId);
        } else if (failed && failed.clientActionId !== pending.clientActionId) {
          this.pendingWorkspaces.delete(failed.clientActionId);
          if (this.pendingTabs.delete(failed.clientActionId))
            this.pendingTabs.add(pending.clientActionId);
        }
        this.pendingWorkspaces.set(pending.clientActionId, reservation);
        this.creationSessions.set(pending.clientActionId, reservation.sessionId);
      } else if (failed && failed.clientActionId !== pending.clientActionId) {
        if (this.pendingTabs.delete(failed.clientActionId))
          this.pendingTabs.add(pending.clientActionId);
      }
      if (failed && failed.clientActionId !== pending.clientActionId) {
        this.checkedPendingIds.delete(failed.clientActionId);
        this.creationSessions.delete(failed.clientActionId);
      }
    }
    const submitted = {
      ...record,
      drafts: failed || bypassDraft ? record.drafts : otherDrafts(record),
    };
    const submittedSelection = this.selection;
    this.sending.set(pending.clientActionId, connection);
    this.save({ ...submitted, failed: undefined, pending });
    // The user can switch projects while the request is in flight. Apply its
    // result only to the original operation, even if it is no longer selected.
    const settle = async (
      result:
        | { session: NonNullable<LocalRecord["session"]> }
        | { failed: NonNullable<LocalRecord["failed"]> },
      options?: { allowDisconnected?: boolean; asyncRefresh?: boolean },
    ) => {
      const current = this.record;
      const connected = this.connection === connection && connection.connected;
      if (!current || (!connected && !options?.allowDisconnected)) return false;
      const matches = (item: Pick<LocalRecord, "project" | "epochId" | "pending">) =>
        item.project.machineId === record.project.machineId &&
        item.project.projectId === record.project.projectId &&
        item.project.rootPath === record.project.rootPath &&
        item.epochId === record.epochId &&
        item.pending?.clientActionId === pending.clientActionId;
      const update = (item: LocalRecord): LocalRecord => {
        if ("session" in result) {
          if (!retry) {
            this.bridgeReceipt(result.session.sessionId, pending, result.session.sessionSeq);
            this.creationOrigins.set(result.session.sessionId, {
              actionId: pending.clientActionId,
              createdAt: pending.createdAt,
            });
            this.creationSessions.set(pending.clientActionId, result.session.sessionId);
          }
          return this.confirmed(item, result.session, this.selection === submittedSelection);
        }
        if (result.failed.sessionId) {
          this.creationSessions.set(result.failed.clientActionId, result.failed.sessionId);
        }
        return { ...item, pending: undefined, failed: result.failed };
      };
      if (matches(current)) {
        this.save(update(current));
        if (connected && ("session" in result || result.failed.sessionId)) {
          if (options?.asyncRefresh) {
            void this.subscribeSession(false, false, { background: true }).catch(() => {});
          } else {
            await this.refreshSession();
          }
        }
        return true;
      }
      const target = current.inactive?.find(matches);
      if (!target) return false;
      const {
        session,
        failed: nextFailure,
        drafts,
      } = update({
        ...current,
        ...target,
        session: target.session,
      });
      this.save({
        ...current,
        drafts,
        inactive:
          "session" in result && !nextFailure && !retry
            ? current.inactive?.filter((item) => item !== target)
            : current.inactive?.map((item) =>
                item === target
                  ? { ...item, session, failed: nextFailure, pending: undefined }
                  : item,
              ),
      });
      return true;
    };
    const done = (async () => {
      let response: ReturnType<typeof sessionCreateResultSchema.parse>;
      try {
        if (retry) {
          if (!retrySession || !promptParams) throw new Error("wrong_session");
          const result = sessionPromptResultSchema.parse(
            await connection.request(
              failed?.unsent && expectedTurnId ? "session.steer" : "session.prompt",
              promptParams,
              pending.clientActionId,
            ),
          );
          if (
            result.epochId !== connection.epochId ||
            result.sessionId !== retry ||
            result.turn.sessionId !== retry
          )
            throw new Error("wrong_session");
          if (this.feed?.session.sessionId === retry) {
            if (result.queued && !result.steered) {
              if (!this.feed.queued.some((t) => t.turnId === result.turn.turnId)) {
                this.feed.queued.push(result.turn);
                this.feed.session.queuedTurnCount = this.feed.queued.length;
              }
            } else {
              const existing = this.confirmedPrompts.get(retry) ?? [];
              if (!existing.some((item) => item.clientActionId === pending.clientActionId)) {
                existing.push({
                  ...pending,
                  sessionSeq: result.sessionSeq,
                  ...(result.steered ? { steered: true } : {}),
                });
                this.confirmedPrompts.set(retry, existing);
              }
              this.pruneConfirmedPrompts(retry, this.feed.events, this.feed.session.sessionSeq);
            }
          }
          if (!(await settle({ session: retrySession }, { asyncRefresh: true })))
            throw new Error("wrong_session");
          return retrySession;
        }
        if (!createParams) throw new Error("cannot_create");
        response = sessionCreateResultSchema.parse(
          await connection.request("session.create", createParams, pending.clientActionId),
        );
      } catch (error) {
        // A transport failure does not imply rejection. Keep the original operation for reconciliation.
        // Local pre-wire failures never left the client and always settle directly into explicit failure.
        if (error instanceof KotoTransportError) {
          const sessionId = error.details?.sessionId;
          const preWire = isPreWireError(error);
          const rejected =
            preWire ||
            [
              "forbidden",
              "unauthorized",
              "invalid_request",
              "not_found",
              "conflict",
              "protocol_error",
            ].includes(error.code);
          if (
            !retry &&
            typeof sessionId === "string" &&
            sessionId &&
            (rejected || error.code === "internal_error")
          ) {
            await settle(
              { failed: { ...pending, sessionId, errorCode: error.code } },
              { allowDisconnected: preWire },
            );
          } else if (
            rejected ||
            (!retry &&
              sessionId === undefined &&
              input.createWorktree &&
              worktreeCreationFailed(error, record.project.projectId, input.createWorktree.branch))
          ) {
            await settle(
              { failed: { ...pending, errorCode: error.code } },
              { allowDisconnected: preWire },
            );
          }
        }
        throw error;
      } finally {
        if (this.sending.get(pending.clientActionId) === connection) {
          this.sending.delete(pending.clientActionId);
          this.publish();
        }
      }
      const session = response.session;
      if (
        response.epochId !== connection.epochId ||
        (reservation && reservation.sessionId !== session.sessionId) ||
        response.turn?.sessionId !== session.sessionId ||
        !matchesCreation(session, record.project, pending.input)
      )
        throw new Error("wrong_session");
      if (!(await settle({ session }))) throw new Error("wrong_session");
      return session;
    })();
    return { actionId: pending.clientActionId, done };
  }
  private confirmed(
    record: LocalRecord,
    session: NonNullable<LocalRecord["session"]>,
    carryProjectDraft = true,
  ): LocalRecord {
    // A recovered creation must not take the draft from a newer composer.
    // A directory refresh can expose the session before its create receipt.
    // If it already owns a draft, leave the project draft at its original target.
    const hasSessionDraft = record.drafts?.some(
      ({ rootPath, value }) =>
        rootPath === record.project.rootPath &&
        value.projectId === record.project.projectId &&
        value.sessionId === session.sessionId,
    );
    const drafts = record.drafts?.map((draft) =>
      draft.value.projectId === record.project.projectId &&
      draft.rootPath === record.project.rootPath &&
      !draft.value.sessionId &&
      draft.id === record.activeDraftId &&
      carryProjectDraft &&
      !hasSessionDraft &&
      !record.session
        ? { ...draft, value: { ...draft.value, sessionId: session.sessionId } }
        : draft,
    );
    this.terminals.promoteDraft(session.sessionId);
    for (const [id, workspace] of this.draftWorkspaces)
      if (workspace.sessionId === session.sessionId) {
        this.draftWorkspaces.delete(id);
        this.draftTabs.delete(id);
      }
    for (const [id, workspace] of this.pendingWorkspaces)
      if (workspace.sessionId === session.sessionId) {
        this.pendingWorkspaces.delete(id);
        this.pendingTabs.delete(id);
      }
    const confirmedActionId = record.pending?.clientActionId ?? record.failed?.clientActionId;
    if (confirmedActionId) {
      this.pendingWorkspaces.delete(confirmedActionId);
      this.pendingTabs.delete(confirmedActionId);
      this.checkedPendingIds.delete(confirmedActionId);
      this.clearCreationPoll(confirmedActionId);
    }
    this.remember(session);
    return {
      ...record,
      sessions: this.sessions,
      session,
      drafts,
      pending: undefined,
      failed: undefined,
    };
  }
  private readonly stopping = new Set<string>();
  async stopTurn(input: TurnTarget) {
    const target = targetSchema.parse(input);
    const connection = this.online();
    const session = this.feed?.session;
    if (
      this.detail !== "ready" ||
      !session ||
      session.sessionId !== target.sessionId ||
      session.activeTurnId !== target.turnId ||
      !session.capabilities.cancelTurn ||
      this.stopping.has(target.turnId)
    )
      throw Error("expired_turn");
    this.stopping.add(target.turnId);
    try {
      await cancelActive(connection, target, this.newId());
    } finally {
      this.stopping.delete(target.turnId);
    }
  }
  private readonly deciding = new Set<string>();
  async respondRuntime(input: RuntimeAnswer) {
    const answer = answerSchema.parse(input);
    const connection = this.online();
    const feed = this.feed;
    const request = feed?.runtime.get(answer.requestId);
    if (
      !feed ||
      this.detail !== "ready" ||
      !request ||
      request.sessionId !== answer.sessionId ||
      request.turnId !== answer.turnId ||
      this.stopping.has(answer.turnId) ||
      this.deciding.has(answer.requestId)
    )
      throw Error("expired_request");
    const response = prepareAnswer(request, answer);
    this.deciding.add(answer.requestId);
    try {
      await sendAnswer(connection, request, response, this.newId());
    } finally {
      this.deciding.delete(answer.requestId);
      // A lost receipt can still mean Machine applied the answer. Reconcile by
      // reading the same session before exposing a still-pending action again.
      if (
        this.connection === connection &&
        this.detail === "ready" &&
        this.feed?.session.sessionId === answer.sessionId &&
        this.feed.runtime.has(answer.requestId)
      )
        await this.refreshSession();
    }
  }
  private endSubscription() {
    this.generation++;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }
  private clearFeed() {
    this.selection++;
    this.historyRequestId++;
    this.historyLoading = false;
    this.historyError = undefined;
    this.historyExhausted = false;
    this.historyIncomplete = false;
    this.endSubscription();
    this.feed = undefined;
    this.savedHistory = undefined;
    this.detail = "idle";
  }
  private async reconcile(
    connection: LocalConnection,
  ): Promise<"incomplete" | "missing" | "confirmed"> {
    const check = ++this.receiptCheck;
    this.checkedPending = undefined;
    const record = this.record;
    const pending = record?.pending;
    if (pending) this.checkedPendingIds.delete(pending.clientActionId);
    if (!pending || record.epochId !== connection.epochId || !this.listed(record))
      return "incomplete";
    const generation = this.generation;
    const current = () =>
      this.receiptCheck === check &&
      this.generation === generation &&
      this.connection === connection &&
      connection.connected &&
      this.record?.pending?.clientActionId === pending.clientActionId;
    if (pending.sessionId && record.session?.sessionId === pending.sessionId) {
      let receipt: unknown;
      let lookupUnsupported = false;
      let lookupFailed = false;
      try {
        receipt = await connection.request("session.prompt.get", {
          sessionId: pending.sessionId,
          clientActionId: pending.clientActionId,
        });
      } catch (error) {
        if (
          (error instanceof KotoTransportError &&
            (error.code === "invalid_request" || error.code === "not_found")) ||
          !(error instanceof KotoTransportError)
        ) {
          lookupUnsupported = true;
        } else {
          lookupFailed = true;
        }
      }
      if (!current()) return "incomplete";
      const parsedReceipt = sessionPromptReceiptSchema.safeParse(receipt);
      if (parsedReceipt.success) {
        const { status } = parsedReceipt.data;
        if (status === "accepted") {
          this.bridgeReceipt(pending.sessionId, pending);
          this.save(this.confirmed(this.record ?? record, record.session, false));
          return "confirmed";
        }
        if (status === "pending") return "incomplete";
        const createdAtMs = Date.parse(pending.createdAt);
        const withinIdempotencyWindow =
          Number.isFinite(createdAtMs) && this.now() - createdAtMs < 24 * 60 * 60 * 1000;
        if (status === "unknown" && withinIdempotencyWindow) {
          if (this.sending.get(pending.clientActionId) !== connection) {
            this.checkedPending = this.record?.pending;
            this.checkedPendingIds.add(pending.clientActionId);
          }
          this.publish();
          return "missing";
        }
      }
      if (lookupFailed && !lookupUnsupported) {
        return "incomplete";
      }
    }
    // A failed read cannot authorize a retry or discard an unknown operation.
    const result = await findReceipt(connection, record.project, pending, current).catch(
      () => ({ status: "incomplete" }) as const,
    );
    if (!current()) return "incomplete";
    if (result.status === "created") {
      const latest = this.record ?? record;
      const { session, accepted } = result;
      if (accepted) this.bridgeReceipt(session.sessionId, pending, session.sessionSeq);
      if (this.revisions.get(session.sessionId) === Number.POSITIVE_INFINITY) return "incomplete";
      if (!pending.sessionId) {
        this.creationOrigins.set(session.sessionId, {
          actionId: pending.clientActionId,
          createdAt: pending.createdAt,
        });
        this.creationSessions.set(pending.clientActionId, session.sessionId);
      }
      this.save({
        ...this.confirmed(latest, session, false),
        failed: accepted ? undefined : { ...pending, sessionId: session.sessionId },
      });
      return "confirmed";
    }
    if (result.status === "pending") {
      this.scheduleCreationPoll(connection, pending.clientActionId);
      this.publish();
      return "incomplete";
    }
    if (result.status !== "confirmed") {
      this.clearCreationPoll(pending.clientActionId);
      if (result.status === "missing" && this.sending.get(pending.clientActionId) !== connection) {
        this.checkedPending = this.record?.pending;
        this.checkedPendingIds.add(pending.clientActionId);
      }
      this.publish();
      return result.status;
    }
    this.clearCreationPoll(pending.clientActionId);
    const receipt = result.feed;
    const latest = this.record ?? record;
    if (!pending.sessionId) {
      this.creationOrigins.set(receipt.session.sessionId, {
        actionId: pending.clientActionId,
        createdAt: pending.createdAt,
      });
      this.creationSessions.set(pending.clientActionId, receipt.session.sessionId);
    }
    const next = localRecordSchema.parse(this.confirmed(latest, receipt.session, false));
    this.commit(next);
    this.record = next;
    this.checkedPending = undefined;
    this.feed = receipt;
    this.publish();
    return "confirmed";
  }
  private clearCreationPoll(actionId: string) {
    const timer = this.pollingCreations.get(actionId);
    if (!timer) return;
    clearTimeout(timer);
    this.pollingCreations.delete(actionId);
  }
  private scheduleCreationPoll(connection: LocalConnection, actionId: string, attempt = 0) {
    if (this.connection !== connection || !connection.connected || this.sending.has(actionId)) {
      this.clearCreationPoll(actionId);
      return;
    }
    this.clearCreationPoll(actionId);
    const timer = setTimeout(
      () => {
        if (this.pollingCreations.get(actionId) !== timer) return;
        if (this.connection !== connection || !connection.connected) {
          this.pollingCreations.delete(actionId);
          return;
        }
        void this.reconcileParkedCreation(connection, actionId, attempt + 1).catch(() => {
          if (this.pollingCreations.get(actionId) === timer) {
            this.pollingCreations.delete(actionId);
            this.publish();
          }
        });
      },
      Math.min(30000, 2000 * 2 ** Math.min(4, Math.floor(attempt / 3))),
    );
    timer.unref?.();
    this.pollingCreations.set(actionId, timer);
  }
  private async reconcileParkedCreation(
    connection: LocalConnection,
    actionId: string,
    attempt = 0,
  ) {
    const locate = () => {
      const record = this.record;
      if (!record || this.connection !== connection || !connection.connected) return undefined;
      if (
        !record.session &&
        record.pending &&
        !record.pending.unsent &&
        !record.pending.sessionId &&
        record.pending.clientActionId === actionId
      ) {
        return { active: true as const, item: record, pending: record.pending };
      }
      const target = record.inactive?.find(
        (entry) =>
          !entry.session &&
          entry.pending &&
          !entry.pending.unsent &&
          !entry.pending.sessionId &&
          entry.pending.clientActionId === actionId,
      );
      if (target?.pending) return { active: false as const, item: target, pending: target.pending };
      return undefined;
    };
    const found = locate();
    if (
      !found ||
      this.sending.has(actionId) ||
      found.item.epochId !== connection.epochId ||
      !this.projects.some(
        (p) =>
          p.projectId === found.item.project.projectId &&
          p.rootPath === found.item.project.rootPath,
      )
    ) {
      this.clearCreationPoll(actionId);
      return;
    }
    this.checkedPendingIds.delete(actionId);
    const result = await findReceipt(
      connection,
      found.item.project,
      found.pending,
      () => locate() !== undefined,
    ).catch(() => ({ status: "incomplete" }) as const);
    const latest = locate();
    if (!latest) {
      this.clearCreationPoll(actionId);
      return;
    }
    if (result.status === "pending") {
      this.scheduleCreationPoll(connection, actionId, attempt);
      this.publish();
      return;
    }
    this.clearCreationPoll(actionId);
    if (result.status === "created" || result.status === "confirmed") {
      const session = result.status === "created" ? result.session : result.feed.session;
      const accepted = result.status === "created" ? result.accepted : true;
      if (this.revisions.get(session.sessionId) === Number.POSITIVE_INFINITY) return;
      if (accepted) this.bridgeReceipt(session.sessionId, latest.pending, session.sessionSeq);
      this.creationOrigins.set(session.sessionId, {
        actionId,
        createdAt: latest.pending.createdAt,
      });
      this.creationSessions.set(actionId, session.sessionId);
      const record = this.record!;
      if (latest.active) {
        const next = {
          ...this.confirmed(record, session, false),
          failed: accepted ? undefined : { ...latest.pending, sessionId: session.sessionId },
        };
        if (result.status === "confirmed") {
          const parsed = localRecordSchema.parse(next);
          this.commit(parsed);
          this.record = parsed;
          this.checkedPending = undefined;
          this.feed = result.feed;
          this.publish();
        } else {
          this.save(next);
          void this.refreshSession().catch(() => {});
        }
      } else {
        const promoted = this.confirmed(
          { ...record, ...latest.item, session: latest.item.session },
          session,
          false,
        );
        const nextFailure = accepted
          ? undefined
          : { ...latest.pending, sessionId: session.sessionId };
        this.save({
          ...record,
          drafts: promoted.drafts,
          inactive: nextFailure
            ? record.inactive?.map((entry) =>
                entry === latest.item
                  ? { ...entry, session, pending: undefined, failed: nextFailure }
                  : entry,
              )
            : record.inactive?.filter((entry) => entry !== latest.item),
        });
      }
      return;
    }
    if (result.status === "missing") {
      if (latest.active) this.checkedPending = this.record?.pending;
      this.checkedPendingIds.add(actionId);
    }
    this.scheduleCreationPoll(connection, actionId, attempt);
    this.publish();
  }
  async returnToDraft(projectId: string, pendingId: string) {
    const record = this.record;
    const pending = record?.pending;
    if (
      record &&
      pending?.unsent &&
      pending.clientActionId === pendingId &&
      record.project.projectId === projectId
    ) {
      const targetDraftId = !pending.sessionId
        ? (record.activeDraftId ?? (this.independentDrafts ? randomUUID() : undefined))
        : undefined;
      const drafts = otherDrafts(record);
      if (drafts.length !== (record.drafts?.length ?? 0)) throw Error("wrong_draft_target");
      drafts.push({
        ...(!pending.sessionId && targetDraftId ? { id: targetDraftId } : {}),
        rootPath: record.project.rootPath,
        value: {
          projectId,
          ...pending.input,
          sessionId: pending.sessionId,
          attachments: pending.attachments,
          references: pending.references,
          pastedTexts: pending.pastedTexts,
        },
      });
      if (targetDraftId) {
        const ws = this.pendingWorkspaces.get(pendingId);
        if (ws) {
          this.draftWorkspaces.set(targetDraftId, ws);
          this.pendingWorkspaces.delete(pendingId);
        }
        if (this.pendingTabs.delete(pendingId)) this.draftTabs.add(targetDraftId);
      }
      this.checkedPendingIds.delete(pendingId);
      this.creationSessions.delete(pendingId);
      this.save({
        ...record,
        ...(targetDraftId ? { activeDraftId: targetDraftId } : {}),
        pending: undefined,
        drafts,
      });
      return;
    }
    const connection = this.online();
    const manual = !!pendingId && this.manualReturnId() === pendingId;
    const checked =
      pending === this.checkedPending ||
      (!!pending && this.checkedPendingIds.has(pending.clientActionId));
    if (
      !pending ||
      record.project.projectId !== projectId ||
      !this.listed(record) ||
      (!manual && (!checked || pending.clientActionId !== pendingId))
    )
      throw Error("wrong_pending_target");

    if (!manual) {
      // A receipt may arrive while the user is reading the duplicate-send warning.
      const outcome = await this.reconcile(connection);
      if (this.online() !== connection) throw Error("offline");
      if (outcome === "confirmed") return this.refreshSession();
      if (outcome !== "missing" || record !== this.record || pending !== this.checkedPending)
        throw Error("receipt_unavailable");
    }

    const { attachmentIds: _attachmentIds, ...options } = pending.input;
    const drafts = otherDrafts(record);
    // Until first prompt confirmation, the editor still targets the project.
    // Keep the original only on the failure card so it cannot overwrite a new draft.
    const keepSeparate =
      !!(pending.sessionId && !record.session) || drafts.length !== (record.drafts?.length ?? 0);
    const targetDraftId =
      !keepSeparate && !pending.sessionId
        ? (record.activeDraftId ?? (this.independentDrafts ? randomUUID() : undefined))
        : undefined;
    if (!keepSeparate)
      drafts.push({
        ...(!pending.sessionId && targetDraftId ? { id: targetDraftId } : {}),
        rootPath: record.project.rootPath,
        value: {
          projectId,
          ...options,
          attachments: pending.attachments,
          references: pending.references,
          pastedTexts: pending.pastedTexts,
          ...(record.session ? { sessionId: record.session.sessionId } : {}),
        },
      });
    if (targetDraftId) {
      const ws = this.pendingWorkspaces.get(pending.clientActionId);
      if (ws) {
        this.draftWorkspaces.set(targetDraftId, ws);
        this.pendingWorkspaces.delete(pending.clientActionId);
      }
      if (this.pendingTabs.delete(pending.clientActionId)) this.draftTabs.add(targetDraftId);
    }
    this.checkedPendingIds.delete(pending.clientActionId);
    this.creationSessions.delete(pending.clientActionId);
    this.clearCreationPoll(pending.clientActionId);
    // An uncertain prompt already bound to a session can only be retried there.
    this.save({
      ...record,
      ...(targetDraftId ? { activeDraftId: targetDraftId } : {}),
      epochId: pending.sessionId ? record.epochId : connection.epochId,
      drafts: keepSeparate ? record.drafts : drafts,
      pending: undefined,
      failed: keepSeparate ? { ...pending, unconfirmed: true } : undefined,
    });
    if (pending.sessionId) await this.refreshSession();
  }
  async checkReceipt(actionId: string) {
    const pending = this.record?.pending;
    const connection = this.connection;
    if (!connection?.connected || !pending || pending.unsent || pending.clientActionId !== actionId)
      return;
    const outcome = await this.reconcile(connection);
    if (outcome === "confirmed" && this.connection === connection && this.record?.session)
      await this.subscribeSession(false, false).catch(() => {});
  }
  async refreshSession(fullHistory = false) {
    if (this.record?.pending?.unsent) {
      await this.resumeMessage();
      if (
        this.record?.pending &&
        this.record?.session &&
        this.connection &&
        this.record.epochId === this.connection.epochId &&
        this.detail !== "ready"
      ) {
        await this.subscribeSession(fullHistory, fullHistory).catch(() => {});
      }
      return;
    }
    if (this.record?.pending) {
      const connection = this.online();
      const outcome = await this.reconcile(connection);
      if (outcome === "incomplete") {
        if (this.record?.session && this.record.epochId === connection.epochId) {
          await this.subscribeSession(fullHistory, fullHistory).catch(() => {});
        }
        throw Error("receipt_unavailable");
      }
      if (outcome === "missing") {
        if (this.record?.session && this.record.epochId === connection.epochId) {
          await this.subscribeSession(fullHistory, fullHistory);
        }
        return;
      }
    }
    await this.subscribeSession(fullHistory, fullHistory);
  }
  ensureOfflineHistory() {
    if (
      this.connected ||
      !this.offlineHistory ||
      this.historyLoading ||
      this.historyExhausted ||
      this.historyError ||
      !this.record?.session ||
      this.savedHistory?.events.length
    )
      return;
    void this.loadOlderHistory().catch(() => {});
  }
  async loadOlderHistory(limit?: number): Promise<boolean> {
    if (this.historyLoading) return false;
    if (this.connected && this.connection && this.feed) {
      const connection = this.connection;
      const feed = this.feed;
      const session = feed.session;
      const sessionId = session.sessionId;
      const beforeSeq = feed.events[0]?.seq;
      if (beforeSeq === undefined || beforeSeq <= 1 || this.historyExhausted) {
        this.historyExhausted = true;
        this.historyError = undefined;
        this.publish();
        return false;
      }
      if (!connection.loadOlderEvents) {
        await this.refreshSession(true);
        return true;
      }
      const requestId = ++this.historyRequestId;
      const generation = this.generation;
      const epochId = connection.epochId;
      this.historyLoading = true;
      this.historyError = undefined;
      this.publish();
      try {
        const page = await connection.loadOlderEvents(sessionId, beforeSeq, limit ?? 500);
        if (
          this.historyRequestId !== requestId ||
          this.generation !== generation ||
          this.connection !== connection ||
          !connection.connected ||
          this.feed !== feed
        )
          return false;
        // Cursor match guard: discard if a resync snapshot replaced the feed boundary in flight.
        if (feed.events[0]?.seq !== beforeSeq || page.epochId !== epochId) return false;
        const channel = `session:${sessionId}`;
        const valid: History["events"] = [];
        let lastSeq = 0;
        for (const frame of page.events) {
          if (
            frame.channel !== channel ||
            frame.epochId !== epochId ||
            frame.seq >= beforeSeq ||
            frame.seq <= lastSeq
          )
            continue;
          lastSeq = frame.seq;
          valid.push(frame);
        }
        const hasGap =
          Boolean(page.incomplete) ||
          (valid.length > 0 && valid[valid.length - 1]!.seq !== beforeSeq - 1);
        if (hasGap) this.historyIncomplete = true;
        if (valid.length > 0) feed.events.unshift(...valid);
        this.historyExhausted =
          !page.hasMore || (feed.events[0]?.seq ?? 1) <= 1 || valid.length === 0;
        this.historyLoading = false;
        this.historyError = undefined;
        this.publish();
        return valid.length > 0;
      } catch {
        if (
          this.historyRequestId === requestId &&
          this.generation === generation &&
          this.feed === feed
        ) {
          this.historyLoading = false;
          this.historyError = "加载更早记录失败";
          this.publish();
        }
        return false;
      }
    }
    if (!this.connected && this.offlineHistory) {
      const session = this.savedHistory?.session ?? this.record?.session;
      if (!session) return false;
      const existing = this.savedHistory?.events ?? [];
      const beforeSeq = existing[0]?.seq;
      if (beforeSeq !== undefined && (beforeSeq <= 1 || this.historyExhausted)) {
        this.historyExhausted = true;
        this.historyError = undefined;
        this.publish();
        return false;
      }
      const requestId = ++this.historyRequestId;
      const selection = this.selection;
      const expectedEpochId =
        this.savedHistory?.epochId ??
        (this.record?.epochId && this.record.epochId !== "retired"
          ? this.record.epochId
          : undefined);
      this.historyLoading = true;
      this.historyError = undefined;
      this.publish();
      try {
        const result = await this.offlineHistory({
          sessionId: session.sessionId,
          machineId: session.machineId,
          epochId: expectedEpochId,
          beforeSeq,
          expectedSessionSeq: session.sessionSeq,
          limit: Math.min(limit ?? 200, 200),
        });
        if (this.historyRequestId !== requestId || this.selection !== selection || this.connected)
          return false;
        if (!result) {
          this.historyLoading = false;
          this.publish();
          return false;
        }
        if (this.savedHistory?.events[0]?.seq !== beforeSeq) return false;
        if (result.incomplete) this.historyIncomplete = true;
        if (beforeSeq === undefined) {
          this.savedHistory = {
            epochId: result.epochId || this.record?.epochId || "offline",
            session: { ...session },
            events: result.events.map(transcriptEvent),
            plan: this.savedHistory?.plan,
            generationSpeed: this.savedHistory?.generationSpeed,
          };
        } else {
          const valid = result.events.filter((frame) => frame.seq < beforeSeq).map(transcriptEvent);
          if (this.savedHistory && valid.length > 0) {
            this.savedHistory = {
              ...this.savedHistory,
              events: [...valid, ...this.savedHistory.events],
            };
          }
        }
        this.historyExhausted =
          !result.hasMore ||
          (this.savedHistory?.events[0]?.seq ?? 1) <= 1 ||
          result.events.length === 0;
        this.historyLoading = false;
        this.historyError = undefined;
        this.publish();
        return result.events.length > 0;
      } catch {
        if (
          this.historyRequestId === requestId &&
          this.selection === selection &&
          !this.connected
        ) {
          this.historyLoading = false;
          this.historyError = "加载更早记录失败";
          this.publish();
        }
        return false;
      }
    }
    return false;
  }
  private async subscribeSession(
    forceSnapshot: boolean,
    requestHistory = false,
    options?: { background?: boolean },
  ) {
    const connection = this.online();
    const record = this.record;
    const session = this.feed?.session ?? this.savedHistory?.session ?? record?.session;
    const sessionId = session?.sessionId ?? record?.failed?.sessionId;
    if (!record || !sessionId) throw new Error("missing_session");
    if (!this.listed(record) || (record.session && !this.sessionListed(record.session))) {
      this.detail = "failed";
      this.publish();
      return;
    }
    const reset = record.epochId !== connection.epochId;
    const keepReady =
      options?.background === true &&
      !reset &&
      this.detail === "ready" &&
      this.feed?.session.sessionId === sessionId;
    this.endSubscription();
    const generation = this.generation;
    // Local subscriptions can replay a retained prefix. Hub or pruned logs
    // may return a shorter snapshot, which remains visibly incomplete.
    const replay =
      requestHistory &&
      this.feed &&
      this.feed.events.length < this.feed.session.sessionSeq &&
      !reset;
    const afterSeq = replay ? 0 : forceSnapshot ? undefined : this.feed?.session.sessionSeq;
    const prefix: History["events"] = [];
    const first = this.feed?.events[0]?.seq ?? (session?.sessionSeq ?? 0) + 1;
    let snapshotReceived = false;
    const current = () =>
      this.generation === generation && this.connection === connection && connection.connected;
    const failed = (retry?: "replay" | "snapshot") => {
      if (!current()) return;
      this.endSubscription();
      if (!(keepReady && retry)) {
        this.detail = "failed";
      }
      const failedGeneration = this.generation;
      this.publish();
      if (retry)
        queueMicrotask(() => {
          if (
            this.generation === failedGeneration &&
            this.connection === connection &&
            connection.connected
          )
            void this.subscribeSession(retry === "snapshot", false, { background: keepReady });
        });
    };
    if (!keepReady) {
      this.detail = "loading";
      this.publish();
    }
    try {
      const stop = await connection.subscribe(
        sessionId,
        (frame) => {
          if (!current()) {
            const recent = this.recent.get(sessionId);
            if (recent?.generation === generation) {
              try {
                recent.feed.receive(frame);
              } catch {
                recent.close();
              }
            }
            return;
          }
          try {
            if (replay && !snapshotReceived && frame.type === "event" && frame.seq < first) {
              if (
                frame.seq !== prefix.length + 1 ||
                frame.channel !== `session:${sessionId}` ||
                frame.epochId !== connection.epochId ||
                (frame.payload.sessionId !== undefined && frame.payload.sessionId !== sessionId)
              )
                throw Error("wrong_history");
              prefix.push(frame);
              return;
            }
            if (this.feed?.receive(frame)) {
              this.pruneConfirmedPrompts(sessionId, this.feed.events, this.feed.session.sessionSeq);
              this.syncListedSession(this.feed.session);
              this.publish();
            }
          } catch {
            failed(
              this.detail === "ready" ? "replay" : afterSeq !== undefined ? "snapshot" : undefined,
            );
          }
        },
        (snapshot) => {
          if (!current()) return;
          snapshotReceived = true;
          if (!session) {
            const input = record.failed?.input;
            const target = snapshot.session;
            if (
              target.sessionId !== sessionId ||
              !input ||
              !matchesCreation(target, record.project, input)
            )
              throw new Error("wrong_session");
          }
          // Retain contiguous, previously observed history if the live window is
          // shorter. Never bridge an unobserved gap or cross an epoch boundary.
          const previous = this.feed?.events ?? this.savedHistory?.events;
          const first = snapshot.recentEvents[0]?.seq;
          const boundary =
            !reset && first && first > 1
              ? previous?.findIndex((e) => e.seq === first - 1)
              : undefined;
          const next = new SessionFeed(
            this.feed?.session ??
              (session && reset ? { ...session, sessionSeq: 0 } : session) ??
              snapshot.session,
            connection.epochId,
            snapshot,
          );
          // Offline transcript projections must never be applied as live runtime state.
          if (previous && boundary !== undefined && boundary >= 0) {
            const tail = next.events.slice();
            next.events.length = 0;
            for (let i = 0; i <= boundary; i++) {
              const event = previous[i];
              if (event) next.events.push(event);
            }
            for (const event of tail) next.events.push(event);
          }
          if (this.record && this.record.epochId !== connection.epochId) {
            const updated = {
              ...this.record,
              epochId: connection.epochId,
              ...(this.record.session ? { session: next.session } : {}),
            };
            this.storage.save(updated);
            this.record = updated;
            this.savedHistory = undefined;
          }
          // A resync can race ephemeral delivery without advancing the durable cursor.
          // Retain the segmented draft and its high-water mark for this same turn.
          if (
            this.feed?.draft &&
            this.feed.session.sessionSeq === next.session.sessionSeq &&
            this.feed.draft.turnId === next.session.activeTurnId
          ) {
            if (next.draft) this.feed.mergeDraft(next.draft);
            if (next.events.length > this.feed.events.length) {
              this.feed.events.length = 0;
              for (const event of next.events) this.feed.events.push(event);
            }
          } else {
            this.feed = next;
          }
          this.historyRequestId++;
          this.historyLoading = false;
          this.historyError = undefined;
          this.historyIncomplete = false;
          this.historyExhausted = false;
          if (this.feed) {
            this.pruneConfirmedPrompts(sessionId, this.feed.events, this.feed.session.sessionSeq);
          }
          this.syncListedSession(this.feed?.session);
          if (this.detail === "ready") this.publish();
        },
        afterSeq,
      );
      if (current() && this.feed && (snapshotReceived || afterSeq !== undefined)) {
        if (replay && !snapshotReceived && prefix.length === first - 1)
          this.feed.events.unshift(...prefix);
        this.unsubscribe = stop;
        this.detail = "ready";
        this.publish();
      } else {
        stop();
        failed();
      }
    } catch {
      failed(!snapshotReceived && afterSeq !== undefined ? "snapshot" : undefined);
    }
  }
}
export type LocalSnapshot = ReturnType<LocalClient["snapshot"]>;
export {
  daemonDiscoveryInfoSchema,
  harnessCatalogGetResultSchema,
  harnessSkillsListResultSchema,
  hubEnrollResponseSchema,
  parseKotoUri,
  projectFilesSearchResultSchema,
} from "@koto/protocol";
export * from "./connection-monitor.ts";
export * from "./dispatch-client.ts";
export { DualClient } from "./dual.ts";
export * from "./history-auto-load.ts";
export * from "./hub.ts";
export type { HubServices } from "./hub-services.ts";
export * from "./mind.ts";
export { FileLocalStorage, PrivateJsonFile } from "./storage.ts";
export * from "./tasks.ts";
export * from "./transcript-paging.ts";
