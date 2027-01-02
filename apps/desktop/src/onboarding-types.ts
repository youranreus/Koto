import type { LocalDraft, RuntimeAnswer, RuntimeQuestion, TurnTarget } from "@koto/client-core";
import type { ReactNode } from "react";

export interface LocalToolAction {
  type: string;
  command?: string;
  path?: string | null;
  query?: string | null;
  name?: string;
}

export interface LocalFileChange {
  path: string;
  kind: "add" | "delete" | "update";
  movePath?: string;
  diff?: string;
}

export interface LocalToolData {
  command?: string;
  cwd?: string;
  path?: string;
  query?: string;
  grantRoot?: string;
  server?: string;
  tool?: string;
  prompt?: string;
  model?: string;
  arguments?: unknown;
  commandActions?: readonly LocalToolAction[];
  changes?: readonly LocalFileChange[];
  output?: string;
  exitCode?: number;
  error?: string;
  progress?: string;
  durationMs?: number;
  declined?: boolean;
  result?: unknown;
  success?: boolean;
}

export type RequestCard = TurnTarget & {
  childOrigin?: { threadId: string; label: string };
  requestId: string;
  title: string;
  message?: string | undefined;
  toolCall?:
    | {
        toolCallId: string;
        title: string;
        kind?: string | undefined;
        toolData?: LocalToolData | undefined;
      }
    | undefined;
} & (
    | { kind: "unsupported" }
    | {
        kind: "permission";
        permanentRefusal?: boolean;
        decisions: readonly RuntimeAnswer["decision"][];
      }
    | {
        kind: "elicitation";
        async?: boolean;
        dismissible?: boolean;
        questions?: readonly RuntimeQuestion[] | undefined;
        choices: readonly { id: string; name: string }[];
      }
  );

export const decisionLabels = {
  accept: "允许本次",
  acceptForSession: "本会话允许",
  acceptAlways: "始终允许",
  decline: "拒绝",
} satisfies Record<RuntimeAnswer["decision"], string>;

export function isDecision(value: unknown): value is RuntimeAnswer["decision"] {
  return typeof value === "string" && Object.hasOwn(decisionLabels, value);
}

export type ComposerAction = { projectId: string; sessionId?: string } & (
  | { kind: "attachFile" | "pasteAttachment" }
  | { kind: "retryAttachment"; attachmentId: string }
  | { kind: "removeAttachment"; attachmentId: string }
  | { kind: "quoteMessage" | "removeReference"; sessionId: string; seq: number }
  | { kind: "retryFailed" | "discardFailed"; failedId: string }
);
export interface Followup {
  sessionId: string;
  prompt: string;
  pastedTexts?: string[];
  attachmentIds?: string[];
  referenceSeqs?: number[];
  deliveryMode?: import("@koto/protocol").PromptDeliveryMode;
}
type DisplayAttachments = readonly {
  id: string;
  filename: string;
  sizeBytes: number;
  inlineToken?: string;
}[];

