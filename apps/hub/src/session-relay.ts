import { randomUUID } from "node:crypto";
import { sessionEphemeralEventTypeSchema } from "@koto/protocol";
import { sessionChannel, type StreamMux } from "@koto/transport";

interface Feed {
  machineId: string;
  clients: Set<StreamMux>;
  afterSeq: number;
  epochId: string;
  upstream?: StreamMux;
  detach?: () => void;
}

// A Machine has one subscriber per connection and session. Share that upstream
// across viewers, without mixing Machine sequences into the Hub directory log.
export class SessionRelay {
  private readonly feeds = new Map<string, Feed>();

  subscribe(
    sessionId: string,
    machineId: string,
    client: StreamMux,
    upstream: StreamMux | undefined,
    afterSeq: number,
    epochId: string,
  ) {
    let feed = this.feeds.get(sessionId);
    if (feed && feed.machineId !== machineId) {
      feed.detach?.();
      this.feeds.delete(sessionId);
      feed = undefined;
    }
    if (!feed) {
      feed = { machineId, clients: new Set(), afterSeq, epochId };
      this.feeds.set(sessionId, feed);
    }
    feed.clients.add(client);
    if (upstream) this.bind(sessionId, feed, upstream);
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
    if (feed.upstream === upstream) return;
    feed.detach?.();
    feed.upstream = upstream;
    const channel = sessionChannel(sessionId);
    const offEvent = upstream.onChannelEvent(channel, (frame) => {
      if (frame.payload.sessionId !== sessionId) return;
      feed.afterSeq = frame.seq;
      feed.epochId = frame.epochId;
      for (const client of feed.clients) {
        if (client.state === "open")
          void client.sendEvent(frame).catch(() => this.unsubscribe(client, sessionId));
      }
    });
    const offDraft = upstream.onChannelEphemeral(channel, (frame) => {
      if (
        frame.payload.sessionId !== sessionId ||
        !sessionEphemeralEventTypeSchema.safeParse(frame.event).success
      )
        return;
      for (const client of feed.clients) {
        if (client.state === "open") client.sendEphemeral(frame);
      }
    });
    feed.detach = () => {
      offEvent();
      offDraft();
      if (upstream.state === "open")
        void upstream.unsubscribe({ id: randomUUID(), channel }).catch(() => {});
    };
    void upstream
      .subscribe({ id: randomUUID(), channel, afterSeq: feed.afterSeq, epochId: feed.epochId })
      .catch(() => {
        if (feed.upstream === upstream) {
          feed.detach?.();
          delete feed.upstream;
          delete feed.detach;
        }
      });
  }
}
