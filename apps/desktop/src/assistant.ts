import { DispatchClient, type HubServices, MindClient, TaskClient } from "@koto/client-core";
import { extractInlineKotoReferenceUris } from "@koto/protocol";
import type { CollaborationIntent } from "./assistant-actions.ts";
import { attachmentError } from "./attachment-error.ts";
import type { AttachmentServices } from "./attachment-input.ts";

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
function operation(op: Snapshot["pending"]) {
  return op && { clientActionId: op.clientActionId, input: draft(op.input) };
}
export class AssistantDesktop {
  private readonly mind: MindClient;
  private readonly tasks: TaskClient;
  private readonly dispatch: DispatchClient;
  private readonly unsubscribe: (() => void)[];
  private services: HubServices | undefined;
  constructor(root: string, hubId: string, deviceId: string, changed: () => void) {
    this.mind = new MindClient(root, hubId, deviceId);
    this.tasks = new TaskClient(this.mind);
    this.dispatch = new DispatchClient(root);
    this.unsubscribe = [
      this.mind.subscribe(changed),
      this.tasks.subscribe(changed),
      this.dispatch.subscribe(changed),
    ];
  }
  connect(services: HubServices) {
    if (this.services === services) {
      const pending: Promise<unknown>[] = [];
      if (!this.mind.snapshot().connected) pending.push(this.mind.connect(services));
      if (!this.tasks.snapshot().connected) pending.push(this.tasks.connect(services));
      if (!this.dispatch.snapshot().connected) pending.push(this.dispatch.connect(services));
      if (pending.length > 0) void Promise.allSettled(pending);
      return;
    }
    this.services = services;
    void Promise.allSettled([
      this.mind.connect(services),
      this.tasks.connect(services),
      this.dispatch.connect(services),
    ]);
  }
  close() {
    for (const off of this.unsubscribe) off();
    this.mind.disconnect();
    this.tasks.disconnect();
    this.dispatch.disconnect();
    this.services = undefined;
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
  invalidate() {
    this.mind.invalidateUploads();
  }
  view() {
    const {
      connected,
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
    return {
      connected,
      busy,
      checked,
      status: session?.status,
      ...(session && { sessionId: session.sessionId }),
      draft: draft(input),
      pending: operation(pending),
      failed: operation(failed),
      pinnedFocus,
      groups,
      stream,
      unknown: unknown && {
        admissionId: unknown.admissionId,
        executionGeneration: unknown.executionGeneration,
      },
      tasks: this.tasks.snapshot(),
      dispatch: this.dispatch.snapshot(),
    };
  }
  async run(
    intent: CollaborationIntent,
    io: AttachmentServices,
    current: () => boolean,
    dropped?: readonly string[],
  ) {
    if (intent.kind === "task") return this.tasks.run(intent.action);
    if (intent.kind === "dispatch") return this.dispatch.run(intent.action);
    const a = intent.action;
    const mind = this.mind;
    switch (a.kind) {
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
        return mind.send();
      }
      case "interrupt":
        return mind.interrupt();
      case "retry":
        return mind.retry(a.id, a.confirmUnknown);
      case "discard":
        if (mind.snapshot().pending && !a.confirmUnknown) throw Error("unresolved_message");
        return mind.discard(a.id);
      case "resolveUnknown":
        return mind.resolveUnknown(a.admissionId, a.executionGeneration);
      case "reconcile":
        return mind.reconcile();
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
  if (message === "draft_changed") return "草稿已经变化，请核对后再发送。";
  if (message === "attachment_changed" || message === "unsafe_attachment_file")
    return "附件已失效，请重新选择文件。";
  const attachment = attachmentError(error);
  if (attachment) return attachment;
  if (message === "offline") return "Hub 已断开，请重新连接。";
  return "操作未完成，请检查连接与输入后重试。";
}
