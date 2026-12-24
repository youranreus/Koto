import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { subscriptionWindowSchema } from "@koto/protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
  DEFAULT_CURSOR_USAGE_API_ENDPOINT,
  mapCursorUsageResponseToWindows,
  readCursorSubscriptionUsage,
} from "./cursor-usage.ts";

interface RecordedRequest {
  readonly method: string | undefined;
  readonly url: string | undefined;
  readonly headers: IncomingMessage["headers"];
  readonly body: string;
}

async function startStubServer(
  handler: (req: RecordedRequest, res: ServerResponse) => void,
): Promise<{
  readonly url: string;
  readonly requests: RecordedRequest[];
  readonly close: () => Promise<void>;
}> {
  const requests: RecordedRequest[] = [];
  const server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const record: RecordedRequest = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      requests.push(record);
      handler(record, res);
    });
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

describe("cursor-usage subscription quota reader", () => {
  const cleanups: Array<() => Promise<void>> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("maps Cursor planUsage percentages and billing cycle timestamps into Koto SubscriptionWindow[]", () => {
    const startMs = Date.parse("2026-04-01T00:00:00.000Z");
    const endMs = Date.parse("2026-05-01T00:00:00.000Z");
    const windows = mapCursorUsageResponseToWindows({
      billingCycleStart: String(startMs),
      billingCycleEnd: endMs,
      planUsage: {
        totalPercentUsed: 42.5,
        autoPercentUsed: 120, // clamped to 100
        apiPercentUsed: -5, // clamped to 0
      },
    });

    expect(windows).toEqual([
      {
        id: "totalPercentUsed",
        group: "套餐总计",
        usedPercent: 42.5,
        windowDurationMins: 43200,
        resetsAt: "2026-05-01T00:00:00.000Z",
      },
      {
        id: "autoPercentUsed",
        group: "Auto",
        usedPercent: 100,
        windowDurationMins: 43200,
        resetsAt: "2026-05-01T00:00:00.000Z",
      },
      {
        id: "apiPercentUsed",
        group: "API",
        usedPercent: 0,
        windowDurationMins: 43200,
        resetsAt: "2026-05-01T00:00:00.000Z",
      },
    ]);
    for (const w of windows) {
      expect(() => subscriptionWindowSchema.parse(w)).not.toThrow();
    }
    expect(mapCursorUsageResponseToWindows({})).toEqual([]);
  });

  it("exchanges API key for accessToken and reads GetCurrentPeriodUsage over loopback HTTP", async () => {
    const server = await startStubServer((req, res) => {
      if (req.url === "/auth/exchange_user_api_key" && req.method === "POST") {
        expect(req.headers.authorization).toBe("Bearer key_user_123");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ accessToken: "access_tok_abc" }));
        return;
      }
      if (
        req.url === "/aiserver.v1.DashboardService/GetCurrentPeriodUsage" &&
        req.method === "POST"
      ) {
        expect(req.headers.authorization).toBe("Bearer access_tok_abc");
        expect(req.headers["connect-protocol-version"]).toBe("1");
        expect(req.headers["x-cursor-client-type"]).toBe("cli");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            billingCycleStart: "1775001600000",
            billingCycleEnd: "1777593600000",
            planUsage: {
              totalPercentUsed: 33.4,
              autoPercentUsed: 12.1,
              apiPercentUsed: 8.5,
            },
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    cleanups.push(server.close);

    const windows = await readCursorSubscriptionUsage({
      apiKey: "key_user_123",
      apiEndpoint: server.url,
      exchangeEndpoint: server.url,
    });

    expect(server.requests.map((r) => r.url)).toEqual([
      "/auth/exchange_user_api_key",
      "/aiserver.v1.DashboardService/GetCurrentPeriodUsage",
    ]);
    expect(windows).toEqual([
      {
        id: "totalPercentUsed",
        group: "套餐总计",
        usedPercent: 33.4,
        windowDurationMins: 43200,
        resetsAt: new Date(1777593600000).toISOString(),
      },
      {
        id: "autoPercentUsed",
        group: "Auto",
        usedPercent: 12.1,
        windowDurationMins: 43200,
        resetsAt: new Date(1777593600000).toISOString(),
      },
      {
        id: "apiPercentUsed",
        group: "API",
        usedPercent: 8.5,
        windowDurationMins: 43200,
        resetsAt: new Date(1777593600000).toISOString(),
      },
    ]);
  });

  it("uses CURSOR_AUTH_TOKEN directly even on a custom endpoint without calling exchange", async () => {
    const server = await startStubServer((req, res) => {
      if (req.url === "/aiserver.v1.DashboardService/GetCurrentPeriodUsage") {
        expect(req.headers.authorization).toBe("Bearer direct_auth_token");
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            planUsage: { totalPercentUsed: 55 },
          }),
        );
        return;
      }
      res.writeHead(404);
      res.end();
    });
    cleanups.push(server.close);

    const windows = await readCursorSubscriptionUsage({
      authToken: "direct_auth_token",
      apiKey: "ignored_api_key",
      env: { CURSOR_API_ENDPOINT: server.url },
    });

    expect(server.requests.map((r) => r.url)).toEqual([
      "/aiserver.v1.DashboardService/GetCurrentPeriodUsage",
    ]);
    expect(windows).toEqual([
      {
        id: "totalPercentUsed",
        group: "套餐总计",
        usedPercent: 55,
      },
    ]);
  });

  it("skips exchange and returns null when a custom CURSOR_API_ENDPOINT is configured without CURSOR_AUTH_TOKEN", async () => {
    let called = false;
    const windows = await readCursorSubscriptionUsage({
      apiKey: "key_user_123",
      env: { CURSOR_API_ENDPOINT: "https://custom-cursor-proxy.example.com" },
      fetchFn: async () => {
        called = true;
        throw new Error("should not be called");
      },
    });
    expect(DEFAULT_CURSOR_USAGE_API_ENDPOINT).toBe("https://api2.cursor.sh");
    expect(windows).toBeNull();
    expect(called).toBe(false);
  });

  it("returns null on empty planUsage and throws on HTTP failure so SubscriptionUsageCache reports failed", async () => {
    const server = await startStubServer((req, res) => {
      if (req.url === "/auth/exchange_user_api_key") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ accessToken: "tok" }));
        return;
      }
      if (req.headers.authorization === "Bearer empty_tok") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ planUsage: {} }));
        return;
      }
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "upstream error" }));
    });
    cleanups.push(server.close);

    expect(
      await readCursorSubscriptionUsage({
        authToken: "empty_tok",
        apiEndpoint: server.url,
      }),
    ).toBeNull();

    await expect(
      readCursorSubscriptionUsage({
        apiKey: "key_fail",
        apiEndpoint: server.url,
        exchangeEndpoint: server.url,
      }),
    ).rejects.toThrow(/502/);
  });
});
