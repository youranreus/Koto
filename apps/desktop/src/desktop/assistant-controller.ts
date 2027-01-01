import type { HandoffSourceSummary } from "@koto/protocol";
import type { Device, View } from "../access.ts";
import type { AssistantMessage, AssistantWaitingVariant } from "../design/assistant-bubble.ts";
import { toolForHarnessId } from "../design/harness-meta.tsx";
import { snapshotRef } from "../snapshot-ref.ts";

import type { HandoffLineageTarget } from "./dev-env-controls.tsx";

type AssistantData = NonNullable<View["assistant"]>;
type DispatchLink = AssistantData["dispatch"]["links"][number];

export type MergedHandoffEntry = HandoffLineageTarget;

export type CollaborationRoute =
  | { kind: "machine"; machineId: string }
  | { kind: "project"; machineId: string; projectId: string }
  | { kind: "session"; machineId: string; projectId: string; sessionId: string }
  | { kind: "kanban"; uri: string };

export interface CollaborationSource {
  readonly uri: string;
  readonly title: string;
  readonly route: CollaborationRoute;
  readonly aliases?: readonly string[];
}

export interface AssistantSidebarSummary {
  readonly paired: boolean;
  readonly online: boolean;
  readonly pendingProposals: number;
  readonly globalLocked: boolean;
  readonly running: boolean;
  readonly attention: boolean;
}

export function computeDeviceFooter({
  machines = [],
  connectingLocal,
  recovery,
}: Pick<View, "machines" | "connectingLocal" | "recovery">) {
  if (recovery === "retrying") return { status: "connecting", label: "正在恢复 Hub 连接" } as const;
  if (recovery === "unreachable")
    return { status: "offline", label: "无法连接 Hub，查看重试选项" } as const;
  const connected = machines.filter(
    (machine) =>
      machine.presence === "online" ||
      (machine.presence === "disconnected"
        ? machine.hubPresence === "online"
        : !machine.presence && machine.connected),
  );
  const [only] = connected;
  if (!only) {
    return connectingLocal
      ? ({ status: "connecting", label: "正在连接本机" } as const)
      : ({ status: "offline", label: "设备未连接" } as const);
  }
  const label = `${connected.length} 台设备在线`;
  return { status: "connected", label } as const;
}

export function buildCollaborationSources(view: View): CollaborationSource[] {
  const sources: CollaborationSource[] = [];
  const encode = encodeURIComponent;

  for (const location of view.directory?.locations ?? []) {
    const { machineId } = location;
    const base = `koto://machine/${encode(machineId)}`;
    sources.push({
      uri: base,
      title: location.machine,
      route: { kind: "machine", machineId },
    });
    for (const project of location.projects) {
      const projectId = project.id;
      sources.push({
        uri: `${base}/project/${encode(projectId)}`,
        title: `${location.machine} / ${project.name}`,
        aliases: [`koto://project/${encode(projectId)}`],
        route: { kind: "project", machineId, projectId },
      });
    }
  }

  for (const item of view.directory?.items ?? []) {
    sources.push({
      uri: `koto://machine/${encode(item.machineId)}/project/${encode(item.projectId)}/session/${encode(item.sessionId)}`,
      title: `${item.machine} / ${item.title}`,
      aliases: [`koto://session/${encode(item.sessionId)}`],
      route: {
        kind: "session",
        machineId: item.machineId,
        projectId: item.projectId,
        sessionId: item.sessionId,
      },
    });
  }

  for (const task of view.assistant?.tasks.tasks ?? []) {
    sources.push({
      uri: task.uri,
      title: task.title,
      route: { kind: "kanban", uri: task.uri },
    });
  }

  return sources;
}

export function resolveCollaborationSource(
  sources: readonly CollaborationSource[],
  uri: string,
): CollaborationSource | undefined {
  const matches = sources.filter(
    (source) => source.uri === uri || Boolean(source.aliases?.includes(uri)),
  );
  return matches.length === 1 ? matches[0] : undefined;
}

export function isImageMimeOrName(mimeType?: string, filename?: string): boolean {
  if (mimeType?.toLowerCase().startsWith("image/")) return true;
  if (
    filename &&
    /\.(png|jpe?g|gif|webp|svg|bmp|ico|heic|heif|avif)(?:（已过期）)?$/i.test(filename)
  )
    return true;
  return false;
}

