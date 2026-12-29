import { Button, Dialog, Tabs } from "@koto/design";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DesktopBridge, Intent, View } from "./access.ts";
import { AssistantSettingsForm } from "./assistant-settings.tsx";
import { SoftwareSettings, UpdateProvider } from "./desktop/software-update.tsx";
import { MachineChoice, ModeChoice, PairingChoice } from "./devices.tsx";
import {
  BrowserPreference,
  EditorPreference,
  Permissions,
  ServiceSettings,
  ToolSettings,
} from "./local-settings.tsx";
import { HubSettings, ProjectSettings } from "./project-settings.tsx";
import styles from "./settings.module.css";
import type { AssistantPreferences } from "./settings-access.ts";

import type { useWorkspaceCommands } from "./workspace-commands.ts";

export interface SettingsProps {
  bridge: DesktopBridge;
  view: View;
  run: (intent: Intent) => Promise<View | undefined>;
  busy: boolean;
}
function UpdateSettings({ bridge, view, busy }: SettingsProps) {
  const [message, notice] = useState("");
  return (
    <UpdateProvider
      bridge={bridge}
      targetKey={view.targetKey ?? ""}
      busy={busy}
      toast={(input) => notice(input.message)}
    >
      <SoftwareSettings />
      <p role="status">{message}</p>
    </UpdateProvider>
  );
}
function AssistantSettings({ bridge, view }: SettingsProps) {
  const [data, setData] = useState<AssistantPreferences | null>();
  const targetKey = view.targetKey ?? "";
  const load = useCallback(() => {
    if (view.hubStatus !== "connected") return;
    setData(undefined);
    void bridge.settings?.({ kind: "assistant", targetKey }).then(
      (result) => {
        setData("assistant" in result ? result.assistant : null);
      },
      () => {
        setData(null);
      },
    );
  }, [targetKey, bridge, view.hubStatus]);
  useEffect(load, [load]);
  if (view.hubStatus !== "connected") return <p>请先在「Hub 与多机」中连接 Hub。</p>;
  if (!data)
    return data === null ? (
      <div role="alert">
        无法读取设置。<Button onClick={load}>重试</Button>
      </div>
    ) : (
      <p>正在读取…</p>
    );
  return (
    <AssistantSettingsForm
      key={view.assistant?.binding?.bindingId ?? targetKey}
      view={view}
      bridge={bridge}
      initial={data}
    />
  );
}

export function Settings({
  commands,
  ...props
}: SettingsProps & { commands: ReturnType<typeof useWorkspaceCommands> }) {
  const { view, busy, run } = props;
  const [step, setStep] = useState(0);
  const [tab, setTab] = useState("general");
  const opener = useRef<HTMLElement | null>(null);
  const setup = commands.settings === "setup";
  const tabs = {
    general: "通用",
    assistant: view.assistantName ?? "助理",
    tools: "智能体",
    projects: "项目",
    hub: "Hub 与多机",
  };
  async function close() {
    if (commands.panel || commands.composing || busy) return;
    if (setup && view.needsSetup) {
      const next = await run({ kind: "finishSetup" });
      if (!next || next.needsSetup) return;
    }
    commands.setPreferences(undefined);
  }
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) void close();
      }}
    >
      <Dialog.Content
        className={styles.modal}
        dismissOnOutside={false}
        onOpenAutoFocus={() => {
          opener.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }}
        onCloseAutoFocus={(event) => {
          if (!opener.current?.isConnected) return;
          event.preventDefault();
          opener.current.focus({ preventScroll: true });
        }}
        onEscapeKeyDown={(e) => {
          if (commands.panel || commands.composing || e.isComposing || e.keyCode === 229)
            e.preventDefault();
        }}
      >
        <div className={styles.row}>
          <Dialog.Title>{setup ? "初始设置" : "设置"}</Dialog.Title>
          <Button disabled={busy} onClick={close}>
            {setup ? "跳过" : "取消"}
          </Button>
        </div>
        <Dialog.Description>
          {setup ? "随时可在通用设置中重新打开。" : "关闭后会放弃尚未保存的更改。"}
        </Dialog.Description>
        {setup ? (
          <div className={styles.body}>
            <h3>第 {step + 1} 步，共 3 步</h3>
            {step === 0 && (
              <>
                <ModeChoice view={view} busy={busy} onIntent={run} />
                {!view.remote && <ServiceSettings key={view.targetKey} {...props} setup />}
              </>
            )}
            {step === 1 && (
              <>
                {!view.remote && <Permissions key={view.targetKey} {...props} />}
                <ToolSettings key={view.targetKey} {...props} setup />
              </>
            )}
            {step === 2 && (
              <>
                <PairingChoice view={view} busy={busy} onIntent={run} />
                {!view.remote && (
                  <Button
                    disabled={busy || !view.connected}
                    onClick={() => void run({ kind: "pick" })}
                  >
                    添加项目文件夹
                  </Button>
                )}
              </>
            )}
            <div className={styles.row}>
              {step > 0 && (
                <Button disabled={busy} onClick={() => setStep(step - 1)}>
                  上一步
                </Button>
              )}
              {step === 2 ? (
                <Button variant="primary" disabled={busy} onClick={close}>
                  完成
                </Button>
              ) : (
                <Button variant="primary" disabled={busy} onClick={() => setStep(step + 1)}>
                  下一步
                </Button>
              )}
            </div>
          </div>
        ) : (
          <Tabs.Root
            className={styles.tabs}
            value={tab}
            onValueChange={setTab}
            orientation="vertical"
          >
            <Tabs.List aria-label="设置分类">
              {Object.entries(tabs).map(([value, label]) => (
                <Tabs.Trigger key={value} value={value}>
                  {label}
                </Tabs.Trigger>
              ))}
            </Tabs.List>
            <Tabs.Content value={tab} key={tab} className={styles.body}>
              {tab === "projects" && <ProjectSettings {...props} />}
              {tab === "hub" && (
                <>
                  <HubSettings {...props} />
                  <MachineChoice view={view} busy={busy} onIntent={run} />
                </>
              )}
              {tab === "tools" && <ToolSettings key={view.targetKey} {...props} />}
              {tab === "general" && (
                <>
                  <section>
                    <div className={styles.row}>
                      初始设置
                      <Button
                        onClick={() => {
                          setStep(0);
                          commands.setPreferences("setup");
                        }}
                      >
                        重新打开
                      </Button>
                    </div>
                    {view.installationPath && (
                      <p>
                        安装位置 · <bdi>{view.installationPath}</bdi>
                      </p>
                    )}
                    <EditorPreference {...props} />
                    <BrowserPreference bridge={props.bridge} />
                  </section>
                  <UpdateSettings key={view.targetKey} {...props} />
                  <ModeChoice staged key={view.targetKey} view={view} busy={busy} onIntent={run} />
                  {!view.remote && (
                    <>
                      <ServiceSettings key={view.targetKey} {...props} />
                      <Permissions {...props} />
                    </>
                  )}
                </>
              )}
              {tab === "assistant" && (
                <AssistantSettings
                  key={JSON.stringify([view.targetKey, view.hubStatus])}
                  {...props}
                />
              )}
            </Tabs.Content>
          </Tabs.Root>
        )}
        {view.error && <p role="alert">{view.error}</p>}
        {view.notice && <p role="status">{view.notice}</p>}
      </Dialog.Content>
    </Dialog.Root>
  );
}
