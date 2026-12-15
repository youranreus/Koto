import { useCallback, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import type { DesktopBridge, Snapshot } from "./access.ts";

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
      <button type="button" disabled={snapshot === undefined} onClick={refresh}>
        重新检查
      </button>
    </>
  );
}
const main = document.querySelector("main");
if (main) createRoot(main).render(<Status />);
