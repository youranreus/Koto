import { createPrivateKey, type KeyObject, sign } from "node:crypto";
import { APNS_JWT_REFRESH_INTERVAL_MS } from "@koto/protocol";

export interface ApnsJwtProviderOptions {
  readonly teamId: string;
  readonly keyId: string;
  readonly privateKeyPem: string;
  readonly refreshIntervalMs?: number;
  readonly now?: () => number;
}

/**
 * Validates that a PEM string is a usable EC P-256 (prime256v1) private key suitable for APNs ES256 JWT signing.
 */
export function parseApnsPrivateKey(pem: string): KeyObject {
  const key = createPrivateKey(pem);
  if (key.type !== "private" || key.asymmetricKeyType !== "ec") {
    throw new Error("APNs private key must be an EC private key");
  }
  const curve = key.asymmetricKeyDetails?.namedCurve;
  if (curve !== "prime256v1") {
    throw new Error(`APNs private key must use P-256 (prime256v1), got "${curve ?? "unknown"}"`);
  }
  return key;
}

/**
 * Signs and caches Apple APNs ES256 provider JWTs (IEEE P1363 raw 64-byte signature)
 * with automatic refresh well before Apple's 60-minute expiry window.
 */
export class ApnsJwtProvider {
  private readonly teamId: string;
  private readonly keyId: string;
  private readonly privateKey: KeyObject;
  private readonly refreshIntervalMs: number;
  private readonly now: () => number;

  private cachedToken: string | null = null;
  private cachedIssuedAtMs = 0;

  constructor(options: ApnsJwtProviderOptions) {
    const teamId = options.teamId.trim();
    const keyId = options.keyId.trim();
    if (teamId.length === 0) {
      throw new Error("APNs teamId must not be empty");
    }
    if (keyId.length === 0) {
      throw new Error("APNs keyId must not be empty");
    }
    this.teamId = teamId;
    this.keyId = keyId;
    this.privateKey = parseApnsPrivateKey(options.privateKeyPem);
    this.refreshIntervalMs = Math.max(
      1_000,
      options.refreshIntervalMs ?? APNS_JWT_REFRESH_INTERVAL_MS,
    );
    this.now = options.now ?? (() => Date.now());
  }

  getToken(nowMs: number = this.now()): string {
    if (this.cachedToken !== null && nowMs - this.cachedIssuedAtMs < this.refreshIntervalMs) {
      return this.cachedToken;
    }
    const header = Buffer.from(JSON.stringify({ alg: "ES256", kid: this.keyId }), "utf8").toString(
      "base64url",
    );
    const iat = Math.floor(nowMs / 1000);
    const payload = Buffer.from(JSON.stringify({ iss: this.teamId, iat }), "utf8").toString(
      "base64url",
    );
    const signingInput = `${header}.${payload}`;
    const signature = sign("sha256", Buffer.from(signingInput, "utf8"), {
      key: this.privateKey,
      dsaEncoding: "ieee-p1363",
    }).toString("base64url");

    const token = `${signingInput}.${signature}`;
    this.cachedToken = token;
    this.cachedIssuedAtMs = nowMs;
    return token;
  }

  invalidate(): void {
    this.cachedToken = null;
    this.cachedIssuedAtMs = 0;
  }
}
