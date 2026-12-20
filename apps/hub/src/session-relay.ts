import { randomUUID } from "node:crypto";
import {
  type EphemeralFrame,
  type EventFrame,
  jsonObjectSchema,
  type ResFrame,
  sessionEphemeralEventTypeSchema,
  sessionSubscribeAckResultSchema,
} from "@koto/protocol";
import {
  createKotoError,
  isKotoTransportError,
  type StreamMux,
  sessionChannel,
} from "@koto/transport";

import { SessionWindow } from "./session-window.ts";

interface Viewer {
  id: string;
  epochId: string;
  afterSeq: number;
  accepted: boolean;
  marker: boolean;
  throughSeq?: number;
  waitingDraft?: boolean;
}
interface Feed {
  machineId: string;
  clients: Map<StreamMux, Viewer>;
  afterSeq: number;
  epochId: string;
  upstream?: StreamMux;
  detach?: () => void;
  ready: boolean;
  join?: (client: StreamMux, viewer: Viewer) => boolean;
}

// One Machine subscription per session. A write to the socket is not an acknowledgement.
export class SessionRelay {
  private readonly feeds = new Map<string, Feed>();

  subscribe(
    sessionId: string,
    machineId: string,
    client: StreamMux,
    upstream: StreamMux | undefined,
    afterSeq: number,
    epochId: string,
    id: string,
    marker: boolean,
  ) {
    let feed = this.feeds.get(sessionId);
    if (feed && feed.machineId !== machineId) {
      feed.detach?.();
      this.feeds.delete(sessionId);
      feed = undefined;
    }
    if (upstream?.state !== "open") {
      void client
        .sendControlFrame({
          type: "res",
          id,
          ok: false,
          error: createKotoError("machine_disconnected", "电脑已离线", true),
        })
        .catch(() => {});
      return;
    }
    if (!feed) {
      feed = { machineId, clients: new Map(), afterSeq, epochId, ready: false };
      this.feeds.set(sessionId, feed);
    }
    const viewer = { id, epochId, afterSeq, accepted: false, marker };
    feed.clients.set(client, viewer);
    if (feed.upstream === upstream) {
      if (!feed.ready) return;
      if (feed.join?.(client, viewer)) return;
    }
    this.bind(sessionId, feed, upstream);
  }

  reconnect(machineId: string, upstream: StreamMux) {
    for (const [id, feed] of this.feeds) {
      if (feed.machineId === machineId) this.bind(id, feed, upstream);
    }
  }

  unsubscribe(client: StreamMux, sessionId?: string) {
    for (const [id, feed] of this.feeds) {
      if (sessionId !== undefined && id !== sessionId) continue;
      if (!feed.clients.delete(client) || feed.clients.size) continue;
      this.feeds.delete(id);
      feed.detach?.();
    }
  }

  clear() {
    for (const feed of this.feeds.values()) feed.detach?.();
    this.feeds.clear();
  }

