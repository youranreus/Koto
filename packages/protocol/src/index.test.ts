import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildProtocolJsonSchema,
  helloFrameSchema,
  kotoErrorSchema,
  PROTOCOL_VERSION,
  wireFrameSchema,
} from "./index.ts";

interface GoldenVectorsFile {
  frames: Array<{ name: string; frame: unknown }>;
  errors: Array<{ name: string; error: unknown }>;
  unknownEnumVectors: Array<{
    name: string;
    expectedUnknownRole?: string;
    expectedUnknownErrorCode?: string;
    frame: unknown;
  }>;
}

const srcDir = dirname(fileURLToPath(import.meta.url));
const fixturesPath = resolve(srcDir, "../fixtures/golden-vectors.json");

function loadGoldenVectors(): GoldenVectorsFile {
  return JSON.parse(readFileSync(fixturesPath, "utf8")) as GoldenVectorsFile;
}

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

  it("exports deterministic JSON Schema Draft 2020-12 from Zod v4", () => {
    const schema = buildProtocolJsonSchema();
    expect(schema.protocolVersion).toBe(1);
    expect(schema.$defs).toMatchObject({
      JsonValue: expect.any(Object),
      ProtocolRole: expect.any(Object),
      EnrollRole: expect.any(Object),
      KotoErrorCode: expect.any(Object),
      KotoError: expect.any(Object),
      HelloFrame: expect.any(Object),
      HelloAckFrame: expect.any(Object),
      ReqFrame: expect.any(Object),
      ResFrame: expect.any(Object),
      SubFrame: expect.any(Object),
      UnsubFrame: expect.any(Object),
      EventFrame: expect.any(Object),
      EphemeralFrame: expect.any(Object),
      WireFrame: expect.any(Object),
    });

    // Repeated invocations must be deeply identical
    expect(buildProtocolJsonSchema()).toEqual(schema);
  });

  it("keeps @koto/protocol runtime source free of Node I/O imports", () => {
    const sourceFiles = readdirSync(srcDir).filter(
      (file) => file.endsWith(".ts") && !file.endsWith(".test.ts"),
    );
    for (const file of sourceFiles) {
      const content = readFileSync(resolve(srcDir, file), "utf8");
      expect(content, `${file} must not import node:* modules`).not.toMatch(/from\s+["']node:/);
    }
  });

  it("round-trips all cross-language golden vectors losslessly through Zod", () => {
    const vectors = loadGoldenVectors();
    const seenTypes = new Set<string>();

    for (const entry of vectors.frames) {
      const parsed = wireFrameSchema.parse(entry.frame);
      seenTypes.add(parsed.type);
      const serialized = JSON.parse(JSON.stringify(parsed)) as unknown;
      expect(serialized, `frame golden vector "${entry.name}"`).toEqual(entry.frame);
    }

    expect([...seenTypes].sort()).toEqual([
      "ephemeral",
      "event",
      "hello",
      "hello_ack",
      "req",
      "res",
      "sub",
      "unsub",
    ]);

    for (const entry of vectors.errors) {
      const parsed = kotoErrorSchema.parse(entry.error);
      const serialized = JSON.parse(JSON.stringify(parsed)) as unknown;
      expect(serialized, `error golden vector "${entry.name}"`).toEqual(entry.error);
    }

    for (const entry of vectors.unknownEnumVectors) {
      // Strict TS schema rejects future unknown enum values (Swift decodes them to .unknown(String))
      expect(
        wireFrameSchema.safeParse(entry.frame).success,
        `unknown enum vector "${entry.name}" should fail strict v1 TS enum validation`,
      ).toBe(false);
    }
  });
});