function mapMindAttachments(
  messageId: string,
  attachments: readonly {
    attachmentId?: string;
    filename: string;
    mimeType?: string | undefined;
  }[],
): AssistantMessage["attachments"] {
  if (attachments.length === 0) return undefined;
  return attachments.map((file, idx) => ({
    id: file.attachmentId ?? `${messageId}:att:${idx}`,
    name: file.filename,
    kind: isImageMimeOrName(file.mimeType, file.filename) ? "image" : "file",
  }));
}

export interface OptimisticAssistantSubmission {
  readonly text: string;
  readonly references: readonly string[];
  readonly attachments: readonly { id: string; filename: string; sizeBytes: number }[];
  readonly timestampMs: number;
  readonly priorUserCount?: number | undefined;
}

export function mapAssistantTranscript(
  assistant: AssistantData,
  targetKey?: string,
  files?: import("../file-access.ts").FileBridge,
  optimisticSubmission?: OptimisticAssistantSubmission,
): {
  messages: AssistantMessage[];
  waitingVariant: AssistantWaitingVariant;
} {
  const messages: AssistantMessage[] = [];
  const pages = new Set<string>();
  let activelyStreamingProse = false;

  for (const group of assistant.groups) {
    if (group.role === "user") {
      activelyStreamingProse = false;
      for (const message of group.messages) {
        const ts = Date.parse(message.createdAt) || Date.now();
        const mappedAttachments = mapMindAttachments(message.messageId, message.attachments)?.map(
          (file) => {
            if (
              !files ||
              !targetKey ||
              !assistant.sessionId ||
              !message.attachments.some((raw) => raw.attachmentId === file.id)
            )
              return file;
            const target = { scope: "assistant", sessionId: assistant.sessionId, targetKey };
            if (file.kind === "file") return { ...file, download: { files, target } };
            return {
              ...file,
              image: {
                files,
                target,
                online: assistant.connected,
                version: file.id,
                ratio: 1,
                thumbnail: false,
              },
            };
          },
        );
        messages.push({
          id: `msg:${message.messageId}`,
          role: "user",
          ...(message.status === "queued"
            ? { delivery: "排队中" }
            : message.status === "steered"
              ? { delivery: "已补充" }
              : message.status === "error"
                ? { delivery: "未送达" }
                : {}),
          text: message.text,
          timestampMs: ts,
          ...(mappedAttachments ? { attachments: mappedAttachments } : {}),
          ...(message.references.length > 0 ? { references: message.references } : {}),
        });
      }
      continue;
    }

    if (group.role === "system") {
      continue;
    }

    let lastTimestampMs = Date.now();

    for (const message of group.messages) {
      const ts = Date.parse(message.createdAt) || lastTimestampMs;
      lastTimestampMs = ts;

      if (message.role === "tool") {
        if (message.status === "streaming") {
          activelyStreamingProse = false;
        }
        continue;
      }
      if (message.role !== "assistant") {
        continue;
      }

      const page =
        message.status === "complete" && message.sessionId === assistant.sessionId
          ? snapshotRef(message.htmlSnapshot)
          : undefined;
      const htmlSnapshot =
        page && message.messageId === "html:" + page.snapshotId ? page : undefined;
      if (htmlSnapshot) {
        if (pages.has(htmlSnapshot.snapshotId)) continue;
        pages.add(htmlSnapshot.snapshotId);
      }
      const isFailed = message.status === "error" || message.status === "unknown_outcome";
      const isStopped = message.status === "interrupted";
      const mappedAttachments = mapMindAttachments(message.messageId, message.attachments);
      const hasText = Boolean(message.text.trim());
      const history = assistant.questionHistory;
      const questionHistory =
        history && Object.hasOwn(history, message.messageId)
          ? history[message.messageId]
          : undefined;

      if (hasText) {
        activelyStreamingProse = message.status === "streaming";
      }

      if (
        !hasText &&
        !message.approval &&
        !questionHistory &&
        !mappedAttachments &&
        message.references.length === 0 &&
        !isStopped &&
        !isFailed
      ) {
        continue;
      }

      messages.push({
        id: `msg:${message.messageId}`,
        role: "assistant",
        ...(htmlSnapshot ? { htmlSnapshot } : {}),
        text: message.text,
        timestampMs: ts,
        ...(message.approval && { approval: message.approval }),
        ...(questionHistory && { questionHistory }),
        streaming: message.status === "streaming",
        ...(isStopped ? { stopped: true } : {}),
        ...(isFailed
          ? {
              errorKind: "technical" as const,
              errorMessage:
                message.status === "unknown_outcome"
                  ? "本次回复状态未知，请核对记录后决定下一步"
                  : "回复未完成，请稍后重试",
            }
          : {}),
        ...(mappedAttachments ? { attachments: mappedAttachments } : {}),
        ...(message.references.length > 0 ? { references: message.references } : {}),
      });
    }
  }

  for (const proposal of assistant.dispatch.proposals) {
    if (proposal.sourceMindSessionId !== assistant.sessionId) continue;
    const timestampMs = proposal.createdAt ? Date.parse(proposal.createdAt) : Date.now();
    const at = messages.findIndex((m) => m.timestampMs > timestampMs);
    messages.splice(at < 0 ? messages.length : at, 0, {
      id: `dispatch:${proposal.proposalId}`,
      role: "assistant",
      proposalId: proposal.proposalId,
      text: "",
      timestampMs,
    });
  }
  const persistedUserCount = messages.filter((msg) => msg.role === "user").length;
  const isSendingPending = Boolean(assistant.pending && !assistant.pending.waiting);
  if (
    (isSendingPending || assistant.pending?.waiting) &&
    assistant.pending &&
    !messages.some((msg) => msg.id === `msg:pending:${assistant.pending?.clientActionId}`)
  ) {
    const { input, clientActionId } = assistant.pending;
    messages.push({
      id: clientActionId,
      role: "user",
      text: input.text,
      timestampMs: Date.now(),
      references: input.references.map((ref) => ref.uri),
      attachments: input.attachments.map((file) => ({
        id: file.id,
        name: file.filename,
        kind: isImageMimeOrName(undefined, file.filename) ? "image" : "file",
      })),
    });
    activelyStreamingProse = false;
  } else if (
    optimisticSubmission &&
    !assistant.pending &&
    !assistant.failed &&
    (optimisticSubmission.priorUserCount === undefined ||
      persistedUserCount <= optimisticSubmission.priorUserCount)
  ) {
    messages.push({
      id: "optimistic:assistant-send",
      role: "user",
      text: optimisticSubmission.text,
      timestampMs: optimisticSubmission.timestampMs,
      ...(optimisticSubmission.references.length > 0
        ? { references: optimisticSubmission.references }
        : {}),
      ...(optimisticSubmission.attachments.length > 0
        ? {
            attachments: optimisticSubmission.attachments.map((file) => ({
              id: file.id,
              name: file.filename,
              kind: isImageMimeOrName(undefined, file.filename) ? "image" : "file",
            })),
          }
        : {}),
    });
    activelyStreamingProse = false;
  }

  if (assistant.failed && !assistant.busy && !assistant.pending) {
    const { input, clientActionId } = assistant.failed;
    const errorMessage =
      "errorMessage" in assistant.failed && typeof assistant.failed.errorMessage === "string"
        ? assistant.failed.errorMessage
        : "发送失败，请重试";
    messages.push({
      id: `failed:${clientActionId}`,
      role: "user",
      text: input.text,
      timestampMs: Date.now(),
      ...(input.references.length > 0
        ? { references: input.references.map((ref) => ref.uri) }
        : {}),
      ...(input.attachments.length > 0
        ? {
            attachments: input.attachments.map((file) => ({
              id: file.id,
              name: file.filename,
              kind: isImageMimeOrName(undefined, file.filename) ? "image" : "file",
            })),
          }
        : {}),
      failedDelivery: {
        id: clientActionId,
        errorMessage,
        canRetry: assistant.connected,
        canEdit: true,
        busy: assistant.busy,
      },
    });
  }

  const stream = assistant.stream;
  const hasStreamText = Boolean(stream?.text?.trim());

  if (stream && hasStreamText) {
    const streamKey = stream.turnId ?? "active";
    messages.push({
      id: `stream:${streamKey}`,
      role: "assistant",
      text: stream.text,
      timestampMs: Date.now(),
      streaming: true,
    });
    activelyStreamingProse = true;
  }

  const isOptimisticSending = Boolean(
    optimisticSubmission && !assistant.pending && !assistant.failed,
  );
  const isRunning =
    assistant.status === "running" || Boolean(stream) || isSendingPending || isOptimisticSending;
  const waitingVariant: AssistantWaitingVariant =
    !isRunning || activelyStreamingProse || messages.some((m) => m.approval?.status === "pending")
      ? "none"
      : "working";

  return { messages, waitingVariant };
}

