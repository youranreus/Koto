import type { HelloFrame } from "@koto/protocol";
import { createHelloFrame } from "@koto/transport";

export function createMachineHandshake(capabilities: readonly string[] = []): HelloFrame {
  return createHelloFrame("machine", capabilities);
}
