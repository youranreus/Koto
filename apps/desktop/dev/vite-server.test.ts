import { describe, expect, it } from "vitest";
import { ElectronStatusTracker } from "./electron-status.ts";
import { startDevServer } from "./vite-server.ts";

describe("ElectronStatusTracker", () => {
  it("tracks connect, window updates, and disconnect transitions", () => {
    const tracker = new ElectronStatusTracker();
    const seen: boolean[] = [];
    const unsubscribe = tracker.subscribe((snap) => seen.push(snap.connected));

    expect(tracker.snapshot().connected).toBe(false);
    expect(tracker.snapshot().windows).toBe(0);

    tracker.upsert("win-1", { mode: "desktop:mock", windows: 1 });
    expect(tracker.snapshot()).toMatchObject({
      connected: true,
      count: 1,
      windows: 1,
      mode: "desktop:mock",
    });

    tracker.upsert("win-1", { mode: "desktop:mock", windows: 2 });
    expect(tracker.snapshot().windows).toBe(2);

    tracker.remove("win-1");
    // Late state update after disconnect must never resurrect a dead instance.
    tracker.update("win-1", { mode: "desktop:mock", windows: 0 });
    expect(tracker.snapshot()).toMatchObject({
      connected: false,
      count: 0,
      windows: 0,
      mode: "web:mock",
    });
    expect(seen).toEqual([true, true, false]);
    unsubscribe();
  });
});

