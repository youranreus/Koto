import { describe, expect, it } from "vitest";
import {
  decodePtyBinaryFrame,
  encodePtyCloseFrame,
  encodePtyCreditFrame,
  encodePtyDataFrame,
  MAX_BINARY_FRAME_BYTES,
  PTY_BINARY_VERSION,
  PTY_FRAME_KIND,
} from "./binary-frame.ts";
import {
  CONTROL_CHANNEL,
  EVENTS_CHANNEL,
  isValidLogicalChannel,
  parseLogicalChannel,
  ptyChannel,
  sessionChannel,
} from "./channels.ts";
import { isKotoTransportError } from "./errors.ts";

describe("logical channels", () => {
  it("parses and formats all four sanctioned logical channels", () => {
    expect(parseLogicalChannel(CONTROL_CHANNEL)).toEqual({
      kind: "control",
      name: "control",
    });
    expect(parseLogicalChannel(EVENTS_CHANNEL)).toEqual({
      kind: "events",
      name: "events",
    });

    const session = sessionChannel("sess-123");
    expect(session).toBe("session:sess-123");
    expect(parseLogicalChannel(session)).toEqual({
      kind: "session",
      name: "session:sess-123",
      sessionId: "sess-123",
    });

    const pty = ptyChannel("term-abc");
    expect(pty).toBe("pty:term-abc");
    expect(parseLogicalChannel(pty)).toEqual({
      kind: "pty",
      name: "pty:term-abc",
      ptyId: "term-abc",
    });
  });

  it("rejects empty identifiers, whitespace, and unknown channel prefixes", () => {
    const invalid = [
      "",
      "unknown",
      "session:",
      "pty:",
      "session:with space",
      "pty:with\nnewline",
      "control:extra",
      "events:extra",
    ];
    for (const candidate of invalid) {
      expect(isValidLogicalChannel(candidate)).toBe(false);
      expect(() => parseLogicalChannel(candidate)).toThrow();
    }
    expect(() => sessionChannel("")).toThrow();
    expect(() => ptyChannel("bad id")).toThrow();
  });
});

describe("binary PTY frame codec", () => {
  it("encodes and decodes a PTY DATA frame with minimal header overhead", () => {
    const payload = new Uint8Array([0x1b, 0x5b, 0x33, 0x31, 0x6d, 0x68, 0x69]);
    const encoded = encodePtyDataFrame("pty:term-1", payload);

    // Header: 1 (version) + 1 (kind) + 2 (streamIdLen) + 10 ("pty:term-1") = 14 bytes
    expect(encoded.byteLength).toBe(14 + payload.byteLength);
    expect(encoded[0]).toBe(PTY_BINARY_VERSION);
    expect(encoded[1]).toBe(PTY_FRAME_KIND.DATA);

    const decoded = decodePtyBinaryFrame(encoded);
    expect(decoded).toEqual({
      kind: "data",
      streamId: "pty:term-1",
      ptyId: "term-1",
      payload,
    });
  });

  it("encodes and decodes a PTY CREDIT frame", () => {
    const encoded = encodePtyCreditFrame("pty:term-42", 65_536);
    const decoded = decodePtyBinaryFrame(encoded);
    expect(decoded).toEqual({
      kind: "credit",
      streamId: "pty:term-42",
      ptyId: "term-42",
      creditBytes: 65_536,
    });
  });

  it("encodes and decodes a PTY CLOSE frame with and without KotoError", () => {
    const normal = decodePtyBinaryFrame(encodePtyCloseFrame("pty:term-1"));
    expect(normal).toEqual({
      kind: "close",
      streamId: "pty:term-1",
      ptyId: "term-1",
    });

    const withError = decodePtyBinaryFrame(
      encodePtyCloseFrame("pty:term-1", {
        code: "slow_consumer",
        message: "PTY credit window exhausted",
        retryable: true,
      }),
    );
    expect(withError).toEqual({
      kind: "close",
      streamId: "pty:term-1",
      ptyId: "term-1",
      error: {
        code: "slow_consumer",
        message: "PTY credit window exhausted",
        retryable: true,
      },
    });
  });

  it("rejects truncated, wrong-version, unknown-kind, non-pty streamId, or oversized frames with protocol_error", () => {
    const captureError = (fn: () => unknown) => {
      try {
        fn();
        return undefined;
      } catch (err) {
        return err;
      }
    };

    // Too short
    const errShort = captureError(() => decodePtyBinaryFrame(new Uint8Array([1, 0, 0])));
    expect(isKotoTransportError(errShort) && errShort.code).toBe("protocol_error");

    // Wrong version
    const valid = encodePtyDataFrame("pty:ok", new Uint8Array([1, 2]));
    const wrongVersion = new Uint8Array(valid);
    wrongVersion[0] = 2;
    const errVersion = captureError(() => decodePtyBinaryFrame(wrongVersion));
    expect(isKotoTransportError(errVersion) && errVersion.code).toBe("protocol_error");

    // Unknown kind
    const badKind = new Uint8Array(valid);
    badKind[1] = 0x7f;
    const errKind = captureError(() => decodePtyBinaryFrame(badKind));
    expect(isKotoTransportError(errKind) && errKind.code).toBe("protocol_error");

    // Non-pty streamId
    const badStream = new Uint8Array([
      PTY_BINARY_VERSION,
      PTY_FRAME_KIND.DATA,
      0,
      7,
      ...new TextEncoder().encode("control"),
    ]);
    const errStream = captureError(() => decodePtyBinaryFrame(badStream));
    expect(isKotoTransportError(errStream) && errStream.code).toBe("protocol_error");

    // Invalid credit frame (non-positive credit)
    const errZeroCredit = captureError(() => encodePtyCreditFrame("pty:ok", 0));
    expect(isKotoTransportError(errZeroCredit) && errZeroCredit.code).toBe("protocol_error");

    // Oversized payload
    const oversized = new Uint8Array(MAX_BINARY_FRAME_BYTES);
    const errOversized = captureError(() => encodePtyDataFrame("pty:ok", oversized));
    expect(isKotoTransportError(errOversized) && errOversized.code).toBe("protocol_error");
  });
});
