export const devChannels = {
  local: "koto-dev:local",
  updates: "koto-dev:updates",
  status: "koto-dev:status",
  files: "koto-dev:files",
  diff: "koto-dev:diff",
  complete: "koto-dev:complete",
  system: "koto-dev:system",
  systemEvent: "koto-dev:system-event",
  projects: "koto-dev:projects",
  settings: "koto-dev:settings",
  terminal: "koto-dev:terminal",
  terminalData: "koto-dev:terminal-data",
} as const;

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
