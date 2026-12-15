import "./app.css";
import { Button } from "@koto/design";
import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { DesktopBridge, Intent, Snapshot, View } from "./access.ts";
import { Onboarding } from "./onboarding.tsx";

declare global {
  interface Window {
    koto: DesktopBridge;
  }
}
const label = {
  enabled: "已启用",
  requiresApproval: "等待批准",
  notRegistered: "未启用",
  notFound: "未安装",
  granted: "已允许",
  denied: "未允许",
  unknown: "未确定",
};

function Status() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>();
  const refresh = useCallback(() => {
    setSnapshot(undefined);
    void window.koto.readStatus().then(setSnapshot, () => setSnapshot(null));
  }, []);
  useEffect(refresh, [refresh]);
  return (
    <>
      <h1>本机状态</h1>
      {snapshot ? (
        <dl>
          <dt>本机后台服务</dt>
          <dd>{label[snapshot.service]}</dd>
          <dt>完全磁盘访问权限</dt>
          <dd>{label[snapshot.disk]}</dd>
          <dt>终端自动化</dt>
          <dd>{label[snapshot.automation]}</dd>
          <dt>浏览器</dt>
          <dd>{snapshot.browserCount ? `已找到 ${snapshot.browserCount} 个` : "系统默认"}</dd>
        </dl>
      ) : (
        <p>{snapshot === null ? "无法读取本机状态，请重试" : "正在检查…"}</p>
      )}
      <Button disabled={snapshot === undefined} onClick={refresh}>
        重新检查
      </Button>
    </>
  );
}
const initial: View = {
  revision: 0,
  connected: false,
  projects: [],
  harnesses: [],
  rows: [],
  detail: "idle",
  pending: false,
};
function Workspace() {
  const [view, setView] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [statusKey, setStatusKey] = useState(0);
  const update = useCallback(
    (next: View) => setView((current) => (next.revision > current.revision ? next : current)),
    [],
  );
  const run = useCallback(
    async (intent: Intent) => {
      if (intent.kind !== "draft") setBusy(true);
      try {
        update(await window.koto.local(intent));
      } catch {
        setView((current) => ({ ...current, error: "无法读取本机会话，请重试" }));
      } finally {
        if (intent.kind === "enable") setStatusKey((value) => value + 1);
        if (intent.kind !== "draft") setBusy(false);
      }
    },
    [update],
  );
  useEffect(() => {
    const stop = window.koto.listen(update);
    void run({ kind: "read" });
    return stop;
  }, [run, update]);
  return (
    <Onboarding
      key={view.machineId ?? "offline"}
      status={<Status key={statusKey} />}
      view={view}
      busy={busy}
      error={view.error}
      onEnable={() => void run({ kind: "enable" })}
      onConnect={() => void run({ kind: "connect" })}
      onAddProject={() => void run({ kind: "pick" })}
      onSelectProject={(projectId) => void run({ kind: "select", projectId })}
      onStop={(target) => void run({ kind: "stop", ...target })}
      onAnswer={(answer) => void run({ kind: "answer", ...answer })}
      onReturnToDraft={(projectId, pendingId) =>
        void run({ kind: "returnToDraft", projectId, pendingId })
      }
      onDraft={(draft) => void run({ kind: "draft", ...draft })}
      onSend={(input) => void run({ kind: "send", ...input })}
      onRefresh={() => void run({ kind: "refresh" })}
    />
  );
}

const main = document.querySelector("main");
if (main) createRoot(main).render(<Workspace />);
