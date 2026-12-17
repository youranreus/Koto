import type { MockScenarioId, MockScenarioMeta, MockScenarioState } from "./mock-scenarios.ts";

export const devChannels = {
  local: "koto-dev:local",
  updates: "koto-dev:updates",
  status: "koto-dev:status",
  files: "koto-dev:files",
  diff: "koto-dev:diff",
  complete: "koto-dev:complete",
  system: "koto-dev:system",
  systemEvent: "koto-dev:system-event",
  terminal: "koto-dev:terminal",
  terminalSync: "koto-dev:terminal-sync",
  terminalData: "koto-dev:terminal-data",
  scenarioGet: "koto-dev:scenario-get",
  scenarioSelect: "koto-dev:scenario-select",
  scenarioReset: "koto-dev:scenario-reset",
  scenarioReplay: "koto-dev:scenario-replay",
  scenarioState: "koto-dev:scenario-state",
  theme: "koto-dev:theme",
  runtimeInfo: "koto-dev:runtime-info",
} as const;

export interface DevRuntimeMeta {
  readonly mode: "desktop:dev";
  readonly instance: string;
  readonly harnessMode: "test" | "real";
  readonly workspaceDir: string;
  readonly discoveryHome: string;
  readonly desktopDataDir: string;
  readonly homeUrl: string;
}

export interface DevRuntimeControl {
  getInfo(): Promise<DevRuntimeMeta>;
}

export interface DevMockControl {
  getState(): Promise<MockScenarioState>;
  listScenarios(): Promise<readonly MockScenarioMeta[]>;
  selectScenario(id: MockScenarioId): Promise<MockScenarioState>;
  reset(): Promise<MockScenarioState>;
  replay(): Promise<MockScenarioState>;
  onState(listener: (state: MockScenarioState) => void): () => void;
}

type Frame = { url: string };
type Sender = { mainFrame: Frame };
type Request = { sender: Sender; senderFrame: Frame | null };

export function isLoopbackDevUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:") return false;
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost";
  } catch {
    return false;
  }
}

export function isTrustedDevRequest(
  owner: Sender | undefined,
  event: Request,
  expectedOrigin: string,
): boolean {
  if (
    !owner ||
    owner !== event.sender ||
    !event.senderFrame ||
    event.senderFrame !== owner.mainFrame
  )
    return false;
  try {
    const parsed = new URL(event.senderFrame.url);
    return (
      parsed.origin === expectedOrigin &&
      (parsed.pathname === "/app" || parsed.pathname === "/app.html")
    );
  } catch {
    return false;
  }
}

export function isAllowedDevRequest(rawUrl: string, devOrigin: string): boolean {
  if (rawUrl.startsWith("data:")) return true;
  try {
    const expected = new URL(devOrigin);
    const parsed = new URL(rawUrl);
    const allowedProtocol =
      parsed.protocol === expected.protocol ||
      (expected.protocol === "http:" && parsed.protocol === "ws:");
    return allowedProtocol && parsed.host === expected.host;
  } catch {
    return false;
  }
}
