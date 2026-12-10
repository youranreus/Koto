import { z } from "zod";
import { jsonObjectSchema } from "./json.ts";

export const KOTO_ERROR_CODES = [
  "protocol_incompatible",
  "protocol_error",
  "slow_consumer",
  "resync_required",
  "machine_disconnected",
  "already_resolved",
  "unauthorized",
  "forbidden",
  "not_found",
  "invalid_request",
  "timeout",
  "rate_limited",
  "conflict",
  "internal_error",
] as const;

export const kotoErrorCodeSchema = z.enum(KOTO_ERROR_CODES);
export type KotoErrorCode = z.infer<typeof kotoErrorCodeSchema>;

export const kotoErrorSchema = z.object({
  code: kotoErrorCodeSchema,
  message: z.string().min(1),
  retryable: z.boolean(),
  details: jsonObjectSchema.optional(),
});
export type KotoError = z.infer<typeof kotoErrorSchema>;
