import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  CURSOR_MODEL_CACHE_TTL_MS,
  CursorCatalogClient,
  DEFAULT_CURSOR_AUTH_BACKEND_URL,
  DEFAULT_CURSOR_BACKEND_URL,
  getBundledCursorSdkVersion,
  normalizeCursorAuthBackendUrl,
  normalizeCursorBackendUrl,
  probeCursorCatalog,
} from "./cursor-catalog.ts";

interface StubRequest {
  readonly method: string;
  readonly url: string;
  readonly authorization: string | undefined;
}

async function startHttpStub(
  handler: (req: IncomingMessage, res: ServerResponse, info: StubRequest) => void,
): Promise<{
  readonly baseUrl: string;
  readonly requests: StubRequest[];
  close: () => Promise<void>;
}> {
  const requests: StubRequest[] = [];
  const server: Server = createServer((req, res) => {
    const info: StubRequest = {
      method: req.method ?? "GET",
      url: req.url ?? "/",
      authorization: req.headers.authorization,
    };
    requests.push(info);
    handler(req, res, info);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const addr = server.address() as AddressInfo;
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    requests,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.closeAllConnections();
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

describe("cursor-catalog", () => {
  const closers: Array<() => Promise<void>> = [];

  afterEach(async () => {
    for (const close of closers.splice(0)) {
      await close();
    }
  });

  it("reads /v1/me and /v1/models over HTTP, maps models, reports bundled SDK version, and caches /v1/models for 30 minutes per apiKey", async () => {
    let nowMs = 1_000_000;
    const stub = await startHttpStub((_req, res, info) => {
      if (info.url === "/v1/me") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            apiKeyName: "Koto - Grok Build",
            createdAt: "2026-12-24T00:00:00.000Z",
            userId: 42,
            userEmail: "alice@example.com",
          }),
        );
        return;
      }
      if (info.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            items: [
              {
                id: "auto",
                displayName: "Auto",
              },
              {
                id: "grok-build-pro",
                displayName: "Grok Build Pro",
                parameters: [
                  {
                    id: "effort",
                    values: [
                      { value: "low", displayName: "Low" },
                      { value: "high", displayName: "High" },
                    ],
                  },
                ],
                variants: [
                  {
                    displayName: "Default",
                    isDefault: true,
                    params: [{ id: "effort", value: "high" }],
                  },
                ],
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    closers.push(stub.close);

    const client = new CursorCatalogClient({ now: () => nowMs });
    expect(DEFAULT_CURSOR_BACKEND_URL).toBe("https://api.cursor.com");
    expect(getBundledCursorSdkVersion()).toMatch(/^1\.7\./);

    const first = await probeCursorCatalog({
      client,
      credential: { apiKey: "key-1", source: "oauth" },
      backendUrl: stub.baseUrl,
    });
    expect(first.status).toBe("ready");
    expect(first.version).toBe(getBundledCursorSdkVersion());
    expect(first.authSource).toBe("oauth");
    expect(first.account).toEqual({
      email: "alice@example.com",
      authType: "oauth",
    });
    expect(first.models.map((m) => m.id)).toEqual(["auto", "grok-build-pro"]);
    expect(first.models[1]?.supportedThinkingLevels).toEqual([
      { value: "low", label: "Low" },
      { value: "high", label: "High" },
    ]);
    expect(first.detectedDefaultModel).toBe("auto");
    expect(stub.requests.filter((r) => r.url === "/v1/models")).toHaveLength(1);
    expect(stub.requests[0]?.authorization).toBe("Bearer key-1");

    // Second call within 30 minutes reuses /v1/models cache for key-1
    nowMs += CURSOR_MODEL_CACHE_TTL_MS - 1_000;
    await probeCursorCatalog({
      client,
      credential: { apiKey: "key-1", source: "oauth" },
      backendUrl: stub.baseUrl,
    });
    expect(stub.requests.filter((r) => r.url === "/v1/models")).toHaveLength(1);

    // Different apiKey bypasses key-1 cache
    await probeCursorCatalog({
      client,
      credential: { apiKey: "key-2", source: "api_key" },
      backendUrl: stub.baseUrl,
    });
    expect(stub.requests.filter((r) => r.url === "/v1/models")).toHaveLength(2);

    // After 30 minutes TTL expires, key-1 re-fetches /v1/models
    nowMs += 2_000;
    await probeCursorCatalog({
      client,
      credential: { apiKey: "key-1", source: "oauth" },
      backendUrl: stub.baseUrl,
    });
    expect(stub.requests.filter((r) => r.url === "/v1/models")).toHaveLength(3);
  });

  it("maps HTTP 401 to not_authenticated and plan_required to Chinese paid-plan error", async () => {
    let mode: "401" | "plan_required" = "401";
    const stub = await startHttpStub((_req, res) => {
      if (mode === "401") {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { code: "unauthorized", message: "Invalid API key" } }));
        return;
      }
      res.writeHead(403, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: { code: "plan_required", message: "Paid subscription required" },
        }),
      );
    });
    closers.push(stub.close);

    const client = new CursorCatalogClient();
    const unauth = await probeCursorCatalog({
      client,
      credential: { apiKey: "bad-key", source: "api_key" },
      backendUrl: stub.baseUrl,
    });
    expect(unauth.status).toBe("not_authenticated");
    expect(unauth.authSource).toBe("api_key");
    expect(unauth.statusMessage).toContain("CURSOR_API_KEY");

    mode = "plan_required";
    const planReq = await probeCursorCatalog({
      client,
      credential: { apiKey: "free-key", source: "oauth" },
      backendUrl: stub.baseUrl,
    });
    expect(planReq.status).toBe("error");
    expect(planReq.statusMessage).toContain("付费");
  });

  it("tolerates HTTP 403 accountBlocked on /v1/me while still loading /v1/models as ready", async () => {
    const stub = await startHttpStub((_req, res, info) => {
      if (info.url === "/v1/me") {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: { code: "forbidden", message: "Enterprise policy blocks /v1/me" },
          }),
        );
        return;
      }
      if (info.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            items: [{ id: "grok-enterprise", displayName: "Grok Enterprise" }],
          }),
        );
        return;
      }
      res.writeHead(404).end();
    });
    closers.push(stub.close);

    const client = new CursorCatalogClient();
    const result = await probeCursorCatalog({
      client,
      credential: { apiKey: "ent-key", source: "oauth", email: "stored@corp.example" },
      backendUrl: stub.baseUrl,
    });
    expect(result.status).toBe("ready");
    expect(result.models.map((m) => m.id)).toEqual(["grok-enterprise"]);
    expect(result.account).toEqual({
      email: "stored@corp.example",
      authType: "oauth",
    });
  });

  it("retries once on timeout before succeeding", async () => {
    let modelsAttempt = 0;
    const stub = await startHttpStub((_req, res, info) => {
      if (info.url === "/v1/me") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ apiKeyName: "Koto", createdAt: "2026-12-24T00:00:00.000Z" }));
        return;
      }
      if (info.url === "/v1/models") {
        modelsAttempt += 1;
        if (modelsAttempt === 1) {
          // Stall past the 80ms test timeout so first attempt times out
          setTimeout(() => {
            if (!res.writableEnded) {
              res.writeHead(200).end();
            }
          }, 300);
          return;
        }
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ items: [{ id: "grok-retry", displayName: "Grok Retry" }] }));
      }
    });
    closers.push(stub.close);

    const client = new CursorCatalogClient();
    const result = await probeCursorCatalog({
      client,
      credential: { apiKey: "retry-key", source: "oauth" },
      backendUrl: stub.baseUrl,
      timeoutMs: 80,
    });
    expect(modelsAttempt).toBe(2);
    expect(result.status).toBe("ready");
    expect(result.models.map((m) => m.id)).toEqual(["grok-retry"]);
  });

  it("maps default api2.cursor.sh auth backend to api.cursor.com for Cloud REST catalog requests while preserving custom endpoints", async () => {
    expect(normalizeCursorBackendUrl()).toBe(DEFAULT_CURSOR_BACKEND_URL);
    expect(normalizeCursorBackendUrl("https://api2.cursor.sh")).toBe(DEFAULT_CURSOR_BACKEND_URL);
    expect(normalizeCursorBackendUrl("https://API2.CURSOR.SH/")).toBe(DEFAULT_CURSOR_BACKEND_URL);
    expect(normalizeCursorBackendUrl("https://api.cursor.com/")).toBe(DEFAULT_CURSOR_BACKEND_URL);
    expect(normalizeCursorBackendUrl("https://enterprise.cursor.internal/")).toBe(
      "https://enterprise.cursor.internal",
    );

    expect(normalizeCursorAuthBackendUrl()).toBeUndefined();
    expect(normalizeCursorAuthBackendUrl("   ")).toBeUndefined();
    expect(normalizeCursorAuthBackendUrl("https://api.cursor.com")).toBe(
      DEFAULT_CURSOR_AUTH_BACKEND_URL,
    );
    expect(normalizeCursorAuthBackendUrl("https://API.CURSOR.COM/")).toBe(
      DEFAULT_CURSOR_AUTH_BACKEND_URL,
    );
    expect(normalizeCursorAuthBackendUrl("https://api2.cursor.sh/")).toBe(
      DEFAULT_CURSOR_AUTH_BACKEND_URL,
    );
    expect(normalizeCursorAuthBackendUrl("https://enterprise.cursor.internal/")).toBe(
      "https://enterprise.cursor.internal",
    );

    const requestedUrls: string[] = [];
    const client = new CursorCatalogClient({
      fetchFn: (async (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        requestedUrls.push(url);
        if (url === "https://api.cursor.com/v1/me") {
          return new Response(JSON.stringify({ userEmail: "oauth@example.com" }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        if (url === "https://api.cursor.com/v1/models") {
          return new Response(
            JSON.stringify({
              items: [{ id: "auto", displayName: "Auto" }, { id: "grok-no-label" }],
            }),
            {
              status: 200,
              headers: { "Content-Type": "application/json" },
            },
          );
        }
        return new Response(JSON.stringify({ error: "Not Found" }), { status: 404 });
      }) as typeof fetch,
    });

    const outcome = await probeCursorCatalog({
      client,
      credential: {
        apiKey: "grok_oauth_key",
        source: "oauth",
        backendUrl: "https://api2.cursor.sh",
      },
      backendUrl: "https://api2.cursor.sh",
    });

    expect(outcome.status).toBe("ready");
    expect(outcome.account).toEqual({
      email: "oauth@example.com",
      authType: "oauth",
    });
    expect(outcome.models.map((m) => ({ id: m.id, name: m.name }))).toEqual([
      { id: "auto", name: "Auto" },
      { id: "grok-no-label", name: "grok-no-label" },
    ]);
    expect(requestedUrls.sort()).toEqual([
      "https://api.cursor.com/v1/me",
      "https://api.cursor.com/v1/models",
    ]);
  });
});