describe("startDevServer", () => {
  it("serves homepage, app, review, frozen prototypes, and tracks live Electron hold connections", async () => {
    const server = await startDevServer({ port: 0, strictPort: false });
    try {
      const health = await fetch(`${server.url}/__koto_dev/health`);
      expect(health.status).toBe(200);
      expect(await health.json()).toMatchObject({
        ok: true,
        service: "koto-desktop-dev",
        url: server.url,
      });

      for (const route of ["/", "/app", "/review", "/design-system"]) {
        const res = await fetch(`${server.url}${route}`);
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toContain("text/html");
        const html = await res.text();
        expect(html).toContain("<html");
        if (route === "/design-system") {
          expect(html).toContain("<title>Koto Design System</title>");
        }
      }

      for (const proto of [
        "/prototypes/koto-design.html",
        "/prototypes/swiftui-97-prototype.html",
      ]) {
        const res = await fetch(`${server.url}${proto}`);
        expect(res.status).toBe(200);
        expect(res.headers.get("content-type")).toContain("text/html");
        const html = await res.text();
        expect(html.length).toBeGreaterThan(1000);
      }

      const forbidden = await fetch(`${server.url}/prototypes/unknown.html`);
      expect(forbidden.status).toBe(404);

      const initialStatus = await (await fetch(`${server.url}/__koto_dev/status`)).json();
      expect(initialStatus.connected).toBe(false);

      const holdController = new AbortController();
      const holdPromise = fetch(
        `${server.url}/__koto_dev/electron/hold?id=test-electron&mode=desktop:mock&windows=1`,
        { signal: holdController.signal },
      );

      // Wait for hold headers to confirm registration.
      const holdRes = await holdPromise;
      expect(holdRes.status).toBe(200);

      const connectedStatus = await (await fetch(`${server.url}/__koto_dev/status`)).json();
      expect(connectedStatus).toMatchObject({
        connected: true,
        count: 1,
        windows: 1,
        mode: "desktop:mock",
      });

      const updateRes = await fetch(`${server.url}/__koto_dev/electron/state`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "test-electron", mode: "desktop:mock", windows: 2 }),
      });
      expect(updateRes.status).toBe(200);
      const updatedStatus = await (await fetch(`${server.url}/__koto_dev/status`)).json();
      expect(updatedStatus.windows).toBe(2);

      // Navigating Electron delivers an SSE navigate frame over the active hold stream.
      const reader = holdRes.body?.getReader();
      const decoder = new TextDecoder();
      const firstChunk = reader ? await reader.read() : undefined;
      expect(decoder.decode(firstChunk?.value)).toContain(": connected");

      const navRes = await fetch(`${server.url}/__koto_dev/electron/navigate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenario: "approval", theme: "dark" }),
      });
      expect(navRes.status).toBe(200);
      expect(await navRes.json()).toEqual({
        ok: true,
        delivered: 1,
        url: `${server.url}/app?scenario=approval&theme=dark`,
      });
      const navChunk = reader ? await reader.read() : undefined;
      const navText = decoder.decode(navChunk?.value);
      expect(navText).toContain("event: navigate");
      expect(navText).toContain("/app?scenario=approval&theme=dark");
      reader?.releaseLock();

      const badNavRes = await fetch(`${server.url}/__koto_dev/electron/navigate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scenario: "invalid-one" }),
      });
      expect(badNavRes.status).toBe(400);

      // Aborting the hold connection should immediately mark Electron disconnected.
      holdController.abort();
      await holdRes.body?.cancel().catch(() => {});

      let disconnected = false;
      for (let i = 0; i < 30; i += 1) {
        const next = await (await fetch(`${server.url}/__koto_dev/status`)).json();
        if (!next.connected) {
          disconnected = true;
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(disconnected).toBe(true);

      // A late POST /state after disconnect must never flip status back to connected.
      const lateRes = await fetch(`${server.url}/__koto_dev/electron/state`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "test-electron", mode: "desktop:mock", windows: 0 }),
      });
      expect(lateRes.status).toBe(200);
      expect((await lateRes.json()).connected).toBe(false);
    } finally {
      await server.close();
    }
  }, 15_000);

  it("exposes redacted diagnostics endpoint and tracks desktop:dev mode reports", async () => {
    const server = await startDevServer({ port: 0, strictPort: false });
    try {
      const initialDiag = await (await fetch(`${server.url}/__koto_dev/diagnostics`)).json();
      expect(initialDiag.mode).toBe("web:mock");
      expect(initialDiag.hub.required).toBe(false);

      const holdController = new AbortController();
      const holdRes = await fetch(
        `${server.url}/__koto_dev/electron/hold?id=dev-electron&mode=desktop:dev&windows=1`,
        { signal: holdController.signal },
      );
      expect(holdRes.status).toBe(200);

      const status = await (await fetch(`${server.url}/__koto_dev/status`)).json();
      expect(status.mode).toBe("desktop:dev");

      const postDiag = await fetch(`${server.url}/__koto_dev/electron/diagnostics`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: "dev-electron",
          report: {
            mode: "desktop:dev",
            electronVersion: "45.7.0",
            machineVersion: "0.1.0",
            window: {
              connected: true,
              count: 1,
              windows: 1,
              url: `${server.url}/app`,
              sandbox: true,
              contextIsolation: true,
            },
            ipc: {
              channels: ["desktop:local", "desktop:files"],
              totalCalls: 5,
              errorCount: 0,
              lastError: null,
              originChecked: true,
            },
            machine: {
              instance: "default",
              harnessMode: "test",
              discoveryHome: "/tmp/dev/default/machine-home",
              desktopDataDir: "/tmp/dev/default/desktop-data",
              workspaceDir: "/tmp/dev/default/workspace",
              logsDir: "/tmp/dev/default/logs",
              connected: true,
              fallbackBlocked: true,
              machineId: "m-1",
              epochId: "e-1",
              pid: 4242,
              managedBy: "cli",
              lastError: null,
            },
            hub: {
              status: "unpaired",
              required: false,
              note: "无须启动真实 Hub",
            },
            sessionSync: {
              projectCount: 1,
              sessionCount: 1,
              activeProjectId: "p-1",
              activeSessionId: "s-1",
              detail: "ready",
              revision: 3,
              pendingRequests: 0,
              turnActive: false,
            },
            harnesses: [
              {
                id: "codex",
                name: "Codex（开发测试）",
                available: true,
                unavailableReason: null,
                modelCount: 1,
                models: ["dev-test-model"],
              },
            ],
            logs: [
              {
                timestamp: "2026-12-16T12:00:00.000Z",
                level: "info",
                source: "main",
                message: "Authorization: Bearer secret-should-be-redacted",
              },
            ],
          },
        }),
      });
      expect(postDiag.status).toBe(200);

      const liveDiag = await (await fetch(`${server.url}/__koto_dev/diagnostics`)).json();
      expect(liveDiag.mode).toBe("desktop:dev");
      expect(liveDiag.machine.machineId).toBe("m-1");
      expect(liveDiag.harnesses[0]?.available).toBe(true);
      expect(JSON.stringify(liveDiag.logs)).not.toContain("secret-should-be-redacted");
      expect(JSON.stringify(liveDiag.logs)).toContain("[已脱敏]");

      holdController.abort();
      await holdRes.body?.cancel().catch(() => {});

      let resetMode = "";
      for (let i = 0; i < 30; i += 1) {
        const next = await (await fetch(`${server.url}/__koto_dev/diagnostics`)).json();
        resetMode = next.mode;
        if (resetMode === "web:mock") break;
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(resetMode).toBe("web:mock");
    } finally {
      await server.close();
    }
  }, 15_000);
});
