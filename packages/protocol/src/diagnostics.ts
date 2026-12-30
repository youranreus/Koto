import { z } from "zod";

export const connectionEventSchema = z.object({
  at: z.number().finite(),
  kind: z.enum([
    "connected",
    "disconnected",
    "closed",
    "recovered",
    "retry",
    "network",
    "suspended",
  ]),
  reason: z.enum(["heartbeat_timeout", "manual", "unknown"]).optional(),
  durationMs: z.number().nonnegative().optional(),
});
const sample = z.object({ at: z.number(), ms: z.number().nonnegative() });
const diagnostics = z.object({
  connectedAt: z.number().optional(),
  disconnectedAt: z.number().optional(),
  lastCommunicationAt: z.number().optional(),
  samples: sample.array(),
  latest: sample.optional(),
  timeouts: z.number(),
  disconnects24h: z.number(),
  reconnects1h: z.number(),
  quality: z.enum(["excellent", "good", "fair", "poor"]).optional(),
  averageMs: z.number().optional(),
  peakMs: z.number().optional(),
  events: connectionEventSchema.array(),
});
export type ConnectionDiagnostics = z.infer<typeof diagnostics>;
export const hubConnectionDiagnosticsResultSchema = z.object({
  machines: z.record(z.string(), diagnostics),
  mind: diagnostics.optional(),
});
