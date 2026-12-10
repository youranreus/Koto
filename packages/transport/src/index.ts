import {
  type HelloFrame,
  helloFrameSchema,
  PROTOCOL_VERSION,
  type ProtocolRole,
} from "@koto/protocol";

export type StreamChannelKind = "control" | "events" | "session" | "pty";

export function createHelloFrame(role: ProtocolRole, capabilities: readonly string[]): HelloFrame {
  return helloFrameSchema.parse({
    type: "hello",
    protocolVersion: PROTOCOL_VERSION,
    role,
    capabilities: [...capabilities],
  });
}
