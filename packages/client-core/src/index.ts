import { randomUUID } from "node:crypto";
import {
  ATTACHMENT_MAX_PER_MESSAGE,
  harnessCatalogGetResultSchema,
  type Project,
  projectListResultSchema,
  projectRegisterResultSchema,
  sessionCreateResultSchema,
  sessionPromptParamsSchema,
  sessionPromptResultSchema,
} from "@koto/protocol";
import { KotoTransportError } from "@koto/transport";
import type { AttachmentInput, AttachmentRef, AttachmentVault } from "./attachments.ts";

export * from "./attachments.ts";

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
  permissionDecisions,
  type RuntimeAnswer,
  type RuntimeQuestion,
  runtimeQuestions,
  type TurnTarget,
} from "./runtime.ts";

import { SessionFeed } from "./session.ts";
import type { LocalConnection } from "./types.ts";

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
function otherDrafts({ drafts, project, session }: LocalRecord) {
  return (
    drafts?.filter(
      ({ value, rootPath }) =>
        value.projectId !== project.projectId ||
        rootPath !== project.rootPath ||
        value.sessionId !== session?.sessionId,
    ) ?? []
  );
}

export interface LocalClientOptions {
  storage: LocalStorage;
  now?: () => number;
  newId?: () => string;
}
export class LocalClient {
  private readonly storage: LocalStorage;
  private readonly now: () => number;
  private readonly listeners = new Set<(snapshot: LocalSnapshot) => void>();
  private detail: "idle" | "loading" | "ready" | "failed" = "idle";
  private feed: SessionFeed | undefined;
  private unsubscribe: (() => void) | undefined;
  private generation = 0;
  private registering = false;
  private readonly newId: () => string;
  private connection: LocalConnection | undefined;
  private ready = false;
  private projects: Project[] = [];
  private record: LocalRecord | undefined;
  private savedHistory: History | undefined;
  private readonly sending = new Map<string, LocalConnection>();
  private receiptCheck = 0;
  private checkedPending: LocalRecord["pending"];
  private stopClose: (() => void) | undefined;
  constructor(options: LocalClientOptions) {
    this.storage = options.storage;
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? randomUUID;
    const record = this.storage.load();
    this.record = record === undefined ? undefined : localRecordSchema.parse(record);
    this.projects = this.record?.directory ?? (this.record ? [this.record.project] : []);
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
          history.session.sessionSeq >= target.sessionSeq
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
    if (
      this.savedHistory?.session.sessionId === session.sessionId &&
      this.savedHistory.session.sessionSeq === session.sessionSeq &&
      this.savedHistory.events.length === events.length
    )
      return;
    const history = {
      epochId: this.record.epochId,
      session: { ...session },
      events: events.map(transcriptEvent),
    };
    try {
      this.storage.history.save(history);
      this.savedHistory = history;
    } catch {
      // Never turn a confirmed send into an unknown write because a cache update failed.
    }
  }
  private publish() {
    this.cacheFeed();
    for (const listener of this.listeners) listener(this.snapshot());
  }
  private commit(next: LocalRecord) {
    this.storage.save(next);
    try {
      this.storage.attachments?.releaseUnused(allAttachments(this.record), allAttachments(next));
    } catch {
      // Cleanup cannot undo a committed write or invalidate a confirmed receipt.
    }
  }
  private save(record: LocalRecord) {
    const checked = localRecordSchema.parse({ ...record, directory: this.projects });
    this.commit(checked);
    this.checkedPending = record.pending === this.checkedPending ? checked.pending : undefined;
    this.record = checked;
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
  snapshot() {
    const events = this.feed?.events ?? this.savedHistory?.events ?? [];
    const session = this.feed?.session ?? this.savedHistory?.session ?? this.record?.session;
    return structuredClone({
      machineId: this.connection?.machineId ?? this.record?.project.machineId,
      connected: this.connected,
      projects:
        this.projects.length || !this.record || this.ready ? this.projects : [this.record.project],
      composerTarget: this.record
        ? { projectId: this.record.project.projectId, sessionId: this.record.session?.sessionId }
        : undefined,
      composer: this.record?.drafts?.find(
        ({ rootPath, value }) =>
          rootPath === this.record?.project.rootPath &&
          value.projectId === this.record.project.projectId &&
          value.sessionId === this.record.session?.sessionId,
      )?.value,
      project: this.record?.project,
      session,
      pending: this.record?.pending,
      manualReturnId: this.manualReturnId(),
      returnableId:
        this.ready && this.connection?.connected && this.record?.pending === this.checkedPending
          ? this.checkedPending?.clientActionId
          : undefined,
      failed: this.record?.failed,
      runtimeRequests: [...(this.feed?.runtime.values() ?? [])],
      events,
      historyTruncated: events.length < (session?.sessionSeq ?? 0),
      order: this.feed?.order ?? [],
      draft: this.feed?.draft,
      detail: this.detail,
    });
  }
  private async loadDirectory(connection: LocalConnection) {
    const result = projectListResultSchema.parse(await connection.request("project.list", {}));
    if (
      this.connection !== connection ||
      !connection.connected ||
      result.epochId !== connection.epochId ||
      result.projects.some((p) => p.machineId !== connection.machineId)
    )
      throw new Error("local_directory_mismatch");
    this.projects = result.projects;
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
        (this.record && this.record.project.machineId !== connection.machineId)
      )
        throw new Error("local_identity_mismatch");
      await this.loadDirectory(connection);
      if (this.connection !== connection || !connection.connected) throw Error("disconnected");
      const selected = this.record;
      if (selected && selected.epochId !== connection.epochId) {
        if (this.feed)
          this.savedHistory = {
            session: this.feed.session,
            events: this.feed.events,
            epochId: selected.epochId,
          };
        this.feed = undefined;
        this.detail = "idle";
        if (
          !selected.pending &&
          !selected.session &&
          !selected.failed?.sessionId &&
          this.listed(selected)
        )
          this.save({ ...selected, epochId: connection.epochId });
      }
      if (this.record?.pending) await this.reconcile(connection);
      if (this.connection !== connection || !connection.connected) throw new Error("disconnected");
      this.ready = true;
      this.publish();
      if (!this.record?.pending && (this.record?.session || this.record?.failed?.sessionId))
        await this.refreshSession();
    } catch (error) {
      if (this.connection === connection) this.disconnect();
      throw error;
    }
  }
  disconnect() {
    const previous = this.connection;
    this.connection = undefined;
    this.ready = false;
    this.checkedPending = undefined;
    this.endSubscription();
    this.stopClose?.();
    this.stopClose = undefined;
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
  async requestCatalog() {
    const connection = this.online();
    const { catalog, epochId } = harnessCatalogGetResultSchema.parse(
      await connection.request("harness.catalog.get", {}),
    );
    if (this.online() !== connection || epochId !== connection.epochId)
      throw Error("wrong_catalog");
    return catalog.harnesses;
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
    const epochId = this.connection?.epochId ?? this.record?.epochId;
    const project = this.projects.find((p) => p.projectId === projectId);
    if (!project || !epochId || this.registering || (this.connection && !this.connected))
      throw new Error("cannot_select");
    if (expectedSessionId) {
      const record = this.record;
      const stored =
        record &&
        [record, ...(record.inactive ?? [])].find(
          (item) =>
            item.project.projectId === projectId && item.project.rootPath === project.rootPath,
        );
      if (
        !stored ||
        stored.epochId !== epochId ||
        stored.session?.sessionId !== expectedSessionId ||
        stored.session.projectId !== projectId ||
        stored.session.machineId !== project.machineId
      )
        throw new Error("session_not_synced");
    }
    if (
      this.record?.project.projectId === projectId &&
      this.record.project.rootPath === project.rootPath
    )
      return;
    this.activateProject(project, epochId);
  }
  private activateProject(project: Project, epochId: string) {
    const previous = this.record;
    const inactive = [...(previous?.inactive ?? [])];
    if (previous) {
      const { project: old, session, pending, failed, epochId: oldEpoch } = previous;
      inactive.push({ project: old, session, pending, failed, epochId: oldEpoch });
    }
    const matches = (p: Pick<Project, "projectId" | "rootPath">) =>
      p.projectId === project.projectId && p.rootPath === project.rootPath;
    const selected = inactive.findIndex((item) => matches(item.project));
    const stored = selected < 0 ? undefined : inactive.splice(selected, 1)[0];
    const legacy = previous?.otherFailures?.find(matches)?.failed;
    const otherFailures = previous?.otherFailures?.filter((item) => !matches(item));
    this.clearFeed();
    this.save({
      version: 1,
      epochId:
        stored && (stored.pending || stored.session || stored.failed?.sessionId)
          ? stored.epochId
          : epochId,
      project,
      session: stored?.session,
      pending: stored?.pending,
      failed: stored?.failed ?? legacy,
      drafts: previous?.drafts,
      inactive,
      otherFailures,
    });
    this.restoreHistory();
    this.publish();
    if (this.connected && (stored?.pending || stored?.session || this.record?.failed?.sessionId))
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
        ({ rootPath, value }) =>
          rootPath === record.project.rootPath &&
          value.projectId === target.projectId &&
          value.sessionId === target.sessionId,
      )?.value ?? { projectId: target.projectId, sessionId: target.sessionId, prompt: "" }
    );
  }
  private replaceDraft(input: LocalDraft) {
    const record = this.record;
    if (!record) throw Error("wrong_draft_target");
    const value = localDraftSchema.parse(input);
    if (
      (value.attachments?.length ?? 0) + (value.pastedTexts?.length ?? 0) >
      ATTACHMENT_MAX_PER_MESSAGE
    )
      throw Error("too_many_attachments");
    this.save({
      ...record,
      drafts: [...otherDrafts(record), { rootPath: record.project.rootPath, value }],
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
  private attach(target: DraftTarget, select: (vault: AttachmentVault) => AttachmentRef) {
    const draft = this.draft(target);
    const vault = this.vault();
    const ref = select(vault);
    try {
      this.replaceDraft({ ...draft, attachments: [...(draft.attachments ?? []), ref] });
    } catch (error) {
      // A directory fsync may have failed after rename. Check durable state before deletion.
      try {
        vault.releaseUnused([ref], allAttachments(this.storage.load()));
      } catch {}
      throw error;
    }
  }
  attachFile(target: DraftTarget, absolutePath: string, mimeType?: string) {
    this.attach(target, (vault) => vault.importFile(absolutePath, mimeType));
  }
  attachBytes(target: DraftTarget, input: AttachmentInput) {
    this.attach(target, (vault) => vault.importBytes(input));
  }
  removeAttachment(target: DraftTarget, id: string) {
    const draft = this.draft(target);
    if (!draft.attachments?.some((a) => a.id === id)) throw Error("missing_attachment");
    this.replaceDraft({ ...draft, attachments: draft.attachments.filter((a) => a.id !== id) });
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
  async promptSession(
    input: Pick<
      LocalCreate,
      "prompt" | "runtimeMode" | "interactionMode" | "model" | "thinkingLevel"
    > & { sessionId: string },
    pastedTexts?: readonly string[],
  ) {
    const session = this.record?.session;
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
        ...(input.runtimeMode ? { runtimeMode: input.runtimeMode } : {}),
        ...(input.interactionMode ? { interactionMode: input.interactionMode } : {}),
        ...(input.model ? { model: input.model } : {}),
        ...(input.thinkingLevel ? { thinkingLevel: input.thinkingLevel } : {}),
        harnessId: session.harnessId,
        ...(session.worktreeId ? { worktreeId: session.worktreeId } : {}),
      },
      pastedTexts,
      session.sessionId,
    );
  }
  async createSession(input: LocalCreate, pastedTexts?: readonly string[]) {
    if (this.record?.session) throw Error("cannot_create");
    return this.submit(input, pastedTexts);
  }
  async retryFailed(clientActionId: string) {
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
    return this.submit(input, failed.pastedTexts, record.session?.sessionId, failed);
  }
  discardFailed(clientActionId: string) {
    const record = this.record;
    if (!record?.failed || record.failed.clientActionId !== clientActionId)
      throw Error("wrong_failed_target");
    if (record.failed.sessionId && !record.session) {
      const session = this.feed?.session;
      if (!session || session.sessionId !== record.failed.sessionId || this.detail !== "ready")
        throw Error("wrong_session");
      this.save(this.confirmed(record, session));
    } else this.save({ ...record, failed: undefined });
  }
  private uploadGeneration = 0;
  invalidateUploads() {
    this.uploadGeneration++;
  }
  private async submit(
    input: LocalCreate,
    pastedTexts?: readonly string[],
    followUp?: string,
    failed?: PendingCreate,
  ) {
    const connection = this.online();
    const record = this.record;
    const retry = followUp ?? record?.failed?.sessionId;
    if (
      !record ||
      record.pending ||
      record.epochId !== connection.epochId ||
      (record.session && !retry) ||
      (!followUp &&
        retry &&
        (this.detail !== "ready" ||
          this.feed?.session.sessionId !== retry ||
          input.harnessId !== record.failed?.input.harnessId ||
          input.model !== record.failed?.input.model)) ||
      this.registering ||
      !this.listed(record)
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
    const selection =
      failed ??
      this.draft({ projectId: record.project.projectId, sessionId: record.session?.sessionId });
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
        !this.registering;
      const attachmentIds = attachments?.length
        ? await this.vault().upload(connection, attachments, current, pastedTexts)
        : await uploadPastes(connection, pastedTexts ?? [], current);
      if (!current()) throw new Error("invalid_upload_target");
      input = { ...input, attachmentIds };
    }
    const pending = {
      ...(retry ? { sessionId: retry } : {}),
      ...(pastedTexts?.length ? { pastedTexts: [...pastedTexts] } : {}),
      clientActionId: this.newId(),
      createdAt: new Date(this.now()).toISOString(),
      input: createFields.parse(input),
      ...(attachments?.length ? { attachments } : {}),
      ...(references?.length ? { references } : {}),
    };
    const submitted = {
      ...record,
      drafts: failed ? record.drafts : otherDrafts(record),
    };
    const wire = { ...pending.input, prompt: wirePrompt(pending) };
    this.save({ ...submitted, failed: undefined, pending });
    // The user can switch projects while the request is in flight. Apply its
    // result only to the original operation, even if it is no longer selected.
    const settle = async (
      result:
        | { session: NonNullable<LocalRecord["session"]> }
        | { failed: NonNullable<LocalRecord["failed"]> },
    ) => {
      const current = this.record;
      if (!current || this.connection !== connection || !connection.connected) return false;
      const matches = (item: Pick<LocalRecord, "project" | "epochId" | "pending">) =>
        item.project.machineId === record.project.machineId &&
        item.project.projectId === record.project.projectId &&
        item.project.rootPath === record.project.rootPath &&
        item.epochId === record.epochId &&
        item.pending?.clientActionId === pending.clientActionId;
      const update = (item: LocalRecord) =>
        "session" in result
          ? this.confirmed(item, result.session)
          : { ...item, pending: undefined, failed: result.failed };
      if (matches(current)) {
        this.save(update(current));
        if ("session" in result || result.failed.sessionId) await this.refreshSession();
        return true;
      }
      const target = current.inactive?.find(matches);
      if (!target) return false;
      const { session, failed, drafts } = update({
        ...current,
        ...target,
        session: target.session,
      });
      this.save({
        ...current,
        drafts,
        inactive: current.inactive?.map((item) =>
          item === target ? { ...item, session, failed, pending: undefined } : item,
        ),
      });
      return true;
    };
    if (this.connection !== connection || !connection.connected) throw new Error("disconnected");
    this.sending.set(pending.clientActionId, connection);
    let response: ReturnType<typeof sessionCreateResultSchema.parse>;
    try {
      if (retry) {
        if (!this.feed || this.feed.session.sessionId !== retry) throw new Error("wrong_session");
        const session = this.feed.session;
        const params = sessionPromptParamsSchema.parse({ ...wire, sessionId: retry });
        const result = sessionPromptResultSchema.parse(
          await connection.request("session.prompt", params, pending.clientActionId),
        );
        if (
          result.epochId !== connection.epochId ||
          result.sessionId !== retry ||
          result.turn.sessionId !== retry
        )
          throw new Error("wrong_session");
        if (!(await settle({ session }))) throw new Error("wrong_session");
        return session;
      }
      response = sessionCreateResultSchema.parse(
        await connection.request(
          "session.create",
          { ...wire, projectId: record.project.projectId },
          pending.clientActionId,
        ),
      );
    } catch (error) {
      // A transport failure does not imply rejection. Keep the original operation for reconciliation.
      if (error instanceof KotoTransportError) {
        const sessionId = error.details?.sessionId;
        const rejected = [
          "forbidden",
          "unauthorized",
          "invalid_request",
          "not_found",
          "conflict",
        ].includes(error.code);
        if (
          !retry &&
          typeof sessionId === "string" &&
          sessionId &&
          (rejected || error.code === "internal_error")
        ) {
          await settle({ failed: { ...pending, sessionId } });
        } else if (rejected) {
          await settle({ failed: pending });
        }
      }
      throw error;
    } finally {
      if (this.sending.get(pending.clientActionId) === connection)
        this.sending.delete(pending.clientActionId);
    }
    const session = response.session;
    if (
      response.epochId !== connection.epochId ||
      response.turn?.sessionId !== session.sessionId ||
      !matchesCreation(session, record.project, pending.input)
    )
      throw new Error("wrong_session");
    if (!(await settle({ session }))) throw new Error("wrong_session");
    return session;
  }
  private confirmed(
    record: LocalRecord,
    session: NonNullable<LocalRecord["session"]>,
  ): LocalRecord {
    // Text composed while awaiting the first receipt follows the newly confirmed session.
    const drafts = record.drafts?.map((draft) =>
      draft.value.projectId === record.project.projectId &&
      draft.rootPath === record.project.rootPath &&
      !draft.value.sessionId &&
      !record.session
        ? { ...draft, value: { ...draft.value, sessionId: session.sessionId } }
        : draft,
    );
    return { ...record, session, drafts, pending: undefined, failed: undefined };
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
    if (!pending || record.epochId !== connection.epochId || !this.listed(record))
      return "incomplete";
    const generation = this.generation;
    const current = () =>
      this.receiptCheck === check &&
      this.generation === generation &&
      this.connection === connection &&
      connection.connected &&
      this.record?.pending?.clientActionId === pending.clientActionId;
    // A failed read cannot authorize a retry or discard an unknown operation.
    const result = await findReceipt(connection, record.project, pending, current).catch(
      () => ({ status: "incomplete" }) as const,
    );
    if (!current()) return "incomplete";
    if (result.status !== "confirmed") {
      if (result.status === "missing" && this.sending.get(pending.clientActionId) !== connection)
        this.checkedPending = this.record?.pending;
      this.publish();
      return result.status;
    }
    const receipt = result.feed;
    const next = localRecordSchema.parse(this.confirmed(this.record ?? record, receipt.session));
    this.commit(next);
    this.record = next;
    this.checkedPending = undefined;
    this.feed = receipt;
    this.publish();
    return "confirmed";
  }
  async returnToDraft(projectId: string, pendingId: string) {
    const connection = this.online();
    const record = this.record;
    const pending = record?.pending;
    const manual = !!pendingId && this.manualReturnId() === pendingId;
    if (
      !pending ||
      record.project.projectId !== projectId ||
      !this.listed(record) ||
      (!manual && (pending !== this.checkedPending || pending.clientActionId !== pendingId))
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
    if (!keepSeparate)
      drafts.push({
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
    // An uncertain prompt already bound to a session can only be retried there.
    this.save({
      ...record,
      epochId: pending.sessionId ? record.epochId : connection.epochId,
      drafts: keepSeparate ? record.drafts : drafts,
      pending: undefined,
      failed: keepSeparate ? { ...pending, unconfirmed: true } : undefined,
    });
    if (pending.sessionId) await this.refreshSession();
  }
  async refreshSession(fullHistory = false) {
    if (this.record?.pending) {
      const outcome = await this.reconcile(this.online());
      if (outcome === "incomplete") throw Error("receipt_unavailable");
      if (outcome === "missing") return;
    }
    await this.subscribeSession(fullHistory, fullHistory);
  }
  private async subscribeSession(forceSnapshot: boolean, requestHistory = false) {
    const connection = this.online();
    const record = this.record;
    const session = this.feed?.session ?? this.savedHistory?.session ?? record?.session;
    const sessionId = session?.sessionId ?? record?.failed?.sessionId;
    if (!record || !sessionId) throw new Error("missing_session");
    if (!this.listed(record)) {
      this.detail = "failed";
      this.publish();
      return;
    }
    const reset = record.epochId !== connection.epochId;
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
      this.detail = "failed";
      const failedGeneration = this.generation;
      this.publish();
      if (retry)
        queueMicrotask(() => {
          if (
            this.generation === failedGeneration &&
            this.connection === connection &&
            connection.connected
          )
            void this.subscribeSession(retry === "snapshot");
        });
    };
    this.detail = "loading";
    this.publish();
    try {
      const stop = await connection.subscribe(
        sessionId,
        (frame) => {
          if (!current()) return;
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
            if (this.feed?.receive(frame)) this.publish();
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
  hubEnrollResponseSchema,
  parseKotoUri,
} from "@koto/protocol";
export { DualClient } from "./dual.ts";

export * from "./hub.ts";
export { FileLocalStorage, PrivateJsonFile } from "./storage.ts";
