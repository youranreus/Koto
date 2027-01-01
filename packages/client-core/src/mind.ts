import { randomUUID } from "node:crypto";
import {
  type MindApprovalRespondParams,
  type MindBindingStatus,
  type MindContextReferenceInput,
  type MindMessage,
  type MindSession,
  type MindSessionReceiptResult,
  type MindSessionSendResult,
  mindApprovalRespondResultSchema,
  mindBindingStatusSchema,
  mindMessageDeltaPayloadSchema,
  mindPromptResolveUnknownResultSchema,
  mindReasoningDeltaPayloadSchema,
  mindSendAccepted,
  mindSessionCreateResultSchema,
  mindSessionGetResultSchema,
  mindSessionInterruptResultSchema,
  mindSessionListResultSchema,
  mindSessionPinAddResultSchema,
  mindSessionPinRemoveResultSchema,
  mindSessionReceiptResultSchema,
  mindSessionSendResultSchema,
  mindToolProgressPayloadSchema,
  parseMindContextReferenceUri,
} from "@koto/protocol";
import { KotoTransportError } from "@koto/transport";
import type { AttachmentInput, AttachmentRef } from "./attachments.ts";
import type { HubServices } from "./hub-services.ts";
import { groupMindMessages, mindBubble } from "./mind-messages.ts";
import { emptyDraft, type MindDraft, type MindRecord, MindStore, outbound } from "./mind-record.ts";
import { wireAttachmentLinks } from "./record.ts";
import { answerSchema, prepareAnswer, type RuntimeAnswer, runtimeQuestions } from "./runtime.ts";
import { requiresConfirmation } from "./waiting.ts";

