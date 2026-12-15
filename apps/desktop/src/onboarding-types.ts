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

export interface LocalView {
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
    models: readonly { id: string; name: string }[];
  }[];
  session?: { title: string; cwd: string } | undefined;
  rows: readonly {
    id: string;
    kind: "user" | "step" | "assistant";
    text: string;
    rawStatus?: string;
  }[];
  detail: "idle" | "loading" | "ready" | "failed";
  pending: boolean;
  historyTruncated?: boolean;
  manualReturnId?: string | undefined;
  returnableId?: string | undefined;
  composer?: LocalDraft | undefined;
  failed?:
    | {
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
  projectId: string;
  pastedTexts?: string[] | undefined;
  harnessId: string;
  model?: string;
  prompt: string;
}
export interface OnboardingProps {
  status: ReactNode;
  view: LocalView;
  busy: boolean;
  error?: string | undefined;
  onEnable?: (() => void) | undefined;
  onConnect: () => void;
  onAddProject: () => void;
  onSelectProject: (projectId: string) => void;
  onStop?: (turn: TurnTarget) => void;
  onAnswer?: (answer: RuntimeAnswer) => void;
  onReturnToDraft?: (projectId: string, pendingId: string) => void;
  onDraft?: (draft: LocalDraft) => void;
  onPrompt?: (message: { sessionId: string; prompt: string; pastedTexts?: string[] }) => void;
  onSend: (message: FirstMessage) => void;
  onRefresh: () => void;
}
