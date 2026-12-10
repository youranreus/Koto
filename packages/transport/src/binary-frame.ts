import { type KotoError, kotoErrorSchema, PROTOCOL_VERSION } from "@koto/protocol";
import { type PtyChannelName, parseLogicalChannel } from "./channels.ts";
import { createKotoError, KotoTransportError } from "./errors.ts";

export const PTY_BINARY_VERSION = PROTOCOL_VERSION;
export const MAX_BINARY_FRAME_BYTES = 4 * 1024 * 1024; // 4 MiB per ADR-0008
export const MAX_STREAM_ID_BYTES = 256;
const BINARY_HEADER_FIXED_BYTES = 4;

export const PTY_FRAME_KIND = {
  DATA: 0x00,
  CREDIT: 0x01,
  CLOSE: 0x02,
} as const;

export type PtyBinaryFrame =
  | {
      readonly kind: "data";
      readonly streamId: PtyChannelName;
      readonly ptyId: string;
      readonly payload: Uint8Array;
    }
  | {
      readonly kind: "credit";
      readonly streamId: PtyChannelName;
      readonly ptyId: string;
      readonly creditBytes: number;
    }
  | {
      readonly kind: "close";
      readonly streamId: PtyChannelName;
      readonly ptyId: string;
      readonly error?: KotoError;
    };

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

function parsePtyStreamId(streamId: string): {
  readonly name: PtyChannelName;
  readonly ptyId: string;
} {
  const parsed = parseLogicalChannel(streamId);
  if (parsed.kind !== "pty") {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `Binary PTY frame requires a pty:<ptyId> streamId, got "${streamId}"`,
        false,
        { streamId },
      ),
    );
  }
  return { name: parsed.name, ptyId: parsed.ptyId };
}

function encodeHeaderAndPayload(
  streamId: string,
  kindByte: number,
  payload: Uint8Array,
): Uint8Array {
  const { name } = parsePtyStreamId(streamId);
  const streamIdBytes = textEncoder.encode(name);
  if (streamIdBytes.byteLength === 0 || streamIdBytes.byteLength > MAX_STREAM_ID_BYTES) {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `PTY streamId byte length out of bounds: ${streamIdBytes.byteLength}`,
        false,
      ),
    );
  }

  const totalBytes = BINARY_HEADER_FIXED_BYTES + streamIdBytes.byteLength + payload.byteLength;
  if (totalBytes > MAX_BINARY_FRAME_BYTES) {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `Binary PTY frame exceeds max size (${totalBytes} > ${MAX_BINARY_FRAME_BYTES})`,
        false,
        { totalBytes, maxBytes: MAX_BINARY_FRAME_BYTES },
      ),
    );
  }

  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
  view.setUint8(0, PTY_BINARY_VERSION);
  view.setUint8(1, kindByte);
  view.setUint16(2, streamIdBytes.byteLength, false);
  out.set(streamIdBytes, BINARY_HEADER_FIXED_BYTES);
  out.set(payload, BINARY_HEADER_FIXED_BYTES + streamIdBytes.byteLength);
  return out;
}

export function encodePtyDataFrame(streamId: PtyChannelName, payload: Uint8Array): Uint8Array {
  return encodeHeaderAndPayload(streamId, PTY_FRAME_KIND.DATA, payload);
}

export function encodePtyCreditFrame(streamId: PtyChannelName, creditBytes: number): Uint8Array {
  if (!Number.isInteger(creditBytes) || creditBytes <= 0 || creditBytes > 0xffff_ffff) {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `PTY creditBytes must be a positive uint32 integer, got ${creditBytes}`,
        false,
      ),
    );
  }
  const payload = new Uint8Array(4);
  new DataView(payload.buffer).setUint32(0, creditBytes, false);
  return encodeHeaderAndPayload(streamId, PTY_FRAME_KIND.CREDIT, payload);
}

