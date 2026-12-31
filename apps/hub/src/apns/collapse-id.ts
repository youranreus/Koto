import { createHash } from "node:crypto";
import {
  APNS_COLLAPSE_ID_MAX_BYTES,
  type ApnsTurnNotificationSessionKind,
  type ApprovalKind,
} from "@koto/protocol";

function fitCollapseId(prefix: string, rawKey: string): string {
  const direct = `${prefix}${rawKey}`;
  if (Buffer.byteLength(direct, "utf8") <= APNS_COLLAPSE_ID_MAX_BYTES) {
    return direct;
  }
  const digest = createHash("sha256").update(rawKey, "utf8").digest("hex");
  const hashPrefix = `${prefix}h-`;
  const maxHashChars = APNS_COLLAPSE_ID_MAX_BYTES - Buffer.byteLength(hashPrefix, "utf8");
  return `${hashPrefix}${digest.slice(0, maxHashChars)}`;
}

/**
 * Deterministically builds an Apple APNs `apns-collapse-id` (strictly <= 64 UTF-8 bytes)
 * scoped by approval kind and approval ID so that create notifications and cross-device
 * withdrawals always target the exact same lock-screen notification identifier.
 */
export function buildApnsCollapseId(kind: ApprovalKind, approvalId: string): string {
  const prefix = {
    dispatch_proposal: "koto-dp-",
    runtime_request: "koto-rr-",
    mind_approval: "koto-ma-",
    mind_question: "koto-mq-",
  }[kind];
  return fitCollapseId(prefix, approvalId);
}

/**
 * Deterministically builds an Apple APNs `apns-collapse-id` (strictly <= 64 UTF-8 bytes)
 * for single-turn completion/failure notifications.
 */
export function buildApnsTurnCollapseId(
  sessionKind: ApnsTurnNotificationSessionKind,
  sessionId: string,
  turnId?: string,
): string {
  const prefix = sessionKind === "mind" ? "koto-mind-" : "koto-turn-";
  const key = turnId !== undefined && turnId.length > 0 ? `${sessionId}:${turnId}` : sessionId;
  return fitCollapseId(prefix, key);
}
