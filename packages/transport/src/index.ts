import {
  type HelloFrame,
  helloFrameSchema,
  PROTOCOL_VERSION,
  type ProtocolRole,
} from "@koto/protocol";

export function createHelloFrame(role: ProtocolRole, capabilities: readonly string[]): HelloFrame {
  return helloFrameSchema.parse({
    type: "hello",
    protocolVersion: PROTOCOL_VERSION,
    role,
    capabilities: [...capabilities],
  });
}
