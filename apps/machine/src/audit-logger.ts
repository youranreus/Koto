import { createHash } from "node:crypto";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  type AuditEventType,
  type AuditLogEntry,
  type AuditOutcome,
  type AuditSide,
  type AuthorizationLevel,
  auditLogEntrySchema,
  type JsonObject,
  type RpcActorKind,
  type RuntimeMode,
} from "@koto/protocol";

export const AUDIT_GENESIS_HASH = "0".repeat(64);

export interface AuditAppendInput {
  readonly eventType: AuditEventType;
  readonly outcome: AuditOutcome;
  readonly machineId?: string;
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly proposalId?: string;
  readonly sourceMindSessionId?: string;
  readonly actor?: RpcActorKind;
  readonly deviceId?: string;
  readonly clientActionId?: string;
  readonly method?: string;
  readonly action?: string;
  readonly requestedRuntimeMode?: RuntimeMode;
  readonly effectiveAuthorizationLevel?: AuthorizationLevel;
  readonly localCeiling?: AuthorizationLevel;
  readonly reason?: string;
  readonly details?: JsonObject;
  readonly nowMs?: number;
}

export interface AppendOnlyAuditLoggerOptions {
  readonly auditDir: string;
  readonly side: AuditSide;
  readonly now?: () => number;
}

function stableJsonForHash(value: unknown): string {
  const sort = (input: unknown): unknown => {
    if (Array.isArray(input)) {
      return input.map(sort);
    }
    if (input !== null && typeof input === "object") {
      const entries = Object.entries(input as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return Object.fromEntries(entries.map(([k, v]) => [k, sort(v)]));
    }
    return input;
  };
  return JSON.stringify(sort(value));
}

export function computeAuditEntryHash(entryWithoutHash: Omit<AuditLogEntry, "entryHash">): string {
  return createHash("sha256").update(stableJsonForHash(entryWithoutHash), "utf8").digest("hex");
}

export function verifyAuditLogFile(filePath: string): {
  readonly valid: boolean;
  readonly count: number;
  readonly error?: string;
} {
  if (!existsSync(filePath)) {
    return { valid: true, count: 0 };
  }
  const raw = readFileSync(filePath, "utf8");
  const lines = raw
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  let expectedPrevHash = AUDIT_GENESIS_HASH;
  let lastSeq = 0;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line === undefined) {
      continue;
    }
    let parsed: AuditLogEntry;
    try {
      parsed = auditLogEntrySchema.parse(JSON.parse(line));
    } catch (err) {
      return {
        valid: false,
        count: i,
        error: `Line ${i + 1} failed schema parse: ${err instanceof Error ? err.message : String(err)}`,
      };
    }

    if (parsed.seq <= lastSeq) {
      return {
        valid: false,
        count: i,
        error: `Line ${i + 1} has non-monotonic seq ${parsed.seq} (previous ${lastSeq})`,
      };
    }
    if (parsed.prevHash !== expectedPrevHash) {
      return {
        valid: false,
        count: i,
        error: `Line ${i + 1} prevHash mismatch (expected ${expectedPrevHash}, got ${parsed.prevHash})`,
      };
    }

    const { entryHash, ...withoutHash } = parsed;
    const recomputed = computeAuditEntryHash(withoutHash);
    if (recomputed !== entryHash) {
      return {
        valid: false,
        count: i,
        error: `Line ${i + 1} entryHash tampered (expected ${recomputed}, got ${entryHash})`,
      };
    }

    expectedPrevHash = entryHash;
    lastSeq = parsed.seq;
  }

  return { valid: true, count: lines.length };
}

