import type { ProtocolRole } from "@koto/protocol";
import type { FrameChannel } from "./frame-channel.ts";

export type TransportDirection = "outbound" | "inbound";
export type TransportAdapterKind = "local-loopback" | "wss-outbound";

export interface SecurityDecoratorContext {
  readonly adapter: TransportAdapterKind;
  readonly direction: TransportDirection;
  readonly role: ProtocolRole;
  readonly peerRole?: ProtocolRole;
  readonly isLocal: boolean;
  readonly endpoint?: string;
  readonly remoteAddress?: string;
  readonly deviceId?: string;
  readonly signal?: AbortSignal;
}

/**
 * Pluggable transport security decorator extension seam.
 *
 * v1 relies on outer TLS 1.2/1.3 + per-device credentials and uses
 * {@link passthroughSecurityDecorator} by default. Future end-to-end
 * transport encryption (e.g., Noise NK over untrusted relays) can wrap
 * any {@link FrameChannel} here without altering StreamMux or upper layers.
 */
export interface TransportSecurityDecorator {
  readonly name: string;
  wrap(
    channel: FrameChannel,
    context: SecurityDecoratorContext,
  ): FrameChannel | Promise<FrameChannel>;
}

export const passthroughSecurityDecorator: TransportSecurityDecorator = {
  name: "passthrough",
  wrap(channel: FrameChannel): FrameChannel {
    return channel;
  },
};

export function composeSecurityDecorators(
  ...decorators: readonly TransportSecurityDecorator[]
): TransportSecurityDecorator {
  if (decorators.length === 0) {
    return passthroughSecurityDecorator;
  }
  const [single] = decorators;
  if (decorators.length === 1 && single !== undefined) {
    return single;
  }
  return {
    name: decorators.map((decorator) => decorator.name).join(" -> "),
    async wrap(channel: FrameChannel, context: SecurityDecoratorContext): Promise<FrameChannel> {
      let current = channel;
      for (const decorator of decorators) {
        current = await decorator.wrap(current, context);
      }
      return current;
    },
  };
}
