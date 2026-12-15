import {
  type DaemonDiscoveryInfo,
  daemonDiscoveryInfoSchema,
  jsonObjectSchema,
  machineStatusResultSchema,
  PROTOCOL_VERSION,
  sessionResyncRequiredPayloadSchema,
} from "@koto/protocol";
import {
  createKotoError,
  DEFAULT_LOOPBACK_PATH,
  DEFAULT_RPC_TIMEOUT_MS,
  KotoTransportError,
  LOOPBACK_HOST,
  LocalLoopbackAdapter,
  type StreamMux,
  sessionChannel,
} from "@koto/transport";
import { postText } from "./pastes.ts";
import type { LocalConnection } from "./types.ts";

function invalidTarget() {
  return new KotoTransportError(
    createKotoError("protocol_error", "Local Machine identity mismatch", false),
  );
}

// Only Main reads the private discovery file. Never pass its bearer token on to the renderer.
export async function connectLoopback(input: DaemonDiscoveryInfo): Promise<LocalConnection> {
  const discovery = daemonDiscoveryInfoSchema.parse(input);
  const { machineId, epochId, port, wsUrl, loopbackToken } = discovery;
  if (discovery.protocolVersion !== PROTOCOL_VERSION) {
    throw new KotoTransportError(
      createKotoError("protocol_incompatible", "Incompatible local Machine", false),
    );
  }
  if (
    discovery.host !== LOOPBACK_HOST ||
    port > 65535 ||
    wsUrl !== `ws://${LOOPBACK_HOST}:${port}${DEFAULT_LOOPBACK_PATH}` ||
    !loopbackToken.trim()
  ) {
    throw invalidTarget();
  }
  const connection = await new LocalLoopbackAdapter({ url: wsUrl, token: loopbackToken }).connect();
  try {
    if (connection.handshake?.peerRole !== "machine" || connection.handshake.epochId !== epochId) {
      throw invalidTarget();
    }
    const mux = connection.createStreamMux();
    const { machine } = machineStatusResultSchema.parse(await mux.request("machine.status"));
    if (
      machine.machineId !== machineId ||
      machine.epochId !== epochId ||
      machine.startedAt !== discovery.startedAt ||
      machine.status !== "online"
    ) {
      throw invalidTarget();
    }
    return {
      machineId,
      epochId,
      get connected() {
        return connection.channel.state === "open" && mux.state === "open";
      },
      uploadText: (text, filename) => postText(port, loopbackToken, text, filename),
      async request(method, params, clientActionId) {
        return mux.request(
          method,
          jsonObjectSchema.parse(params),
          clientActionId === undefined ? {} : { clientActionId },
        );
      },
      subscribe: subscriptions(mux, machineId, epochId),
      onClose: (listener) => connection.onClose(listener),
      close: () => connection.close(),
    };
  } catch (error) {
    connection.close();
    throw error;
  }
}

// A cursorless subscription establishes the baseline on the same stream as subsequent events.
// Install listeners synchronously in the acknowledgement handler before the next frame can arrive.
function subscriptions(
  mux: StreamMux,
  machineId: string,
  epochId: string,
): LocalConnection["subscribe"] {
  const active = new Map<string, () => void>();
  return async (sessionId, onFrame, onSnapshot) => {
    const channel = sessionChannel(sessionId);
    active.get(channel)?.();
    const id = crypto.randomUUID();
    return new Promise<() => void>((resolve, reject) => {
      let offEvents: (() => void) | undefined;
      let offChunks: (() => void) | undefined;
      let stopped = false;
      const timer = setTimeout(
        () =>
          fail(
            new KotoTransportError(
              createKotoError("timeout", "Session subscription timed out", true),
            ),
          ),
        DEFAULT_RPC_TIMEOUT_MS,
      );
      const offClose = mux.onClose(() => fail(new Error("Local Machine disconnected")));
      const offAck = mux.onControlFrame((frame) => {
        if (frame.type !== "res" || frame.id !== id) return;
        try {
          if (frame.error?.code !== "resync_required") {
            throw frame.error ? new KotoTransportError(frame.error) : invalidTarget();
          }
          const payload = sessionResyncRequiredPayloadSchema.parse(frame.error.details);
          const { snapshot } = payload;
          if (
            payload.expectedEpochId !== epochId ||
            payload.sessionId !== sessionId ||
            snapshot.session.machineId !== machineId ||
            snapshot.session.sessionId !== sessionId ||
            snapshot.epochId !== epochId ||
            payload.latestSessionSeq !== snapshot.sessionSeq
          )
            throw invalidTarget();
          clearTimeout(timer);
          offAck();
          offEvents = mux.onEvent((event) => {
            if (event.channel === channel && event.epochId === epochId) onFrame(event);
          });
          offChunks = mux.onEphemeral((chunk) => {
            if (chunk.channel === channel) onFrame(chunk);
          });
          active.set(channel, stop);
          onSnapshot(snapshot);
          resolve(stop);
        } catch (error) {
          fail(error);
        }
      });
      function stop() {
        if (stopped) return;
        stopped = true;
        clearTimeout(timer);
        offAck();
        offClose();
        offEvents?.();
        offChunks?.();
        active.delete(channel);
        if (mux.state === "open") void mux.unsubscribe({ id, channel }).catch(() => {});
      }
      function fail(error: unknown) {
        stop();
        reject(error);
      }
      active.set(channel, () => fail(new Error("Session subscription superseded")));
      void mux.subscribe({ id, channel }).catch(fail);
    });
  };
}
