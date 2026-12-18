import type { HandoffSourceSummary } from "@koto/protocol";
import type { Device, View } from "../access.ts";
import type {
  AssistantMessage,
  AssistantStepItem,
  AssistantWaitingVariant,
} from "../design/assistant-bubble.ts";
import { toolForHarnessId } from "../design/harness-meta.tsx";

type AssistantData = NonNullable<View["assistant"]>;
type DispatchLink = AssistantData["dispatch"]["links"][number];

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

export interface MergedHandoffEntry {
  readonly machineId: string;
  readonly projectId?: string | undefined;
  readonly sessionId: string;
  readonly title: string;
  readonly tool?: string | undefined;
  readonly machineName?: string | undefined;
}

export interface AssistantSidebarSummary {
  readonly paired: boolean;
  readonly online: boolean;
  readonly pendingProposals: number;
  readonly globalLocked: boolean;
  readonly running: boolean;
  readonly attention: boolean;
}

export function computeDeviceFooterLabel(view: View, fallbackLabel: string): string {
  const machines = view.machines ?? [];
  const connectedMachines = machines.filter((m) => m.connected);

  if (view.mode === "remote") {
    if (connectedMachines.length > 0) {
      return `仅远程 · ${connectedMachines.length} 台设备`;
    }
    return "仅远程 · 未连接";
  }

  if (connectedMachines.length > 1) {
    return `${connectedMachines.length} 台设备已连接`;
  }

  if (connectedMachines.length === 1) {
    const only = connectedMachines[0];
    if (only?.local) return fallbackLabel || "本机";
    return only?.name || fallbackLabel || "远程设备";
  }

  if (view.connected) {
    return fallbackLabel || "本机";
  }

  return "设备未连接";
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

function stepStatusFromMind(status: string | undefined): AssistantStepItem["status"] {
  if (status === "error" || status === "interrupted" || status === "unknown_outcome") {
    return "failed";
  }
  if (status === "streaming" || status === "queued") {
    return "running";
  }
  return "done";
}

function isImageMimeOrName(mimeType?: string, filename?: string): boolean {
  if (mimeType?.toLowerCase().startsWith("image/")) return true;
  if (filename && /\.(png|jpe?g|gif|webp|svg|bmp|ico|heic|avif)$/i.test(filename)) return true;
  return false;
}

export function mapAssistantTranscript(assistant: AssistantData): {
  messages: AssistantMessage[];
  waitingVariant: AssistantWaitingVariant;
} {
  const messages: AssistantMessage[] = [];

  for (const group of assistant.groups) {
    if (group.role === "user") {
      for (const message of group.messages) {
        const ts = Date.parse(message.createdAt) || Date.now();
        messages.push({
          id: `msg:${message.messageId}`,
          role: "user",
          text: message.text,
          timestampMs: ts,
          ...(message.attachments.length > 0
            ? {
                attachments: message.attachments.map((file, idx) => ({
                  id: `${message.messageId}:att:${idx}`,
                  name: file.filename,
                  kind: isImageMimeOrName(file.mimeType, file.filename) ? "image" : "file",
                })),
              }
            : {}),
          ...(message.references.length > 0 ? { references: message.references } : {}),
        });
      }
      continue;
    }

    if (group.role === "system") {
      for (const message of group.messages) {
        const ts = Date.parse(message.createdAt) || Date.now();
        messages.push({
          id: `sys:${message.messageId}`,
          role: "assistant",
          text: message.text,
          timestampMs: ts,
          systemNote: true,
          ...(message.references.length > 0 ? { references: message.references } : {}),
        });
      }
      continue;
    }

    // Assistant group: collect intermediate reasoning/tool/non-final steps and attach to the final reply bubble.
    const pendingSteps: AssistantStepItem[] = [];
    let lastTimestampMs = Date.now();

    for (const message of group.messages) {
      const ts = Date.parse(message.createdAt) || lastTimestampMs;
      lastTimestampMs = ts;
      const stepStatus = stepStatusFromMind(message.status);

      if (message.reasoning?.trim()) {
        pendingSteps.push({
          id: `reason:${message.messageId}`,
          title: "思考过程",
          text: message.reasoning,
          status: stepStatus,
        });
      }

      const isFinalReply =
        message.messageId === group.finalReplyId ||
        (!group.finalReplyId &&
          message.role === "assistant" &&
          message === group.messages[group.messages.length - 1]);

      if (!isFinalReply) {
        if (message.text.trim()) {
          pendingSteps.push({
            id: `step:${message.messageId}`,
            title: message.role === "tool" ? "工具操作" : "回复步骤",
            text: message.text,
            status: stepStatus,
          });
        }
        continue;
      }

      const isFailed = message.status === "error" || message.status === "unknown_outcome";
      const isStopped = message.status === "interrupted";

      messages.push({
        id: `msg:${message.messageId}`,
        role: "assistant",
        text: message.text,
        timestampMs: ts,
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
        ...(pendingSteps.length > 0 ? { steps: [...pendingSteps] } : {}),
        ...(message.attachments.length > 0
          ? {
              attachments: message.attachments.map((file, idx) => ({
                id: `${message.messageId}:att:${idx}`,
                name: file.filename,
                kind: isImageMimeOrName(file.mimeType, file.filename) ? "image" : "file",
              })),
            }
          : {}),
        ...(message.references.length > 0 ? { references: message.references } : {}),
      });
      pendingSteps.length = 0;
    }

    if (pendingSteps.length > 0) {
      const firstId = group.messages[0]?.messageId ?? String(messages.length);
      messages.push({
        id: `steps:${firstId}`,
        role: "assistant",
        text: "",
        timestampMs: lastTimestampMs,
        steps: pendingSteps,
      });
    }
  }

  const stream = assistant.stream;
  const hasStreamText = Boolean(stream?.text?.trim());
  const hasStreamReasoning = Boolean(stream?.reasoning?.trim());

  if (stream && (hasStreamText || hasStreamReasoning)) {
    const streamKey = stream.turnId ?? "active";
    messages.push({
      id: `stream:${streamKey}`,
      role: "assistant",
      text: stream.text,
      timestampMs: Date.now(),
      streaming: true,
      ...(hasStreamReasoning
        ? {
            steps: [
              {
                id: `stream-reason:${streamKey}`,
                title: "思考过程",
                text: stream.reasoning,
                status: "running" as const,
              },
            ],
          }
        : {}),
    });
  }

  const isRunning = assistant.status === "running" || Boolean(stream);
  const waitingVariant: AssistantWaitingVariant =
    !isRunning || hasStreamText ? "none" : hasStreamReasoning ? "typing" : "working";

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
  const paired =
    Boolean(view.assistant) || (view.hubStatus !== undefined && view.hubStatus !== "unpaired");
  const online = view.hubStatus === "connected" && Boolean(view.assistant?.connected);
  const pendingProposals =
    view.assistant?.dispatch.proposals.filter((p) => p.status === "pending").length ?? 0;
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
