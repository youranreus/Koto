import { createKotoError, KotoTransportError } from "./errors.ts";

export const CONTROL_CHANNEL = "control" as const;
export const EVENTS_CHANNEL = "events" as const;

export type SessionChannelName = `session:${string}`;
export type PtyChannelName = `pty:${string}`;
export type LogicalChannelName =
  | typeof CONTROL_CHANNEL
  | typeof EVENTS_CHANNEL
  | SessionChannelName
  | PtyChannelName;

export type LogicalChannelKind = "control" | "events" | "session" | "pty";

export type LogicalChannel =
  | { readonly kind: "control"; readonly name: typeof CONTROL_CHANNEL }
  | { readonly kind: "events"; readonly name: typeof EVENTS_CHANNEL }
  | { readonly kind: "session"; readonly name: SessionChannelName; readonly sessionId: string }
  | { readonly kind: "pty"; readonly name: PtyChannelName; readonly ptyId: string };

const SAFE_ID_PATTERN = /^[^\s\0]+$/;

function assertChannelId(kind: "session" | "pty", id: string): string {
  if (id.length === 0 || !SAFE_ID_PATTERN.test(id)) {
    throw new KotoTransportError(
      createKotoError("protocol_error", `Invalid ${kind} channel identifier: "${id}"`, false, {
        kind,
      }),
    );
  }
  return id;
}

export function sessionChannel(sessionId: string): SessionChannelName {
  return `session:${assertChannelId("session", sessionId)}`;
}

export function ptyChannel(ptyId: string): PtyChannelName {
  return `pty:${assertChannelId("pty", ptyId)}`;
}

export function parseLogicalChannel(name: string): LogicalChannel {
  if (name === CONTROL_CHANNEL) {
    return { kind: "control", name: CONTROL_CHANNEL };
  }
  if (name === EVENTS_CHANNEL) {
    return { kind: "events", name: EVENTS_CHANNEL };
  }
  if (name.startsWith("session:")) {
    const sessionId = assertChannelId("session", name.slice("session:".length));
    return { kind: "session", name: `session:${sessionId}`, sessionId };
  }
  if (name.startsWith("pty:")) {
    const ptyId = assertChannelId("pty", name.slice("pty:".length));
    return { kind: "pty", name: `pty:${ptyId}`, ptyId };
  }
  throw new KotoTransportError(
    createKotoError("protocol_error", `Unknown logical channel: "${name}"`, false, {
      channel: name,
    }),
  );
}

export function isValidLogicalChannel(name: string): name is LogicalChannelName {
  try {
    parseLogicalChannel(name);
    return true;
  } catch {
    return false;
  }
}
