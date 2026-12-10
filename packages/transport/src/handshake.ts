import {
  type HelloAckFrame,
  type HelloFrame,
  helloAckFrameSchema,
  helloFrameSchema,
  type KotoError,
  PROTOCOL_VERSION,
  type ProtocolRole,
} from "@koto/protocol";
import { createKotoError, isKotoTransportError, KotoTransportError } from "./errors.ts";
import type { FrameChannel, FrameChannelCloseEvent, RawFrame } from "./frame-channel.ts";

export const DEFAULT_HANDSHAKE_TIMEOUT_MS = 10_000;

const CLOSE_CODE_POLICY_VIOLATION = 1008;
const CLOSE_CODE_HANDSHAKE_TIMEOUT = 4000;
const CLOSE_CODE_UNAUTHORIZED = 4001;
const CLOSE_CODE_PROTOCOL_ERROR = 4002;
const CLOSE_CODE_FORBIDDEN = 4003;

export interface HandshakeResult {
  readonly protocolVersion: number;
  readonly localRole: ProtocolRole;
  readonly peerRole: ProtocolRole;
  readonly localCapabilities: readonly string[];
  readonly peerCapabilities: readonly string[];
  readonly negotiatedCapabilities: readonly string[];
  readonly peerDeviceId?: string;
  readonly peerEpochId?: string;
  readonly epochId: string;
  readonly heartbeatIntervalMs?: number;
}

export interface ClientHandshakeOptions {
  readonly role: ProtocolRole;
  readonly protocolVersion?: number;
  readonly capabilities?: readonly string[];
  readonly deviceId?: string;
  readonly epochId?: string;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

export interface ServerHandshakeOptions {
  readonly role: ProtocolRole;
  readonly epochId: string;
  readonly protocolVersion?: number;
  readonly capabilities?: readonly string[];
  readonly allowedPeerRoles?: readonly ProtocolRole[];
  readonly heartbeatIntervalMs?: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
}

function dedupeCapabilities(capabilities: readonly string[] | undefined): string[] {
  if (capabilities === undefined || capabilities.length === 0) {
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const cap of capabilities) {
    if (!seen.has(cap)) {
      seen.add(cap);
      result.push(cap);
    }
  }
  return result;
}

export function negotiateCapabilities(
  preferredOrder: readonly string[],
  otherSupported: readonly string[],
): string[] {
  const otherSet = new Set(otherSupported);
  const seen = new Set<string>();
  const result: string[] = [];
  for (const cap of preferredOrder) {
    if (otherSet.has(cap) && !seen.has(cap)) {
      seen.add(cap);
      result.push(cap);
    }
  }
  return result;
}

function unrefTimer(timer: ReturnType<typeof setTimeout>): void {
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    const candidate = timer as { unref?: () => void };
    if (typeof candidate.unref === "function") {
      candidate.unref();
    }
  }
}

function closeCodeForError(error: KotoError): number {
  switch (error.code) {
    case "protocol_incompatible":
      return CLOSE_CODE_POLICY_VIOLATION;
    case "unauthorized":
      return CLOSE_CODE_UNAUTHORIZED;
    case "forbidden":
      return CLOSE_CODE_FORBIDDEN;
    case "timeout":
      return CLOSE_CODE_HANDSHAKE_TIMEOUT;
    default:
      return CLOSE_CODE_PROTOCOL_ERROR;
  }
}

