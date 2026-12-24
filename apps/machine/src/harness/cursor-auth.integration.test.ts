import { existsSync, mkdtempSync, rmSync, statSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SdkLoginOptions, SdkLoginResult } from "@cursor/sdk";
import {
  type EventFrame,
  harnessAuthCancelResultSchema,
  harnessAuthLogoutResultSchema,
  harnessAuthPollResultSchema,
  harnessAuthStartResultSchema,
  harnessCatalogGetResultSchema,
  harnessCatalogRefreshResultSchema,
  harnessCatalogUpdatedPayloadSchema,
} from "@koto/protocol";
import { EVENTS_CHANNEL, isKotoTransportError, LocalLoopbackAdapter } from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { MachineDaemon } from "../daemon.ts";
import { resolveMachinePaths } from "../paths.ts";
import { CursorHarnessAdapter, createDefaultCursorCapabilities } from "./cursor-adapter.ts";
import { CursorCatalogClient } from "./cursor-catalog.ts";

async function waitFor<T>(
  predicate: () => Promise<T | undefined | false> | T | undefined | false,
  timeoutMs = 5_000,
  intervalMs = 20,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) {
      return val;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for condition`);
}

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (err: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (err: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("CursorAuth + CursorHarnessAdapter + MachineDaemon RPC integration", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) {
        await fn();
      }
    }
  });

  async function startCatalogStub(
    options: { readonly validApiKey?: string; readonly planRequiredKey?: string } = {},
  ): Promise<{ readonly baseUrl: string }> {
    const validKey = options.validApiKey ?? "minted-oauth-key";
    const planKey = options.planRequiredKey ?? "free-tier-key";

    const server: Server = createServer((req, res) => {
      const auth = req.headers.authorization;
      const token = auth?.startsWith("Bearer ") ? auth.slice("Bearer ".length) : "";
      if (token === planKey) {
        res.writeHead(403, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            error: { code: "plan_required", message: "Paid subscription required" },
          }),
        );
        return;
      }
      if (token !== validKey) {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { code: "unauthorized", message: "Bad API key" } }));
        return;
      }
      if (req.url === "/v1/me") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            apiKeyName: "Koto - Grok Build",
            createdAt: "2026-12-24T00:00:00.000Z",
            userEmail: "builder@example.com",
          }),
        );
        return;
      }
      if (req.url === "/v1/models") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            items: [
              { id: "auto", displayName: "Auto" },
              {
                id: "grok-code",
                displayName: "Grok Code",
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

    await new Promise<void>((resolve) => {
      server.listen(0, "127.0.0.1", resolve);
    });
    cleanups.push(
      () =>
        new Promise<void>((resolve, reject) => {
          server.closeAllConnections();
          server.close((err) => (err ? reject(err) : resolve()));
        }),
    );
    const addr = server.address() as AddressInfo;
    return { baseUrl: `http://127.0.0.1:${addr.port}` };
  }

  it("enforces CursorHarnessAdapter default capabilities and supportsStrategy constraints", () => {
    const caps = createDefaultCursorCapabilities();
    expect(caps.requestPermission).toBe(false);
    expect(caps.steerTurn).toBe(true);
    expect(caps.cancelTurn).toBe(true);
    expect(caps.resumeSession).toBe(true);
    expect(caps.thinkingStream).toBe(true);
    expect(caps.planStream).toBe(true);
    expect(caps.imageInput).toBe(true);
    expect(caps.availableModes).toEqual(["auto", "full-access"]);
    expect(caps.supportedRuntimeModes).toEqual(["auto", "full-access"]);
    expect(caps.canSwitchRuntimeMode).toBe(false);
    expect(caps.requiresCliPath).toBe(false);

    const adapter = new CursorHarnessAdapter({
      authPath: join(tmpdir(), "unused-cursor-auth.json"),
      getEnv: () => ({}),
    });
    expect(adapter.supportsStrategy(caps, "approval-required", "default")).toBe(false);
    expect(adapter.supportsStrategy(caps, "auto-accept-edits", "default")).toBe(false);
    expect(adapter.supportsStrategy(caps, "auto", "default")).toBe(true);
    expect(adapter.supportsStrategy(caps, "full-access", "default")).toBe(true);
  });

  it("runs full non-blocking OAuth start -> poll -> verify -> 0600 save -> catalog broadcast -> logout flow via MachineDaemon RPC", async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "koto-cursor-auth-rpc-"));
    const baseDir = join(tmpRoot, "koto-home");
    cleanups.push(() => rmSync(tmpRoot, { recursive: true, force: true }));

    const stub = await startCatalogStub({ validApiKey: "minted-oauth-key" });
    const loginDeferred = createDeferred<SdkLoginResult>();
    let capturedLoginOpts: SdkLoginOptions | undefined;

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      autoProbeHarnessesOnStart: false,
      shellCapturer: async () => ({ CURSOR_BACKEND_URL: stub.baseUrl }),
      cursorOptions: {
        backendUrl: stub.baseUrl,
        loginFn: async (opts) => {
          capturedLoginOpts = opts;
          opts.onLoginUrl?.("https://cursor.com/loginDeepControl?challenge=test-1");
          const result = await loginDeferred.promise;
          await opts.store?.save({
            version: 1,
            backendUrl: stub.baseUrl,
            apiKey: result.apiKey,
            createdAtMs: Date.now(),
            apiKeyExpiresAtMs: result.apiKeyExpiresAtMs,
            ...(result.email !== undefined ? { email: result.email } : {}),
          });
          return result;
        },
      },
    });
    const discovery = await daemon.start();
    cleanups.push(() => daemon.shutdown().then(() => undefined));

    const adapter = new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
    });
    const conn = await adapter.connect();
    cleanups.push(() => conn.close());
    const mux = conn.createStreamMux();

    const machineEvents: EventFrame[] = [];
    mux.onEvent((ev) => {
      if (ev.channel === EVENTS_CHANNEL) {
        machineEvents.push(ev);
      }
    });
    await mux.subscribe({
      id: "sub-cursor-auth",
      channel: EVENTS_CHANNEL,
      epochId: discovery.epochId,
      afterSeq: 0,
    });

    // 1. Before login, cursor is not_authenticated
    const initialRefresh = harnessCatalogRefreshResultSchema.parse(
      await mux.request("harness.catalog.refresh", { harnessIds: ["cursor"] }),
    );
    const initialCursor = initialRefresh.catalog.harnesses.find((h) => h.harnessId === "cursor");
    expect(initialCursor?.displayName).toBe("Grok Build");
    expect(initialCursor?.status).toBe("not_authenticated");

    // 2. Start OAuth login -> returns quickly with authorizationUrl and pending status
    const started = harnessAuthStartResultSchema.parse(
      await mux.request("harness.auth.start", { harnessId: "cursor" }),
    );
    expect(started.status).toBe("pending");
    expect(started.authorizationUrl).toBe("https://cursor.com/loginDeepControl?challenge=test-1");
    expect(capturedLoginOpts?.openBrowser).toBe(false);
    expect(capturedLoginOpts?.apiKeyName).toBe("Koto - Grok Build");

    // 3. Poll while still waiting -> pending
    const polling = harnessAuthPollResultSchema.parse(
      await mux.request("harness.auth.poll", { harnessId: "cursor", loginId: started.loginId }),
    );
    expect(polling.status).toBe("pending");
    expect(polling.authorizationUrl).toBe("https://cursor.com/loginDeepControl?challenge=test-1");

    const paths = resolveMachinePaths(baseDir);
    expect(existsSync(paths.cursorAuthPath)).toBe(false);

    // 4. Complete login -> verifies against /v1/me & /v1/models, writes 0600 file, refreshes catalog
    loginDeferred.resolve({
      apiKey: "minted-oauth-key",
      email: "builder@example.com",
      apiKeyExpiresAtMs: Date.now() + 86_400_000,
    });

    const completed = await waitFor(async () => {
      const res = harnessAuthPollResultSchema.parse(
        await mux.request("harness.auth.poll", { harnessId: "cursor", loginId: started.loginId }),
      );
      return res.status === "completed" ? res : undefined;
    });
    expect(completed.status).toBe("completed");
    expect(completed.account).toEqual({
      email: "builder@example.com",
      authType: "oauth",
    });

    expect(existsSync(paths.cursorAuthPath)).toBe(true);
    expect(statSync(paths.cursorAuthPath).mode & 0o777).toBe(0o600);

    // Catalog broadcast includes ready cursor entry with models
    const readyCatalogEvent = await waitFor(() =>
      machineEvents.find((ev) => {
        if (ev.event !== "harness.catalog.updated") return false;
        const payload = harnessCatalogUpdatedPayloadSchema.safeParse(ev.payload);
        if (!payload.success) return false;
        const entry = payload.data.catalog.harnesses.find((h) => h.harnessId === "cursor");
        return entry?.status === "ready";
      }),
    );
    expect(readyCatalogEvent).toBeDefined();

    const catalogAfterLogin = harnessCatalogGetResultSchema.parse(
      await mux.request("harness.catalog.get", { harnessIds: ["cursor"] }),
    );
    const cursorAfterLogin = catalogAfterLogin.catalog.harnesses.find(
      (h) => h.harnessId === "cursor",
    );
    expect(cursorAfterLogin?.status).toBe("ready");
    expect(cursorAfterLogin?.authSource).toBe("oauth");
    expect(cursorAfterLogin?.models.map((m) => m.id)).toEqual(["auto", "grok-code"]);

    // 5. Logout clears credentials and broadcasts not_authenticated
    const loggedOut = harnessAuthLogoutResultSchema.parse(
      await mux.request("harness.auth.logout", { harnessId: "cursor" }),
    );
    expect(loggedOut.loggedOut).toBe(true);
    expect(existsSync(paths.cursorAuthPath)).toBe(false);

    const catalogAfterLogout = harnessCatalogGetResultSchema.parse(
      await mux.request("harness.catalog.get", { harnessIds: ["cursor"] }),
    );
    expect(catalogAfterLogout.catalog.harnesses.find((h) => h.harnessId === "cursor")?.status).toBe(
      "not_authenticated",
    );
  });

  it("cancels in-flight OAuth login without persisting late credentials, and rejects unverified plan_required accounts", async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "koto-cursor-auth-cancel-"));
    const baseDir = join(tmpRoot, "koto-home");
    cleanups.push(() => rmSync(tmpRoot, { recursive: true, force: true }));

    const stub = await startCatalogStub({
      validApiKey: "valid-key",
      planRequiredKey: "free-tier-key",
    });

    let callIndex = 0;
    const firstDeferred = createDeferred<SdkLoginResult>();
    let firstAborted = false;

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      autoProbeHarnessesOnStart: false,
      shellCapturer: async () => ({ CURSOR_BACKEND_URL: stub.baseUrl }),
      cursorOptions: {
        backendUrl: stub.baseUrl,
        loginFn: async (opts) => {
          callIndex += 1;
          if (callIndex === 1) {
            opts.signal?.addEventListener("abort", () => {
              firstAborted = true;
            });
            opts.onLoginUrl?.("https://cursor.com/loginDeepControl?challenge=cancel-me");
            const res = await firstDeferred.promise;
            await opts.store?.save({
              version: 1,
              backendUrl: stub.baseUrl,
              apiKey: res.apiKey,
              createdAtMs: Date.now(),
              apiKeyExpiresAtMs: res.apiKeyExpiresAtMs,
            });
            return res;
          }
          opts.onLoginUrl?.("https://cursor.com/loginDeepControl?challenge=free-tier");
          const res: SdkLoginResult = {
            apiKey: "free-tier-key",
            apiKeyExpiresAtMs: Date.now() + 86_400_000,
          };
          await opts.store?.save({
            version: 1,
            backendUrl: stub.baseUrl,
            apiKey: res.apiKey,
            createdAtMs: Date.now(),
            apiKeyExpiresAtMs: res.apiKeyExpiresAtMs,
          });
          return res;
        },
      },
    });
    const discovery = await daemon.start();
    cleanups.push(() => daemon.shutdown().then(() => undefined));

    const conn = await new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
    }).connect();
    cleanups.push(() => conn.close());
    const mux = conn.createStreamMux();

    // 1. Start and cancel login, then resolve late loginFn -> must NOT save to disk
    const started1 = harnessAuthStartResultSchema.parse(
      await mux.request("harness.auth.start", { harnessId: "cursor" }),
    );
    const cancelled = harnessAuthCancelResultSchema.parse(
      await mux.request("harness.auth.cancel", {
        harnessId: "cursor",
        loginId: started1.loginId,
      }),
    );
    expect(cancelled.cancelled).toBe(true);
    expect(firstAborted).toBe(true);

    firstDeferred.resolve({
      apiKey: "valid-key",
      apiKeyExpiresAtMs: Date.now() + 86_400_000,
    });
    await new Promise((r) => setTimeout(r, 50));

    const paths = resolveMachinePaths(baseDir);
    expect(existsSync(paths.cursorAuthPath)).toBe(false);

    const poll1 = harnessAuthPollResultSchema.parse(
      await mux.request("harness.auth.poll", { harnessId: "cursor", loginId: started1.loginId }),
    );
    expect(poll1.status).toBe("cancelled");

    // 2. Start login that mints a free-tier key -> catalog verification fails with plan_required -> NOT saved
    const started2 = harnessAuthStartResultSchema.parse(
      await mux.request("harness.auth.start", { harnessId: "cursor" }),
    );
    const failedPoll = await waitFor(async () => {
      const res = harnessAuthPollResultSchema.parse(
        await mux.request("harness.auth.poll", { harnessId: "cursor", loginId: started2.loginId }),
      );
      return res.status === "failed" ? res : undefined;
    });
    expect(failedPoll.error).toContain("付费");
    expect(existsSync(paths.cursorAuthPath)).toBe(false);
  });

  it("rejects browser login and logout when CURSOR_API_KEY overrides credentials", async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "koto-cursor-apikey-override-"));
    const baseDir = join(tmpRoot, "koto-home");
    cleanups.push(() => rmSync(tmpRoot, { recursive: true, force: true }));

    const stub = await startCatalogStub({ validApiKey: "env-override-key" });

    const daemon = new MachineDaemon({
      baseDir,
      port: 0,
      autoProbeHarnessesOnStart: false,
      shellCapturer: async () => ({}),
      cursorOptions: {
        backendUrl: stub.baseUrl,
      },
    });
    const discovery = await daemon.start();
    cleanups.push(() => daemon.shutdown().then(() => undefined));

    const conn = await new LocalLoopbackAdapter({
      url: discovery.wsUrl,
      token: discovery.loopbackToken,
    }).connect();
    cleanups.push(() => conn.close());
    const mux = conn.createStreamMux();

    await mux.request("machine.config.update", {
      harnesses: [
        {
          harnessId: "cursor",
          env: { CURSOR_API_KEY: "env-override-key" },
        },
      ],
    });

    const refreshed = harnessCatalogRefreshResultSchema.parse(
      await mux.request("harness.catalog.refresh", { harnessIds: ["cursor"] }),
    );
    const cursorEntry = refreshed.catalog.harnesses.find((h) => h.harnessId === "cursor");
    expect(cursorEntry?.status).toBe("ready");
    expect(cursorEntry?.authSource).toBe("api_key");

    let startErr: unknown;
    try {
      await mux.request("harness.auth.start", { harnessId: "cursor" });
    } catch (err) {
      startErr = err;
    }
    expect(isKotoTransportError(startErr)).toBe(true);
    if (isKotoTransportError(startErr)) {
      expect(startErr.kotoError.message).toContain("CURSOR_API_KEY");
    }

    let logoutErr: unknown;
    try {
      await mux.request("harness.auth.logout", { harnessId: "cursor" });
    } catch (err) {
      logoutErr = err;
    }
    expect(isKotoTransportError(logoutErr)).toBe(true);
    if (isKotoTransportError(logoutErr)) {
      expect(logoutErr.kotoError.message).toContain("CURSOR_API_KEY");
    }
  });

  it("verifies and probes production OAuth credentials against api.cursor.com when @cursor/sdk persists backendUrl api2.cursor.sh", async () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), "koto-cursor-auth-api2-"));
    const authPath = join(tmpRoot, "cursor-auth.json");
    cleanups.push(() => rmSync(tmpRoot, { recursive: true, force: true }));

    const requestedUrls: string[] = [];
    const catalogClient = new CursorCatalogClient({
      fetchFn: (async (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        requestedUrls.push(url);
        if (url === "https://api.cursor.com/v1/me") {
          return new Response(
            JSON.stringify({
              apiKeyName: "Koto - Grok Build",
              createdAt: "2026-12-24T00:00:00.000Z",
              userEmail: "prod@example.com",
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        if (url === "https://api.cursor.com/v1/models") {
          return new Response(
            JSON.stringify({
              items: [{ id: "auto", displayName: "Auto" }],
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        // Mirror real production api2.cursor.sh which returns 404 for /v1/* REST routes
        return new Response(JSON.stringify({ error: "Not Found", statusCode: 404 }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        });
      }) as typeof fetch,
    });

    let receivedLoginBackendUrl: string | undefined;
    const adapter = new CursorHarnessAdapter({
      authPath,
      getEnv: () => ({}),
      catalogClient,
      loginFn: async (opts) => {
        receivedLoginBackendUrl = opts.backendUrl;
        opts.onLoginUrl?.("https://cursor.com/loginDeepControl?challenge=prod-api2");
        const res: SdkLoginResult = {
          apiKey: "grok_prod_minted_key",
          email: "prod@example.com",
          apiKeyExpiresAtMs: Date.now() + 86_400_000,
        };
        // @cursor/sdk persists https://api2.cursor.sh as backendUrl on default login
        await opts.store?.save({
          version: 1,
          backendUrl: "https://api2.cursor.sh",
          apiKey: res.apiKey,
          createdAtMs: Date.now(),
          apiKeyExpiresAtMs: res.apiKeyExpiresAtMs,
          ...(res.email !== undefined ? { email: res.email } : {}),
        });
        return res;
      },
    });

    const started = await adapter.startAuth();
    const settled =
      started.status === "completed"
        ? started
        : await waitFor(() => {
            const polled = adapter.pollAuth(started.loginId);
            return polled.status !== "pending" ? polled : undefined;
          });

    expect(receivedLoginBackendUrl).toBeUndefined();
    expect(settled.status).toBe("completed");
    expect(existsSync(authPath)).toBe(true);

    const probed = await adapter.probe();
    expect(probed.status).toBe("ready");
    expect(probed.authSource).toBe("oauth");
    expect(probed.account).toEqual({
      email: "prod@example.com",
      authType: "oauth",
    });
    expect(probed.models.map((m) => m.id)).toEqual(["auto"]);
    expect(requestedUrls.every((url) => url.startsWith("https://api.cursor.com/v1/"))).toBe(true);
  });
});
