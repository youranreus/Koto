import type { LocalDraft, RuntimeAnswer, RuntimeQuestion, TurnTarget } from "@koto/client-core";
import type { ReactNode } from "react";

export type RequestCard = TurnTarget & {
  requestId: string;
  title: string;
  message?: string | undefined;
} & (
    | { kind: "unsupported" }
    | {
        kind: "permission";
        permanentRefusal?: boolean;
        decisions: readonly RuntimeAnswer["decision"][];
      }
    | {
        kind: "elicitation";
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
}
type DisplayAttachments = readonly { id: string; filename: string; sizeBytes: number }[];

export interface LocalView {
  tokenUsage?: import("@koto/protocol").SessionTokenUsage | undefined;
  workspaceOptions?:
    | {
        projectId: string;
        path: string;
        git: boolean;
        currentBranch?: string | undefined;
        localBranches?: string[];
        branches: string[];
        worktrees: { id: string; branch: string; path: string }[];
      }
    | undefined;
  strategy?:
    | {
        harnessId: string;
        model?: string | undefined;
        thinkingLevel?: string | undefined;
        runtimeMode: NonNullable<LocalDraft["runtimeMode"]>;
        levels: { value: string; label: string }[];
        settled: boolean;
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
  harnesses: readonly {
    id: string;
    name: string;
    unavailable?: string | undefined;
    defaultModel?: string | undefined;
    models: readonly { id: string; name: string; levels?: { value: string; label: string }[] }[];
  }[];
  session?:
    | {
        title: string;
        cwd: string;
        branch?: string | undefined;
        worktreeId?: string | undefined;
      }
    | undefined;
  rows: readonly {
    id: string;
    kind: "user" | "step" | "assistant";
    text: string;
    seq?: number;
    status?: "running" | "success" | "failed" | "pending";
    title?: string;
    timestamp?: number;
    durationMs?: number;
    steered?: boolean;
    toolTitle?: string;
    toolKind?: string;
    rawStatus?: string;
    changes?: string[];
    diffHash?: string;
  }[];
  detail: "idle" | "loading" | "ready" | "failed";
  pending: boolean;
  historyTruncated?: boolean;
  manualReturnId?: string | undefined;
  returnableId?: string | undefined;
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
