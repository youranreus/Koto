import type { ReactNode } from "react";

export interface LocalView {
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
  rows: readonly { id: string; kind: "user" | "step" | "assistant"; text: string }[];
  detail: "idle" | "loading" | "ready" | "failed";
  pending: boolean;
  failed?:
    | {
        prompt: string;
        harnessId?: string;
        model?: string;
        created: boolean;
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
  onSend: (message: FirstMessage) => void;
  onRefresh: () => void;
}
