export function serviceURL(raw: string): URL | undefined {
  try {
    const url = new URL(raw);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port === "0") return;
    if (/^(localhost\.?|127(?:\.\d+){3}|\[::1\])$/.test(url.hostname)) return url;
  } catch {
    /* Invalid link */
  }
}

export const serviceChunk = 128 * 1024;
export type ServiceTarget = { machineId: string; sessionId: string; url: string };
export type ServiceCommand =
  | { op: "open" }
  | { op: "read" | "close"; id: string }
  | { op: "write"; id: string; data: string };