export { groupMindMessages, type MindBubble } from "./mind-messages.ts";
// Binding changes have no session event when a connector simply goes offline.
export function watchMindBinding(
  hub: HubServices,
  changed: (status: MindBindingStatus | undefined) => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let last: string | undefined;
  async function poll() {
    let next: MindBindingStatus | undefined;
    try {
      next = mindBindingStatusSchema.parse(await hub.request("mind.binding.get", {}));
    } catch {
      next = undefined;
    }
    if (stopped || !hub.connected) return;
    const key = JSON.stringify(next);
    if (next && key !== last) {
      last = key;
      changed(next);
    }
    if (!stopped) {
      timer = setTimeout(poll, 3000);
      timer.unref?.();
    }
  }
  void poll();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

export class MindClient {
  private readonly store: MindStore;
  private get session() {
    return this.store.state.session;
  }
  private get messages() {
    return this.store.state.messages;
  }
  private busy = false;
  private activeTurnId?: string | undefined;
  private generation = 0;
  private ready = false;
  private checked = false;
  private commit(patch: Partial<MindRecord>) {
    this.store.update(patch);
    this.publish();
  }
  private activeMessages: MindMessage[] = [];
  private optimisticUser:
    | {
        sessionId: string;
        priorMessageIds: ReadonlySet<string>;
        messageId?: string | undefined;
        turnId?: string | undefined;
        message: MindMessage;
        references: string[];
        attachments: { filename: string; sizeBytes: number; mimeType: string }[];
      }
    | undefined;
  private stream: { turnId?: string | undefined; text: string; reasoning: string } | undefined;
  private hub: HubServices | undefined;
  private listeners = new Set<() => void>();
  private off: (() => void)[] = [];
  private refreshing: Promise<void> | undefined;
  private dirty = false;
  private sessions: MindSession[] = [];
  private archive: { session: MindSession; messages: MindMessage[] } | undefined;
  private finding: Promise<void> | undefined;

  readonly hubId: string;
  readonly deviceId: string;
  constructor(directory: string, hubId: string, deviceId: string) {
    this.store = new MindStore(directory, hubId, deviceId);
    const { session, archives = [], archiveId } = this.store.state;
    this.sessions = [...(session ? [session] : []), ...archives.map((a) => a.session)];
    this.archive = archives.find((a) => a.session.sessionId === archiveId);
    this.hubId = hubId;
    this.deviceId = deviceId;
  }
  subscribe(listener: () => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  private receiptTimer?: ReturnType<typeof setTimeout> | undefined;
  private scheduleReceiptCheck() {
    const op = this.store.state.pending;
    if (!this.ready || !this.hub?.connected || !op || op.unsent || this.receiptTimer) return;
    const timer = setTimeout(async () => {
      if (this.store.state.pending?.clientActionId === op.clientActionId)
        await this.reconcile().catch(() => {});
      if (this.receiptTimer !== timer) return;
      this.receiptTimer = undefined;
      this.scheduleReceiptCheck();
    }, 5000);
    timer.unref?.();
    this.receiptTimer = timer;
  }
  private publish() {
    this.scheduleReceiptCheck();
    for (const listener of this.listeners) listener();
  }
  snapshot() {
    const { sources, archives: _archives, archiveId: _archiveId, ...state } = this.store.state;
    const byTurn = new Map(sources.map(({ turnId, uris }) => [turnId, uris]));
    // The live timeline replays earlier segments and requests from the same turn.
    // Once saved, history owns their latest state (including approval decisions).
    const savedIds = new Set(this.messages.map((m) => m.messageId));
    const timeline = this.activeMessages.filter((m) => !savedIds.has(m.messageId));
    const reply =
      timeline.length === 1 &&
      timeline[0]?.role === "assistant" &&
      !timeline[0]?.questionRequest &&
      timeline[0]?.status === "streaming"
        ? timeline[0]
        : undefined;
    const persisted = this.messages.map((m) =>
      mindBubble(m, m.role === "user" && m.turnId ? (byTurn.get(m.turnId) ?? []) : []),
    );
    const active = (reply ? [] : timeline).map((m) => mindBubble(m, []));
    const messages = [...persisted, ...active];
    if (this.optimisticUser && this.optimisticUser.sessionId === this.session?.sessionId) {
      let insertAt = 0;
      for (let i = 0; i < persisted.length; i++) {
        const item = persisted[i];
        if (item && this.optimisticUser.priorMessageIds.has(item.messageId)) insertAt = i + 1;
      }
      messages.splice(insertAt, 0, {
        ...mindBubble(this.optimisticUser.message, this.optimisticUser.references),
        attachments: this.optimisticUser.attachments,
      });
    }
    const visible = this.archive?.messages.map((m) => mindBubble(m, [])) ?? messages;
    return structuredClone({
      ...state,
      ...(!this.archive && this.activeTurnId && { activeTurnId: this.activeTurnId }),
      session: this.archive?.session ?? state.session,
      sessions: this.sessions.map(({ title, sessionId, createdAt }) => ({
        title,
        sessionId,
        createdAt,
      })),
      primaryId: state.session?.sessionId,
      messages: visible,
      connected: this.ready && !!this.hub?.connected,
      busy: this.busy,
      checked: this.checked,
      pinnedFocus: this.session?.pinnedFocus ?? [],
      groups: groupMindMessages(visible),
      stream: this.archive
        ? undefined
        : reply
          ? { turnId: reply.turnId, text: reply.text, reasoning: this.stream?.reasoning ?? "" }
          : timeline.length
            ? undefined
            : this.stream,
    });
  }
  private current(hub = this.hub) {
    if (!hub?.connected || hub !== this.hub) throw Error("offline");
    return hub;
  }
  disconnect() {
    clearTimeout(this.receiptTimer);
    this.receiptTimer = undefined;
    this.ready = false;
    this.checked = false;
    this.generation++;
    this.refreshing = undefined;
    this.hub = undefined;
    this.finding = undefined;
    for (const off of this.off.splice(0)) off();
    this.stream = undefined;
    this.activeMessages = [];
    this.activeTurnId = undefined;
    this.optimisticUser = undefined;
    this.publish();
  }
  async connect(hub: HubServices) {
    if (hub.hubId !== this.hubId || hub.deviceId !== this.deviceId || !hub.connected)
      throw Error("wrong_hub");
    this.disconnect();
    this.hub = hub;
    this.off.push(
      hub.onClose(() => {
        if (this.hub === hub) this.disconnect();
      }),
    );
    try {
      this.off.push(
        hub.onEvent((frame) => {
          if (
            this.hub !== hub ||
            this.session ||
            this.busy ||
            frame.event !== "mind.session.created"
          )
            return;
          void this.findPrimary(hub).catch(() => {
            if (this.hub === hub) this.disconnect();
          });
        }),
      );
      await this.findPrimary(hub);
      this.current(hub);
      this.ready = true;
      if (this.store.state.pending && !this.store.state.pending.unsent)
        await this.reconcile().catch(() => {});
      this.publish();
    } catch (error) {
      if (this.hub === hub) this.disconnect();
      throw error;
    }
  }
  private findPrimary(hub: HubServices) {
    if (this.finding) return this.finding;
    const finding = (async () => {
      const list = mindSessionListResultSchema.parse(await hub.request("mind.session.list", {}));
      this.current(hub);
      if (list.epochId !== hub.epochId) throw Error("wrong_hub");
      if (list.sessions.length) this.sessions = list.sessions;
      const primary = list.sessions[0];
      const existing = this.session
        ? list.sessions.find((s) => s.sessionId === this.session?.sessionId)
        : undefined;
      if (this.store.state.pending) {
        if (existing) {
          await this.open(hub, existing);
          return;
        }
        if (this.session && primary?.sessionId !== this.session.sessionId)
          throw Error("primary_changed");
      }
      if (primary) {
        await this.open(hub, primary);
      }
    })().finally(() => {
      if (this.finding === finding) this.finding = undefined;
    });
    this.finding = finding;
    return finding;
  }
  private historySelection = 0;
  async selectSession(sessionId: string) {
    const selection = ++this.historySelection;
    if (this.busy || this.store.state.pending) throw Error("unavailable");
    if (this.session?.sessionId === sessionId) {
      this.archive = undefined;
      this.commit({ archiveId: undefined });
      return;
    }
    if (!this.sessions.some((s) => s.sessionId === sessionId)) throw Error("wrong_session");
    const cached = this.store.state.archives?.find((a) => a.session.sessionId === sessionId);
    if (cached) {
      this.archive = cached;
      this.commit({ archiveId: sessionId });
      if (!this.hub?.connected) return;
    }
    const hub = this.current();
    const detail = mindSessionGetResultSchema.parse(
      await hub.request("mind.session.get", { sessionId }),
    );
    this.current(hub);
    if (
      detail.session.sessionId !== sessionId ||
      detail.messages.some((m) => m.sessionId !== sessionId)
    )
      throw Error("wrong_session");
    if (selection !== this.historySelection) return;
    this.archive = detail;
    const archives = [
      detail,
      ...(this.store.state.archives ?? []).filter((a) => a.session.sessionId !== sessionId),
    ].slice(0, 8);
    let bytes = 0;
    const bounded = archives.filter((a) => {
      const size = Buffer.byteLength(JSON.stringify(a));
      if (bytes + size > 8 * 1024 * 1024) return false;
      bytes += size;
      return true;
    });
    this.commit({ archives: bounded, archiveId: sessionId });
  }

  private async open(hub: HubServices, session: MindSession) {
    const id = session.sessionId;
    const off = await hub.subscribeMind(id, (frame) => {
      if (this.hub !== hub || frame.payload.sessionId !== id) return;
      const text = frame.event === "mind.message.delta";
      if (text || frame.event === "mind.tool.progress") {
        const payload = (
          text ? mindMessageDeltaPayloadSchema : mindToolProgressPayloadSchema
        ).safeParse(frame.payload);
        if (payload.success && payload.data.timeline) {
          this.activeMessages = payload.data.timeline;
          this.publish();
          return;
        }
      }
      if (!text && frame.event !== "mind.reasoning.delta") return;
      const parsed = (
        text ? mindMessageDeltaPayloadSchema : mindReasoningDeltaPayloadSchema
      ).safeParse(frame.payload);
      if (!parsed.success) return;
      const { turnId, delta } = parsed.data;
      if (!this.stream || this.stream.turnId !== turnId)
        this.stream = { turnId, text: "", reasoning: "" };
      this.stream[text ? "text" : "reasoning"] += delta;
      this.publish();
    });
    if (this.hub !== hub) {
      off();
      throw Error("offline");
    }
    this.off.push(off);
    if (this.session && session.sessionId !== this.session.sessionId) {
      this.archive = undefined;
      this.commit({ session, messages: [], sources: [], archives: [], archiveId: undefined });
    } else this.commit({ session });
    this.off.push(
      hub.onEvent((frame) => {
        if (this.hub !== hub) return;
        if (
          frame.event === "sync.resync_required" ||
          frame.event === "mind.approval.updated" ||
          frame.event === "mind.message.assistant" ||
          frame.event === "mind.message.user" ||
          frame.event.startsWith("mind.turn.") ||
          frame.event.startsWith("mind.session.")
        )
          void this.refresh().catch(() => {
            if (this.hub === hub) this.disconnect();
          });
      }),
    );
    await this.refresh();
  }
  async refresh() {
    const hub = this.current();
    const sessionId = this.session?.sessionId;
    if (!sessionId) return;
    if (this.refreshing) {
      this.dirty = true;
      return this.refreshing;
    }
    const refresh = (async () => {
      do {
        this.dirty = false;
        await this.readHistory(hub, sessionId);
      } while (this.hub === hub && this.dirty);
    })().finally(() => {
      if (this.refreshing === refresh) this.refreshing = undefined;
    });
    this.refreshing = refresh;
    return refresh;
  }
  private async readHistory(hub: HubServices, sessionId: string) {
    const before = this.activeMessages;
    const result = mindSessionGetResultSchema.parse(
      await hub.request("mind.session.get", { sessionId, limit: 500 }),
    );
    this.current(hub);

    if (
      result.session.sessionId !== sessionId ||
      result.messages.some((m) => m.sessionId !== sessionId)
    )
      throw Error("wrong_session");
    this.activeTurnId = result.session.status === "running" ? result.activeTurnId : undefined;
    if (this.questionAttempts.size) {
      const pending = new Set(
        [...result.messages, ...(result.activeMessages ?? [])].flatMap(
          ({ questionRequest: request }) =>
            request?.status === "pending"
              ? [JSON.stringify([sessionId, request.turnId, request.requestId])]
              : [],
        ),
      );
      for (const key of this.questionAttempts.keys()) {
        if (!pending.has(key)) this.questionAttempts.delete(key);
      }
    }
    if (before === this.activeMessages || result.session.status !== "running")
      this.activeMessages = result.activeMessages ?? [];
    this.store.update({
      session: { ...result.session, pinnedFocus: result.pinnedFocus ?? result.session.pinnedFocus },
      messages: Array.from(new Map(result.messages.map((m) => [m.messageId, m])).values()),
    });
    if (
      this.optimisticUser &&
      (this.optimisticUser.sessionId !== sessionId ||
        this.messages.some(
          (m) =>
            m.role === "user" &&
            (this.optimisticUser?.messageId
              ? m.messageId === this.optimisticUser.messageId
              : !this.optimisticUser?.priorMessageIds.has(m.messageId) ||
                (this.optimisticUser?.turnId !== undefined &&
                  m.turnId === this.optimisticUser.turnId)),
        ))
    )
      this.optimisticUser = undefined;
    if (
      result.session.status !== "running" ||
      this.messages.some(
        (m) => m.role === "assistant" && m.turnId && m.turnId === this.stream?.turnId,
      )
    )
      this.stream = undefined;
    this.publish();
  }
  private settle(
    operation: NonNullable<MindRecord["pending"]>,
    result: Pick<MindSessionSendResult, "status" | "turnId" | "messageId">,
    priorMessageIds?: ReadonlySet<string>,
  ) {
    if (result.status === "error") {
      this.optimisticUser = undefined;
      this.commit({ pending: undefined, failed: { ...operation, errorCode: "internal_error" } });
      return;
    }
    if (!mindSendAccepted(result.status)) {
      this.optimisticUser = undefined;
      return;
    }
    const uris = operation.input.references.map((ref) => ref.uri);
    const sources = this.store.state.sources;
    const sessionId = operation.sessionId ?? this.session?.sessionId;
    if (
      priorMessageIds &&
      sessionId &&
      !this.messages.some(
        (m) =>
          m.role === "user" &&
          (result.messageId
            ? m.messageId === result.messageId
            : !priorMessageIds.has(m.messageId) ||
              (result.turnId !== undefined && m.turnId === result.turnId)),
      )
    ) {
      this.optimisticUser = {
        sessionId,
        priorMessageIds,
        messageId: result.messageId,
        turnId: result.turnId,
        references: uris,
        attachments: operation.input.attachments.map((file) => ({
          filename: file.filename,
          sizeBytes: file.sizeBytes,
          mimeType: file.mimeType,
        })),
        message: {
          messageId: `pending:${operation.clientActionId}`,
          sessionId,
          role: "user",
          text: outbound(operation.input),
          status: "complete",
          ...(result.turnId !== undefined ? { turnId: result.turnId } : {}),
          createdAt: this.optimisticUser?.message.createdAt ?? new Date().toISOString(),
        },
      };
    } else {
      this.optimisticUser = undefined;
    }
    this.commit({
      pending: undefined,
      sources:
        result.turnId && uris.length
          ? [...sources.slice(-499), { turnId: result.turnId, uris }]
          : sources,
    });
  }
  async reconcile() {
    const pending = this.store.state.pending;
    if (!pending || pending.unsent || this.busy) throw Error("unresolved_message");
    const hub = this.current();
    const { sessionId, clientActionId } = pending;
    if (sessionId && this.session?.sessionId !== sessionId) throw Error("wrong_session");
    this.checked = false;
    let receipt: MindSessionReceiptResult | undefined;
    if (sessionId) {
      try {
        receipt = mindSessionReceiptResultSchema.parse(
          await hub.request("mind.session.receipt", { sessionId, clientActionId }),
        );
        if (receipt.sessionId !== sessionId || receipt.clientActionId !== clientActionId)
          throw Error("wrong_receipt");
        if (receipt.status && receipt.confirmed !== mindSendAccepted(receipt.status))
          throw Error("wrong_receipt");
      } catch (error) {
        // Older Hubs expose history without action IDs. Never infer delivery from matching text.
        if (!(error instanceof KotoTransportError && error.code === "not_found")) throw error;
      }
    }
    this.current(hub);
    if (this.store.state.pending?.clientActionId !== clientActionId) return;
    if (receipt?.status)
      this.settle(
        pending,
        { status: receipt.status, turnId: receipt.turnId },
        this.optimisticUser?.priorMessageIds,
      );
    if (this.store.state.pending) {
      this.checked = true;
      this.publish();
    }
  }
  private edit(patch: Partial<MindDraft>) {
    this.commit({ draft: { ...this.store.state.draft, ...patch } });
  }
  saveDraft(text: string) {
    this.edit({ text });
  }
  addReference(input: MindContextReferenceInput) {
    const uri = parseMindContextReferenceUri(input.uri).uri;
    const refs = this.store.state.draft.references;
    if (
      refs.some((ref) => ref.uri === uri) ||
      this.session?.pinnedFocus?.some((ref) => ref.uri === uri)
    )
      return;
    this.edit({ references: [...refs, { ...input, uri }] });
  }
  removeReference(uri: string) {
    this.edit({ references: this.store.state.draft.references.filter((ref) => ref.uri !== uri) });
  }
  private attach(refs: AttachmentRef[]) {
    try {
      this.edit({ attachments: [...this.store.state.draft.attachments, ...refs] });
    } catch (error) {
      this.store.attachments.releaseUnused(refs, this.store.state.draft.attachments);
      throw error;
    }
  }
  async draftImage(id: string) {
    const image = this.store.state.draft.attachments.find((file) => file.id === id);
    if (image) return this.store.attachments.previewImage(image);
  }
  async importFiles(paths: readonly string[], current: () => boolean) {
    const session = this.session?.sessionId;
    const valid = () =>
      current() && this.session?.sessionId === session && !this.store.state.pending;
    const refs = await this.store.attachments.importFiles([...new Set(paths)], valid);
    if (!valid()) {
      this.store.attachments.releaseUnused(refs, []);
      return;
    }
    this.attach(refs);
  }
  importBytes(input: AttachmentInput) {
    this.attach([this.store.attachments.importBytes(input)]);
  }
  removeAttachment(id: string) {
    this.edit({ attachments: this.store.state.draft.attachments.filter((ref) => ref.id !== id) });
  }
  private approvalAttempts = new Map<string, string>();
  async respond(input: MindApprovalRespondParams) {
    return this.exclusive(async (hub) => {
      const { sessionId, bindingId, turnId, requestId, decision } = input;
      const approval = this.messages.find(
        (m) =>
          m.approval?.requestId === requestId &&
          m.approval.turnId === turnId &&
          m.approval.bindingId === bindingId,
      )?.approval;
      if (
        this.archive ||
        this.session?.sessionId !== sessionId ||
        approval?.sessionId !== sessionId ||
        this.activeTurnId !== turnId ||
        approval.decision ||
        approval.status !== "pending" ||
        !approval.actionable ||
        !approval.choices.includes(decision) ||
        (approval.expiresAt && Date.parse(approval.expiresAt) <= Date.now())
      )
        throw Error("expired_approval");
      const key = JSON.stringify([approval.messageId, decision]);
      const actionId = this.approvalAttempts.get(key) ?? randomUUID();
      this.approvalAttempts.set(key, actionId);
      this.publish();
      try {
        const result = mindApprovalRespondResultSchema.parse(
          await hub.request("mind.approval.respond", { ...input }, actionId),
        );
        this.current(hub);
        if (result.approval.messageId !== approval.messageId)
          throw Error("invalid_approval_receipt");
        this.approvalAttempts.delete(key);
      } finally {
        if (this.hub === hub)
          await this.refresh().catch(() => {
            if (this.hub === hub) this.disconnect();
          });
      }
    });
  }
  private questionAttempts = new Map<string, { payload: string; actionId: string }>();
  async answerQuestion(input: RuntimeAnswer) {
    const answer = answerSchema.parse(input);
    const { sessionId, turnId, requestId, decision } = answer;
    const hub = this.current();
    const request = [...this.messages, ...this.activeMessages].find(
      (m) =>
        m.role === "assistant" &&
        m.sessionId === sessionId &&
        m.questionRequest?.turnId === turnId &&
        m.questionRequest.requestId === requestId,
    )?.questionRequest;
    if (
      sessionId !== this.session?.sessionId ||
      request?.sessionId !== sessionId ||
      request.kind !== "elicitation" ||
      request.status !== "pending" ||
      !runtimeQuestions(request)?.length ||
      (decision === "decline" && request.requestedSchema?.dismissible !== true)
    )
      throw Error("expired_question");
    const prepared = prepareAnswer(request, answer);
    const responsePayload = "responsePayload" in prepared ? prepared.responsePayload : {};
    const questionResponse = { requestId, decision, responsePayload };
    const payload = JSON.stringify(questionResponse);
    const key = JSON.stringify([sessionId, turnId, requestId]);
    const prior = this.questionAttempts.get(key);
    const actionId = prior?.payload === payload ? prior.actionId : randomUUID();
    this.questionAttempts.set(key, { payload, actionId });
    try {
      const result = mindSessionSendResultSchema.parse(
        await hub.request(
          "mind.session.send",
          {
            sessionId,
            text: decision === "decline" ? "跳过提问" : "提交回答",
            questionResponse,
          },
          actionId,
        ),
      );
      this.current(hub);
      if (result.sessionId !== sessionId || !mindSendAccepted(result.status))
        throw Error("invalid_question_receipt");
      this.questionAttempts.delete(key);
    } finally {
      if (this.hub === hub) await this.refresh().catch(() => {});
    }
  }
  historyBytes(clear = false) {
    if (clear) {
      this.historySelection++;
      this.archive = undefined;
      this.commit({ messages: [], sources: [], archives: [], archiveId: undefined });
      return 0;
    }
    const { messages, sources, archives } = this.store.file.load() ?? this.store.state;
    return messages.length || sources.length || archives?.length
      ? Buffer.byteLength(JSON.stringify({ messages, sources, archives }))
      : 0;
  }
  queueMessage(bindingId: string) {
    const { draft, pending, failed, session } = this.store.state;
    if (
      !bindingId ||
      !session ||
      this.archive ||
      pending ||
      failed ||
      this.busy ||
      session.unknownTurn ||
      session.status === "unknown_turn"
    )
      throw Error("unavailable");
    outbound(draft);
    this.commit({
      pending: {
        clientActionId: randomUUID(),
        input: draft,
        sessionId: session.sessionId,
        unsent: { bindingId, at: Date.now() },
      },
      draft: emptyDraft(),
    });
  }
  async resumeMessage(bindingId: string, sessionId: string) {
    const { pending } = this.store.state;
    if (
      !pending?.unsent ||
      this.busy ||
      !this.ready ||
      pending.unsent.bindingId !== bindingId ||
      pending.sessionId !== sessionId ||
      this.session?.sessionId !== sessionId ||
      this.session.status === "running"
    )
      return;
    if (requiresConfirmation(pending.unsent.at, Date.now())) return;
    await this.submit(pending.input, true, pending.clientActionId);
  }
  async send(targetTurnId?: string) {
    const { draft, pending, failed } = this.store.state;
    if (pending || failed) throw Error("unresolved_message");
    return this.submit(draft, false, undefined, targetTurnId);
  }
  async retry(clientActionId: string, confirmUnknown = false) {
    const { pending, failed } = this.store.state;
    const target = failed ?? pending;
    if (
      !target ||
      clientActionId !== target.clientActionId ||
      (pending && (!confirmUnknown || !this.checked))
    )
      throw Error("unresolved_message");
    if (target.sessionId && target.sessionId !== this.session?.sessionId)
      throw Error("wrong_session");
    if (pending) {
      const hub = this.current();
      const generation = this.generation;
      await this.reconcile();
      this.current(hub);
      if (generation !== this.generation) throw Error("wrong_session");
      if (!this.store.state.pending) return;
      if (!this.checked || this.store.state.pending.clientActionId !== clientActionId)
        throw Error("unresolved_message");
    }
    return this.submit(target.input, true, pending?.clientActionId, target.targetTurnId);
  }
  discard(clientActionId: string) {
    const { pending, failed } = this.store.state;
    if (
      this.busy ||
      (pending ?? failed)?.clientActionId !== clientActionId ||
      (pending && !this.checked)
    )
      throw Error("unresolved_message");
    this.commit({ pending: undefined, failed: undefined });
  }
  editFailed(clientActionId: string, confirmUnknown = false) {
    const { draft, pending, failed } = this.store.state;
    const target = pending ?? failed;
    if (
      this.busy ||
      target?.clientActionId !== clientActionId ||
      (pending && !pending.unsent && !this.checked && !confirmUnknown)
    )
      throw Error("unresolved_message");
    if (draft.text.trim() || draft.references.length || draft.attachments.length)
      throw Error("draft_in_use");
    this.commit({ pending: undefined, failed: undefined, draft: target.input });
  }
  private async exclusive<T>(fn: (hub: HubServices) => Promise<T>) {
    const hub = this.current();
    if (this.busy || !this.ready) throw Error("unavailable");
    this.busy = true;
    try {
      return await fn(hub);
    } finally {
      this.busy = false;
      this.publish();
    }
  }
  private async ensureSession(hub: HubServices) {
    if (this.finding || !this.session) await this.findPrimary(hub);
    this.current(hub);
    if (!this.session) {
      const result = mindSessionCreateResultSchema.parse(
        await hub.request("mind.session.create", {}, randomUUID()),
      );
      this.current(hub);
      await this.open(hub, result.session);
    }
    this.current(hub);
    const session = this.session;
    if (!session || session.unknownTurn || session.status === "unknown_turn")
      throw Error("unavailable");
    return session.sessionId;
  }
  invalidateUploads() {
    this.generation++;
  }
  private async submit(input: MindDraft, retry: boolean, queuedId?: string, targetTurnId?: string) {
    if (
      targetTurnId &&
      (this.activeTurnId !== targetTurnId ||
        input.attachments.length ||
        input.references.length ||
        input.text.trim().startsWith("/"))
    )
      throw Error("invalid_steer");
    if (this.archive || this.session?.unknownTurn || this.session?.status === "unknown_turn")
      throw Error("unavailable");
    const text = outbound(input);
    return this.exclusive(async (hub) => {
      const generation = this.generation;
      const operation = {
        clientActionId: queuedId ?? randomUUID(),
        ...(targetTurnId && { targetTurnId }),
        input,
        sessionId: this.session?.sessionId,
      };
      const waiting = queuedId ? this.store.state.pending?.unsent : undefined;
      this.checked = false;
      if (!waiting)
        this.commit({
          pending: operation,
          failed: undefined,
          ...(retry ? {} : { draft: emptyDraft() }),
        });
      let sent = false;
      try {
        const sessionId = await this.ensureSession(hub);
        const priorMessageIds = new Set(this.messages.map((m) => m.messageId));
        operation.sessionId = sessionId;
        this.optimisticUser = {
          sessionId,
          priorMessageIds,
          references: input.references.map((ref) => ref.uri),
          attachments: input.attachments.map((file) => ({
            filename: file.filename,
            sizeBytes: file.sizeBytes,
            mimeType: file.mimeType,
          })),
          message: {
            messageId: `pending:${operation.clientActionId}`,
            sessionId,
            role: "user",
            text,
            status: "complete",
            createdAt: new Date().toISOString(),
          },
        };
        if (!waiting) this.commit({ pending: operation });
        const valid = () =>
          this.hub === hub &&
          this.generation === generation &&
          this.session?.sessionId === sessionId;
        const ids = await this.store.attachments.upload(hub, input.attachments, valid);
        if (!valid()) throw Error("invalid_upload_target");
        if (waiting) {
          if (requiresConfirmation(waiting.at, Date.now())) {
            this.optimisticUser = undefined;
            return;
          }
          this.commit({ pending: operation });
        }
        sent = true;
        const result = mindSessionSendResultSchema.parse(
          await hub.request(
            "mind.session.send",
            {
              sessionId,
              ...(targetTurnId && { mode: "steer", targetTurnId }),
              text: wireAttachmentLinks(text, input.attachments, ids),
              ...(ids.length ? { attachmentIds: ids } : {}),
              ...(input.references.length ? { references: input.references } : {}),
            },
            operation.clientActionId,
          ),
        );
        this.current(hub);
        if (result.sessionId !== sessionId) throw Error("wrong_session");
        this.settle(operation, result, priorMessageIds);
      } catch (error) {
        this.optimisticUser = undefined;
        if (waiting && !sent) throw error;
        if (
          this.hub === hub &&
          (!sent ||
            (error instanceof KotoTransportError &&
              ["forbidden", "unauthorized", "invalid_request", "not_found", "conflict"].includes(
                error.code,
              )))
        )
          this.commit({
            pending: undefined,
            failed: {
              ...operation,
              ...(error instanceof KotoTransportError ? { errorCode: error.code } : {}),
            },
          });
        else this.publish();
        throw error;
      }
      await this.refresh();
    });
  }
  async resolveUnknown(admissionId: string, executionGeneration: number) {
    return this.exclusive(async (hub) => {
      const turn = this.session?.unknownTurn;
      if (
        !turn ||
        turn.sessionId !== this.session?.sessionId ||
        turn.admissionId !== admissionId ||
        turn.executionGeneration !== executionGeneration
      )
        throw Error("wrong_turn");
      const result = mindPromptResolveUnknownResultSchema.parse(
        await hub.request(
          "mind.prompt.resolve_unknown",
          { sessionId: turn.sessionId, admissionId, executionGeneration },
          randomUUID(),
        ),
      );
      this.current(hub);
      if (
        result.sessionId !== turn.sessionId ||
        result.admissionId !== admissionId ||
        result.executionGeneration !== executionGeneration ||
        result.status !== "terminal"
      )
        throw Error("unconfirmed_turn");
      await this.refresh();
    });
  }
  async interrupt() {
    return this.exclusive(async (hub) => {
      const sessionId = this.session?.sessionId;
      if (!sessionId || (!this.stream && this.session?.status !== "running"))
        throw Error("not_running");
      const result = mindSessionInterruptResultSchema.parse(
        await hub.request("mind.session.interrupt", { sessionId }, randomUUID()),
      );
      this.current(hub);
      if (
        result.sessionId !== sessionId ||
        (!result.interrupted && result.status !== "interrupting")
      )
        throw Error("not_running");
      await this.refresh();
    });
  }
  pin(input: MindContextReferenceInput) {
    const uri = parseMindContextReferenceUri(input.uri).uri;
    return this.exclusive(async (hub) => {
      const sessionId = await this.ensureSession(hub);
      if (!this.session?.pinnedFocus?.some((ref) => ref.uri === uri)) {
        const result = mindSessionPinAddResultSchema.parse(
          await hub.request(
            "mind.session.pin.add",
            { sessionId, uri, ...(input.label ? { label: input.label } : {}) },
            randomUUID(),
          ),
        );
        this.current(hub);
        if (result.sessionId !== sessionId || result.epochId !== hub.epochId)
          throw Error("wrong_session");
      }
      this.removeReference(uri);
      await this.refresh();
    });
  }
  unpin(value: string) {
    const uri = parseMindContextReferenceUri(value).uri;
    return this.exclusive(async (hub) => {
      const sessionId = this.session?.sessionId;
      if (!sessionId) throw Error("wrong_session");
      const result = mindSessionPinRemoveResultSchema.parse(
        await hub.request("mind.session.pin.remove", { sessionId, uri }, randomUUID()),
      );
      this.current(hub);
      if (result.sessionId !== sessionId || result.epochId !== hub.epochId)
        throw Error("wrong_session");
      await this.refresh();
    });
  }
}
