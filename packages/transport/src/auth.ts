import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage } from "node:http";
import { createKotoError, KotoTransportError } from "./errors.ts";

export interface OriginPolicy {
  /**
   * Explicit allowlist of permitted Origin header values.
   * Any request that sends an Origin header not in this list is rejected with HTTP 403.
   */
  readonly allowedOrigins?: readonly string[];
  /**
   * Whether requests with no Origin header (e.g., native macOS Swift clients or CLI tools)
   * are permitted to proceed to Bearer token authentication.
   * Defaults to `false` (strict-by-default): missing `Origin` is rejected unless explicitly
   * opted in with `allowMissingOrigin: true`.
   */
  readonly allowMissingOrigin?: boolean;
}

export type TokenVerifier = (token: string, request: IncomingMessage) => boolean | Promise<boolean>;

export interface BearerAuthPolicy {
  readonly token?: string;
  readonly tokens?: readonly string[];
  readonly verifyToken?: TokenVerifier;
}

export function timingSafeTokenEqual(provided: string, expected: string): boolean {
  if (provided.length === 0 || expected.length === 0) {
    return false;
  }
  // Hash both values to fixed 32-byte digests so timingSafeEqual never leaks token length.
  const providedDigest = createHash("sha256").update(provided, "utf8").digest();
  const expectedDigest = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

export function extractBearerToken(authorizationHeader: string | undefined): string | null {
  if (authorizationHeader === undefined) {
    return null;
  }
  const match = /^Bearer\s+(\S+)\s*$/i.exec(authorizationHeader.trim());
  if (match === null) {
    return null;
  }
  const token = match[1];
  return token !== undefined && token.length > 0 ? token : null;
}

function normalizeOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.toLowerCase() === "null" ||
    /\s/.test(trimmed) ||
    trimmed.includes("?") ||
    trimmed.includes("#")
  ) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return null;
  }

  const normalizedInput = trimmed.toLowerCase();
  if (parsed.protocol === "http:" || parsed.protocol === "https:") {
    const normalizedOrigin = parsed.origin.toLowerCase();
    if (normalizedOrigin === "null" || normalizedInput !== normalizedOrigin) {
      return null;
    }
    return normalizedOrigin;
  }

  // Custom schemes (e.g., koto://client): require an authority host and reject path segments.
  if (parsed.host.length === 0 || parsed.pathname.length > 0) {
    return null;
  }

  return `${parsed.protocol}//${parsed.host}`.toLowerCase();
}

export function validateOrigin(originHeader: string | undefined, policy?: OriginPolicy): boolean {
  const allowMissing = policy?.allowMissingOrigin ?? false;
  if (originHeader === undefined) {
    return allowMissing;
  }

  const normalized = normalizeOrigin(originHeader);
  if (normalized === null) {
    return false;
  }

  const allowed = policy?.allowedOrigins;
  if (allowed === undefined || allowed.length === 0) {
    return false;
  }

  return allowed.some((entry) => {
    const normalizedAllowed = normalizeOrigin(entry);
    return normalizedAllowed !== null && normalized === normalizedAllowed;
  });
}

export async function verifyBearerToken(
  request: IncomingMessage,
  policy: BearerAuthPolicy,
): Promise<boolean> {
  const rawAuth = request.headers.authorization;
  const headerValue = Array.isArray(rawAuth) ? rawAuth[0] : rawAuth;
  const provided = extractBearerToken(headerValue);
  if (provided === null) {
    return false;
  }

  if (policy.verifyToken !== undefined) {
    return Boolean(await policy.verifyToken(provided, request));
  }

  const candidates: string[] = [];
  if (policy.token !== undefined) {
    candidates.push(policy.token);
  }
  if (policy.tokens !== undefined) {
    candidates.push(...policy.tokens);
  }
  if (candidates.length === 0) {
    return false;
  }

  let matched = false;
  for (const expected of candidates) {
    if (timingSafeTokenEqual(provided, expected)) {
      matched = true;
    }
  }
  return matched;
}

export function isLoopbackAddress(address: string | undefined): boolean {
  if (address === undefined) {
    return false;
  }
  return address === "127.0.0.1" || address === "::1" || address === "::ffff:127.0.0.1";
}

export function isStrictIpv4LoopbackHost(hostname: string): boolean {
  return hostname === "127.0.0.1";
}

export function isLoopbackHostname(hostname: string): boolean {
  return hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
}

export function assertLoopbackUrl(endpoint: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch (cause) {
    throw new KotoTransportError(
      createKotoError("protocol_error", `Invalid loopback WebSocket URL: "${endpoint}"`, false),
      { cause },
    );
  }

  if (parsed.protocol !== "ws:") {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `LocalLoopbackAdapter requires ws:// protocol, got "${parsed.protocol}"`,
        false,
        { protocol: parsed.protocol },
      ),
    );
  }

  if (!isStrictIpv4LoopbackHost(parsed.hostname)) {
    throw new KotoTransportError(
      createKotoError(
        "protocol_error",
        `LocalLoopbackAdapter requires 127.0.0.1 host, got "${parsed.hostname}"`,
        false,
        { hostname: parsed.hostname },
      ),
    );
  }

  return parsed;
}

export function assertWssEndpointUrl(
  endpoint: string,
  options?: { readonly allowInsecureLoopbackWs?: boolean },
): URL {
  let parsed: URL;
  try {
    parsed = new URL(endpoint);
  } catch (cause) {
    throw new KotoTransportError(
      createKotoError("protocol_error", `Invalid WebSocket endpoint URL: "${endpoint}"`, false),
      { cause },
    );
  }

  if (parsed.protocol === "wss:") {
    return parsed;
  }

  if (
    parsed.protocol === "ws:" &&
    options?.allowInsecureLoopbackWs === true &&
    isLoopbackHostname(parsed.hostname)
  ) {
    return parsed;
  }

  throw new KotoTransportError(
    createKotoError(
      "protocol_error",
      `WssOutboundAdapter requires wss:// for remote endpoints (got "${parsed.protocol}//${parsed.hostname}")`,
      false,
      { protocol: parsed.protocol, hostname: parsed.hostname },
    ),
  );
}
