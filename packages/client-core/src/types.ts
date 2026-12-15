import type { EphemeralFrame, EventFrame, SessionSnapshot } from "@koto/protocol";

import type { AttachmentInput } from "./attachments.ts";

/** A single authenticated loopback handshake. Never reconnect the same instance in place. */
export interface LocalConnection {
  readonly machineId: string;
  readonly epochId: string;
  readonly connected: boolean;
  uploadAttachment?(input: AttachmentInput): Promise<unknown>;
  uploadText?(text: string, filename: string): Promise<unknown>;
  request(
    method: string,
    params: Record<string, unknown>,
    clientActionId?: string,
  ): Promise<unknown>;
  subscribe(
    sessionId: string,
    onFrame: (frame: EventFrame | EphemeralFrame) => void,
    onSnapshot: (snapshot: SessionSnapshot) => void,
    afterSeq?: number,
  ): Promise<() => void>;
  onClose(listener: () => void): () => void;
  close(): void;
}
