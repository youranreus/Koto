import { randomUUID } from "node:crypto";
import { type EphemeralFrame, type EventFrame, jsonObjectSchema } from "@koto/protocol";
import { EVENTS_CHANNEL, type StreamMux, sessionChannel } from "@koto/transport";
import type { AttachmentInput } from "./attachments.ts";
import type { HubCredentials } from "./hub.ts";
import { postAttachment } from "./pastes.ts";

// Shared only by trusted Main services. Never pass the mux or credentials into IPC.
export interface HubServices {
  readonly readProgress?: boolean;
  readonly hubId: string;
  readonly deviceId: string;
  readonly epochId: string;
  readonly connected: boolean;
  request(
    method: string,
    params: Record<string, unknown>,
    clientActionId?: string,
  ): Promise<unknown>;
  onEvent(listener: (frame: EventFrame) => void): () => void;
  onClose(listener: () => void): () => void;
  subscribeMind(sessionId: string, listener: (frame: EphemeralFrame) => void): Promise<() => void>;
  uploadAttachment(input: AttachmentInput): Promise<unknown>;
}
export function hubServices(
  mux: StreamMux,
  auth: HubCredentials,
  epochId: string,
  current: () => boolean,
  readProgress = false,
): HubServices {
  const check = () => {
    if (!current() || mux.state !== "open") throw Error("hub_disconnected");
  };
  return {
    readProgress,
    hubId: auth.hubId,
    deviceId: auth.deviceId,
    epochId,
    get connected() {
      return current() && mux.state === "open";
    },
    async request(method, params, clientActionId) {
      check();
      const result = await mux.request(
        method,
        jsonObjectSchema.parse(params),
        clientActionId ? { clientActionId } : {},
      );
      check();
      return result;
    },
    onEvent: (listener) =>
      mux.onEvent((frame) => {
        if (current() && frame.channel === EVENTS_CHANNEL && frame.epochId === epochId)
          listener(frame);
      }),
    onClose: (listener) => mux.onClose(listener),
    async subscribeMind(sessionId, listener) {
      check();
      const channel = sessionChannel(sessionId);
      const off = mux.onEphemeral((frame) => {
        if (current() && frame.channel === channel && frame.payload.sessionId === sessionId)
          listener(frame);
      });
      try {
        await mux.subscribe({ id: randomUUID(), channel });
        check();
        return () => {
          off();
          if (current()) void mux.unsubscribe({ id: randomUUID(), channel }).catch(() => {});
        };
      } catch (error) {
        off();
        throw error;
      }
    },
    async uploadAttachment(input) {
      check();
      const receipt = await postAttachment(auth.hubUrl, auth.credential, input);
      check();
      return receipt;
    },
  };
}
