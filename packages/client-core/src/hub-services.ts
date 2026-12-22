import { randomUUID } from "node:crypto";
import {
  type EphemeralFrame,
  type EventFrame,
  jsonObjectSchema,
  type MachineState,
} from "@koto/protocol";
import { EVENTS_CHANNEL, type StreamMux, sessionChannel } from "@koto/transport";
import { imageReader } from "./attachment-image.ts";
import type { AttachmentInput } from "./attachments.ts";
import type { HubCredentials } from "./hub.ts";
import { postAttachment } from "./pastes.ts";

export type LocalPresenceUpdate = {
  readonly machineId: string;
  readonly machine: MachineState | undefined;
};

// Shared only by trusted Main services. Never pass the mux or credentials into IPC.
export interface HubServices {
  readMindAttachment?(id: string, save: boolean): Promise<string | undefined>;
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
  onLocalPresenceChange?(listener: (update: LocalPresenceUpdate) => void): () => void;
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
  onLocalPresenceChange?: (listener: (update: LocalPresenceUpdate) => void) => () => void,
): HubServices {
  const check = () => {
    if (!current() || mux.state !== "open") throw Error("hub_disconnected");
  };
  const read = imageReader(auth.hubUrl, auth.credential);
  return {
    async readMindAttachment(id, save) {
      check();
      if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw Error("invalid_image");
      const response = await fetch(new URL("/api/v1/attachments/" + id, auth.hubUrl), {
        method: "HEAD",
        redirect: "manual",
        headers: { Authorization: "Bearer " + auth.credential },
        signal: AbortSignal.timeout(15000),
      });
      check();
      if (response.status === 410) throw Error("attachment_expired");
      const sha256 = response.headers.get("x-koto-attachment-sha256");
      const sizeBytes = Number(response.headers.get("content-length"));
      if (response.status !== 200 || !sha256 || !Number.isSafeInteger(sizeBytes) || sizeBytes <= 0)
        throw Error("image_unavailable");
      const filename = decodeURIComponent(response.headers.get("x-koto-filename") ?? "");
      const result = await read(
        {
          attachmentId: id,
          filename,
          kind: save ? "file" : "image",
          sha256,
          status: "available",
          sizeBytes,
        },
        false,
        save,
      );
      check();
      return result;
    },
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
    ...(onLocalPresenceChange ? { onLocalPresenceChange } : {}),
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
