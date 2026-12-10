import { describe, expect, it } from "vitest";
import { createHubHandshake } from "./index.ts";

describe("@koto/hub", () => {
  it("builds a hub hello handshake", () => {
    const handshake = createHubHandshake(["fts5-index", "hermes-sidecar"]);
    expect(handshake.role).toBe("hub");
    expect(handshake.protocolVersion).toBe(1);
    expect(handshake.capabilities).toEqual(["fts5-index", "hermes-sidecar"]);
  });
});
