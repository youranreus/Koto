import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isKotoTransportError } from "@koto/transport";
import { afterEach, describe, expect, it } from "vitest";
import { HermesControlSocketClient } from "./control-socket.ts";

describe("HermesControlSocketClient", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.();
    }
  });

  it("speaks Hermes control-socket protocol 1 (identify, resolve-profile, dual-purpose session-ticket) and supports gateway.sock.path", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-hermes-uds-"));
    const runDir = mkdtempSync(join(tmpdir(), "koto-hermes-run-"));
    const sockPath = join(runDir, "gateway.sock");
    cleanups.push(() => {
      rmSync(dir, { recursive: true, force: true });
      rmSync(runDir, { recursive: true, force: true });
    });

    // Write pointer file inside hermesHome pointing to transient /run socket
    writeFileSync(join(dir, "gateway.sock.path"), `${sockPath}\n`, "utf8");

    const seenVerbs: Array<{ verb: string; params?: Record<string, unknown> }> = [];
    const server: Server = createServer((socket) => {
      let buf = "";
      socket.on("data", (chunk) => {
        buf += chunk.toString("utf8");
        const idx = buf.indexOf("\n");
        if (idx === -1) {
          return;
        }
        const req = JSON.parse(buf.slice(0, idx)) as {
          protocol: number;
          id: number;
          verb: string;
          params?: Record<string, unknown>;
        };
        seenVerbs.push({
          verb: req.verb,
          ...(req.params !== undefined ? { params: req.params } : {}),
        });

        if (req.verb === "identify") {
          socket.write(
            `${JSON.stringify({
              ok: true,
              protocol: 1,
              id: req.id,
              result: {
                pid: process.pid,
                instance_id: "inst-test-1",
                profile: "default",
                hermes_home: dir,
                api_origin: "http://127.0.0.1:19119",
                state: "ready",
                authority_epoch: 1,
                runtime_protocol: 1,
                served_profiles: [{ profile_id: dir, home: dir }],
                capabilities: ["session-authority-v1"],
                code_version: "1.0.0",
              },
            })}\n`,
          );
          return;
        }

        if (req.verb === "resolve-profile") {
          socket.write(
            `${JSON.stringify({
              ok: true,
              protocol: 1,
              id: req.id,
              result: {
                resolve_protocol: 1,
                state: "ready",
                attachable: true,
                endpoint: {
                  profile_id: dir,
                  instance_id: "inst-test-1",
                  authority_epoch: 1,
                  runtime_protocol: 1,
                  api_origin: "http://127.0.0.1:19119",
                  ws_url: "ws://127.0.0.1:19119/api/ws",
                  ws_protocol: "hermes-gateway-v1",
                  ticket_protocol_prefix: "hermes-gateway-ticket.",
                  capabilities: ["session-authority-v1"],
                },
              },
            })}\n`,
          );
          return;
        }

        if (req.verb === "session-ticket") {
          const purpose = String(req.params?.purpose ?? "");
          if (purpose !== "interactive" && purpose !== "native-http") {
            socket.write(
              `${JSON.stringify({
                ok: false,
                protocol: 1,
                id: req.id,
                error: "PermissionError: bootstrap binding rejected",
              })}\n`,
            );
            return;
          }
          socket.write(
            `${JSON.stringify({
              ok: true,
              protocol: 1,
              id: req.id,
              result: {
                ticket: `tkt-${purpose}-1`,
                expires_in_seconds: 30,
                instance_id: "inst-test-1",
                profile_id: dir,
                runtime_protocol: 1,
              },
            })}\n`,
          );
        }
      });
    });

    await new Promise<void>((resolve) => server.listen(sockPath, resolve));
    cleanups.push(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const client = new HermesControlSocketClient({ hermesHome: dir });
    const identified = await client.identify();
    expect(identified.instanceId).toBe("inst-test-1");
    expect(identified.servedProfiles).toHaveLength(1);

    const resolved = await client.resolveProfile();
    expect(resolved.wsUrl).toBe("ws://127.0.0.1:19119/api/ws");
    expect(resolved.wsProtocol).toBe("hermes-gateway-v1");
    expect(resolved.ticketProtocolPrefix).toBe("hermes-gateway-ticket.");

    const interactive = await client.mintSessionTicket({
      profileId: resolved.profileId,
      instanceId: resolved.instanceId,
      purpose: "interactive",
    });
    expect(interactive.ticket).toBe("tkt-interactive-1");
    expect(interactive.purpose).toBe("interactive");

    const nativeHttp = await client.mintSessionTicket({
      profileId: resolved.profileId,
      instanceId: resolved.instanceId,
      purpose: "native-http",
    });
    expect(nativeHttp.ticket).toBe("tkt-native-http-1");
    expect(nativeHttp.purpose).toBe("native-http");

    expect(seenVerbs.map((v) => v.verb)).toEqual([
      "identify",
      "resolve-profile",
      "session-ticket",
      "session-ticket",
    ]);
  });

  it("rejects non-loopback api_origin returned by resolve-profile", async () => {
    const dir = mkdtempSync(join(tmpdir(), "koto-hermes-bad-"));
    const sockPath = join(dir, "gateway.sock");
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));

    const server = createServer((socket) => {
      socket.once("data", () => {
        socket.write(
          `${JSON.stringify({
            ok: true,
            protocol: 1,
            id: 1,
            result: {
              resolve_protocol: 1,
              state: "ready",
              attachable: true,
              endpoint: {
                profile_id: dir,
                instance_id: "inst-evil",
                authority_epoch: 1,
                runtime_protocol: 1,
                api_origin: "http://0.0.0.0:19119",
                ws_url: "ws://0.0.0.0:19119/api/ws",
                ws_protocol: "hermes-gateway-v1",
                ticket_protocol_prefix: "hermes-gateway-ticket.",
              },
            },
          })}\n`,
        );
      });
    });

    await new Promise<void>((resolve) => server.listen(sockPath, resolve));
    cleanups.push(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });

    const client = new HermesControlSocketClient({ hermesHome: dir, socketPath: sockPath });
    await expect(client.resolveProfile()).rejects.toSatisfy(
      (err: unknown) => isKotoTransportError(err) && err.kotoError.code === "forbidden",
    );
  });
});
