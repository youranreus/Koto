import type { IncomingMessage } from "node:http";
import { classifyCloseEvent, type TransportCloseEvent } from "./backoff.ts";
import type { FrameChannel, FrameChannelCloseOptions } from "./frame-channel.ts";
import type { HandshakeResult } from "./handshake.ts";
import type { TransportAdapterKind } from "./security.ts";
import { StreamMux, type StreamMuxOptions } from "./stream-mux.ts";

export interface TransportConnection {
  readonly adapterId: TransportAdapterKind;
  readonly isLocal: boolean;
  readonly channel: FrameChannel;
  readonly handshake?: HandshakeResult;
  readonly endpoint?: string;
  readonly remoteAddress?: string;
  readonly request?: IncomingMessage;
  createStreamMux(options?: StreamMuxOptions): StreamMux;
  onClose(listener: (event: TransportCloseEvent) => void): () => void;
  close(options?: FrameChannelCloseOptions): void;
}

export interface CreateTransportConnectionParams {
  readonly adapterId: TransportAdapterKind;
  readonly isLocal: boolean;
  readonly channel: FrameChannel;
  readonly handshake?: HandshakeResult;
  readonly endpoint?: string;
  readonly remoteAddress?: string;
  readonly request?: IncomingMessage;
}

export function createTransportConnection(
  params: CreateTransportConnectionParams,
): TransportConnection {
  return {
    adapterId: params.adapterId,
    isLocal: params.isLocal,
    channel: params.channel,
    ...(params.handshake !== undefined ? { handshake: params.handshake } : {}),
    ...(params.endpoint !== undefined ? { endpoint: params.endpoint } : {}),
    ...(params.remoteAddress !== undefined ? { remoteAddress: params.remoteAddress } : {}),
    ...(params.request !== undefined ? { request: params.request } : {}),
    createStreamMux(options?: StreamMuxOptions): StreamMux {
      const mergedOptions: StreamMuxOptions | undefined =
        params.handshake?.heartbeatIntervalMs !== undefined &&
        options?.heartbeat?.intervalMs === undefined
          ? {
              ...options,
              heartbeat: {
                ...options?.heartbeat,
                intervalMs: params.handshake.heartbeatIntervalMs,
              },
            }
          : options;
      return new StreamMux(params.channel, mergedOptions);
    },
    onClose(listener: (event: TransportCloseEvent) => void): () => void {
      return params.channel.onClose((rawEvent) => {
        listener(classifyCloseEvent(rawEvent));
      });
    },
    close(options?: FrameChannelCloseOptions): void {
      params.channel.close(options);
    },
  };
}
