import { z } from "zod";

export const PROTOCOL_VERSION = 1 as const;

export const protocolRoleSchema = z.enum(["client", "machine", "hub"]);
export type ProtocolRole = z.infer<typeof protocolRoleSchema>;

export const helloFrameSchema = z.object({
  type: z.literal("hello"),
  protocolVersion: z.number().int().positive(),
  role: protocolRoleSchema,
  capabilities: z.array(z.string()),
});
export type HelloFrame = z.infer<typeof helloFrameSchema>;

export function buildProtocolJsonSchema(): Record<string, unknown> {
  return {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "KotoProtocol",
    protocolVersion: PROTOCOL_VERSION,
    definitions: {
      ProtocolRole: z.toJSONSchema(protocolRoleSchema),
      HelloFrame: z.toJSONSchema(helloFrameSchema),
    },
  };
}
