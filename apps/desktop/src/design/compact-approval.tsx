import { Button, DropdownMenu, Icon } from "@koto/design";
import type { MindApproval, MindApprovalDecision, MindApprovalRespondParams } from "@koto/protocol";
import { useEffect, useRef, useState } from "react";

// The floating composer occupies the bottom of the transcript on narrow windows.
export function useExpandedApproval(open: boolean) {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return;
    const reveal = () => ref.current?.scrollIntoView?.({ block: "center" });
    const id = requestAnimationFrame(reveal);
    return () => cancelAnimationFrame(id);
  }, [open]);
  return ref;
}
export type ApprovalHandler = {
  targetKey: string | undefined;
  submit: (input: MindApprovalRespondParams) => void;
};
export function ApprovalActions({
  open,
  toggle,
  label,
  choices,
  disabled,
  onChoose,
  attributes,
  denyLabel = "拒绝",
  scope,
}: {
  attributes?: (decision: MindApprovalDecision) => Record<string, string | undefined>;
  open: boolean;
  toggle: () => void;
  label: string;
  choices: readonly MindApprovalDecision[];
  disabled: boolean;
  onChoose: (decision: MindApprovalDecision) => void;
  denyLabel?: string;
  scope: string;
}) {
  const [confirm, setConfirm] = useState<"session" | "always">();
  const scopes = (["session", "always"] as const).filter((key) => choices.includes(key));
  const labels = { session: "允许本次会话", always: "始终允许" };
  if (confirm && scopes.includes(confirm) && !disabled)
    return (
      <div className="approvalActions">
        <span>
          {confirm === "session" ? "本次会话中，" : "今后的会话中，"}
          {scope}将无需再次确认。
        </span>
        <Button size="sm" variant="secondary" onClick={() => setConfirm(undefined)}>
          取消
        </Button>
        <Button
          size="sm"
          variant="primary"
          {...attributes?.(confirm)}
          onClick={() => {
            setConfirm(undefined);
            onChoose(confirm);
          }}
        >
          {labels[confirm]}
        </Button>
      </div>
    );
  return (
    <div className="approvalActions">
      <Button size="sm" variant="ghost" aria-expanded={open} onClick={toggle}>
        {open ? "收起" : label}
        <Icon name={open ? "chevron-up" : "chevron-down"} size="xs" />
      </Button>
      <div className="approvalChoices">
        {choices.includes("deny") && (
          <Button
            size="sm"
            variant="secondary"
            disabled={disabled}
            {...attributes?.("deny")}
            onClick={() => onChoose("deny")}
          >
            {denyLabel}
          </Button>
        )}
        <div className="approvalGrant">
          {choices.includes("once") && (
            <Button
              size="sm"
              variant="primary"
              disabled={disabled}
              {...attributes?.("once")}
              onClick={() => onChoose("once")}
            >
              允许一次
            </Button>
          )}
          {scopes.length > 0 && (
            <DropdownMenu.Root>
              <DropdownMenu.Trigger asChild>
                <Button size="sm" variant="primary" aria-label="更多授权方式" disabled={disabled}>
                  {!choices.includes("once") && "允许"}
                  <Icon name="chevron-down" size="xs" />
                </Button>
              </DropdownMenu.Trigger>
              <DropdownMenu.Content align="end">
                {scopes.map((key) => (
                  <DropdownMenu.Item key={key} onSelect={() => setConfirm(key)}>
                    {labels[key]}
                  </DropdownMenu.Item>
                ))}
              </DropdownMenu.Content>
            </DropdownMenu.Root>
          )}
        </div>
      </div>
    </div>
  );
}

export function CommandApproval({
  approval: a,
  onApproval,
}: {
  approval: MindApproval;
  onApproval?: ApprovalHandler | undefined;
}) {
  const [open, setOpen] = useState(false);
  const card = useExpandedApproval(open);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!a.expiresAt || a.status !== "pending") return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [a.expiresAt, a.status]);
  const left = a.expiresAt
    ? Math.max(0, Math.ceil((Date.parse(a.expiresAt) - now) / 1000))
    : undefined;
  const status = a.status === "pending" && left === 0 ? "expired" : a.status;
  const result = {
    approved:
      a.decision === "session"
        ? "已允许本次会话"
        : a.decision === "always"
          ? "已允许同类操作"
          : a.decision === "once"
            ? "已允许一次"
            : "已允许",
    cancelled: "已撤回",
    denied: "已拒绝",
    expired: "已过期",
    pending: "",
  }[status];
  if (result)
    return (
      <div role="status" className="approvalReceipt" title={a.title}>
        <Icon name="shield-alert" size="sm" />
        <strong>{a.title}</strong> · {result}
      </div>
    );
  const { bindingId, sessionId, turnId, requestId } = a;
  const input = (decision: MindApprovalDecision) => ({
    bindingId,
    sessionId,
    turnId,
    requestId,
    decision,
  });
  return (
    <section ref={card} className="compactApproval" aria-label="操作请求">
      <div className="approvalHeading">
        <Icon name="shield-alert" size="sm" />
        <strong>{a.title}</strong>
        <span>
          {a.decision
            ? "等待确认"
            : !onApproval || !a.actionable
              ? "暂时无法处理"
              : left !== undefined
                ? `剩余 ${left} 秒`
                : "请求授权"}
        </span>
      </div>
      <div className="approvalImpact">
        {a.target} · {a.impact}
      </div>
      {open && <pre className="approvalCommand">{a.command}</pre>}
      <ApprovalActions
        scope={`与「${a.title}」同类的操作`}
        open={open}
        toggle={() => setOpen(!open)}
        label="查看命令"
        choices={a.choices}
        disabled={!onApproval || !a.actionable || !!a.decision}
        attributes={(decision) => ({
          "data-collaboration-target": onApproval?.targetKey,
          "data-assistant-action": JSON.stringify({ kind: "approve", input: input(decision) }),
        })}
        onChoose={(decision) => onApproval?.submit(input(decision))}
      />
    </section>
  );
}
