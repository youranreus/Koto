import { Button } from "@koto/design";
import type { ConnectionDiagnostics } from "@koto/protocol";
import { useEffect, useState } from "react";
import type { DesktopBridge, View } from "../access.ts";
import { copyText } from "../clipboard.ts";

const quality = { excellent: "优秀", good: "良好", fair: "一般", poor: "较差" };
function time(at?: number) {
  if (at === undefined) return "暂无数据";
  const date = new Date(at);
  return date.toDateString() === new Date().toDateString()
    ? date.toLocaleTimeString("zh-CN", { hour12: false })
    : date.toLocaleString("zh-CN", { hour12: false });
}
const ms = (value?: number) => (value === undefined ? "—" : `${Math.round(value)} ms`);
export function latency(data?: ConnectionDiagnostics) {
  const latest = data?.latest;
  return latest
    ? `${ms(latest.ms)}${Date.now() - latest.at > 60000 || data.disconnectedAt ? "（上次）" : ""}`
    : "暂无数据";
}

export function useDiagnostics(bridge: DesktopBridge, view: View) {
  const [result, setResult] = useState<{ data: View["diagnostics"]; failed: boolean }>();
  const targetKey = view.targetKey;
  const scope = JSON.stringify([
    targetKey,
    view.assistant?.binding?.bindingId,
    view.machines?.map((m) => m.machineId),
  ]);
  useEffect(() => {
    setResult(undefined);
    if (!targetKey || !bridge.local || !scope) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      if (!targetKey) return;
      try {
        const next = await bridge.local({ kind: "connectionDetails", targetKey });
        const data = next.diagnostics;
        if (!stopped)
          setResult((previous) => {
            if (data && !data.refreshFailed) return { data, failed: false };
            const last = previous?.data;
            return {
              data: last && data ? { ...last, client: data.client } : (last ?? data),
              failed: true,
            };
          });
      } catch {
        if (!stopped) setResult((previous) => ({ data: previous?.data, failed: true }));
      }
      if (!stopped) timer = setTimeout(refresh, 5000);
    }
    void refresh();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [bridge, targetKey, scope]);
  return {
    data: result?.data,
    status: !result
      ? "正在读取连接详情"
      : result.failed
        ? result.data && !result.data.refreshFailed
          ? "刷新失败，显示上次数据"
          : "无法读取连接详情，正在重试"
        : undefined,
  };
}

function Metrics({ items }: { items: [string, string][] }) {
  return (
    <dl className="connectionMetrics">
      {items.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function durationLabel(seconds: number) {
  if (seconds < 60) return `${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} 分 ${seconds % 60} 秒`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

function Segment({ label, data }: { label: string; data: ConnectionDiagnostics | undefined }) {
  const last = data?.events.findLast((event) => event.kind === "disconnected");
  const samples = data?.samples ?? [];
  const now = Date.now();
  const duration =
    data?.connectedAt === undefined
      ? undefined
      : Math.max(0, Math.floor(((data.disconnectedAt ?? now) - data.connectedAt) / 1000));
  const peak = Math.max(1, ...samples.map((sample) => sample.ms));
  return (
    <div className="connectionSegment">
      <div className="connectionHeading">
        <strong>{label}</strong>
        <span data-quality={data?.disconnectedAt ? undefined : data?.quality}>
          {data?.disconnectedAt ? "已断开" : data?.quality ? quality[data.quality] : "暂无数据"}
        </span>
      </div>
      {data && (
        <>
          <div className="connectionTrend">
            <div>
              <span>最近往返</span>
              <strong>{latency(data)}</strong>
            </div>
            {samples.length > 1 && (
              <svg
                role="img"
                aria-label="近一分钟延迟趋势"
                viewBox="0 0 300 40"
                preserveAspectRatio="none"
              >
                <path d="M0 20H300" stroke="var(--koto-border-secondary)" strokeDasharray="3 4" />
                <polyline
                  fill="none"
                  stroke="var(--koto-accent-text)"
                  strokeWidth="1.5"
                  strokeLinejoin="round"
                  vectorEffect="non-scaling-stroke"
                  points={samples
                    .map((s) => `${300 - (now - s.at) / 200},${37 - (32 * s.ms) / peak}`)
                    .join(" ")}
                />
              </svg>
            )}
          </div>
          <Metrics
            items={[
              ["近 1 分钟平均", ms(data.averageMs)],
              ["近 1 分钟最高", ms(data.peakMs)],
              ["近 1 分钟超时", `${data.timeouts} 次`],
              ["连接时长", duration === undefined ? "—" : durationLabel(duration)],
              ["近 1 小时恢复", `${data.reconnects1h} 次`],
              ["近 24 小时中断", `${data.disconnects24h} 次`],
            ]}
          />
          <div className="connectionTimes">
            {data.latest && <span>采样于 {time(data.latest.at)}</span>}
            <span>最近通信 {time(data.lastCommunicationAt)}</span>
            {last && (
              <span>
                最近中断 {time(last.at)} ·{" "}
                {last.reason === "heartbeat_timeout" ? "心跳超时" : "原因未知"}
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function LinkDetails({
  view,
  id,
  data,
  onToast,
}: {
  onToast: (toast: { message: string; tone?: "danger" }) => void;
  view: View;
  id: string;
  data: View["diagnostics"];
}) {
  const machine = view.machines?.find((m) => m.machineId === id);
  const remote = machine ? data?.machines[id] : undefined;
  const request = machine ? data?.requests[id] : undefined;
  const mind = !machine && id === "mind" ? data?.mind : undefined;
  return (
    <div className="connectionReport">
      {view.hubStatus !== "connected" && (
        <div role="status">
          {view.recovery === "unreachable" ? "无法连接 Hub，仍在重试" : "正在恢复 Hub 连接"}
        </div>
      )}
      {id === "client" && <Segment label="本机客户端 → Hub" data={data?.client} />}
      {machine && <Segment label={`${machine.name} 后台服务 → Hub`} data={remote} />}
      {!machine && id === "mind" && (
        <Segment label={`Hub → ${view.assistantName || "助理"}`} data={mind} />
      )}
      {request && (
        <div className="connectionSegment">
          <div className="connectionHeading">
            <strong>最近会话请求</strong>
            <span>{time(request.at)}</span>
          </div>
          <Metrics
            items={[
              ["实际往返", ms(request.totalMs)],
              ["Hub 等待", ms(request.hubMs)],
              ["设备处理", ms(request.machineMs)],
            ]}
          />
          <span>Hub 等待时间已包含设备处理时间</span>
        </div>
      )}
      <Button
        size="sm"
        disabled={!(id === "client" ? data?.client : remote || mind || request)}
        onClick={async () => {
          try {
            await copyText(
              JSON.stringify({
                client: id === "client" ? data?.client : undefined,
                device1: remote,
                mind,
                request1: request,
              }),
            );
            onToast({ message: "已复制脱敏日志" });
          } catch {
            onToast({ message: "复制失败，请重试", tone: "danger" });
          }
        }}
      >
        复制脱敏日志
      </Button>
    </div>
  );
}
