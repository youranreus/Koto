import { randomUUID } from "node:crypto";
import {
  DispatchClient,
  type HubServices,
  MindClient,
  PrivateJsonFile,
  TaskClient,
  watchMindBinding,
} from "@koto/client-core";
import {
  extractInlineKotoReferenceUris,
  type MindBindingStatus,
  type MindSkill,
  mindBindingStatusSchema,
  mindSkillListResultSchema,
  parseMindCommand,
} from "@koto/protocol";
import type { CollaborationIntent } from "./assistant-actions.ts";
import { DraftThumbnail } from "./attachment-display.ts";
import { attachmentError } from "./attachment-error.ts";
import type { AttachmentServices } from "./attachment-input.ts";
import { card, questionHistory } from "./local.ts";

type Snapshot = ReturnType<MindClient["snapshot"]>;
function draft(input: Snapshot["draft"]) {
  return {
    text: input.text,
    references: input.references,
    attachments: input.attachments.map(({ id, filename, sizeBytes }) => ({
      id,
      filename,
      sizeBytes,
    })),
  };
}
function describeMindSendFailure(errorCode?: string): string {
  switch (errorCode) {
    case "forbidden":
      return "权限不足，无法发送此消息";
    case "unauthorized":
      return "配对状态已失效，请检查 Hub 连接";
    case "not_found":
      return "未找到对应会话，请退回编辑后重试";
    case "conflict":
      return "当前状态已变更，请重试";
    case "invalid_request":
      return "消息内容或附件无效，请检查后重试";
    default:
      return "发送失败，请重试";
  }
}
function operation(op: Snapshot["pending"], includeFailureMessage = false) {
  return (
    op && {
      clientActionId: op.clientActionId,
      input: draft(op.input),
      ...(op.unsent ? { waiting: true } : {}),
      ...(includeFailureMessage ? { errorMessage: describeMindSendFailure(op.errorCode) } : {}),
    }
  );
}
function describeMindConnectionError(error: unknown): string {
  if (error && typeof error === "object") {
    const code = "code" in error && typeof error.code === "string" ? error.code : "";
    const retryable = "retryable" in error && error.retryable === true;
    if (code === "timeout") return "连接助理服务超时，正在自动重试。";
    if (code === "unauthorized" || code === "forbidden")
      return "助理服务鉴权失败，请检查 Hub 配对状态。";
    if (code === "not_found") return "Hub 上的助理服务未就绪，正在自动重试。";
    if (code === "unavailable" || retryable) return "Hub 上的助理服务暂时不可用，正在自动重试。";
    if (code) return "助理服务连接异常，正在自动重试。";
  }
  const message = error instanceof Error ? error.message : "";
  if (message === "wrong_hub") return "Hub 会话状态已变更，正在重新同步。";
  if (message === "primary_changed") return "助理主会话已切换，正在重新同步。";
  if (/timeout/i.test(message)) return "连接助理服务超时，正在自动重试。";
  return "助理连接未就绪，正在自动重试。";
}

