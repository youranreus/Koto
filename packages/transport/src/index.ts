import {
  type HelloFrame,
  helloFrameSchema,
  PROTOCOL_VERSION,
  type ProtocolRole,
} from "@koto/protocol";

export function createHelloFrame(role: ProtocolRole, capabilities: readonly string[]): HelloFrame {
  return helloFrameSchema.parse({
    type: "hello",
    protocolVersion: PROTOCOL_VERSION,
    role,
    capabilities: [...capabilities],
  });
}

export {
  sendThumbnail,
  validAvatarDimensions,
  validAvatarUpload,
  withImageInfo,
} from "./attachment-image.ts";
export {
  AttachmentParts,
  type PreparedBlob,
  streamAttachment,
  uploadAttachmentParts,
} from "./attachment-parts.ts";
export {
  assertLoopbackUrl,
  assertWssEndpointUrl,
  type BearerAuthPolicy,
  extractBearerToken,
  isLoopbackAddress,
  isLoopbackHostname,
  isStrictIpv4LoopbackHost,
  type OriginPolicy,
  type TokenVerifier,
  timingSafeTokenEqual,
  validateOrigin,
  verifyBearerToken,
} from "./auth.ts";
export {
  type BackoffOptions,
  classifyCloseEvent,
  classifyKotoError,
  computeBackoffDelay,
  DEFAULT_BACKOFF_INITIAL_DELAY_MS,
  DEFAULT_BACKOFF_JITTER_RATIO,
  DEFAULT_BACKOFF_MAX_DELAY_MS,
  DEFAULT_BACKOFF_MULTIPLIER,
  type TransportCloseCategory,
  type TransportCloseEvent,
} from "./backoff.ts";
export {
  decodePtyBinaryFrame,
  encodePtyCloseFrame,
  encodePtyCreditFrame,
  encodePtyDataFrame,
  MAX_BINARY_FRAME_BYTES,
  MAX_STREAM_ID_BYTES,
  PTY_BINARY_VERSION,
  PTY_FRAME_KIND,
  type PtyBinaryFrame,
} from "./binary-frame.ts";
export {
  CONTROL_CHANNEL,
  EVENTS_CHANNEL,
  isValidLogicalChannel,
  type LogicalChannel,
  type LogicalChannelKind,
  type LogicalChannelName,
  type PtyChannelName,
  parseLogicalChannel,
  ptyChannel,
  type SessionChannelName,
  sessionChannel,
} from "./channels.ts";
export {
  type CreateTransportConnectionParams,
  createTransportConnection,
  type TransportConnection,
} from "./connection.ts";
export {
  type CatchupEvaluation,
  type CatchupWindowInput,
  type CursorAdvanceResult,
  CursorTracker,
  type CursorTrackerOptions,
  evaluateCatchupWindow,
  GLOBAL_EVENT_RETENTION_MAX_AGE_MS,
  GLOBAL_EVENT_RETENTION_MAX_COUNT,
  GLOBAL_EVENTS_MAX_CATCHUP_LAG,
  type GlobalCursorScope,
  type LayeredCursorSnapshot,
  MACHINE_BACKFILL_MAX_BATCH_BYTES,
  MACHINE_BACKFILL_MAX_BATCH_EVENTS,
  type ResyncReason,
  SESSION_EVENTS_MAX_CATCHUP_LAG,
  validateSubCursor,
} from "./cursors.ts";
export { ConnectionHistory } from "./diagnostics.ts";
export { createKotoError, isKotoTransportError, KotoTransportError } from "./errors.ts";
export {
  createInMemoryDuplexPair,
  type FrameChannel,
  type FrameChannelCloseEvent,
  type FrameChannelCloseOptions,
  type InMemoryDuplexOptions,
  type InMemoryDuplexPair,
  InMemoryFrameChannel,
  type RawFrame,
  rawFrameByteLength,
  utf8ByteLength,
} from "./frame-channel.ts";
export {
  type ClientHandshakeOptions,
  DEFAULT_HANDSHAKE_TIMEOUT_MS,
  type HandshakeResult,
  negotiateCapabilities,
  performClientHandshake,
  performServerHandshake,
  type ServerHandshakeOptions,
} from "./handshake.ts";
export {
  DEFAULT_LOOPBACK_PATH,
  LOOPBACK_HOST,
  LocalLoopbackAdapter,
  type LocalLoopbackAdapterOptions,
  type LocalLoopbackListenResult,
  LocalLoopbackServer,
  type LocalLoopbackServerOptions,
} from "./local-loopback.ts";
export {
  createRawWebSocketServer,
  DEFAULT_LOOPBACK_RAW_WS_TIMEOUT_MS,
  type DialLoopbackRawWebSocketOptions,
  dialLoopbackRawWebSocket,
  type RawWebSocketClient,
  type RawWebSocketCloseEvent,
  type RawWebSocketServerHandle,
  type RawWebSocketServerOptions,
} from "./loopback-ws.ts";
export {
  composeSecurityDecorators,
  passthroughSecurityDecorator,
  type SecurityDecoratorContext,
  type TransportAdapterKind,
  type TransportDirection,
  type TransportSecurityDecorator,
} from "./security.ts";
export type { RequestTiming, ResponseTiming } from "./stream-mux.ts";
export {
  type ControlWireFrame,
  DEFAULT_EPHEMERAL_MAX_QUEUED_BYTES,
  DEFAULT_EPHEMERAL_MAX_QUEUED_FRAMES,
  DEFAULT_HEARTBEAT_INTERVAL_MS,
  DEFAULT_HEARTBEAT_MAX_MISSED,
  DEFAULT_HEARTBEAT_TIMEOUT_MS,
  DEFAULT_MAX_AUTHORITATIVE_BUFFER_BYTES,
  DEFAULT_PTY_CREDIT_REPLENISH_RATIO,
  DEFAULT_PTY_CREDIT_TIMEOUT_MS,
  DEFAULT_PTY_INITIAL_CREDIT_BYTES,
  DEFAULT_PTY_MAX_BUFFERED_BYTES,
  DEFAULT_PTY_MAX_CHUNK_BYTES,
  DEFAULT_RPC_TIMEOUT_MS,
  type EphemeralSendResult,
  INTERNAL_PING_METHOD,
  MAX_TEXT_FRAME_BYTES,
  type PtyStream,
  type PtyStreamCloseEvent,
  type RequestOptions,
  StreamMux,
  type StreamMuxEphemeralOptions,
  type StreamMuxHeartbeatOptions,
  type StreamMuxOptions,
  type StreamMuxPtyOptions,
  type StreamMuxStats,
  WORKTREE_RPC_TIMEOUT_MS,
} from "./stream-mux.ts";
export {
  DEFAULT_AUTO_SELECT_FAMILY_ATTEMPT_TIMEOUT_MS,
  DEFAULT_CONNECT_TIMEOUT_MS,
  type WebSocketTlsOptions,
} from "./ws-dial.ts";
export { WebSocketFrameChannel, type WebSocketFrameChannelOptions } from "./ws-frame-channel.ts";
export { formatHostForUrl } from "./ws-server-base.ts";
export {
  type ReconnectScheduledEvent,
  type WssAdapterState,
  WssOutboundAdapter,
  type WssOutboundAdapterOptions,
} from "./wss-outbound.ts";
export {
  DEFAULT_WSS_PATH,
  type WssPathMatcher,
  WssServerAdapter,
  type WssServerAdapterOptions,
  type WssServerListenResult,
  type WssServerTlsOptions,
} from "./wss-server.ts";
