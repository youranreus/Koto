import { execFileSync } from "node:child_process";
import { generateKeyPairSync, type KeyObject, verify } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import {
  createSecureServer,
  type Http2SecureServer,
  constants as http2Constants,
  type ServerHttp2Stream,
} from "node:http2";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveHubConfig } from "../config.ts";
import { ApnsHttp2Client } from "./client.ts";
import { buildApnsCollapseId } from "./collapse-id.ts";
import { ApnsJwtProvider } from "./jwt.ts";

interface CapturedApnsRequest {
  readonly method: string;
  readonly path: string;
  readonly deviceToken: string;
  readonly authorization?: string;
  readonly apnsTopic?: string;
  readonly apnsPushType?: string;
  readonly apnsPriority?: string;
  readonly apnsCollapseId?: string;
  readonly apnsExpiration?: string;
  readonly body: Record<string, unknown>;
}

function generateTestApnsKeyPair(): {
  readonly privateKeyPem: string;
  readonly publicKey: KeyObject;
} {
  const { privateKey, publicKey } = generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  return {
    privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    publicKey,
  };
}

function generateSelfSignedCert(tempDir: string): {
  readonly key: Buffer;
  readonly cert: Buffer;
} {
  const keyPath = join(tempDir, "apns-mock-key.pem");
  const certPath = join(tempDir, "apns-mock-cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "ec",
      "-pkeyopt",
      "ec_paramgen_curve:prime256v1",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "pipe" },
  );
  return {
    key: readFileSync(keyPath),
    cert: readFileSync(certPath),
  };
}

function verifyEs256Jwt(
  token: string,
  publicKey: KeyObject,
): {
  readonly header: { alg: string; kid: string };
  readonly payload: { iss: string; iat: number };
} {
  const parts = token.split(".");
  expect(parts).toHaveLength(3);
  const [headerB64, payloadB64, sigB64] = parts as [string, string, string];
  const sigBuf = Buffer.from(sigB64, "base64url");
  expect(sigBuf.byteLength).toBe(64); // Raw IEEE P1363 r||s for P-256
  const valid = verify(
    "sha256",
    Buffer.from(`${headerB64}.${payloadB64}`, "utf8"),
    { key: publicKey, dsaEncoding: "ieee-p1363" },
    sigBuf,
  );
  expect(valid).toBe(true);
  return {
    header: JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8")) as {
      alg: string;
      kid: string;
    },
    payload: JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as {
      iss: string;
      iat: number;
    },
  };
}

