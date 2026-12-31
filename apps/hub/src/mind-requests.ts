import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import {
  type ApprovalSnapshotStatus,
  type MindApproval,
  type MindApprovalRespondParams,
  type MindConnectorFrame,
  type MindHubFrame,
  type MindMessage,
  mindMessageSchema,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";

export function requestStatus(m: MindMessage): ApprovalSnapshotStatus {
  const status = m.approval?.status ?? m.questionRequest?.status;
  return status === "denied" ? "rejected" : (status ?? "cancelled");
}

type ApprovalEvent = Extract<
  MindConnectorFrame,
  { type: "approval" | "approvalClosed" | "approvals" }
>;

export class MindRequests {
  private recoveringTurn: string | undefined;
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly checked = new Set<string>();
  private readonly db: DatabaseSync;
  private readonly now: () => number;
  private readonly update: (message: MindMessage, created?: boolean) => void;
  private readonly send: (frame: MindHubFrame) => void;
  constructor(
    db: DatabaseSync,
    now: () => number,
    update: (message: MindMessage, created?: boolean) => void,
    send: (frame: MindHubFrame) => void,
  ) {
    this.db = db;
    this.now = now;
    this.update = update;
    this.send = send;
  }

  annotate(m: MindMessage) {
    const a = m.approval;
    if (a)
      a.actionable =
        a.status === "pending" &&
        !a.decision &&
        this.checked.has(a.messageId) &&
        (!a.expiresAt || Date.parse(a.expiresAt) > this.now());
    return m;
  }

  private messages(sessionId: string, pendingOnly = false) {
    return this.db
      .prepare(`SELECT message FROM mind_visible_messages WHERE session_id=? AND (role LIKE 'approval:%' OR role LIKE 'question:%')
 ${pendingOnly ? "AND coalesce(json_extract(message,'$.approval.status'),json_extract(message,'$.questionRequest.status'))='pending'" : ""} ORDER BY rowid DESC`)
      .all(sessionId)
      .map((row) => this.annotate(mindMessageSchema.parse(JSON.parse(String(row.message)))));
  }

  close() {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.checked.clear();
  }

  recover(turnId: string) {
    // Requests first seen during replay must wait for the live upstream snapshot too.
    this.recoveringTurn = turnId;
    this.checked.clear();
  }

  offline(sessionId: string) {
    this.checked.clear();
    for (const m of this.messages(sessionId, true)) if (m.approval) this.update(m);
  }

  restore(sessionId: string) {
    for (const m of this.messages(sessionId, true)) this.schedule(m);
  }

  private schedule(m: MindMessage) {
    const a = m.approval;
    if (!a?.expiresAt) return;
    const remaining = Date.parse(a.expiresAt) - this.now();
    if (remaining <= 0) {
      this.finish(m, "expired");
      return;
    }
    const timer = setTimeout(
      () => {
        const current = this.messages(a.sessionId, true).find(
          (item) => item.messageId === a.messageId,
        );
        if (current) this.schedule(current);
      },
      Math.min(remaining, 2147483647),
    );
    timer.unref();
    this.timers.set(m.messageId, timer);
  }

  cancel(sessionId: string, turnId?: string) {
    for (const m of this.messages(sessionId, true)) {
      if (turnId && turnId !== m.turnId) continue;
      if (m.approval) this.finish(m, "cancelled");
      if (!turnId && m.questionRequest) {
        m.questionRequest.status = "cancelled";
        m.status = "complete";
        this.db
          .prepare("UPDATE mind_visible_messages SET message=? WHERE session_id=? AND role=?")
          .run(JSON.stringify(m), sessionId, "question:" + m.questionRequest.requestId);
        this.update(m);
      }
    }
  }

  snapshot(kind: "mind_approval" | "mind_question", messageId: string) {
    const row = this.db
      .prepare(
        "SELECT message,metadata FROM mind_visible_messages JOIN mind_history USING(session_id) WHERE role LIKE ? AND json_extract(message,'$.messageId')=?",
      )
      .get(kind === "mind_approval" ? "approval:%" : "question:%", messageId);
    if (!row) return;
    const { bindingId, displayName } = JSON.parse(String(row.metadata));
    return {
      bindingId,
      displayName,
      message: this.annotate(mindMessageSchema.parse(JSON.parse(String(row.message)))),
    };
  }

  list(sessionId: string) {
    const messages = this.messages(sessionId);
    return {
      approvals: messages.flatMap((m) => (m.approval ? [m.approval] : [])),
      questions: messages.filter((m) => m.questionRequest),
    };
  }

  private save(m: MindMessage, created = false) {
    const a = m.approval;
    if (!a) return;
    this.db
      .prepare(
        "INSERT INTO mind_visible_messages VALUES(?,?,?,?) ON CONFLICT(session_id,turn_id,role) DO UPDATE SET message=excluded.message",
      )
      .run(a.sessionId, a.turnId, "approval:" + a.requestId, JSON.stringify(m));
    this.update(this.annotate(m), created);
  }

  private submit(a: MindApproval) {
    const { sessionId, turnId, requestId, decision } = a;
    if (decision) this.send({ type: "approvalDecision", sessionId, turnId, requestId, decision });
  }

  respond(input: MindApprovalRespondParams) {
    const m = this.messages(input.sessionId, true).find(
      (m) => m.approval?.requestId === input.requestId && m.turnId === input.turnId,
    );
    const a = m?.approval;
    if (
      !m ||
      !a?.actionable ||
      a.bindingId !== input.bindingId ||
      !a.choices.includes(input.decision)
    )
      throw new KotoTransportError(
        createKotoError("invalid_request", "这项请求已失效或不支持此选项", false),
      );
    a.decision = input.decision;
    this.save(m);
    this.submit(a);
    return { approval: a };
  }

  receive(bindingId: string, frame: ApprovalEvent) {
    const { sessionId, turnId } = frame;
    if (frame.type === "approval") {
      const { type: _, eventId: __, ...detail } = frame;
      if (
        this.db
          .prepare(
            "SELECT 1 FROM mind_visible_messages WHERE session_id=? AND turn_id=? AND role=?",
          )
          .get(sessionId, turnId, "approval:" + frame.requestId)
      )
        return;
      const createdAt = new Date(this.now()).toISOString();
      const messageId = randomUUID();
      const approval: MindApproval = {
        ...detail,
        messageId,
        bindingId,
        createdAt,
        status: "pending",
      };
      if (this.recoveringTurn !== turnId) this.checked.add(messageId);
      const m: MindMessage = {
        sessionId,
        turnId,
        messageId,
        createdAt,
        role: "assistant",
        text: "",
        status: "complete",
        approval,
      };
      if (!approval.expiresAt || Date.parse(approval.expiresAt) > this.now()) this.save(m, true);
      this.schedule(m);
      return;
    }
    if (frame.type === "approvalClosed") {
      const row = this.db
        .prepare(
          "SELECT message FROM mind_visible_messages WHERE session_id=? AND turn_id=? AND role=?",
        )
        .get(sessionId, turnId, "approval:" + frame.requestId);
      if (!row) return;
      const m = mindMessageSchema.parse(JSON.parse(String(row.message)));
      const a = m.approval;
      if (
        !a ||
        a.bindingId !== bindingId ||
        a.sessionId !== sessionId ||
        a.turnId !== turnId ||
        a.requestId !== frame.requestId
      )
        return;
      // Local deadlines can pass while the upstream receipt is in transit.
      const lateDecision =
        a.status === "expired" &&
        a.expiresAt &&
        Date.parse(a.expiresAt) <= this.now() &&
        (frame.status === "approved" || frame.status === "denied");
      if (a.status !== "pending" && !lateDecision) return;
      if (frame.decision && !a.choices.includes(frame.decision)) return;
      if (frame.decision) a.decision = frame.decision;
      this.finish(m, frame.status);
      return;
    }
    this.recoveringTurn = undefined;
    for (const m of this.messages(sessionId, true)) {
      const a = m.approval;
      if (!a || a.turnId !== turnId || a.bindingId !== bindingId) continue;
      if (!frame.requestIds.includes(a.requestId)) this.finish(m, "cancelled");
      else if (!this.checked.has(m.messageId)) {
        this.checked.add(m.messageId);
        this.update(this.annotate(m));
        if (!a.expiresAt || Date.parse(a.expiresAt) > this.now()) this.submit(a);
      }
    }
  }

  private finish(m: MindMessage, status: MindApproval["status"]) {
    const a = m.approval;
    if (!a) return;
    clearTimeout(this.timers.get(a.messageId));
    this.timers.delete(a.messageId);
    this.checked.delete(a.messageId);
    if (status === "expired" || status === "cancelled") delete a.decision;
    a.status = status;
    a.resolvedAt = new Date(this.now()).toISOString();
    this.save(m);
  }
}
