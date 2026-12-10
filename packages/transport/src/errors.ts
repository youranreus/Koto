import {
  type JsonObject,
  type KotoError,
  type KotoErrorCode,
  kotoErrorSchema,
} from "@koto/protocol";

export function createKotoError(
  code: KotoErrorCode,
  message: string,
  retryable: boolean,
  details?: JsonObject,
): KotoError {
  const candidate: KotoError =
    details !== undefined ? { code, message, retryable, details } : { code, message, retryable };
  return kotoErrorSchema.parse(candidate);
}

export class KotoTransportError extends Error {
  readonly kotoError: KotoError;
  readonly code: KotoErrorCode;
  readonly retryable: boolean;
  readonly details?: JsonObject;

  constructor(error: KotoError, options?: ErrorOptions) {
    const validated = kotoErrorSchema.parse(error);
    super(validated.message, options);
    this.name = "KotoTransportError";
    this.kotoError = validated;
    this.code = validated.code;
    this.retryable = validated.retryable;
    if (validated.details !== undefined) {
      this.details = validated.details;
    }
  }
}

export function isKotoTransportError(value: unknown): value is KotoTransportError {
  return value instanceof KotoTransportError;
}
