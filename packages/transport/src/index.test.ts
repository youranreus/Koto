import { describe, expect, it } from "vitest";
import { createHelloFrame } from "./index.ts";

describe("@koto/transport", () => {
  it("creates a validated hello frame for a transport role", () => {
    const frame = createHelloFrame("machine", ["stream-mux", "pty-binary"]);
    expect(frame.protocolVersion).toBe(1);
    expect(frame.role).toBe("machine");
    expect(frame.capabilities).toEqual(["stream-mux", "pty-binary"]);
  });
});
