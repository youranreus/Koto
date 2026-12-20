import { randomUUID } from "node:crypto";
import {
  type CodingSession,
  type EphemeralFrame,
  type EventFrame,
  jsonObjectSchema,
  type ResFrame,
  type SessionSnapshot,
  sessionEphemeralEventTypeSchema,
  sessionResyncRequiredPayloadSchema,
  sessionSnapshotSchema,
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
  pinned?: boolean;
  window?: SessionWindow;
  snapshot?: SessionSnapshot;
  snapshotBytes?: number;
  loading?: boolean;
  dirty?: boolean;
  retries?: number;
  join?: (client: StreamMux, viewer: Viewer) => boolean;
}

// One Machine subscription per session. A write to the socket is not an acknowledgement.
export class SessionRelay {
  // Each pinned feed retains at most 2 MiB of events, 3 MiB of draft and
  // one bounded snapshot. Never evict an open viewer to warm another turn.
  private readonly maxWarmFeeds = 16;
  private readonly feeds = new Map<string, Feed>();

  // The existing Machine subscription carries live frames even without viewers.
  // Only retain active turns; a cold or stale entry falls through to the source.
  track(session: CodingSession, epochId: string, upstream: StreamMux) {
    const { sessionId, machineId, activeTurnId } = session;
    let feed = this.feeds.get(sessionId);
    if (feed && (feed.machineId !== machineId || feed.epochId !== epochId)) {
      this.drop(sessionId);
      feed = undefined;
    }
    if (!activeTurnId) {
      if (feed?.pinned) {
        feed.pinned = false;
        delete feed.snapshot;
        delete feed.snapshotBytes;
        if (!feed.clients.size) this.drop(sessionId);
      }
      return;
    }
    if (!feed) {
      feed = { machineId, clients: new Map(), afterSeq: session.sessionSeq, epochId, ready: false };
      this.feeds.set(sessionId, feed);
    }
    feed.pinned = true;
    if (feed.upstream !== upstream) this.bind(sessionId, feed, upstream);
    this.trimWarmFeeds();
    if (
      this.feeds.get(sessionId) === feed &&
      (!feed.snapshot || feed.snapshot.sessionSeq < session.sessionSeq)
    )
      this.refresh(sessionId, feed);
  }

  private trimWarmFeeds() {
    const warm = [...this.feeds].filter(([, entry]) => entry.pinned && !entry.clients.size);
    const retained = (entry: Feed) =>
      (entry.window?.retainedBytes ?? 0) + (entry.snapshotBytes ?? 0);
    let bytes = warm.reduce((sum, [, entry]) => sum + retained(entry), 0);
    while (warm.length > this.maxWarmFeeds || bytes > 64 * 1024 * 1024) {
      const oldest = warm.shift();
      if (!oldest) break;
      bytes -= retained(oldest[1]);
      this.drop(oldest[0]);
    }
  }

  drop(sessionId: string) {
    const feed = this.feeds.get(sessionId);
    feed?.detach?.();
    this.feeds.delete(sessionId);
  }

  private refresh(sessionId: string, feed: Feed) {
    const upstream = feed.upstream;
    if (!upstream || !feed.pinned || upstream.state !== "open") return;
    if (feed.loading) {
      feed.dirty = true;
      return;
    }
    const window = feed.window;
    feed.loading = true;
    void upstream
      .request("session.snapshot", { sessionId })
      .then((value) => {
        if (this.feeds.get(sessionId) !== feed || !feed.pinned || feed.window !== window) return;
        const snapshot = sessionSnapshotSchema.parse(value);
        if (
          snapshot.session.machineId !== feed.machineId ||
          snapshot.epochId !== feed.epochId ||
          snapshot.session.sessionId !== sessionId
        )
          return;
        if (snapshot.sessionSeq < feed.afterSeq) return;
        if (snapshot.draftSnapshot) window?.repair(snapshot.draftSnapshot);
        const bytes = Buffer.byteLength(JSON.stringify(snapshot));
        if (bytes > 3900000) return;
        feed.snapshot = snapshot;
        feed.snapshotBytes = bytes;
        this.trimWarmFeeds();
      })
      .catch(() => {})
      .finally(() => {
        if (feed.window === window) {
          feed.loading = false;
          if (feed.dirty) {
            feed.dirty = false;
            this.refresh(sessionId, feed);
          }
        }
      });
  }

