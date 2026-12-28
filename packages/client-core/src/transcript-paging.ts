import {
  type EventFrame,
  eventFrameSchema,
  type HubTranscriptEntry,
  hubSessionTranscriptResultSchema,
  type JsonObject,
} from "@koto/protocol";
import { sessionChannel } from "@koto/transport";

export type HubRpcRequest = (method: string, params: Record<string, unknown>) => Promise<unknown>;

export interface TranscriptPageResult {
  readonly epochId: string;
  readonly events: EventFrame[];
  readonly hasMore: boolean;
  readonly incomplete: boolean;
}

const MAX_HUB_TRANSCRIPT_LIMIT = 200;

async function hydrateEntryPayload(
  request: HubRpcRequest,
  entry: HubTranscriptEntry,
): Promise<JsonObject> {
  const ref = entry.payload.contentRef;
  if (!ref || typeof ref !== "object" || Array.isArray(ref)) return entry.payload;
  const parts = typeof ref.parts === "number" && Number.isSafeInteger(ref.parts) ? ref.parts : 0;
  if (parts <= 0 || parts > 64) return entry.payload;
  try {
    const chunks: Buffer[] = [];
    for (let index = 0; index < parts; index += 1) {
      const part = (await request("hub.session.content", {
        machineId: entry.machineId,
        sessionId: entry.sessionId,
        epochId: entry.epochId,
        sessionSeq: entry.sessionSeq,
        index,
      })) as { data?: unknown };
      if (typeof part?.data !== "string") return entry.payload;
      chunks.push(Buffer.from(part.data, "base64"));
    }
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8")) as unknown;
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as JsonObject;
    }
  } catch {
    // Keep metadata-only payload when content hydration fails.
  }
  return entry.payload;
}

async function entriesToEvents(
  request: HubRpcRequest,
  entries: readonly HubTranscriptEntry[],
  expectedEpochId?: string,
): Promise<{ readonly events: EventFrame[]; readonly epochId: string | undefined }> {
  const filtered = expectedEpochId
    ? entries.filter((entry) => entry.epochId === expectedEpochId)
    : entries;
  const resolvedEpochId = expectedEpochId ?? filtered[filtered.length - 1]?.epochId;
  const sameEpoch = resolvedEpochId
    ? filtered.filter((entry) => entry.epochId === resolvedEpochId)
    : filtered;
  const events: EventFrame[] = [];
  for (const entry of sameEpoch) {
    const payload = await hydrateEntryPayload(request, entry);
    const frame = eventFrameSchema.safeParse({
      type: "event",
      channel: sessionChannel(entry.sessionId),
      event: entry.event,
      seq: entry.sessionSeq,
      epochId: entry.epochId,
      timestamp: entry.timestamp,
      payload,
    });
    if (frame.success) events.push(frame.data);
  }
  events.sort((a, b) => a.seq - b.seq);
  return { events, epochId: resolvedEpochId };
}

function hasSequenceGap(events: readonly EventFrame[]): boolean {
  for (let i = 1; i < events.length; i += 1) {
    const prev = events[i - 1];
    const curr = events[i];
    if (prev && curr && curr.seq !== prev.seq + 1) return true;
  }
  return false;
}

/**
 * Fetches the newest page of transcript entries from Hub (either before `beforeSeq`,
 * or the tail of the session when `beforeSeq` is omitted for an uncached offline session).
 */