export function mergeHandoffLineage(input: {
  readonly machineId: string;
  readonly sessionId: string;
  readonly localSource?: HandoffSourceSummary | undefined;
  readonly localDownstream?:
    | readonly { sessionId: string; title: string; tool: string }[]
    | undefined;
  readonly dispatchLinks?: readonly DispatchLink[] | undefined;
  readonly machines?: readonly Device[] | undefined;
}): {
  parent?: MergedHandoffEntry | undefined;
  downstream: MergedHandoffEntry[];
} {
  const machineNameFor = (id: string): string | undefined => {
    if (id === input.machineId) return undefined;
    const found = input.machines?.find((m) => m.machineId === id);
    return found ? (found.local ? "本机" : found.name) : undefined;
  };

  let parent: MergedHandoffEntry | undefined;
  const dispatchParent = input.dispatchLinks?.find(
    (link) => link.child.machineId === input.machineId && link.child.sessionId === input.sessionId,
  )?.parent;

  if (input.localSource) {
    parent = {
      machineId: dispatchParent?.machineId ?? input.machineId,
      projectId: dispatchParent?.projectId,
      sessionId: input.localSource.sessionId,
      title: input.localSource.title,
      tool: toolForHarnessId(input.localSource.harnessId),
      machineName: dispatchParent ? machineNameFor(dispatchParent.machineId) : undefined,
    };
  } else if (dispatchParent) {
    parent = {
      machineId: dispatchParent.machineId,
      projectId: dispatchParent.projectId,
      sessionId: dispatchParent.sessionId,
      title: dispatchParent.title,
      tool: undefined,
      machineName: machineNameFor(dispatchParent.machineId),
    };
  }

  const downstream: MergedHandoffEntry[] = [];
  const seen = new Set<string>();

  for (const child of input.localDownstream ?? []) {
    const key = `${input.machineId}:${child.sessionId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    downstream.push({
      machineId: input.machineId,
      projectId: undefined,
      sessionId: child.sessionId,
      title: child.title,
      tool: child.tool,
      machineName: undefined,
    });
  }

  for (const link of input.dispatchLinks ?? []) {
    if (link.parent.machineId !== input.machineId || link.parent.sessionId !== input.sessionId) {
      continue;
    }
    const key = `${link.child.machineId}:${link.child.sessionId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    downstream.push({
      machineId: link.child.machineId,
      projectId: link.child.projectId,
      sessionId: link.child.sessionId,
      title: link.child.title,
      tool: undefined,
      machineName: machineNameFor(link.child.machineId),
    });
  }

  return { parent, downstream };
}

export function summarizeAssistantSidebar(view: View): AssistantSidebarSummary {
  const paired = Boolean(
    view.assistant?.binding?.bindingId && view.assistant.binding.status !== "unpaired",
  );
  const online =
    paired && view.assistant?.binding?.status === "online" && view.hubStatus === "connected";
  const pendingProposals =
    (view.assistant?.dispatch.proposals.filter((p) => p.status === "pending").length ?? 0) +
    (view.assistant?.groups
      .flatMap((g) => g.messages)
      .filter((m) => m.approval?.status === "pending" && !m.approval.decision).length ?? 0);
  const globalLocked = Boolean(view.assistant?.dispatch.globalLocked);
  const running = Boolean(view.assistant?.status === "running" || view.assistant?.stream);
  const attention =
    pendingProposals > 0 ||
    globalLocked ||
    Boolean(view.assistant?.failed || view.assistant?.pending || view.assistant?.unknown) ||
    view.hubStatus === "reconnect";

  return {
    paired,
    online,
    pendingProposals,
    globalLocked,
    running,
    attention,
  };
}
