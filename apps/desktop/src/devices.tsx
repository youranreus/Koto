import { Button, ChoiceGroup } from "@koto/design";
import { useState } from "react";
import type { HubStatus, Intent, Mode, View } from "./access.ts";
import styles from "./devices.module.css";

const modes: Record<Mode, string> = { embedded: "应用托管", cli: "外部 CLI", remote: "仅远程" };
const guidance: Record<Mode, string> = {
  embedded: "由 Koto 管理本机后台服务，可同时连接远程设备",
  cli: "使用已运行的 CLI，本机后台服务由你管理",
  remote: "仅连接 Hub，不启停本机后台服务",
};
const descriptions: Record<HubStatus, string> = {
  unpaired: "复制客户端配对链接，然后点击「粘贴配对链接」",
  reconnect: "配对信息已失效，请复制新的配对链接并重新配对。项目和草稿会保留。",
  offline: "Hub 已断开，仍可查看已保存的会话和编辑草稿",
  connected: "已连接 Hub",
  waiting: "正在确认本机身份，连接本机后即可同步远程设备",
};
interface Props {
  view: View;
  busy: boolean;
  onIntent: (intent: Intent) => void;
}
export function MachineChoice({ view, busy, onIntent }: Props) {
  const mode = view.mode ?? "embedded";
  const hub = view.hubStatus ?? "unpaired";
  const devices = view.machines?.filter((item) => mode !== "remote" || !item.local) ?? [];
  if (!devices.length) return null;
  const names = new Set(["本机"]);
  const duplicates = new Set<string>();
  for (const item of devices) {
    if (item.local) continue;
    if (names.has(item.name)) duplicates.add(item.name);
    names.add(item.name);
  }
  return (
    <ChoiceGroup.Root
      aria-label="设备"
      value={view.machineId ?? ""}
      disabled={busy}
      className={styles.list}
      orientation="vertical"
      onValueChange={(machineId) => onIntent({ kind: "switch", machineId })}
    >
      {devices.map((item) => (
        <ChoiceGroup.Item key={item.machineId} value={item.machineId}>
          {item.local ? "本机" : item.name}
          {!item.local && duplicates.has(item.name) && `（${item.machineId}）`}
          {!item.connected && (item.local || hub !== "connected" ? " · 离线" : " · 未连接")}
        </ChoiceGroup.Item>
      ))}
    </ChoiceGroup.Root>
  );
}

export function PairingChoice({ view, busy, onIntent }: Props) {
  const hub = view.hubStatus ?? "unpaired";
  return (
    <section>
      <h2>Hub 与多机</h2>
      <p>{descriptions[hub]}</p>
      {(hub === "unpaired" || hub === "reconnect") && (
        <Button size="sm" disabled={busy} onClick={() => onIntent({ kind: "pair" })}>
          {hub === "reconnect" ? "重新配对" : "粘贴配对链接"}
        </Button>
      )}
      {hub === "offline" && (
        <Button size="sm" disabled={busy} onClick={() => onIntent({ kind: "reconnectHub" })}>
          重连 Hub
        </Button>
      )}
      <MachineChoice view={view} busy={busy} onIntent={onIntent} />
    </section>
  );
}

export function ModeChoice({ view, busy, onIntent, staged = false }: Props & { staged?: boolean }) {
  const [draft, setDraft] = useState<Mode>();
  const saved = view.mode ?? "embedded";
  const mode = draft ?? saved;
  return (
    <section>
      <h2>运行方式</h2>
      <ChoiceGroup.Root
        aria-label="运行方式"
        value={mode}
        disabled={busy}
        onValueChange={(value) => {
          if (!Object.hasOwn(modes, value)) return;
          if (staged) setDraft(value as Mode);
          else onIntent({ kind: "mode", mode: value as Mode });
        }}
      >
        {Object.entries(modes).map(([value, name]) => (
          <ChoiceGroup.Item key={value} value={value}>
            {name}
          </ChoiceGroup.Item>
        ))}
      </ChoiceGroup.Root>
      <p>{guidance[mode]}</p>
      {mode !== saved && (
        <div>
          <Button disabled={busy} onClick={() => setDraft(undefined)}>
            还原
          </Button>
          <Button
            disabled={busy}
            variant="primary"
            onClick={() => onIntent({ kind: "mode", mode })}
          >
            保存方式
          </Button>
        </div>
      )}
      {mode === saved && mode !== "remote" && view.takeoverAvailable && (
        <Button size="sm" disabled={busy} onClick={() => onIntent({ kind: "takeover" })}>
          接管服务
        </Button>
      )}
    </section>
  );
}
export function Devices(props: Props) {
  return (
    <div className={styles.devices}>
      <ModeChoice {...props} />
      <PairingChoice {...props} />
    </div>
  );
}