export async function fetchHubTranscriptPage(
  request: HubRpcRequest,
  input: {
    readonly sessionId: string;
    readonly machineId: string;
    readonly epochId?: string | undefined;
    readonly beforeSeq?: number | undefined;
    readonly expectedSessionSeq?: number | undefined;
    readonly limit?: number | undefined;
  },
): Promise<TranscriptPageResult | undefined> {
  const limit = Math.max(
    1,
    Math.min(input.limit ?? MAX_HUB_TRANSCRIPT_LIMIT, MAX_HUB_TRANSCRIPT_LIMIT),
  );

  if (input.beforeSeq !== undefined) {
    if (input.beforeSeq <= 1) {
      return {
        epochId: input.epochId ?? "",
        events: [],
        hasMore: false,
        incomplete: false,
      };
    }
    const targetCount = Math.min(limit, input.beforeSeq - 1);
    const afterSeq = Math.max(0, input.beforeSeq - targetCount - 1);
    const rawFast = hubSessionTranscriptResultSchema.parse(
      await request("hub.session.transcript", {
        sessionId: input.sessionId,
        machineId: input.machineId,
        ...(afterSeq > 0 ? { afterSeq } : {}),
        beforeSeq: input.beforeSeq,
        limit,
      }),
    );

    if (rawFast.entries.length > 0) {
      const { events, epochId } = await entriesToEvents(request, rawFast.entries, input.epochId);
      const last = events[events.length - 1];
      const first = events[0];
      const contiguousToBefore = last !== undefined && last.seq === input.beforeSeq - 1;
      const incomplete =
        events.length < targetCount || !contiguousToBefore || hasSequenceGap(events);
      const hasMore = afterSeq > 0 && (first === undefined || first.seq > 1);
      return {
        epochId: epochId ?? input.epochId ?? "",
        events,
        hasMore,
        incomplete,
      };
    }

    // Fast window returned empty — check whether older entries exist before a backfill gap.
    if (afterSeq === 0) {
      return {
        epochId: input.epochId ?? "",
        events: [],
        hasMore: false,
        incomplete: input.beforeSeq > 1,
      };
    }
    const probe = hubSessionTranscriptResultSchema.parse(
      await request("hub.session.transcript", {
        sessionId: input.sessionId,
        machineId: input.machineId,
        beforeSeq: input.beforeSeq,
        limit: 1,
      }),
    );
    if (probe.totalCount === 0) {
      return {
        epochId: input.epochId ?? "",
        events: [],
        hasMore: false,
        incomplete: input.beforeSeq > 1,
      };
    }
    const offset = Math.max(0, probe.totalCount - limit);
    const rawFallback =
      offset === 0 && probe.totalCount === 1
        ? probe
        : hubSessionTranscriptResultSchema.parse(
            await request("hub.session.transcript", {
              sessionId: input.sessionId,
              machineId: input.machineId,
              beforeSeq: input.beforeSeq,
              offset,
              limit,
            }),
          );
    const { events, epochId } = await entriesToEvents(request, rawFallback.entries, input.epochId);
    return {
      epochId: epochId ?? input.epochId ?? "",
      events,
      hasMore: offset > 0,
      incomplete: true,
    };
  }

  // Initial offline load: fetch the newest `limit` entries synced to Hub.
  const probe = hubSessionTranscriptResultSchema.parse(
    await request("hub.session.transcript", {
      sessionId: input.sessionId,
      machineId: input.machineId,
      limit: 1,
    }),
  );
  if (probe.totalCount === 0) {
    return {
      epochId: input.epochId ?? "",
      events: [],
      hasMore: false,
      incomplete: (input.expectedSessionSeq ?? 0) > 0,
    };
  }
  const offset = Math.max(0, probe.totalCount - limit);
  const rawTail =
    offset === 0 && probe.totalCount === 1
      ? probe
      : hubSessionTranscriptResultSchema.parse(
          await request("hub.session.transcript", {
            sessionId: input.sessionId,
            machineId: input.machineId,
            offset,
            limit,
          }),
        );
  const { events, epochId } = await entriesToEvents(request, rawTail.entries, input.epochId);
  const last = events[events.length - 1];
  const expectedTail = input.expectedSessionSeq ?? 0;
  const incomplete =
    hasSequenceGap(events) || (expectedTail > 0 && (last === undefined || last.seq < expectedTail));
  return {
    epochId: epochId ?? input.epochId ?? "",
    events,
    hasMore: offset > 0 && (events[0]?.seq ?? 1) > 1,
    incomplete,
  };
}