  private bind(sessionId: string, feed: Feed, upstream: StreamMux) {
    feed.detach?.();
    feed.upstream = upstream;
    feed.ready = false;
    delete feed.join;
    const window = new SessionWindow();
    const controller = new AbortController();
    const signal = controller.signal;
    const channel = sessionChannel(sessionId);
    const afterSeq = Math.min(
      feed.afterSeq,
      ...Array.from(feed.clients.values(), (v) => v.afterSeq),
    );
    const pending: (EventFrame | EphemeralFrame)[] = [];
    const caughtUp = (client: StreamMux, viewer: Viewer) => {
      if (!viewer.marker || viewer.waitingDraft || viewer.throughSeq !== viewer.afterSeq) return;
      delete viewer.throughSeq;
      void client
        .sendReliableEphemeral({
          type: "ephemeral",
          channel,
          event: "session.caught_up",
          payload: {
            sessionId,
            subscriptionId: viewer.id,
            epochId: viewer.epochId,
            throughSeq: viewer.afterSeq,
          },
        })
        .catch(() => this.unsubscribe(client, sessionId));
    };
    const deliver = (frame: EventFrame | EphemeralFrame) => {
      if (signal.aborted || frame.payload.sessionId !== sessionId) return;
      if (!feed.ready) {
        pending.push(frame);
        return;
      }
      window.append(frame);
      if (frame.type === "event") {
        feed.afterSeq = Math.max(feed.afterSeq, frame.seq);
        feed.epochId = frame.epochId;
      }
      for (const [client, viewer] of feed.clients) {
        if (client.state !== "open" || !viewer.accepted) continue;
        if (frame.type === "event") {
          if (frame.epochId !== viewer.epochId || frame.seq <= viewer.afterSeq) continue;
          viewer.afterSeq = frame.seq;
          void client.sendEvent(frame).catch(() => this.unsubscribe(client, sessionId));
        } else if (frame.event === "turn_draft_snapshot") {
          viewer.waitingDraft = false;
          void client.sendReliableEphemeral(frame).catch(() => this.unsubscribe(client, sessionId));
        } else client.sendEphemeral(frame);
        caughtUp(client, viewer);
      }
    };
    const offEvent = upstream.onChannelEvent(channel, deliver);
    const offDraft = upstream.onChannelEphemeral(channel, (frame) => {
      if (sessionEphemeralEventTypeSchema.safeParse(frame.event).success) deliver(frame);
    });
    feed.detach = () => {
      controller.abort();
      offEvent();
      offDraft();
      if (upstream.state === "open")
        void upstream.unsubscribe({ id: randomUUID(), channel }).catch(() => {});
    };
    const respond = (client: StreamMux, viewer: Viewer, response: ResFrame) => {
      void client.sendControlFrame(response).catch(() => {
        if (feed.clients.get(client) === viewer) this.unsubscribe(client, sessionId);
      });
    };
    void upstream
      .subscribeConfirmed(
        { id: randomUUID(), channel, afterSeq, epochId: feed.epochId },
        { signal },
      )
      .then((result) => {
        if (signal.aborted) return;
        const ack = sessionSubscribeAckResultSchema.parse(result);
        if (
          ack.sessionId !== sessionId ||
          ack.epochId !== feed.epochId ||
          ack.sessionSeq - afterSeq !== (ack.replayCount ?? 0)
        )
          throw Error("Invalid session cursor");
        const accept = (client: StreamMux, viewer: Viewer) => {
          viewer.accepted = true;
          viewer.throughSeq = ack.sessionSeq;
          viewer.waitingDraft = ack.hasActiveTurn;
          const replayCount = ack.sessionSeq - viewer.afterSeq;
          respond(client, viewer, {
            type: "res",
            id: viewer.id,
            ok: true,
            result: {
              ...ack,
              channel,
              mode: replayCount ? "incremental" : "up_to_date",
              replayCount,
            },
          });
          caughtUp(client, viewer);
        };
        feed.join = (client, viewer) => {
          if (viewer.epochId !== feed.epochId || feed.afterSeq < ack.sessionSeq) return false;
          const replay = window.replay(viewer.afterSeq, feed.afterSeq);
          if (!replay) return false;
          const { events, draft } = replay;
          viewer.accepted = true;
          viewer.throughSeq = feed.afterSeq;
          respond(client, viewer, {
            type: "res",
            id: viewer.id,
            ok: true,
            result: {
              status: "subscribed",
              mode: events.length ? "incremental" : "up_to_date",
              channel,
              sessionId,
              epochId: feed.epochId,
              sessionSeq: feed.afterSeq,
              replayCount: events.length,
              hasActiveTurn: !!draft,
            },
          });
          for (const { frame } of events)
            void client.sendEvent(frame).catch(() => this.unsubscribe(client, sessionId));
          if (draft)
            void client
              .sendReliableEphemeral({
                type: "ephemeral",
                event: "turn_draft_snapshot",
                channel,
                chunkIndex: draft.chunkIndex,
                payload: jsonObjectSchema.parse(draft),
              })
              .catch(() => this.unsubscribe(client, sessionId));
          viewer.afterSeq = feed.afterSeq;
          caughtUp(client, viewer);
          return true;
        };
        for (const [client, viewer] of feed.clients) {
          if (viewer.accepted) continue;
          if (
            viewer.epochId !== ack.epochId ||
            viewer.afterSeq < afterSeq ||
            viewer.afterSeq > ack.sessionSeq
          ) {
            respond(client, viewer, {
              type: "res",
              id: viewer.id,
              ok: false,
              error: createKotoError("resync_required", "会话已更新，请重新加载", true),
            });
            this.unsubscribe(client, sessionId);
            continue;
          }
          accept(client, viewer);
        }
        feed.ready = true;
        for (const frame of pending) deliver(frame);
        pending.length = 0;
      })
      .catch((error) => {
        if (signal.aborted) return;
        const failure = isKotoTransportError(error)
          ? error.kotoError
          : createKotoError("internal_error", "会话同步失败，请重试", true);
        for (const [client, viewer] of feed.clients) {
          if (!viewer.accepted) {
            respond(client, viewer, { type: "res", id: viewer.id, ok: false, error: failure });
            this.unsubscribe(client, sessionId);
          }
        }
        if (!signal.aborted) {
          feed.detach?.();
          delete feed.upstream;
          delete feed.detach;
        }
      });
  }
}
