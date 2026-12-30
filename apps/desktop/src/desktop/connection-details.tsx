import { Button } from "@koto/design";
import type { ConnectionDiagnostics } from "@koto/protocol";
import { useEffect, useState } from "react";
import type { DesktopBridge, View } from "../access.ts";
import { copyText } from "../clipboard.ts";

const quality = { excellent: "优秀", good: "良好", fair: "一般", poor: "较差" };
const time = (at?: number) => (at === undefined ? "暂无数据" : new Date(at).toLocaleString());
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

function Segment({ label, data }: { label: string; data: ConnectionDiagnostics | undefined }) {
  const last = data?.events.findLast((event) => event.kind === "disconnected");
  const samples = data?.samples ?? [];
  const duration =
    data?.connectedAt === undefined
      ? undefined
      : Math.floor(((data.disconnectedAt ?? Date.now()) - data.connectedAt) / 1000);
  return (
    <section>
      <strong>
        {label} · {data?.quality ? quality[data.quality] : "暂无数据"}
      </strong>
      {data && (
        <>
          <p>
            最近往返 {latency(data)} · 采样于 {time(data.latest?.at)}
          </p>
          <p>
            近一分钟平均 {ms(data.averageMs)} · 最高 {ms(data.peakMs)} · 超时 {data.timeouts} 次
          </p>
          {samples.length > 1 && (
            <svg
              width="100%"
              height="40"
              role="img"
              aria-label="近一分钟延迟趋势"
              viewBox="0 0 300 40"
              preserveAspectRatio="none"
            >
              <polyline
                fill="none"
                stroke="var(--koto-accent-text)"
                vectorEffect="non-scaling-stroke"
                points={samples
                  .map(
                    (s) =>
                      `${300 - (Date.now() - s.at) / 200},${38 - (36 * s.ms) / Math.max(1, data.peakMs ?? 1)}`,
                  )
                  .join(" ")}
              />
            </svg>
          )}
          <p>
            最近通信 {time(data.lastCommunicationAt)}
            {duration !== undefined && ` · 持续 ${duration} 秒`}
          </p>
          <p>
            近一小时恢复 {data.reconnects1h} 次 · 近一天中断 {data.disconnects24h} 次
          </p>
          {last && (
            <p>
              最近中断 {time(last.at)} ·{" "}
              {last.reason === "heartbeat_timeout" ? "心跳超时" : "原因未知"}
            </p>
          )}
        </>
      )}
    </section>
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
      <p>
        {view.hubStatus === "connected"
          ? "Hub 已连接"
          : view.recovery === "unreachable"
            ? "无法连接 Hub，仍在重试"
            : "正在恢复 Hub 连接"}
      </p>
      <Segment label="本机客户端 → Hub" data={data?.client} />
      {machine && <Segment label={`${machine.name} 后台服务 → Hub`} data={remote} />}
      {!machine && id === "mind" && (
        <Segment label={`Hub → ${view.assistantName || "助理"}`} data={mind} />
      )}
      {request && (
        <section>
          <strong>最近会话请求 · {time(request.at)}</strong>
          <p>
            实际往返 {ms(request.totalMs)} · Hub 等待 {ms(request.hubMs)} · 设备处理{" "}
            {ms(request.machineMs)}
          </p>
          <small>Hub 等待时间已包含设备处理时间</small>
        </section>
      )}
      <Button
        size="sm"
        disabled={!data}
        onClick={async () => {
          try {
            await copyText(
              JSON.stringify({ client: data?.client, device1: remote, mind, request1: request }),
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