export interface LocalView {
  draftThumbnail?: string | undefined;
  activeDraftId?: string | undefined;
  draftWorkspace?: { sessionId: string; cwd: string } | undefined;
  sessionDrafts?: {
    id: string;
    machineId: string;
    machine: string;
    project: string;
    projectId: string;
    text: string;
    updatedAt: number;
    running: boolean;
  }[];
  sessionCreations?: (import("@koto/client-core").CreationRow & {
    machineId: string;
    machine: string;
  })[];
  sessionEpoch?: string | undefined;
  completedSeq?: number | undefined;
  maxRuntimeMode?: import("@koto/protocol").RuntimeMode | undefined;
  queuedTurns?:
    | readonly {
        turnId: string;
        prompt: string;
        attachments?: DisplayAttachments | undefined;
        createdAt: string;
      }[]
    | undefined;
  handoffPreview?:
    | {
        sourceSessionId: string;
        targetHarnessId: import("@koto/protocol").HarnessId;
        brief: import("@koto/protocol").HandoffBrief;
      }
    | undefined;
  plan?: readonly import("@koto/protocol").SessionPlanStep[] | undefined;
  quotaRevision?: number | undefined;
  generationSpeed?: import("@koto/protocol").GenerationSpeed | undefined;
  tokenUsage?: import("@koto/protocol").SessionTokenUsage | undefined;
  workspaceOptions?:
    | {
        projectId: string;
        path: string;
        git: boolean;
        isLinkedWorktree?: boolean | undefined;
        currentBranch?: string | undefined;
        localBranches?: string[];
        checkouts?: { branch: string; path: string }[];
        branches: string[];
        worktrees: { id: string; branch: string; path: string }[];
      }
    | undefined;
  workspaceOptionsStatus?: "loading" | "ready" | "error" | undefined;
  connectingLocal?: boolean | undefined;
  strategy?:
    | {
        harnessId: string;
        model?: string | undefined;
        contextWindow?: string | undefined;
        fastMode?: boolean | undefined;
        thinkingLevel?: string | undefined;
        runtimeMode: NonNullable<LocalDraft["runtimeMode"]>;
        levels: { value: string; label: string }[];
        interactionMode?: "default" | "plan";
        settled: boolean;
        capabilities?: {
          compactContext?: boolean | undefined;
          steerTurn?: boolean;
          planStream?: boolean;
          diffStream?: boolean;
          supportedRuntimeModes?: readonly import("@koto/protocol").RuntimeMode[] | undefined;
          canSwitchRuntimeMode?: boolean | undefined;
        };
      }
    | undefined;
  targetKey?: string | undefined;
  turnActive?: boolean;
  machineId?: string | undefined;
  sessionId?: string | undefined;
  remote?: boolean | undefined;
  stopTarget?: TurnTarget | undefined;
  requests?: readonly RequestCard[];
  connected: boolean;
  projects: readonly { id: string; name: string; path: string }[];
  projectId?: string | undefined;
  catalogStatus?: "loading" | "ready" | "failed";
  localHome?: string;
  harnesses: readonly {
    id: string;
    name: string;
    customDisplayName?: string | undefined;
    defaultDisplayName?: string | undefined;
    enabled?: boolean;
    status?: "ready" | "not_installed" | "not_authenticated" | "error";
    statusMessage?: string | undefined;
    installHint?: string | undefined;
    unavailable?: string | undefined;
    version?: string | undefined;
    resolvedCliPath?: string | undefined;
    detectedHomeDir?: string | undefined;
    authSource?: import("@koto/protocol").HarnessAuthSource | undefined;
    account?:
      | {
          email?: string | undefined;
          plan?: string | undefined;
          authType?: string | undefined;
          organization?: string | undefined;
        }
      | undefined;
    defaultModel?: string | undefined;
    configuredDefaultModel?: string | undefined;
    detectedDefaultModel?: string | undefined;
    hiddenModels?: readonly string[] | undefined;
    customModels?: readonly { id: string; name?: string | undefined }[] | undefined;
    capabilities?: {
      compactContext?: boolean | undefined;
      steerTurn?: boolean;
      planStream?: boolean;
      diffStream?: boolean;
      slashCommands?: readonly string[] | undefined;
      supportedRuntimeModes?: readonly import("@koto/protocol").RuntimeMode[] | undefined;
      canSwitchRuntimeMode?: boolean | undefined;
      requiresCliPath?: boolean | undefined;
    };
    models: readonly {
      id: string;
      name: string;
      custom?: boolean;
      contextWindows?: import("@koto/protocol").ContextWindowOption[];
      preferredContextWindow?: string;
      defaultThinkingLevel?: string;
      supportsFastMode?: boolean;
      levels?: { value: string; label: string }[];
    }[];
  }[];
  session?:
    | {
        title: string;
        cwd: string;
        harnessLoaded?: boolean | undefined;
        branch?: string | undefined;
        worktreeId?: string | undefined;
        handoffFromSessionId?: string | undefined;
        handoffSource?: import("@koto/protocol").HandoffSourceSummary | undefined;
        handoffBrief?: import("@koto/protocol").HandoffBrief | undefined;
      }
    | undefined;
  rows: readonly {
    id: string;
    kind: "user" | "step" | "assistant";
    text: string;
    body?: string | undefined;
    attachments?:
      | readonly {
          id: string;
          filename: string;
          offsets?: number[];
          imageRatio?: number;
          imageWidth?: number | undefined;
          thumbnail?: boolean;
          imageVersion?: string;
          expired?: boolean;
        }[]
      | undefined;
    seq?: number;
    anchor?: { seq: number; chunk: number };
    status?: "running" | "success" | "failed" | "pending";
    title?: string;
    timestamp?: number;
    startedAtMs?: number;
    completedAtMs?: number;
    durationMs?: number;
    steered?: boolean;
    toolCallId?: string;
    toolTitle?: string;
    toolKind?: string;
    htmlSnapshot?: import("./snapshot-ref.ts").HtmlSnapshotRef;
    toolStatus?: string;
    rawStatus?: string;
    toolData?: LocalToolData;
    eventKind?:
      | "turn_cancelled"
      | "turn_interrupted"
      | "turn_failed"
      | "request_resolved"
      | "diff"
      | "context_compaction";
    errorMessage?: string;
    compaction?: {
      status: import("@koto/protocol").ContextCompactionStatus;
      trigger?: import("@koto/protocol").ContextCompactionTrigger | undefined;
      beforeTokens?: number | undefined;
      afterTokens?: number | undefined;
      errorMessage?: string | undefined;
    };
    requestResolution?: {
      detail?: string;
      requestId: string;
      kind: "permission" | "elicitation";
      status: "resolved" | "cancelled";
      decision?: RuntimeAnswer["decision"];
      title?: string;
      toolCallId?: string;
    };
    changes?: string[];
    diffFiles?: readonly { path: string; status: string; additions: number; deletions: number }[];
    diffHash?: string;
  }[];
  detail: "idle" | "loading" | "ready" | "failed";
  pendingCreations?: { id: string; prompt: string }[];
  pending: boolean;
  pendingId?: string | undefined;
  pendingSending?: boolean | undefined;
  unsentId?: string | undefined;
  oldestSeq?: number | undefined;
  historyTruncated?: boolean;
  historyLoading?: boolean;
  historyError?: string | undefined;
  historyIncomplete?: boolean;
  manualReturnId?: string | undefined;
  returnableId?: string | undefined;
  importingAttachments?: number | undefined;
  attachmentUploads?: Record<string, "ready" | "failed" | "uploading">;
  composerTarget?: { projectId: string; sessionId?: string | undefined } | undefined;
  composer?:
    | (Omit<LocalDraft, "attachments"> & { attachments?: DisplayAttachments | undefined })
    | undefined;
  failed?:
    | {
        id?: string;
        attachments?: DisplayAttachments | undefined;
        references?: readonly { sessionId: string; seq: number; text: string }[] | undefined;
        prompt: string;
        harnessId?: string;
        model?: string;
        created: boolean;
        unconfirmed?: boolean | undefined;
        errorMessage?: string | undefined;
        pastedTexts?: string[] | undefined;
      }
    | undefined;
}
export interface FirstMessage {
  attachmentIds?: string[];
  projectId: string;
  pastedTexts?: string[] | undefined;
  harnessId: string;
  model?: string;
  prompt: string;
}
export interface OnboardingProps {
  onPatch?: ((path: string, hash: string) => Promise<string>) | undefined;
  onReview?: (() => void) | undefined;
  renderCommandAction?: ((command: string) => ReactNode) | undefined;
  referenceSink?: import("react").Ref<(text: string) => boolean>;
  onLink?: ((href: string) => void) | undefined;
  complete?: import("./access.ts").DesktopBridge["complete"];
  panel?: boolean;
  status: ReactNode;
  view: LocalView;
  busy: boolean;
  error?: string | undefined;
  onEnable?: (() => void) | undefined;
  onConnect: () => void;
  onOpenSettings?: (() => void) | undefined;
  onAddProject: () => void;
  onSelectProject: (projectId: string) => void;
  onStop?: (turn: TurnTarget) => void;
  onAnswer?: (answer: RuntimeAnswer) => void;
  onReturnToDraft?: (projectId: string, pendingId: string) => void;
  onSessionAction?: (intent: import("./session-actions.ts").SessionIntent) => void;
  onDraft?: (draft: LocalDraft) => void;
  onComposerAction?: (action: ComposerAction) => void;
  onPrompt?: (message: Followup) => void;
  onSend: (message: FirstMessage) => void;
  onRefresh: () => void;
}
