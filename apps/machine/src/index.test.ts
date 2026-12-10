import { describe, expect, it } from "vitest";
import { createMachineHandshake } from "./index.ts";

describe("@koto/machine", () => {
  it("builds a machine hello handshake", () => {
    const handshake = createMachineHandshake(["loopback", "worktree"]);
    expect(handshake.role).toBe("machine");
    expect(handshake.protocolVersion).toBe(1);
    expect(handshake.capabilities).toEqual(["loopback", "worktree"]);
  });
});