describe("APNs ES256 JWT, Config Resolution, Collapse ID & HTTP/2 Client", () => {
  const tempDirs: string[] = [];
  const servers: Http2SecureServer[] = [];
  const clients: ApnsHttp2Client[] = [];

  afterEach(async () => {
    for (const client of clients.splice(0)) {
      await client.close();
    }
    for (const server of servers.splice(0)) {
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
    }
    for (const dir of tempDirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("builds deterministic apns-collapse-id within APNs 64-byte UTF-8 ceiling", () => {
    const dpId = buildApnsCollapseId("dispatch_proposal", "dp_abc123");
    const rrId = buildApnsCollapseId("runtime_request", "rr_xyz789");
    expect(dpId).toBe("koto-dp-dp_abc123");
    expect(rrId).toBe("koto-rr-rr_xyz789");
    expect(buildApnsCollapseId("dispatch_proposal", "dp_abc123")).toBe(dpId);

    const veryLongId = "proposal_".repeat(20);
    const hashed = buildApnsCollapseId("dispatch_proposal", veryLongId);
    expect(Buffer.byteLength(hashed, "utf8")).toBeLessThanOrEqual(64);
    expect(hashed).toMatch(/^koto-dp-h-[0-9a-f]+$/);
    expect(buildApnsCollapseId("dispatch_proposal", veryLongId)).toBe(hashed);
  });

  it("signs valid ES256 JWTs, caches within refresh window, refreshes before expiry, and supports invalidation", () => {
    const { privateKeyPem, publicKey } = generateTestApnsKeyPair();
    let nowMs = Date.parse("2026-12-12T06:00:00.000Z");

    const provider = new ApnsJwtProvider({
      teamId: "TEAM123456",
      keyId: "KEY1234567",
      privateKeyPem,
      refreshIntervalMs: 50 * 60 * 1000,
      now: () => nowMs,
    });

    const token1 = provider.getToken();
    const decoded1 = verifyEs256Jwt(token1, publicKey);
    expect(decoded1.header).toEqual({ alg: "ES256", kid: "KEY1234567" });
    expect(decoded1.payload.iss).toBe("TEAM123456");
    expect(decoded1.payload.iat).toBe(Math.floor(nowMs / 1000));

    // Within 50m refresh window -> cached identical token
    nowMs += 49 * 60 * 1000;
    expect(provider.getToken()).toBe(token1);

    // At 50m -> refreshed automatically with updated iat
    nowMs += 60 * 1000;
    const token2 = provider.getToken();
    expect(token2).not.toBe(token1);
    const decoded2 = verifyEs256Jwt(token2, publicKey);
    expect(decoded2.payload.iat).toBe(Math.floor(nowMs / 1000));

    // Explicit invalidate (e.g., on 403 ExpiredProviderToken) forces immediate re-sign
    nowMs += 5_000;
    provider.invalidate();
    const token3 = provider.getToken();
    expect(token3).not.toBe(token2);
    const decoded3 = verifyEs256Jwt(token3, publicKey);
    expect(decoded3.payload.iat).toBe(Math.floor(nowMs / 1000));
  });

  it("resolves APNs config from .p8 path or Base64 and gracefully disables when omitted or invalid", () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-apns-cfg-"));
    tempDirs.push(dir);
    const { privateKeyPem } = generateTestApnsKeyPair();
    const keyFile = join(dir, "apns.p8");
    writeFileSync(keyFile, privateKeyPem, { mode: 0o600 });

    // 1. Omitted -> cleanly disabled
    const omitted = resolveHubConfig({}, {});
    expect(omitted.apns.enabled).toBe(false);
    expect(omitted.apns.configured).toBe(false);

    // 2. .p8 file path via KOTO_APNS_KEY_PATH
    const fromFile = resolveHubConfig(
      {},
      {
        KOTO_APNS_TEAM_ID: "TEAM123456",
        KOTO_APNS_KEY_ID: "KEY1234567",
        KOTO_APNS_BUNDLE_ID: "dev.koto.ios",
        KOTO_APNS_ENVIRONMENT: "sandbox",
        KOTO_APNS_KEY_PATH: keyFile,
      },
    );
    expect(fromFile.apns.enabled).toBe(true);
    expect(fromFile.apns.environment).toBe("sandbox");
    expect(fromFile.apns.bundleId).toBe("dev.koto.ios");

    // 3. Base64 via KOTO_APNS_PRIVATE_KEY_BASE64
    const fromBase64 = resolveHubConfig(
      {},
      {
        KOTO_APNS_TEAM_ID: "TEAM123456",
        KOTO_APNS_KEY_ID: "KEY1234567",
        KOTO_APNS_BUNDLE_ID: "dev.koto.ios",
        KOTO_APNS_PRIVATE_KEY_BASE64: Buffer.from(privateKeyPem, "utf8").toString("base64"),
      },
    );
    expect(fromBase64.apns.enabled).toBe(true);
    expect(fromBase64.apns.environment).toBe("production");

    // 4. Invalid key PEM -> gracefully disabled with safe diagnostic reason (no key leakage)
    const invalid = resolveHubConfig(
      {},
      {
        KOTO_APNS_TEAM_ID: "TEAM123456",
        KOTO_APNS_KEY_ID: "KEY1234567",
        KOTO_APNS_BUNDLE_ID: "dev.koto.ios",
        KOTO_APNS_KEY_BASE64: Buffer.from("SECRET_NOT_A_KEY", "utf8").toString("base64"),
      },
    );
    expect(invalid.apns.enabled).toBe(false);
    expect(invalid.apns.configured).toBe(true);
    expect(invalid.apns.disabledReason).toBe("invalid_apns_private_key");
    expect(invalid.apns.disabledReason).not.toContain("SECRET_NOT_A_KEY");
  });

  it("sends HTTP/2 pushes with JWT, retries once on ExpiredProviderToken, and classifies 410/400 invalid tokens", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-apns-h2-"));
    tempDirs.push(dir);
    const tls = generateSelfSignedCert(dir);
    const { privateKeyPem, publicKey } = generateTestApnsKeyPair();

    const captured: CapturedApnsRequest[] = [];
    let nextStatusOverride: Array<{ status: number; reason?: string }> = [];

    const server = createSecureServer({ key: tls.key, cert: tls.cert });
    servers.push(server);

    server.on("stream", (stream: ServerHttp2Stream, headers) => {
      const chunks: Buffer[] = [];
      stream.on("data", (chunk: Buffer) => chunks.push(chunk));
      stream.on("end", () => {
        const path = String(headers[":path"] ?? "");
        const deviceToken = path.replace(/^\/3\/device\//, "");
        const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown>;
        captured.push({
          method: String(headers[":method"] ?? ""),
          path,
          deviceToken,
          ...(typeof headers.authorization === "string"
            ? { authorization: headers.authorization }
            : {}),
          ...(typeof headers["apns-topic"] === "string"
            ? { apnsTopic: headers["apns-topic"] }
            : {}),
          ...(typeof headers["apns-push-type"] === "string"
            ? { apnsPushType: headers["apns-push-type"] }
            : {}),
          ...(typeof headers["apns-priority"] === "string"
            ? { apnsPriority: headers["apns-priority"] }
            : {}),
          ...(typeof headers["apns-collapse-id"] === "string"
            ? { apnsCollapseId: headers["apns-collapse-id"] }
            : {}),
          ...(typeof headers["apns-expiration"] === "string"
            ? { apnsExpiration: headers["apns-expiration"] }
            : {}),
          body,
        });

        const next = nextStatusOverride.shift() ?? { status: 200 };
        if (next.status === 200) {
          stream.respond({ ":status": 200, "apns-id": "mock-apns-id-1" });
          stream.end();
        } else {
          stream.respond({ ":status": next.status, "content-type": "application/json" });
          stream.end(JSON.stringify({ reason: next.reason ?? "Unknown" }));
        }
      });
    });

    const port = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        resolve((server.address() as AddressInfo).port);
      });
    });

    let nowMs = Date.parse("2026-12-12T06:00:00.000Z");
    const client = new ApnsHttp2Client({
      teamId: "TEAM123456",
      keyId: "KEY1234567",
      bundleId: "dev.koto.ios",
      environment: "sandbox",
      privateKeyPem,
      endpoint: `https://127.0.0.1:${port}`,
      ca: tls.cert,
      now: () => nowMs,
    });
    clients.push(client);

    const tokenA = "a".repeat(64);
    const resOk = await client.send({
      deviceToken: tokenA,
      pushType: "alert",
      priority: 10,
      collapseId: "koto-dp-prop1",
      expirationEpochSeconds: Math.floor((nowMs + 900_000) / 1000),
      payload: {
        aps: {
          alert: { title: "Approve Dispatch", body: "Create session" },
          category: "KOTO_APPROVAL_DISPATCH_PROPOSAL",
        },
      },
    });
    expect(resOk.ok).toBe(true);
    expect(resOk.status).toBe(200);
    expect(resOk.apnsId).toBe("mock-apns-id-1");
    expect(captured).toHaveLength(1);
    const firstReq = captured[0];
    if (firstReq === undefined || firstReq.authorization === undefined) {
      throw new Error("Expected first captured APNs request with authorization header");
    }
    expect(firstReq.method).toBe("POST");
    expect(firstReq.path).toBe(`/3/device/${tokenA}`);
    expect(firstReq.apnsTopic).toBe("dev.koto.ios");
    expect(firstReq.apnsPushType).toBe("alert");
    expect(firstReq.apnsPriority).toBe("10");
    expect(firstReq.apnsCollapseId).toBe("koto-dp-prop1");
    expect(firstReq.authorization.startsWith("bearer ")).toBe(true);
    const jwt1 = firstReq.authorization.slice("bearer ".length);
    verifyEs256Jwt(jwt1, publicKey);

    // 403 ExpiredProviderToken -> invalidates JWT and retries ONCE with fresh JWT
    nowMs += 10_000;
    nextStatusOverride = [{ status: 403, reason: "ExpiredProviderToken" }, { status: 200 }];
    const resRetried = await client.send({
      deviceToken: tokenA,
      pushType: "background",
      priority: 5,
      collapseId: "koto-dp-prop1",
      payload: { aps: { "content-available": 1 } },
    });
    expect(resRetried.ok).toBe(true);
    expect(captured).toHaveLength(3);
    const expiredAuth = captured[1]?.authorization;
    const retriedAuth = captured[2]?.authorization;
    if (expiredAuth === undefined || retriedAuth === undefined) {
      throw new Error("Expected authorization headers on expired and retried requests");
    }
    const expiredAttemptJwt = expiredAuth.slice("bearer ".length);
    const retriedJwt = retriedAuth.slice("bearer ".length);
    expect(expiredAttemptJwt).toBe(jwt1);
    expect(retriedJwt).not.toBe(jwt1);
    verifyEs256Jwt(retriedJwt, publicKey);

    // 410 Unregistered & 400 BadDeviceToken -> classified as invalid token
    nextStatusOverride = [
      { status: 410, reason: "Unregistered" },
      { status: 400, reason: "BadDeviceToken" },
    ];
    const res410 = await client.send({
      deviceToken: "b".repeat(64),
      pushType: "alert",
      priority: 10,
      collapseId: "koto-rr-r1",
      payload: { aps: { alert: "test" } },
    });
    expect(res410.ok).toBe(false);
    expect(res410.status).toBe(410);
    expect(res410.reason).toBe("Unregistered");
    expect(res410.isInvalidToken).toBe(true);

    const res400 = await client.send({
      deviceToken: "c".repeat(64),
      pushType: "alert",
      priority: 10,
      collapseId: "koto-rr-r2",
      payload: { aps: { alert: "test" } },
    });
    expect(res400.ok).toBe(false);
    expect(res400.status).toBe(400);
    expect(res400.reason).toBe("BadDeviceToken");
    expect(res400.isInvalidToken).toBe(true);
  });

  it("recovers from HTTP/2 GOAWAY by tearing down the stale session and retrying once on a fresh session", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-apns-goaway-"));
    tempDirs.push(dir);
    const tls = generateSelfSignedCert(dir);
    const { privateKeyPem } = generateTestApnsKeyPair();

    let sessionCount = 0;
    let firstSessionStreamCount = 0;
    let secondSessionStreamCount = 0;

    const server = createSecureServer({ key: tls.key, cert: tls.cert });
    servers.push(server);

    server.on("session", (serverSession) => {
      serverSession.on("error", () => {});
      sessionCount += 1;
      const currentSessionNum = sessionCount;
      serverSession.on("stream", (stream: ServerHttp2Stream) => {
        stream.on("error", () => {});
        stream.resume();
        if (currentSessionNum === 1) {
          firstSessionStreamCount += 1;
          if (firstSessionStreamCount === 1) {
            stream.on("end", () => {
              stream.respond({ ":status": 200, "apns-id": "goaway-s1-ok" });
              stream.end();
            });
          } else {
            // Simulate APNs sending GOAWAY with lastStreamID=1 (stream 3 was NOT processed)
            serverSession.goaway(http2Constants.NGHTTP2_NO_ERROR, 1);
          }
          return;
        }

        secondSessionStreamCount += 1;
        stream.on("end", () => {
          stream.respond({ ":status": 200, "apns-id": "goaway-s2-recovered" });
          stream.end();
        });
      });
    });

    const port = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        resolve((server.address() as AddressInfo).port);
      });
    });

    const client = new ApnsHttp2Client({
      teamId: "TEAM123456",
      keyId: "KEY1234567",
      bundleId: "dev.koto.ios",
      environment: "sandbox",
      privateKeyPem,
      endpoint: `https://127.0.0.1:${port}`,
      ca: tls.cert,
      requestTimeoutMs: 5_000,
    });
    clients.push(client);

    // Warm up pooled session #1
    const first = await client.send({
      deviceToken: "a".repeat(64),
      pushType: "alert",
      priority: 10,
      collapseId: "koto-dp-goaway-1",
      payload: { aps: { alert: "first" } },
    });
    expect(first.ok).toBe(true);
    expect(first.apnsId).toBe("goaway-s1-ok");
    expect(sessionCount).toBe(1);

    // Second request hits GOAWAY on session #1 -> tears down stale session and retries ONCE on session #2
    const startedAt = Date.now();
    const second = await client.send({
      deviceToken: "a".repeat(64),
      pushType: "background",
      priority: 5,
      collapseId: "koto-dp-goaway-1",
      payload: { aps: { "content-available": 1 } },
    });
    const elapsedMs = Date.now() - startedAt;

    expect(second.ok).toBe(true);
    expect(second.status).toBe(200);
    expect(second.apnsId).toBe("goaway-s2-recovered");
    expect(sessionCount).toBe(2);
    expect(firstSessionStreamCount).toBe(2);
    expect(secondSessionStreamCount).toBe(1);
    expect(elapsedMs).toBeLessThan(2_000);
  });

  it("fails fast on RST_STREAM / aborted HTTP/2 streams instead of hanging until the 10s request timeout", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-apns-rst-"));
    tempDirs.push(dir);
    const tls = generateSelfSignedCert(dir);
    const { privateKeyPem } = generateTestApnsKeyPair();

    let mode: "rst_before_headers" | "rst_after_headers" = "rst_before_headers";
    let receivedStreams = 0;

    const server = createSecureServer({ key: tls.key, cert: tls.cert });
    servers.push(server);

    server.on("session", (serverSession) => {
      serverSession.on("error", () => {});
    });
    server.on("stream", (stream: ServerHttp2Stream) => {
      stream.on("error", () => {});
      receivedStreams += 1;
      stream.resume();
      if (mode === "rst_before_headers") {
        stream.close(http2Constants.NGHTTP2_CANCEL);
      } else {
        stream.respond({ ":status": 200 }, { endStream: false });
        stream.write('{"partial":');
        stream.destroy(new Error("abrupt_rst_after_headers"));
      }
    });

    const port = await new Promise<number>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        resolve((server.address() as AddressInfo).port);
      });
    });

    const client = new ApnsHttp2Client({
      teamId: "TEAM123456",
      keyId: "KEY1234567",
      bundleId: "dev.koto.ios",
      environment: "sandbox",
      privateKeyPem,
      endpoint: `https://127.0.0.1:${port}`,
      ca: tls.cert,
      requestTimeoutMs: 10_000,
    });
    clients.push(client);

    // 1. Abrupt RST_STREAM before headers -> retries at most once, fails fast (never waits 10s)
    const start1 = Date.now();
    const res1 = await client.send({
      deviceToken: "d".repeat(64),
      pushType: "alert",
      priority: 10,
      collapseId: "koto-rr-rst-1",
      payload: { aps: { alert: "rst" } },
    });
    const elapsed1 = Date.now() - start1;
    expect(res1.ok).toBe(false);
    expect(res1.status).toBe(0);
    expect(res1.networkError).toBeDefined();
    expect(res1.networkError).not.toBe("apns_request_timeout");
    expect(elapsed1).toBeLessThan(2_000);
    expect(receivedStreams).toBeLessThanOrEqual(2);

    // 2. RST_STREAM AFTER response headers -> fails fast immediately with NO duplicate retry
    mode = "rst_after_headers";
    const beforeAfterHeaders = receivedStreams;
    const start2 = Date.now();
    const res2 = await client.send({
      deviceToken: "e".repeat(64),
      pushType: "alert",
      priority: 10,
      collapseId: "koto-rr-rst-2",
      payload: { aps: { alert: "rst-after-headers" } },
    });
    const elapsed2 = Date.now() - start2;
    expect(res2.ok).toBe(false);
    expect(res2.status).toBe(0);
    expect(res2.networkError).toBeDefined();
    expect(res2.networkError).not.toBe("apns_request_timeout");
    expect(elapsed2).toBeLessThan(2_000);
    expect(receivedStreams - beforeAfterHeaders).toBe(1);
  });
});
