import { createHash } from "node:crypto";
import { APNS_COLLAPSE_ID_MAX_BYTES, type ApprovalKind } from "@koto/protocol";

/**
 * Deterministically builds an Apple APNs `apns-collapse-id` (strictly <= 64 UTF-8 bytes)
 * scoped by approval kind and approval ID so that create notifications and cross-device
 * withdrawals always target the exact same lock-screen notification identifier.
 */
export function buildApnsCollapseId(kind: ApprovalKind, approvalId: string): string {
  const prefix = kind === "dispatch_proposal" ? "koto-dp-" : "koto-rr-";
  const direct = `${prefix}${approvalId}`;
  if (Buffer.byteLength(direct, "utf8") <= APNS_COLLAPSE_ID_MAX_BYTES) {
    return direct;
  }
  const digest = createHash("sha256").update(approvalId, "utf8").digest("hex");
  const hashPrefix = `${prefix}h-`;
  const maxHashChars = APNS_COLLAPSE_ID_MAX_BYTES - Buffer.byteLength(hashPrefix, "utf8");
  return `${hashPrefix}${digest.slice(0, maxHashChars)}`;
}
