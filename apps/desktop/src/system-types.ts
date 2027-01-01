export type DesktopCommand =
  | "settings"
  | "newSession"
  | "search"
  | "assistant"
  | "kanban"
  | "info"
  | "files"
  | "terminal"
  | "diff"
  | "refresh";
export type SystemEvent =
  | { kind: "panel"; open: boolean }
  | { kind: "command"; command: DesktopCommand }
  | { kind: "message"; message: string }
  | { kind: "machine"; machineId: string }
  | { kind: "project"; machineId: string; projectId: string }
  | { kind: "session"; machineId: string; projectId: string; sessionId: string }
  | { kind: "kanban"; taskId: string };
export type MenuState = {
  kind: "menu";
  enabled: readonly DesktopCommand[];
  modal: boolean;
  activeSession: boolean;
  assistantName?: string;
};
export interface MachineMetricsSample {
  readonly cpuUsagePercent: number;
  readonly cpuCoreCount: number;
  readonly memoryUsedBytes: number;
  readonly memoryTotalBytes: number;
  readonly memoryUsagePercent: number;
  readonly diskUsedBytes: number;
  readonly diskTotalBytes: number;
  readonly diskUsagePercent: number;
  readonly diskMountPath: string;
}
export type SystemIntent =
  | MenuState
  | { kind: "browsers" }
  | { kind: "metrics" }
  | { kind: "browser"; browserId: string }
  | { kind: "web"; targetKey: string; url: string; assistant?: true; browserId?: string }
  | { kind: "privacy"; pane: "disk" }
  | { kind: "terminal"; action: "check" | "login"; harness: "antigravity" }
  | { kind: "terminal"; action: "start"; harness: "acp" }
  | { kind: "terminal"; action: "install" | "login"; harness: "claude" | "codex" }
  | {
      kind: "file";
      scope: string;
      targetKey: string;
      sessionId: string;
      path: string;
      editor: "system" | "finder" | "vscode" | "cursor" | "zed" | "xcode";
    }
  | {
      kind: "reveal";
      scope: string;
      targetKey: string;
      sessionId: string;
      path: string;
    }
  | {
      kind: "directory";
      scope: string;
      targetKey: string;
      sessionId: string;
      editor: "system" | "finder" | "vscode" | "cursor" | "zed" | "xcode";
    };
export type SystemResult = {
  message?: string;
  browsers?: string[];
  browserId?: string;
  metrics?: MachineMetricsSample;
};
export interface SystemBridge {
  system(intent: SystemIntent): Promise<SystemResult>;
  onSystem(listener: (event: SystemEvent) => void): () => void;
}
