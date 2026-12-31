import {
  type HubDirectorySnapshot,
  type HubState,
  jsonObjectSchema,
  PROTOCOL_VERSION,
} from "@koto/protocol";
import { EVENTS_CHANNEL, WssServerAdapter } from "@koto/transport";
import { afterEach, describe, expect, it, vi } from "vitest";
import { connectHub, type HubCredentials } from "./hub.ts";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) {
    try {
      await fn();
    } catch {
      // ignore teardown errors
    }
  }
});

async function startStubHub(options: {
  epochId?: string;
  onStatus?: () => Promise<HubState> | HubState | "hang";
}) {
  const epochId = options.epochId ?? "hub-epoch-1";
  let hubSeq = 1;
  let statusCalls = 0;
  let subscribeCalls = 0;
  let snapshotCalls = 0;

  const makeHubState = (override?: Partial<HubState>): HubState => ({
    hubId: "hub-1",
    status: "ok",
    epochId,
    hubSeq,
    protocolVersion: PROTOCOL_VERSION,
    connectedMachineCount: 0,
    connectedClientCount: 1,
    startedAt: "2026-12-31T00:00:00.000Z",
    ...override,
  });

  const makeDirectory = (): HubDirectorySnapshot => ({
    hub: makeHubState(),
    epochId,
    hubSeq,
    excludedMachineIds: [],
    machines: [],
    projects: [],
    sessions: [],
    generatedAt: "2026-12-31T00:00:00.000Z",
  });

  const server = new WssServerAdapter({
    auth: { token: "secret-token" },
    handshake: {
      role: "hub",
      epochId,
      allowedPeerRoles: ["client"],
      capabilities: ["sessionResumeV2", "readProgressV1"],
      heartbeatIntervalMs: 15_000,
    },
  });

  server.onConnection((conn) => {
    const mux = conn.createStreamMux({ heartbeat: { enabled: false } });
    cleanups.push(() => mux.close());

    mux.onSubscribe((sub) => {
      if (sub.channel !== EVENTS_CHANNEL) return;
      subscribeCalls += 1;
      if (sub.afterSeq === undefined) {
        void mux.sendControlFrame({
          type: "res",
          id: sub.id,
          ok: false,
          error: {
            code: "resync_required",
            message: "Initial snapshot required",
            retryable: true,
            details: jsonObjectSchema.parse({
              reason: "initial_sync",
              expectedEpochId: epochId,
              latestHubSeq: hubSeq,
              snapshot: makeDirectory(),
            }),
          },
        });
        return;
      }
      if (sub.afterSeq < hubSeq) {
        void mux
          .sendControlFrame({
            type: "res",
            id: sub.id,
            ok: true,
            result: {
              status: "subscribed",
              channel: EVENTS_CHANNEL,
              mode: "incremental",
              epochId,
              hubSeq,
              replayCount: hubSeq - sub.afterSeq,
              excludedMachineIds: [],
            },
          })
          .then(async () => {
            for (let seq = sub.afterSeq! + 1; seq <= hubSeq; seq++) {
              await mux.sendEvent({
                type: "event",
                channel: EVENTS_CHANNEL,
                event: "hub.status_changed",
                seq,
                epochId,
                timestamp: "2026-12-31T00:00:01.000Z",
                payload: jsonObjectSchema.parse({ hub: makeHubState({ hubSeq: seq }) }),
              });
            }
          });
        return;
      }
      void mux.sendControlFrame({
        type: "res",
        id: sub.id,
        ok: true,
        result: {
          status: "subscribed",
          channel: EVENTS_CHANNEL,
          mode: "up_to_date",
          epochId,
          hubSeq,
          replayCount: 0,
          excludedMachineIds: [],
        },
      });
    });

    mux.onRequest(async (req) => {
      if (req.method === "hub.directory.snapshot") {
        snapshotCalls += 1;
        return jsonObjectSchema.parse(makeDirectory());
      }
      if (req.method === "hub.status") {
        statusCalls += 1;
        const custom = options.onStatus?.();
        if (custom === "hang") {
          return new Promise(() => {});
        }
        const state = custom ? await custom : makeHubState();
        return jsonObjectSchema.parse({ hub: state });
      }
      return {};
    });
  });

  const { url } = await server.listen();
  cleanups.push(() => server.close());
  const httpUrl = url.replace(/^ws:/, "http:").replace(/\/ws$/, "/");
  const auth: HubCredentials = {
    deviceId: "client-1",
    role: "client",
    credential: "secret-token",
    hubId: "hub-1",
    epochId,
    hubUrl: httpUrl,
    wsUrl: url,
    enrolledAt: "2026-12-31T00:00:00.000Z",
  };
  return {
    auth,
    setHubSeq: (next: number) => {
      hubSeq = next;
    },
    counts: () => ({ statusCalls, subscribeCalls, snapshotCalls }),
  };
}

