import { randomUUID } from "node:crypto";
import type { MindApprovalDecision, MindConnectorFrame } from "@koto/protocol";
import type { HermesGatewayClient, HermesServerRequest } from "./gateway-client.ts";

type ApprovalEvent = Extract<
  MindConnectorFrame,
  { type: "approval" | "approvalClosed" | "approvals" }
>;
type Request = {
  requestId: string;
  nativeId: string;
  rpcId: string | number;
  choices: MindApprovalDecision[];
  submitting?: Promise<void>;
  deadline?: number;
};
export function display(raw: unknown) {
  return typeof raw === "string"
    ? raw
        .trim()
        .replace(/(https?:\/\/)[^/\s@]+@/gi, "$1***@")
        .replace(/\b(Bearer|Basic)\s+[^\s"']+/gi, "$1 ***")
        .replace(
          /((?<![\w.-])[\w.-]*(?:token|password|passwd|secret|api[_-]?key|authorization|cookie)[\w.-]*["']?\s*(?:[:=]|\s)\s*)("[^"]*"|'[^']*'|[^\s&;]+)/gi,
          "$1***",
        )
        .replace(/\b(?:sk-|gh[pousr]_|github_pat_)[\w-]+/g, "***")
    : "";
}

// The RPC envelope id is only for withdrawal. approval.respond targets the
// queue entry and returns a count, unlike a fire-and-forget JSON-RPC reply.
export class HermesApprovals {
  private readonly open = new Map<string, Request>();
  private readonly seen = new Set<string>();
  private readonly gateway: HermesGatewayClient;
  private readonly live: string;
  private readonly turn: { sessionId: string; turnId: string };
  private readonly emit: (event: ApprovalEvent) => void;
  constructor(
    gateway: HermesGatewayClient,
    live: string,
    turn: { sessionId: string; turnId: string },
    emit: (event: ApprovalEvent) => void,
  ) {
    this.gateway = gateway;
    this.live = live;
    this.turn = turn;
    this.emit = emit;
  }
  receive({ id, params: p }: HermesServerRequest) {
    const nativeId = p.request_id;
    if (typeof nativeId !== "string" || !nativeId || this.seen.has(nativeId)) return;
    const choices = (["once", "session", "always", "deny"] as const).filter(
      (c) =>
        Array.isArray(p.choices) &&
        p.choices.includes(c) &&
        ((c !== "session" && c !== "always") ||
          (!p.smart_denied &&
            p.allow_session !== false &&
            (c !== "always" || p.allow_permanent !== false))),
    );
    const command = display(p.command);
    if (!command || !choices.length || (p.kind && p.kind !== "command")) return { choice: "deny" };
    this.seen.add(nativeId);
    const requestId = randomUUID();
    const deadline =
      typeof p.timeout_s === "number" && p.timeout_s >= 0 && p.timeout_s <= 366 * 86400
        ? Date.now() + p.timeout_s * 1000
        : undefined;
    this.open.set(requestId, {
      requestId,
      nativeId,
      rpcId: id,
      choices,
      ...(deadline ? { deadline } : {}),
    });
    this.emit({
      ...this.turn,
      type: "approval",
      eventId: randomUUID(),
      requestId,
      ...(deadline ? { expiresAt: new Date(deadline).toISOString() } : {}),
      title: "运行命令",
      target: display(p.host) || display(p.path) || display(p.cwd) || "Hermes 运行环境",
      impact: display(p.risk) || display(p.description) || "将在当前环境执行以下命令",
      command,
      choices,
    });
    void this.gateway
      .call("approval.received", { session_id: this.live, request_id: nativeId })
      .then(
        ({ acknowledged }) => {
          const current = this.open.get(requestId);
          if (acknowledged === false && current && !current.submitting)
            this.close(current, "cancelled");
        },
        () => {},
      );
  }
  decide(requestId: string, decision: MindApprovalDecision) {
    const req = this.open.get(requestId);
    if (!req || req.submitting || !req.choices.includes(decision)) return;
    if (req.deadline && Date.now() >= req.deadline) return this.close(req, "expired");
    req.submitting = this.gateway
      .call("approval.respond", {
        session_id: this.live,
        request_id: req.nativeId,
        choice: decision,
      })
      .then(
        ({ resolved }) =>
          resolved === 1
            ? this.close(req, decision === "deny" ? "denied" : "approved", decision)
            : this.close(req, "cancelled"),
        () => this.close(req, "cancelled"),
      );
  }
  private close(
    req: Request,
    status: "approved" | "denied" | "cancelled" | "expired",
    decision?: MindApprovalDecision,
  ) {
    if (this.open.delete(req.requestId))
      this.emit({
        ...this.turn,
        type: "approvalClosed",
        eventId: randomUUID(),
        requestId: req.requestId,
        status,
        ...(decision ? { decision } : {}),
      });
  }
  cancel(type: string, payload: Record<string, unknown>) {
    for (const req of this.open.values()) {
      const matches =
        type === "request.cancel"
          ? payload.method === "approval" && payload.id === req.rpcId
          : type === "approval.cancelled" &&
            Array.isArray(payload.request_ids) &&
            payload.request_ids.includes(req.nativeId);
      // Our own approval.respond can trigger a withdrawal before its receipt.
      if (matches && (!req.submitting || payload.reason !== "resolved"))
        this.close(req, payload.reason === "timeout" ? "expired" : "cancelled");
    }
  }
  async reconcile() {
    const snapshot = [...this.open.values()];
    if (snapshot.length) {
      const { approvals } = await this.gateway.call("approval.pending", { session_id: this.live });
      if (!Array.isArray(approvals)) throw Error("无法核对审批");
      for (const req of snapshot) {
        if (!req.submitting && !approvals.some((row) => row?.request_id === req.nativeId))
          this.close(req, "cancelled");
      }
    }
    return [...this.open.keys()];
  }
  async finish() {
    for (const req of this.open.values()) {
      if (req.submitting) await req.submitting;
      else this.close(req, "cancelled");
    }
  }
}
