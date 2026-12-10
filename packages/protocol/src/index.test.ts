import { describe, expect, it } from "vitest";
import { buildProtocolJsonSchema, helloFrameSchema, PROTOCOL_VERSION } from "./index.ts";

describe("@koto/protocol", () => {
  it("parses a valid hello frame", () => {
    const parsed = helloFrameSchema.parse({
      type: "hello",
      protocolVersion: PROTOCOL_VERSION,
      role: "client",
      capabilities: ["stream-mux"],
    });

    expect(parsed).toEqual({
      type: "hello",
      protocolVersion: 1,
      role: "client",
      capabilities: ["stream-mux"],
    });
  });

  it("exports deterministic JSON Schema from Zod v4", () => {
    const schema = buildProtocolJsonSchema();
    expect(schema.protocolVersion).toBe(1);
    expect(schema.definitions).toHaveProperty("HelloFrame");
  });
});
