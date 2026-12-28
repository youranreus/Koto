import type {
  EphemeralFrame,
  EventFrame,
  MachineDrainParams,
  SessionSnapshot,
} from "@koto/protocol";

import type { PtyStream } from "@koto/transport";
import type { AttachmentInput } from "./attachments.ts";

/** A single authenticated loopback handshake. Never reconnect the same instance in place. */
export interface LocalConnection {
  readonly formFactor?: import("@koto/protocol").MachineFormFactor | undefined;
  readonly machineName?: string;
  readonly machineId: string;
  readonly epochId: string;
  readonly connected: boolean;
  readonly preupload?: boolean;
  readonly terminalScope?: string;
  openPty?(id: string): PtyStream;
  attachmentImage?: ReturnType<typeof import("./attachment-image.ts").imageReader>;
  uploadFileParts?(
    file: import("./attachments.ts").AttachmentRef,
    read: (offset: number, length: number) => Promise<Uint8Array>,
    signal?: AbortSignal,
  ): Promise<unknown>;
  uploadAttachment?(input: AttachmentInput): Promise<unknown>;
  uploadText?(text: string, filename: string, signal?: AbortSignal): Promise<unknown>;
  /** Available only on authenticated direct loopback, never on Hub proxies. */
  requestDrain?(params: MachineDrainParams): Promise<unknown>;
  request(
    method: string,
    params: Record<string, unknown>,
    clientActionId?: string,
  ): Promise<unknown>;
  loadOlderEvents?(
    sessionId: string,
    beforeSeq: number,
    limit?: number,
  ): Promise<{
    readonly epochId: string;
    readonly events: EventFrame[];
    readonly hasMore: boolean;
    readonly incomplete?: boolean;
  }>;
  subscribe(
    sessionId: string,
    onFrame: (frame: EventFrame | EphemeralFrame) => void,
    onSnapshot: (snapshot: SessionSnapshot) => void,
    afterSeq?: number,
  ): Promise<() => void>;
  onSessionUpdate?(
    listener: (event: EventFrame, machineSeq: number | undefined) => void,
  ): () => void;
  onClose(listener: () => void): () => void;
  close(): void;
}