describe("connectHub active probe", () => {
  it("reuses a healthy socket, deduplicates concurrent probes, and catches up behind hubSeq", async () => {
    let releaseStatus: (() => void) | undefined;
    const stub = await startStubHub({
      onStatus: async () => {
        await new Promise<void>((resolve) => {
          releaseStatus = resolve;
        });
        return {
          hubId: "hub-1",
          status: "ok",
          epochId: "hub-epoch-1",
          hubSeq: 2,
          protocolVersion: PROTOCOL_VERSION,
          connectedMachineCount: 0,
          connectedClientCount: 1,
          startedAt: "2026-12-31T00:00:00.000Z",
        };
      },
    });
    const hub = await connectHub(stub.auth, { allowInsecureLoopback: true });
    cleanups.push(() => hub.close());

    let closed = false;
    hub.onClose(() => {
      closed = true;
    });

    stub.setHubSeq(2);
    const first = hub.probe?.({ timeoutMs: 500 });
    const second = hub.probe?.({ timeoutMs: 500 });
    await vi.waitFor(() => expect(releaseStatus).toBeDefined());
    releaseStatus?.();

    const [ok1, ok2] = await Promise.all([first, second]);
    expect(ok1).toBe(true);
    expect(ok2).toBe(true);
    expect(stub.counts().statusCalls).toBe(1);
    expect(closed).toBe(false);

    await vi.waitFor(() => expect(hub.directory().hubSeq).toBe(2));
  });

  it("closes the Hub socket and returns false after two timed-out hub.status attempts", async () => {
    const stub = await startStubHub({
      onStatus: () => "hang",
    });
    const hub = await connectHub(stub.auth, { allowInsecureLoopback: true });
    cleanups.push(() => hub.close());

    let closed = false;
    hub.onClose(() => {
      closed = true;
    });

    const healthy = await hub.probe?.({ timeoutMs: 40 });
    expect(healthy).toBe(false);
    expect(stub.counts().statusCalls).toBe(2);
    await vi.waitFor(() => expect(closed).toBe(true));
  });

  it("closes the Hub socket and returns false immediately when hub.status reports a rotated epochId", async () => {
    const stub = await startStubHub({
      onStatus: () => ({
        hubId: "hub-1",
        status: "ok",
        epochId: "hub-epoch-rotated",
        hubSeq: 1,
        protocolVersion: PROTOCOL_VERSION,
        connectedMachineCount: 0,
        connectedClientCount: 1,
        startedAt: "2026-12-31T00:00:00.000Z",
      }),
    });
    const hub = await connectHub(stub.auth, { allowInsecureLoopback: true });
    cleanups.push(() => hub.close());

    let closed = false;
    hub.onClose(() => {
      closed = true;
    });

    const healthy = await hub.probe?.({ timeoutMs: 200 });
    expect(healthy).toBe(false);
    expect(stub.counts().statusCalls).toBe(1);
    await vi.waitFor(() => expect(closed).toBe(true));
  });
});