function waitForFirstFrame(
  channel: FrameChannel,
  timeoutMs: number,
  signal: AbortSignal | undefined,
  onStart?: () => Promise<void> | void,
): Promise<RawFrame> {
  return new Promise<RawFrame>((resolve, reject) => {
    if (channel.state !== "open") {
      reject(
        new KotoTransportError(
          createKotoError("machine_disconnected", "Channel closed before handshake", true),
        ),
      );
      return;
    }

    if (signal?.aborted) {
      const err = createKotoError("machine_disconnected", "Handshake aborted", false);
      channel.close({ code: 1000, reason: "aborted", error: err });
      reject(new KotoTransportError(err));
      return;
    }

    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = (): void => {
      unsubFrame();
      unsubClose();
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (signal !== undefined) {
        signal.removeEventListener("abort", handleAbort);
      }
    };

    const fail = (err: unknown): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      reject(err);
    };

    const succeed = (frame: RawFrame): void => {
      if (settled) {
        return;
      }
      settled = true;
      cleanup();
      resolve(frame);
    };

    const handleAbort = (): void => {
      const err = createKotoError("machine_disconnected", "Handshake aborted", false);
      channel.close({ code: 1000, reason: "aborted", error: err });
      fail(new KotoTransportError(err));
    };

    const unsubFrame = channel.onFrame((frame) => {
      succeed(frame);
    });

    const unsubClose = channel.onClose((event: FrameChannelCloseEvent) => {
      if (event.error !== undefined) {
        fail(new KotoTransportError(event.error));
        return;
      }
      if (
        event.code === CLOSE_CODE_POLICY_VIOLATION &&
        event.reason?.includes("protocol_incompatible")
      ) {
        fail(
          new KotoTransportError(
            createKotoError(
              "protocol_incompatible",
              "Peer rejected connection as protocol_incompatible",
              false,
            ),
          ),
        );
        return;
      }
      if (event.code === CLOSE_CODE_UNAUTHORIZED) {
        fail(new KotoTransportError(createKotoError("unauthorized", "Unauthorized", false)));
        return;
      }
      if (event.code === CLOSE_CODE_FORBIDDEN) {
        fail(new KotoTransportError(createKotoError("forbidden", "Forbidden", false)));
        return;
      }
      fail(
        new KotoTransportError(
          createKotoError(
            "machine_disconnected",
            event.reason ?? "Channel closed during handshake",
            true,
          ),
        ),
      );
    });

    if (signal !== undefined) {
      signal.addEventListener("abort", handleAbort, { once: true });
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        timer = null;
        const timeoutErr = createKotoError(
          "timeout",
          `Handshake timed out after ${timeoutMs}ms`,
          true,
          { timeoutMs },
        );
        channel.close({
          code: CLOSE_CODE_HANDSHAKE_TIMEOUT,
          reason: "handshake_timeout",
          error: timeoutErr,
        });
        fail(new KotoTransportError(timeoutErr));
      }, timeoutMs);
      unrefTimer(timer);
    }

    if (onStart !== undefined) {
      Promise.resolve()
        .then(() => onStart())
        .catch((err) => {
          if (isKotoTransportError(err)) {
            fail(err);
          } else {
            fail(
              new KotoTransportError(
                createKotoError(
                  "machine_disconnected",
                  err instanceof Error ? err.message : "Failed to send handshake frame",
                  true,
                ),
                { cause: err },
              ),
            );
          }
        });
    }
  });
}

function parseJsonTextFrame(frame: RawFrame, expectedType: "hello" | "hello_ack"): unknown {
  if (frame.kind !== "text") {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `Expected JSON text "${expectedType}" frame during handshake, received binary frame`,
        false,
      ),
    );
  }
  try {
    return JSON.parse(frame.data) as unknown;
  } catch (cause) {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `Invalid JSON payload in "${expectedType}" handshake frame`,
        false,
      ),
      { cause },
    );
  }
}

export async function performClientHandshake(
  channel: FrameChannel,
  options: ClientHandshakeOptions,
): Promise<HandshakeResult> {
  const protocolVersion = options.protocolVersion ?? PROTOCOL_VERSION;
  const localCapabilities = dedupeCapabilities(options.capabilities);
  const timeoutMs = options.timeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;

  const helloFrame: HelloFrame = helloFrameSchema.parse({
    type: "hello",
    protocolVersion,
    role: options.role,
    capabilities: localCapabilities,
    ...(options.deviceId !== undefined ? { deviceId: options.deviceId } : {}),
    ...(options.epochId !== undefined ? { epochId: options.epochId } : {}),
  });

  const serializedHello = JSON.stringify(helloFrame);
  const firstFrame = await waitForFirstFrame(channel, timeoutMs, options.signal, () =>
    channel.send({ kind: "text", data: serializedHello }),
  );

  let decoded: unknown;
  try {
    decoded = parseJsonTextFrame(firstFrame, "hello_ack");
  } catch (err) {
    const kotoErr = isKotoTransportError(err)
      ? err.kotoError
      : createKotoError("protocol_error", "Malformed hello_ack frame", false);
    channel.close({ code: CLOSE_CODE_PROTOCOL_ERROR, reason: kotoErr.code, error: kotoErr });
    throw err;
  }

  const parsed = helloAckFrameSchema.safeParse(decoded);
  if (!parsed.success) {
    const kotoErr = createKotoError(
      "protocol_error",
      "First frame from peer was not a valid hello_ack frame",
      false,
    );
    channel.close({ code: CLOSE_CODE_PROTOCOL_ERROR, reason: kotoErr.code, error: kotoErr });
    throw new KotoTransportError(kotoErr);
  }

  const ack: HelloAckFrame = parsed.data;

  if (ack.error !== undefined) {
    const closeCode = closeCodeForError(ack.error);
    channel.close({ code: closeCode, reason: ack.error.code, error: ack.error });
    throw new KotoTransportError(ack.error);
  }

  if (ack.protocolVersion !== protocolVersion) {
    const mismatchErr = createKotoError(
      "protocol_incompatible",
      `Protocol major version mismatch: local=${protocolVersion}, peer=${ack.protocolVersion}`,
      false,
      {
        localProtocolVersion: protocolVersion,
        peerProtocolVersion: ack.protocolVersion,
      },
    );
    channel.close({
      code: CLOSE_CODE_POLICY_VIOLATION,
      reason: "protocol_incompatible",
      error: mismatchErr,
    });
    throw new KotoTransportError(mismatchErr);
  }

  const peerCapabilities = dedupeCapabilities(ack.capabilities);
  const negotiatedCapabilities = negotiateCapabilities(localCapabilities, peerCapabilities);

  return {
    protocolVersion: ack.protocolVersion,
    localRole: options.role,
    peerRole: ack.role,
    localCapabilities,
    peerCapabilities,
    negotiatedCapabilities,
    epochId: ack.epochId,
    ...(ack.heartbeatIntervalMs !== undefined
      ? { heartbeatIntervalMs: ack.heartbeatIntervalMs }
      : {}),
  };
}

