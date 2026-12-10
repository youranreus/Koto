import type { HelloFrame } from "@koto/protocol";
import { createHelloFrame } from "@koto/transport";

export function createHubHandshake(capabilities: readonly string[] = []): HelloFrame {
  return createHelloFrame("hub", capabilities);
}