function formatDatePartition(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Append-only, hash-chained JSONL audit logger (ADR-0005).
 *
 * - Writes exclusively with `O_APPEND` (`flag: "a"`) and `0o600` file permissions inside a `0o700` directory.
 * - Never exposes edit, truncate, or delete operations.
 * - Chains `prevHash -> entryHash` (SHA-256) per daily file so tampering is immediately detectable.
 */
export class AppendOnlyAuditLogger {
  readonly auditDir: string;
  readonly side: AuditSide;

  private readonly now: () => number;
  private activeFilePath: string | null = null;
  private activeSeq = 0;
  private activePrevHash = AUDIT_GENESIS_HASH;

  constructor(options: AppendOnlyAuditLoggerOptions) {
    this.auditDir = options.auditDir;
    this.side = options.side;
    this.now = options.now ?? (() => Date.now());
    mkdirSync(this.auditDir, { recursive: true, mode: 0o700 });
    try {
      chmodSync(this.auditDir, 0o700);
    } catch {
      // Ignore chmod errors on non-POSIX filesystems
    }
  }

  append(input: AuditAppendInput): AuditLogEntry {
    const nowMs = input.nowMs ?? this.now();
    const filePath = join(this.auditDir, `audit-${formatDatePartition(nowMs)}.jsonl`);

    if (this.activeFilePath !== filePath) {
      this.syncChainTail(filePath);
    }

    const nextSeq = this.activeSeq + 1;
    const withoutHash: Omit<AuditLogEntry, "entryHash"> = {
      seq: nextSeq,
      side: this.side,
      eventType: input.eventType,
      outcome: input.outcome,
      timestamp: new Date(nowMs).toISOString(),
      ...(input.machineId !== undefined ? { machineId: input.machineId } : {}),
      ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
      ...(input.sessionId !== undefined ? { sessionId: input.sessionId } : {}),
      ...(input.proposalId !== undefined ? { proposalId: input.proposalId } : {}),
      ...(input.sourceMindSessionId !== undefined
        ? { sourceMindSessionId: input.sourceMindSessionId }
        : {}),
      ...(input.actor !== undefined ? { actor: input.actor } : {}),
      ...(input.deviceId !== undefined ? { deviceId: input.deviceId } : {}),
      ...(input.clientActionId !== undefined ? { clientActionId: input.clientActionId } : {}),
      ...(input.method !== undefined ? { method: input.method } : {}),
      ...(input.action !== undefined ? { action: input.action } : {}),
      ...(input.requestedRuntimeMode !== undefined
        ? { requestedRuntimeMode: input.requestedRuntimeMode }
        : {}),
      ...(input.effectiveAuthorizationLevel !== undefined
        ? { effectiveAuthorizationLevel: input.effectiveAuthorizationLevel }
        : {}),
      ...(input.localCeiling !== undefined ? { localCeiling: input.localCeiling } : {}),
      ...(input.reason !== undefined ? { reason: input.reason } : {}),
      ...(input.details !== undefined ? { details: input.details } : {}),
      prevHash: this.activePrevHash,
    };

    const entryHash = computeAuditEntryHash(withoutHash);
    const entry = auditLogEntrySchema.parse({
      ...withoutHash,
      entryHash,
    });

    mkdirSync(this.auditDir, { recursive: true, mode: 0o700 });
    appendFileSync(filePath, `${JSON.stringify(entry)}\n`, {
      encoding: "utf8",
      mode: 0o600,
      flag: "a",
    });

    this.activeFilePath = filePath;
    this.activeSeq = entry.seq;
    this.activePrevHash = entry.entryHash;
    return entry;
  }

  readAllEntries(): AuditLogEntry[] {
    if (!existsSync(this.auditDir)) {
      return [];
    }
    const files = readdirSync(this.auditDir)
      .filter((name) => name.endsWith(".jsonl"))
      .sort();
    const results: AuditLogEntry[] = [];
    for (const file of files) {
      const content = readFileSync(join(this.auditDir, file), "utf8");
      for (const rawLine of content.split("\n")) {
        const line = rawLine.trim();
        if (line.length === 0) {
          continue;
        }
        results.push(auditLogEntrySchema.parse(JSON.parse(line)));
      }
    }
    return results;
  }

  private syncChainTail(filePath: string): void {
    this.activeFilePath = filePath;
    this.activeSeq = 0;
    this.activePrevHash = AUDIT_GENESIS_HASH;

    if (!existsSync(filePath)) {
      return;
    }

    const content = readFileSync(filePath, "utf8");
    const lines = content
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (lines.length === 0) {
      return;
    }

    const lastLine = lines[lines.length - 1];
    if (lastLine === undefined) {
      return;
    }
    try {
      const parsed = auditLogEntrySchema.parse(JSON.parse(lastLine));
      this.activeSeq = parsed.seq;
      this.activePrevHash = parsed.entryHash;
    } catch {
      // Preserve append-only semantics even if a truncated trailing line exists after power loss
      this.activeSeq = lines.length;
      this.activePrevHash = createHash("sha256").update(lastLine, "utf8").digest("hex");
    }
  }
}