  snapshot(session: CodingSession, upstream: StreamMux) {
    const feed = this.feeds.get(session.sessionId);
    if (
      !feed?.ready ||
      !feed.pinned ||
      feed.upstream !== upstream ||
      upstream.state !== "open" ||
      feed.machineId !== session.machineId
    )
      return;
    const base = feed.snapshot;
    const draft = feed.window?.replay(feed.afterSeq, feed.afterSeq)?.draft;
    if (
      !base ||
      base.sessionSeq !== feed.afterSeq ||
      base.session.activeTurnId !== session.activeTurnId ||
      session.sessionSeq > base.sessionSeq ||
      !draft ||
      draft.turnId !== session.activeTurnId ||
      draft.chunkIndex < (base.draftSnapshot?.chunkIndex ?? 0)
    )
      return;
    const result = jsonObjectSchema.parse({
      ...base,
      source: "activeReplica",
      session: { ...session, sessionSeq: base.sessionSeq },
      draftSnapshot: draft,
    });
    if (Buffer.byteLength(JSON.stringify(result)) > 3900000) return;
    return result;
  }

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
      if (epochId === feed.epochId && (!feed.ready || feed.join?.(client, viewer))) return;
      // A cursor outside the shared suffix must not replace a healthy subscription
      // while another viewer is still waiting for its own fixed replay boundary.
      this.unsubscribe(client, sessionId);
      void client
        .sendControlFrame({
          type: "res",
          id,
          ok: false,
          error: createKotoError("resync_required", "会话已更新，请重新加载", true),
        })
        .catch(() => {});
      return;
    }
    this.bind(sessionId, feed, upstream);
  }

  private readonly taggedUpstreams = new WeakSet<StreamMux>();

  reconnect(machineId: string, upstream: StreamMux, tagged = false) {
    if (tagged) this.taggedUpstreams.add(upstream);
    for (const [id, feed] of this.feeds) {
      if (feed.machineId === machineId) this.bind(id, feed, upstream);
    }
  }

  unsubscribe(client: StreamMux, sessionId?: string) {
    for (const [id, feed] of this.feeds) {
      if (sessionId !== undefined && id !== sessionId) continue;
      if (!feed.clients.delete(client) || feed.clients.size) continue;
      if (feed.pinned) {
        this.trimWarmFeeds();
        continue;
      }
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
    feed.window = window;
    delete feed.snapshot;
    delete feed.snapshotBytes;
    feed.loading = false;
    const controller = new AbortController();
    const signal = controller.signal;
    const channel = sessionChannel(sessionId);
    const upstreamId = randomUUID();
    const tagged = this.taggedUpstreams.has(upstream);
    // The shared upstream only needs the contiguous cursor already delivered
    // to this relay. Recovery snapshots reset that cursor independently of viewers.
    let afterSeq = feed.afterSeq;
    for (const viewer of feed.clients.values()) {
      if (!viewer.accepted) afterSeq = Math.min(afterSeq, viewer.afterSeq);
    }
    let initialDraftPending = false;
    const pending: (EventFrame | EphemeralFrame)[] = [];
    let pendingBytes = 0;
    const removeCurrent = (client: StreamMux, viewer: Viewer) => {
      if (this.feeds.get(sessionId) === feed && feed.clients.get(client) === viewer)
        this.unsubscribe(client, sessionId);
    };
    const caughtUp = (client: StreamMux, viewer: Viewer) => {
      if (!viewer.marker || viewer.waitingDraft || viewer.throughSeq !== viewer.afterSeq) return;
      delete viewer.throughSeq;
      void client
        .sendReliableEphemeral({
          type: "ephemeral",
          channel,
          event: "session.caught_up",
          subscriptionId: viewer.id,
          payload: {
            sessionId,
            subscriptionId: viewer.id,
            epochId: viewer.epochId,
            throughSeq: viewer.afterSeq,
          },
        })
        .catch(() => removeCurrent(client, viewer));
    };
    const deliver = (frame: EventFrame | EphemeralFrame) => {
      if (signal.aborted || frame.payload.sessionId !== sessionId) return;
      if (tagged && frame.subscriptionId !== upstreamId) return;
      if (!feed.ready) {
        pendingBytes += Buffer.byteLength(JSON.stringify(frame));
        if (pendingBytes > 8 * 1024 * 1024) {
          feed.detach?.();
          for (const [client, viewer] of feed.clients) {
            if (!viewer.accepted)
              respond(client, viewer, {
                type: "res",
                id: viewer.id,
                ok: false,
                error: createKotoError("resync_required", "请重新加载会话", true),
              });
          }
          this.drop(sessionId);
          return;
        }
        pending.push(frame);
        return;
      }
      if (
        frame.type === "event" &&
        (frame.epochId !== feed.epochId || frame.seq > feed.afterSeq + 1)
      ) {
        this.bind(sessionId, feed, upstream);
        return;
      }
      if (frame.type === "ephemeral" && frame.event === "turn_draft_snapshot")
        initialDraftPending = false;
      window.append(frame);
      if (feed.pinned && !feed.clients.size) this.trimWarmFeeds();
      if (window.needsRepair && !feed.loading) this.refresh(sessionId, feed);
      if (frame.type === "event") {
        feed.afterSeq = Math.max(feed.afterSeq, frame.seq);
        feed.epochId = frame.epochId;
        if (feed.pinned && (feed.snapshot?.sessionSeq ?? 0) < frame.seq)
          this.refresh(sessionId, feed);
      }
      for (const [client, viewer] of feed.clients) {
        if (client.state !== "open" || !viewer.accepted) continue;
        if (frame.type === "event") {
          if (frame.epochId !== viewer.epochId || frame.seq <= viewer.afterSeq) continue;
          viewer.afterSeq = frame.seq;
          void client
            .sendEvent({ ...frame, subscriptionId: viewer.marker ? viewer.id : undefined })
            .catch(() => removeCurrent(client, viewer));
        } else if (frame.event === "turn_draft_snapshot") {
          viewer.waitingDraft = false;
          void client
            .sendReliableEphemeral({
              ...frame,
              subscriptionId: viewer.marker ? viewer.id : undefined,
            })
            .catch(() => removeCurrent(client, viewer));
        } else
          client.sendEphemeral({ ...frame, subscriptionId: viewer.marker ? viewer.id : undefined });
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
        removeCurrent(client, viewer);
      });
    };
    void upstream
      .subscribeConfirmed({ id: upstreamId, channel, afterSeq, epochId: feed.epochId }, { signal })
      .then((result) => {
        if (signal.aborted) return;
        const ack = sessionSubscribeAckResultSchema.parse(result);
        if (
          ack.sessionId !== sessionId ||
          ack.epochId !== feed.epochId ||
          ack.sessionSeq - afterSeq !== (ack.replayCount ?? 0)
        )
          throw Error("Invalid session cursor");
        initialDraftPending = ack.hasActiveTurn;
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
          viewer.waitingDraft = initialDraftPending;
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
              hasActiveTurn: initialDraftPending || !!draft,
            },
          });
          for (const { frame } of events)
            void client
              .sendEvent({ ...frame, subscriptionId: viewer.marker ? viewer.id : undefined })
              .catch(() => removeCurrent(client, viewer));
          if (draft)
            void client
              .sendReliableEphemeral({
                type: "ephemeral",
                event: "turn_draft_snapshot",
                subscriptionId: viewer.marker ? viewer.id : undefined,
                channel,
                chunkIndex: draft.chunkIndex,
                payload: jsonObjectSchema.parse(draft),
              })
              .catch(() => removeCurrent(client, viewer));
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
        feed.retries = 0;
        feed.ready = true;
        if (feed.pinned && !feed.snapshot && !feed.loading) this.refresh(sessionId, feed);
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
          } else if (viewer.marker) {
            void client
              .sendReliableEphemeral({
                type: "ephemeral",
                channel,
                event: "session.resync_required",
                subscriptionId: viewer.id,
                payload: { sessionId, subscriptionId: viewer.id, epochId: viewer.epochId },
              })
              .catch(() => removeCurrent(client, viewer));
          }
        }
        if (signal.aborted) return;
        feed.detach?.();
        delete feed.detach;
        delete feed.upstream;
        if (
          failure.code === "forbidden" ||
          failure.code === "not_found" ||
          failure.code === "unauthorized"
        ) {
          this.drop(sessionId);
          return;
        }
        if (failure.code === "resync_required") {
          const reset = sessionResyncRequiredPayloadSchema.safeParse(failure.details).data;
          if (
            !reset ||
            reset.sessionId !== sessionId ||
            reset.expectedEpochId !== feed.epochId ||
            reset.snapshot.epochId !== feed.epochId ||
            reset.snapshot.session.machineId !== feed.machineId ||
            reset.snapshot.session.sessionId !== sessionId ||
            reset.latestSessionSeq !== reset.snapshot.sessionSeq
          ) {
            this.drop(sessionId);
            return;
          }
          feed.afterSeq = reset.latestSessionSeq;
        }
        if (upstream.state !== "open") return; // reconnect() owns the next attempt
        const attempt = feed.retries ?? 0;
        feed.retries = attempt + 1;
        const backoff = Math.min(10000, 150 * 2 ** Math.min(attempt, 7));
        const timer = setTimeout(
          () => {
            if (this.feeds.get(sessionId) !== feed || upstream.state !== "open") return;
            this.bind(sessionId, feed, upstream);
          },
          backoff * (1 + Math.random() * 0.3),
        );
        timer.unref();
        feed.detach = () => clearTimeout(timer);
      });
  }
}