export class AssistantDesktop {
  private readonly profile: PrivateJsonFile<MindBindingStatus>;
  private confirmed = false;
  private binding: MindBindingStatus | undefined;
  private readonly mind: MindClient;
  private readonly tasks: TaskClient;
  private readonly dispatch: DispatchClient;
  private readonly unsubscribe: (() => void)[];
  private readonly changed: () => void;
  private services: HubServices | undefined;
  private stopBinding?: (() => void) | undefined;
  private offServices: (() => void) | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private retryDelay = 1000;
  private connecting: Promise<unknown> | undefined;
  private connectionError: string | undefined;
  constructor(root: string, hubId: string, deviceId: string, changed: () => void) {
    this.profile = new PrivateJsonFile(root, "binding.json", (value) =>
      mindBindingStatusSchema.parse(value),
    );
    try {
      const cached = this.profile.load();
      if (cached?.bindingId) this.binding = { ...cached, status: "offline" };
    } catch {
      /* A bad profile must not block loading saved conversations. */
    }
    this.mind = new MindClient(root, hubId, deviceId);
    this.tasks = new TaskClient(this.mind);
    this.dispatch = new DispatchClient(root);
    this.changed = changed;
    const notify = () => {
      if (this.mind.snapshot().connected) this.connectionError = undefined;
      this.syncRetry();
      this.resumeMessage();
      changed();
    };
    this.unsubscribe = [
      this.mind.subscribe(notify),
      this.tasks.subscribe(notify),
      this.dispatch.subscribe(notify),
    ];
  }
  private hasDisconnectedClient() {
    return (
      !this.mind.snapshot().connected ||
      (this.binding?.capabilities.includes("kanban") && !this.tasks.snapshot().connected) ||
      !this.dispatch.snapshot().connected
    );
  }
  private clearRetry() {
    clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }
  private scheduleRetry(services: HubServices) {
    if (this.retryTimer || this.services !== services || !services.connected) return;
    const delay = this.retryDelay;
    this.retryDelay = Math.min(30000, this.retryDelay * 2);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      if (this.services !== services || !services.connected || !this.hasDisconnectedClient())
        return;
      this.connect(services);
    }, delay);
    this.retryTimer.unref?.();
  }
  private syncRetry() {
    const services = this.services;
    if (!services?.connected) {
      this.clearRetry();
      return;
    }
    if (!this.hasDisconnectedClient()) {
      this.retryDelay = 1000;
      this.clearRetry();
      return;
    }
    if (!this.connecting && !this.retryTimer) {
      this.scheduleRetry(services);
    }
  }
  private connectPending(services: HubServices) {
    this.clearRetry();
    const pending: Promise<unknown>[] = [];
    if (!this.mind.snapshot().connected) {
      pending.push(
        this.mind.connect(services).catch((error) => {
          console.warn("[AssistantDesktop] mind connect failed:", error);
          if (this.services === services && services.connected) {
            const nextError = describeMindConnectionError(error);
            if (this.connectionError !== nextError) {
              this.connectionError = nextError;
              this.changed();
            }
          }
          throw error;
        }),
      );
    }
    if (this.binding?.capabilities.includes("kanban") && !this.tasks.snapshot().connected)
      pending.push(this.tasks.connect(services));
    if (!this.dispatch.snapshot().connected) pending.push(this.dispatch.connect(services));
    if (pending.length === 0) {
      this.retryDelay = 1000;
      return;
    }
    const task = Promise.allSettled(pending).finally(() => {
      if (this.connecting === task) this.connecting = undefined;
      if (this.services === services) this.syncRetry();
    });
    this.connecting = task;
  }
  connect(services: HubServices) {
    if (this.services === services) {
      if (this.connecting || !services.connected) return;
      this.connectPending(services);
      return;
    }
    this.clearRetry();
    this.offServices?.();
    this.offServices = undefined;
    this.retryDelay = 1000;
    this.connecting = undefined;
    this.connectionError = undefined;
    this.services = services;
    this.confirmed = false;

    const off = services.onClose(() => {
      if (this.services !== services) return;
      this.stopBinding?.();
      this.clearRetry();
    });
    this.watchBinding(services);
    this.offServices = () => {
      off();
      this.stopBinding?.();
      this.stopBinding = undefined;
    };
    this.connectPending(services);
  }
  private watchBinding(services: HubServices) {
    this.stopBinding = watchMindBinding(services, (binding) => {
      if (this.services === services) this.applyBinding(binding);
    });
  }
  bindingUpdated(services: HubServices, binding: MindBindingStatus) {
    if (this.services !== services || !services.connected) return;
    // Discard reads started before the write and reset the poller's change detection.
    this.stopBinding?.();
    this.applyBinding(binding);
    this.watchBinding(services);
  }
  private resumeMessage() {
    const binding = this.binding;
    if (
      this.confirmed &&
      this.services?.connected &&
      binding?.bindingId &&
      binding.sessionId &&
      binding.status === "online"
    )
      void this.mind.resumeMessage(binding.bindingId, binding.sessionId).catch(() => {});
  }
  private applyBinding(binding: MindBindingStatus | undefined) {
    this.confirmed = true;
    const switched = binding?.bindingId !== this.binding?.bindingId;
    if (switched || binding?.status !== "online") this.skills = undefined;
    this.binding = binding;
    if (binding) {
      try {
        this.profile.save(binding);
      } catch {
        /* Still show the live binding. */
      }
    }
    if (switched || !binding?.capabilities.includes("kanban")) this.tasks.disconnect();
    if (
      binding &&
      this.mind.snapshot().connected &&
      binding.sessionId !== this.mind.snapshot().primaryId &&
      (binding.bindingId || switched)
    )
      this.mind.disconnect();
    this.syncRetry();
    this.resumeMessage();
    this.changed();
  }
  private readonly draftThumbnail = new DraftThumbnail();
  close() {
    this.draftThumbnail.clear();
    this.clearRetry();
    this.offServices?.();
    this.offServices = undefined;
    this.connecting = undefined;
    this.connectionError = undefined;
    this.services = undefined;
    for (const off of this.unsubscribe) off();
    this.mind.disconnect();
    this.tasks.disconnect();
    this.dispatch.disconnect();
  }
  async attachment(sessionId: string, id: string, save: boolean) {
    const services = this.services;
    const current = () => {
      const state = this.mind.snapshot();
      if (state.session?.sessionId !== sessionId || services !== this.services || !state.connected)
        throw Error("wrong_session");
      const file = state.messages
        .filter((m) => m.role === "user")
        .flatMap((m) => m.attachments)
        .find((f) => f.attachmentId === id);
      if (!file) throw Error("missing_image");
      return file.filename;
    };
    const filename = current();
    if (!services?.readMindAttachment) throw Error("image_unavailable");
    const uri = await services.readMindAttachment(id, save);
    current();
    return { filename, uri };
  }
  historyBytes(clear: boolean) {
    return this.mind.historyBytes(clear);
  }
  invalidate() {
    this.mind.invalidateUploads();
  }
  private skills?: MindSkill[] | undefined;
  private async discoverSkills() {
    const services = this.services;
    const sessionId = this.binding?.sessionId;
    if (
      !services ||
      !sessionId ||
      !this.binding?.capabilities.includes("skills") ||
      !this.view().connected
    )
      throw Error("offline");
    const result = mindSkillListResultSchema.parse(
      await services.request("mind.skill.list", { sessionId }),
    );
    if (
      services !== this.services ||
      sessionId !== this.binding?.sessionId ||
      !this.view().connected
    )
      throw Error("offline");
    this.skills = result.skills;
    return result.skills;
  }
  private thumbnail(input: Snapshot["draft"]): { draftThumbnail?: string } {
    const draftThumbnail = this.draftThumbnail.read(input.attachments, this.mind, this.changed);
    return draftThumbnail ? { draftThumbnail } : {};
  }
  view() {
    const {
      connected,
      activeTurnId,
      sessions,
      busy,
      checked,
      session,
      draft: input,
      pending,
      failed,
      pinnedFocus,
      groups,
      stream,
    } = this.mind.snapshot();
    const unknown = session?.unknownTurn;
    const history: Record<string, string> = Object.create(null);
    const questions = groups.flatMap((group) =>
      group.messages.flatMap((message) => {
        const request = message.questionRequest;
        if (
          message.role !== "assistant" ||
          !request ||
          request.sessionId !== session?.sessionId ||
          request.kind !== "elicitation"
        )
          return [];
        if (request.status !== "pending") {
          const text = questionHistory(request);
          if (text) history[message.messageId] = text;
          return [];
        }
        const item = card({ ...request, toolCall: undefined });
        return item.kind === "elicitation" && item.questions?.length ? [item] : [];
      }),
    );
    return {
      connected:
        this.confirmed &&
        connected &&
        this.binding?.status === "online" &&
        this.binding.sessionId === session?.sessionId,
      ...(this.binding && { binding: this.binding }),
      ...(activeTurnId && { activeTurnId }),
      ...(this.skills && { skills: this.skills }),
      ...(sessions.length > 1 && { sessions }),
      busy,
      checked,
      ...(this.connectionError && !connected ? { connectionError: this.connectionError } : {}),
      ...(questions.length && { questions }),
      ...(Object.keys(history).length && { questionHistory: history }),
      status: session?.status,
      ...(session && { sessionId: session.sessionId }),
      ...this.thumbnail(input),
      draft: draft(input),
      pending: operation(pending),
      failed: operation(failed, true),
      pinnedFocus,
      groups: groups.map((group) => ({
        ...group,
        messages: group.messages.map(({ questionRequest: _request, ...message }) => message),
      })),
      stream,
      unknown: unknown && {
        admissionId: unknown.admissionId,
        executionGeneration: unknown.executionGeneration,
      },
      tasks: { ...this.tasks.snapshot(), ...(this.binding && { readOnly: true }) },
      dispatch: this.dispatch.snapshot(),
    };
  }
  async run(
    intent: CollaborationIntent,
    io: AttachmentServices,
    current: () => boolean,
    dropped?: readonly string[],
  ) {
    if (intent.kind === "task") {
      if (intent.action.kind === "attach" && this.binding?.sessionId) {
        await this.mind.selectSession(this.binding.sessionId);
        await this.services?.request(
          "kanban.task.open_mind_session",
          { taskId: intent.action.taskId, mindSessionId: this.binding.sessionId },
          randomUUID(),
        );
      }
      return this.tasks.run(intent.action);
    }
    if (intent.kind === "dispatch") return this.dispatch.run(intent.action);
    const a = intent.action;
    const mind = this.mind;
    if (["retry", "interrupt", "answerQuestion"].includes(a.kind) && !this.view().connected)
      throw Error("offline");
    switch (a.kind) {
      case "skills":
        await this.discoverSkills();
        return;
      case "approve":
        if (!this.view().connected || a.input.bindingId !== this.binding?.bindingId)
          throw Error("expired_approval");
        return mind.respond(a.input);
      case "selectSession":
        return mind.selectSession(a.id);
      case "answerQuestion":
        return mind.answerQuestion(a.answer);
      case "refresh": {
        const services = this.services;
        if (!services?.connected) throw Error("offline");
        if (mind.snapshot().connected) await mind.refresh();
        else await mind.connect(services);
        return;
      }
      case "draft":
        return mind.saveDraft(a.text);
      case "send": {
        const { text, attachments, references } = mind.snapshot().draft;
        if (
          a.targetTurnId &&
          (!this.view().connected || !this.binding?.capabilities.includes("steer"))
        )
          throw Error("invalid_steer");
        if (text.trim().startsWith("/")) {
          const command = parseMindCommand(text);
          if (
            !command ||
            attachments.length ||
            extractInlineKotoReferenceUris(text).length ||
            references.length ||
            !this.view().connected ||
            (command.name === "skill"
              ? !this.binding?.capabilities.includes("skills")
              : !this.binding?.capabilities.includes("commands"))
          )
            throw Error("invalid_command");
          if (
            command.name === "skill" &&
            !(await this.discoverSkills()).some((s) => s.name === command.skill)
          )
            throw Error("invalid_command");
          const currentDraft = mind.snapshot().draft;
          if (
            currentDraft.text !== text ||
            currentDraft.attachments.length ||
            currentDraft.references.length
          )
            throw Error("draft_changed");
        }
        const inlineUris = extractInlineKotoReferenceUris(text);
        const mergedRefs = Array.from(
          new Set([...inlineUris, ...references.map((item) => item.uri)]),
        );
        const sameStoredRefs =
          references.length === a.references.length &&
          references.every((item, i) => item.uri === a.references[i]);
        const sameMergedRefs =
          mergedRefs.length === a.references.length &&
          mergedRefs.every((uri, i) => uri === a.references[i]);
        if (
          text !== a.text ||
          attachments.length !== a.attachmentIds.length ||
          attachments.some((file, i) => file.id !== a.attachmentIds[i]) ||
          (!sameStoredRefs && !sameMergedRefs)
        )
          throw Error("draft_changed");
        for (const uri of inlineUris) {
          try {
            mind.addReference({ uri });
          } catch {
            // Keep inline mention text intact if URI is invalid or exceeds reference cap.
          }
        }
        if (!this.view().connected) {
          if (!this.binding?.bindingId || this.binding.sessionId !== mind.snapshot().primaryId)
            throw Error("offline");
          return mind.queueMessage(this.binding.bindingId);
        }
        return mind.send(a.targetTurnId);
      }
      case "interrupt":
        return mind.interrupt();
      case "retry":
        return mind.retry(a.id, a.confirmUnknown);
      case "discard":
        if (mind.snapshot().pending && !a.confirmUnknown) throw Error("unresolved_message");
        return mind.discard(a.id);
      case "editFailed":
        if (mind.snapshot().pending && !mind.snapshot().pending?.unsent && !a.confirmUnknown)
          throw Error("unresolved_message");
        return mind.editFailed(a.id, a.confirmUnknown);
      case "resolveUnknown":
        return mind.resolveUnknown(a.admissionId, a.executionGeneration);
      case "reconcile":
        if (a.id && a.id !== mind.snapshot().pending?.clientActionId) return;
        return mind.reconcile().catch(() => {});
      case "pin": {
        const input = mind.snapshot().draft.references.find((r) => r.uri === a.uri);
        return mind.pin(input ?? { uri: a.uri });
      }
      case "unpin":
        return mind.unpin(a.uri);
      case "addReference":
        return mind.addReference({ uri: a.uri });
      case "removeReference":
        return mind.removeReference(a.uri);
      case "removeAttachment":
        return mind.removeAttachment(a.id);
      case "pasteText":
        mind.importBytes({
          filename: "粘贴的文本.txt",
          mimeType: "text/plain",
          source: "paste_text",
          bytes: Buffer.from(a.text),
        });
        return;
      case "attachFile":
      case "pasteAttachment": {
        const file =
          dropped === undefined ? await io.attachment?.(a.kind, current) : { paths: dropped };
        if (!file || !current()) return;
        if ("paths" in file) await mind.importFiles(file.paths, current);
        else mind.importBytes(file);
        return;
      }
    }
  }
}
export function assistantFailure(error: unknown) {
  const message = error instanceof Error ? error.message : "";
  if (message === "invalid_command")
    return "无法发送这条指令。请在联网后输入 / 查看可用指令，只发送文字。";
  if (message === "invalid_steer") return "无法补充到原任务，请核对任务状态和消息内容。";
  if (message === "expired_approval") return "这项请求已失效或已由其他设备处理。";
  if (message === "draft_changed") return "草稿已经变化，请核对后再发送。";
  if (message === "draft_in_use") return "已有新草稿，无法覆盖。请先清空输入框后再退回编辑。";
  if (message === "attachment_changed" || message === "unsafe_attachment_file")
    return "附件已失效，请重新选择文件。";
  const attachment = attachmentError(error);
  if (attachment) return attachment;
  if (message === "offline") return "Hub 已断开，请重新连接。";
  return "操作未完成，请检查连接与输入后重试。";
}
