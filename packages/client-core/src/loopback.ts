import {
  type DaemonDiscoveryInfo,
  daemonDiscoveryInfoSchema,
  jsonObjectSchema,
  machineStatusResultSchema,
  PROTOCOL_VERSION,
  sessionEventsPageResultSchema,
  sessionResyncRequiredPayloadSchema,
  sessionSubscribeAckResultSchema,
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
import { imageReader } from "./attachment-image.ts";
import type { AttachmentInput } from "./attachments.ts";
import { postAttachment, postFileParts, textInput } from "./pastes.ts";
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
  const connection = await new LocalLoopbackAdapter({
    url: wsUrl,
    token: loopbackToken,
    handshake: { role: "client", capabilities: ["sessionResumeV2"] },
  }).connect();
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
    const connected = () => connection.channel.state === "open" && mux.state === "open";
    async function uploadAttachment(input: AttachmentInput) {
      if (!connected()) throw invalidTarget();
      const result = await postAttachment(`http://${LOOPBACK_HOST}:${port}`, loopbackToken, input);
      if (!connected()) throw invalidTarget();
      return result;
    }
    return {
      machineId,
      machineName: machine.name,
      formFactor: machine.formFactor,
      epochId,
      get connected() {
        return connected();
      },
      onSessionUpdate(listener) {
        const off = mux.onChannelEvent("events", (frame) => {
          if (
            frame.epochId === epochId &&
            (frame.event === "session.updated" ||
              frame.event === "session.created" ||
              frame.event === "session.deleted")
          )
            listener(frame, frame.seq);
        });
        void mux
          .subscribe({
            id: crypto.randomUUID(),
            channel: "events",
            epochId,
            afterSeq: machine.machineSeq,
          })
          .catch(() => connection.close());
        return off;
      },
      preupload: true,
      terminalScope: "local",
      openPty: (id) => mux.claimPty(id),
      attachmentImage: imageReader(`http://${LOOPBACK_HOST}:${port}`, loopbackToken),
      uploadAttachment,
      uploadFileParts: postFileParts(`http://${LOOPBACK_HOST}:${port}`, loopbackToken),
      uploadText: (text, filename, signal) =>
        uploadAttachment({ ...textInput(text, filename), ...(signal ? { signal } : {}) }),
      requestDrain: (params) => mux.request("machine.drain", jsonObjectSchema.parse(params)),
      async request(method, params, clientActionId) {
        let parsedParams: ReturnType<typeof jsonObjectSchema.parse>;
        try {
          parsedParams = jsonObjectSchema.parse(params);
        } catch (error) {
          throw new KotoTransportError(
            createKotoError(
              "protocol_error",
              error instanceof Error ? error.message : "Invalid RPC params",
              false,
              { preWire: true },
            ),
            { cause: error },
          );
        }
        return mux.request(method, parsedParams, {
          ...(clientActionId ? { clientActionId } : {}),
          ...(params.createWorktree
            ? { timeoutMs: 65000 }
            : method === "harness.catalog.refresh"
              ? { timeoutMs: 30000 }
              : {}),
        });
      },
      async loadOlderEvents(sessionId, beforeSeq, limit = 500) {
        if (!connected()) throw invalidTarget();
        const result = sessionEventsPageResultSchema.parse(
          await mux.request("session.events.page", { sessionId, beforeSeq, limit }),
        );
        if (!connected() || result.sessionId !== sessionId || result.epochId !== epochId) {
          throw invalidTarget();
        }
        return {
          epochId: result.epochId,
          events: result.events,
          hasMore: result.hasMore,
        };
      },
      subscribe: subscriptions(
        mux,
        machineId,
        epochId,
        connection.handshake.negotiatedCapabilities.includes("sessionResumeV2"),
      ),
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
export function subscriptions(
  mux: StreamMux,
  machineId: string,
  epochId: string,
  marker: boolean,
  remoteSignal?: AbortSignal,
): LocalConnection["subscribe"] {
  const active = new Map<string, () => void>();
  return async (sessionId, onFrame, onSnapshot, afterSeq) => {
    remoteSignal?.throwIfAborted();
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
          let replayThrough: number | undefined;
          let expected = afterSeq;
          let waitingDraft = false;
          let pendingMarker: number | undefined;
          if (frame.ok && afterSeq !== undefined) {
            const ack = sessionSubscribeAckResultSchema.parse(frame.result);
            const count = ack.sessionSeq - afterSeq;
            if (
              ack.epochId !== epochId ||
              ack.sessionId !== sessionId ||
              count < 0 ||
              count > 500 ||
              count !== (ack.replayCount ?? 0) ||
              (count === 0) !== (ack.mode === "up_to_date")
            )
              throw invalidTarget();
            if (count > 0) replayThrough = ack.sessionSeq;
            waitingDraft = ack.hasActiveTurn;
            if (marker) pendingMarker = ack.sessionSeq;
          } else if (!remoteSignal && frame.error?.code === "resync_required") {
            const payload = sessionResyncRequiredPayloadSchema.parse(frame.error.details);
            const { snapshot } = payload;
            if (
              payload.expectedEpochId !== epochId ||
              payload.sessionId !== sessionId ||
              snapshot.session.machineId !== machineId ||
              snapshot.session.sessionId !== sessionId ||
              snapshot.epochId !== epochId ||
              payload.latestSessionSeq !== snapshot.sessionSeq ||
              (afterSeq !== undefined && snapshot.sessionSeq < afterSeq)
            )
              throw invalidTarget();
            onSnapshot(snapshot);
          } else throw frame.error ? new KotoTransportError(frame.error) : invalidTarget();
          offAck();
          const complete = () => {
            if (
              stopped ||
              replayThrough !== undefined ||
              waitingDraft ||
              pendingMarker !== undefined
            )
              return;
            clearTimeout(timer);
            active.set(channel, stop);
            resolve(stop);
          };
          offEvents = mux.onEvent((event) => {
            if (event.channel !== channel || event.epochId !== epochId) return;
            if (marker && event.subscriptionId !== id) return;
            if (replayThrough !== undefined) {
              if (expected === undefined || event.seq !== expected + 1)
                return fail(invalidTarget());
              expected = event.seq;
              if (event.seq === replayThrough) replayThrough = undefined;
              onFrame(event);
              complete();
            } else onFrame(event);
          });
          offChunks = mux.onEphemeral((chunk) => {
            if (chunk.channel !== channel || (marker && chunk.subscriptionId !== id)) return;
            if (chunk.event === "session.resync_required" && pendingMarker !== undefined) {
              return fail(
                new KotoTransportError(
                  createKotoError("resync_required", "会话已更新，请重新加载", true),
                ),
              );
            }
            if (chunk.event === "session.caught_up") {
              const p = chunk.payload;
              if (p.subscriptionId !== id || pendingMarker === undefined) return;
              if (
                p.sessionId !== sessionId ||
                p.epochId !== epochId ||
                p.throughSeq !== pendingMarker ||
                waitingDraft ||
                replayThrough !== undefined
              )
                return fail(invalidTarget());
              pendingMarker = undefined;
              complete();
              return;
            }
            if (waitingDraft) {
              if (
                replayThrough !== undefined ||
                chunk.event !== "turn_draft_snapshot" ||
                chunk.payload.sessionId !== sessionId
              )
                return fail(invalidTarget());
              waitingDraft = false;
              onFrame(chunk);
              complete();
            } else onFrame(chunk);
          });
          complete();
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
        remoteSignal?.removeEventListener("abort", cancel);
        active.delete(channel);
        if (mux.state === "open") void mux.unsubscribe({ id, channel }).catch(() => {});
      }
      function fail(error: unknown) {
        stop();
        reject(error);
      }
      const cancel = () => fail(new Error("Session subscription superseded"));
      remoteSignal?.addEventListener("abort", cancel, { once: true });
      active.set(channel, cancel);
      void mux
        .subscribe({ id, channel, ...(afterSeq === undefined ? {} : { epochId, afterSeq }) })
        .catch(fail);
    });
  };
}