async function sendHandshakeErrorAndClose(
  channel: FrameChannel,
  options: {
    readonly protocolVersion: number;
    readonly role: ProtocolRole;
    readonly epochId: string;
    readonly error: KotoError;
  },
): Promise<never> {
  const ackFrame: HelloAckFrame = helloAckFrameSchema.parse({
    type: "hello_ack",
    protocolVersion: options.protocolVersion,
    role: options.role,
    capabilities: [],
    epochId: options.epochId,
    error: options.error,
  });

  try {
    if (channel.state === "open") {
      await channel.send({ kind: "text", data: JSON.stringify(ackFrame) });
    }
  } catch {
    // Peer may have already disconnected while rejecting.
  }

  channel.close({
    code: closeCodeForError(options.error),
    reason: options.error.code,
    error: options.error,
  });
  throw new KotoTransportError(options.error);
}

export async function performServerHandshake(
  channel: FrameChannel,
  options: ServerHandshakeOptions,
): Promise<HandshakeResult> {
  const protocolVersion = options.protocolVersion ?? PROTOCOL_VERSION;
  const localCapabilities = dedupeCapabilities(options.capabilities);
  const timeoutMs = options.timeoutMs ?? DEFAULT_HANDSHAKE_TIMEOUT_MS;

  const firstFrame = await waitForFirstFrame(channel, timeoutMs, options.signal);

  let decoded: unknown;
  try {
    decoded = parseJsonTextFrame(firstFrame, "hello");
  } catch (err) {
    const kotoErr = isKotoTransportError(err)
      ? err.kotoError
      : createKotoError("protocol_error", "Malformed hello frame", false);
    return sendHandshakeErrorAndClose(channel, {
      protocolVersion,
      role: options.role,
      epochId: options.epochId,
      error: kotoErr,
    });
  }

  const parsed = helloFrameSchema.safeParse(decoded);
  if (!parsed.success) {
    return sendHandshakeErrorAndClose(channel, {
      protocolVersion,
      role: options.role,
      epochId: options.epochId,
      error: createKotoError(
        "protocol_error",
        "First frame from peer was not a valid hello frame",
        false,
      ),
    });
  }

  const hello: HelloFrame = parsed.data;

  if (options.allowedPeerRoles !== undefined && !options.allowedPeerRoles.includes(hello.role)) {
    return sendHandshakeErrorAndClose(channel, {
      protocolVersion,
      role: options.role,
      epochId: options.epochId,
      error: createKotoError(
        "forbidden",
        `Peer role "${hello.role}" is not permitted on this endpoint`,
        false,
        { peerRole: hello.role },
      ),
    });
  }

  if (hello.protocolVersion !== protocolVersion) {
    return sendHandshakeErrorAndClose(channel, {
      protocolVersion,
      role: options.role,
      epochId: options.epochId,
      error: createKotoError(
        "protocol_incompatible",
        `Protocol major version mismatch: peer=${hello.protocolVersion}, supported=${protocolVersion}`,
        false,
        {
          peerProtocolVersion: hello.protocolVersion,
          supportedProtocolVersion: protocolVersion,
        },
      ),
    });
  }

  const peerCapabilities = dedupeCapabilities(hello.capabilities);
  const negotiatedCapabilities = negotiateCapabilities(peerCapabilities, localCapabilities);

  const ackFrame: HelloAckFrame = helloAckFrameSchema.parse({
    type: "hello_ack",
    protocolVersion,
    role: options.role,
    capabilities: negotiatedCapabilities,
    epochId: options.epochId,
    ...(options.heartbeatIntervalMs !== undefined
      ? { heartbeatIntervalMs: options.heartbeatIntervalMs }
      : {}),
  });

  await channel.send({ kind: "text", data: JSON.stringify(ackFrame) });

  return {
    protocolVersion,
    localRole: options.role,
    peerRole: hello.role,
    localCapabilities,
    peerCapabilities,
    negotiatedCapabilities,
    ...(hello.deviceId !== undefined ? { peerDeviceId: hello.deviceId } : {}),
    ...(hello.epochId !== undefined ? { peerEpochId: hello.epochId } : {}),
    epochId: options.epochId,
    ...(options.heartbeatIntervalMs !== undefined
      ? { heartbeatIntervalMs: options.heartbeatIntervalMs }
      : {}),
  };
}
