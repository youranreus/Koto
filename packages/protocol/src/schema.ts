import { z } from "zod";
import { kotoErrorCodeSchema, kotoErrorSchema } from "./errors.ts";
import {
  ephemeralFrameSchema,
  eventFrameSchema,
  helloAckFrameSchema,
  helloFrameSchema,
  PROTOCOL_VERSION,
  protocolRoleSchema,
  reqFrameSchema,
  resFrameSchema,
  subFrameSchema,
  unsubFrameSchema,
  wireFrameSchema,
} from "./frames.ts";
import { jsonValueSchema } from "./json.ts";
import { enrollRoleSchema } from "./uri.ts";

export function buildProtocolJsonSchema(): Record<string, unknown> {
  const registry = z.registry<{ id: string }>();

  registry.add(jsonValueSchema, { id: "JsonValue" });
  registry.add(protocolRoleSchema, { id: "ProtocolRole" });
  registry.add(enrollRoleSchema, { id: "EnrollRole" });
  registry.add(kotoErrorCodeSchema, { id: "KotoErrorCode" });
  registry.add(kotoErrorSchema, { id: "KotoError" });
  registry.add(helloFrameSchema, { id: "HelloFrame" });
  registry.add(helloAckFrameSchema, { id: "HelloAckFrame" });
  registry.add(reqFrameSchema, { id: "ReqFrame" });
  registry.add(resFrameSchema, { id: "ResFrame" });
  registry.add(subFrameSchema, { id: "SubFrame" });
  registry.add(unsubFrameSchema, { id: "UnsubFrame" });
  registry.add(eventFrameSchema, { id: "EventFrame" });
  registry.add(ephemeralFrameSchema, { id: "EphemeralFrame" });
  registry.add(wireFrameSchema, { id: "WireFrame" });

  const exported = z.toJSONSchema(registry, {
    uri: (id) => `#/$defs/${id}`,
  });

  const defs: Record<string, unknown> = {};
  for (const [id, rawSchema] of Object.entries(exported.schemas)) {
    const { $schema: _ignored, ...rest } = rawSchema as Record<string, unknown>;
    defs[id] = rest;
  }

  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "KotoProtocol",
    protocolVersion: PROTOCOL_VERSION,
    $ref: "#/$defs/WireFrame",
    $defs: defs,
  };
}