export function encodePtyCloseFrame(streamId: PtyChannelName, error?: KotoError): Uint8Array {
  let payload: Uint8Array;
  if (error !== undefined) {
    const validated = kotoErrorSchema.parse(error);
    payload = textEncoder.encode(JSON.stringify(validated));
  } else {
    payload = new Uint8Array(0);
  }
  return encodeHeaderAndPayload(streamId, PTY_FRAME_KIND.CLOSE, payload);
}

export function decodePtyBinaryFrame(frame: Uint8Array): PtyBinaryFrame {
  if (frame.byteLength > MAX_BINARY_FRAME_BYTES) {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `Binary PTY frame exceeds max size (${frame.byteLength} > ${MAX_BINARY_FRAME_BYTES})`,
        false,
        { totalBytes: frame.byteLength, maxBytes: MAX_BINARY_FRAME_BYTES },
      ),
    );
  }
  if (frame.byteLength < BINARY_HEADER_FIXED_BYTES) {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `Binary PTY frame too short (${frame.byteLength} bytes)`,
        false,
      ),
    );
  }

  const view = new DataView(frame.buffer, frame.byteOffset, frame.byteLength);
  const version = view.getUint8(0);
  if (version !== PTY_BINARY_VERSION) {
    throw new KotoTransportError(
      createKotoError("protocol_error", `Unsupported binary PTY frame version: ${version}`, false, {
        version,
      }),
    );
  }

  const kindByte = view.getUint8(1);
  const streamIdLen = view.getUint16(2, false);
  const payloadOffset = BINARY_HEADER_FIXED_BYTES + streamIdLen;
  if (streamIdLen === 0 || streamIdLen > MAX_STREAM_ID_BYTES || payloadOffset > frame.byteLength) {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `Malformed binary PTY frame streamId length: ${streamIdLen}`,
        false,
      ),
    );
  }

  let rawStreamId: string;
  try {
    rawStreamId = textDecoder.decode(frame.subarray(BINARY_HEADER_FIXED_BYTES, payloadOffset));
  } catch (cause) {
    throw new KotoTransportError(
      createKotoError("protocol_error", "Invalid UTF-8 streamId in binary PTY frame", false),
      { cause },
    );
  }

  const { name: streamId, ptyId } = parsePtyStreamId(rawStreamId);
  const payloadView = frame.subarray(payloadOffset);

  if (kindByte === PTY_FRAME_KIND.DATA) {
    return {
      kind: "data",
      streamId,
      ptyId,
      payload: payloadView.slice(),
    };
  }

  if (kindByte === PTY_FRAME_KIND.CREDIT) {
    if (payloadView.byteLength !== 4) {
      throw new KotoTransportError(
        createKotoError(
          "protocol_error",
          `Binary PTY CREDIT frame payload must be 4 bytes, got ${payloadView.byteLength}`,
          false,
        ),
      );
    }
    const creditBytes = new DataView(
      payloadView.buffer,
      payloadView.byteOffset,
      payloadView.byteLength,
    ).getUint32(0, false);
    if (creditBytes === 0) {
      throw new KotoTransportError(
        createKotoError("protocol_error", "Binary PTY CREDIT frame creditBytes must be > 0", false),
      );
    }
    return {
      kind: "credit",
      streamId,
      ptyId,
      creditBytes,
    };
  }

  if (kindByte === PTY_FRAME_KIND.CLOSE) {
    if (payloadView.byteLength === 0) {
      return { kind: "close", streamId, ptyId };
    }
    try {
      const parsedJson: unknown = JSON.parse(textDecoder.decode(payloadView));
      const error = kotoErrorSchema.parse(parsedJson);
      return { kind: "close", streamId, ptyId, error };
    } catch (cause) {
      throw new KotoTransportError(
        createKotoError(
          "protocol_error",
          "Malformed error payload in binary PTY CLOSE frame",
          false,
        ),
        { cause },
      );
    }
  }

  throw new KotoTransportError(
    createKotoError("protocol_error", `Unknown binary PTY frame kind: ${kindByte}`, false, {
      kindByte,
    }),
  );
}
