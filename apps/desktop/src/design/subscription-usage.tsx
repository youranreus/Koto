import type { SubscriptionUsage, SubscriptionWindow } from "@koto/protocol";
import { useCallback, useEffect, useRef, useState } from "react";

export interface UsageSource {
  scope: string;
  sessionId: string;
  model: string;
  revision: number | undefined;
  running: boolean;
  read: (force: boolean, cacheOnly?: boolean) => Promise<SubscriptionUsage>;
}

export function useSubscriptionUsage(
  source: UsageSource | undefined,
  open: boolean,
  notify: (text: string) => void,
) {
  const [state, setState] = useState<{ scope: string; value: SubscriptionUsage }>();
  const current = useRef({ source, notify });
  current.current = { source, notify };
  const generation = useRef(0);
  const busy = useRef(false);
  const refresh = useCallback(async (force = false, cacheOnly = false) => {
    if (cacheOnly && busy.current) return;
    const { source, notify } = current.current;
    if (!source) return;
    const request = ++generation.current;
    busy.current = true;
    const value = await source
      .read(force, cacheOnly)
      .catch((): SubscriptionUsage => ({ status: "failed", windows: [] }));
    if (request === generation.current) busy.current = false;
    if (request !== generation.current || current.current.source?.scope !== source.scope) return;
    if (force && value.status === "failed") notify("暂时无法读取订阅用量，请稍后重试。");
    setState((old) => ({
      scope: source.scope,
      value:
        value.status === "failed" && !value.windows.length && old?.scope === source.scope
          ? { ...old.value, status: "failed" }
          : value,
    }));
  }, []);
  const scope = source?.scope;
  const sessionId = source?.sessionId;
  const revision = source?.revision;
  const running = source?.running;

  // Other sessions can update this account while the panel remains open.
  useEffect(() => {
    if (!open || !scope) return;
    const timer = setInterval(() => void refresh(false, true), 2000);
    return () => clearInterval(timer);
  }, [open, scope, refresh]);

  const last = useRef<UsageSource | undefined>(undefined);
  useEffect(() => {
    const previous = last.current;
    const next = current.current.source;
    last.current = next;
    if (!next || !scope) {
      setState(undefined);
      return;
    }
    if (
      open ||
      previous?.scope !== scope ||
      previous.sessionId !== sessionId ||
      previous.revision !== revision ||
      (previous.running && !running)
    )
      void refresh();
  }, [scope, sessionId, revision, running, open, refresh]);
  useEffect(
    () => () => {
      generation.current++;
      last.current = undefined;
    },
    [],
  );
  return {
    usage: state?.scope === scope ? state?.value : undefined,
    retry: () => void refresh(true),
  };
}

function period(row: SubscriptionWindow) {
  const duration = row.windowDurationMins;
  if (!duration) return row.group ? "" : "当前周期";
  if (duration === 10080) return "每周";
  return duration % 60 === 0 ? `${duration / 60} 小时` : `${duration} 分钟`;
}
const displayTime = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});
export function UsageSection({
  usage,
  model,
  retry,
}: {
  usage: SubscriptionUsage | undefined;
  model: string;
  retry: () => void;
}) {
  if (usage?.status === "hidden") return null;
  const selected = model.toLowerCase();
  const matches = (row: SubscriptionWindow) => {
    const families =
      row.modelFamilies ?? row.id.toLowerCase().match(/opus|sonnet|haiku|spark|gemini|claude|gpt/g);
    return families?.some((family) => selected.includes(family)) ? 1 : 0;
  };
  const rows = [...(usage?.windows ?? [])].sort((a, b) => matches(b) - matches(a));
  return (
    <>
      <section
        className="sessionInfoGroup sessionInfoMetricsGroup subscriptionUsage"
        aria-label="订阅用量"
      >
        <strong>订阅用量</strong>
        {!usage && <span className="sessionInfoMetricsHint">正在读取…</span>}
        {rows.map((row) => (
          <div key={row.id}>
            <div className="sessionInfoMetricRow">
              <span>{[row.group, period(row)].filter(Boolean).join(" · ")}</span>
              <span className="sessionInfoMetricValue">
                已用 {Number(row.usedPercent.toFixed(1))}%
              </span>
            </div>
            <div className="sessionInfoMetricTrack" aria-hidden="true">
              <span
                className={`sessionInfoMetricFill is-${row.usedPercent >= 90 ? "danger" : row.usedPercent >= 70 ? "warn" : "normal"}`}
                style={{ width: `${row.usedPercent}%` }}
              />
            </div>
            {row.resetsAt && (
              <div className="sessionInfoMetricsHint">
                {displayTime.format(new Date(row.resetsAt))} 重置
              </div>
            )}
          </div>
        ))}
        {usage?.status === "failed" && (
          <div className="sessionInfoMetricsHint">
            {usage.updatedAt !== undefined
              ? `更新于 ${displayTime.format(usage.updatedAt)}`
              : "暂时无法读取"}{" "}
            <button type="button" onClick={retry}>
              重试
            </button>
          </div>
        )}
      </section>
      <hr className="sessionInfoDivider" />
    </>
  );
}
