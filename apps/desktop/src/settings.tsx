import { Button, Dialog, Input, Tabs, TextArea } from "@koto/design";
import { type MindSettingsUpdateParams, mindKeyProvider, mindKeyProviders } from "@koto/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DesktopBridge, Intent, View } from "./access.ts";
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
import { type AssistantPreferences, settingsGesture } from "./settings-access.ts";
import { OptionList } from "./settings-choice.tsx";
import type { useWorkspaceCommands } from "./workspace-commands.ts";

export interface SettingsProps {
  bridge: DesktopBridge;
  view: View;
  run: (intent: Intent) => Promise<View | undefined>;
  busy: boolean;
}
const statusNames = {
  ready: "就绪",
  starting: "正在启动",
  restarting: "正在重启",
  degraded: "部分功能不可用",
  stopped: "已停止",
};
function AssistantForm({
  bridge,
  view,
  initial,
}: {
  bridge: DesktopBridge;
  view: View;
  initial: AssistantPreferences;
}) {
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [key, setKey] = useState<string>();
  const [state, setState] = useState<"pending" | "failed" | "saved">();
  const provider = mindKeyProvider(draft.provider);
  const configured =
    !!provider &&
    (saved.providers.find((item) => mindKeyProvider(item.provider) === provider)?.configured ??
      (provider === mindKeyProvider(saved.provider) && saved.configured));
  const patch: MindSettingsUpdateParams = {};
  for (const field of [
    "displayName",
    "model",
    "provider",
    "reasoningEffort",
    "soulMarkdown",
  ] as const) {
    const value = field === "soulMarkdown" ? draft[field] : draft[field].trim();
    if (saved[field] !== value) patch[field] = value;
  }
  if (key !== undefined && provider) {
    patch.apiKey = key;
    patch.apiKeyProvider = draft.provider.trim();
  }
  const request = { kind: "updateAssistant" as const, targetKey: view.targetKey ?? "", patch };
  function edit(change: Partial<AssistantPreferences>) {
    setState(undefined);
    setDraft({ ...draft, ...change });
    if (change.provider !== undefined) setKey(undefined);
  }
  async function save() {
    setState("pending");
    try {
      const result = await bridge.settings?.(request);
      if (!result || !("assistant" in result)) throw Error();
      const next = { ...result.assistant, status: result.assistant.status ?? saved.status };
      setDraft(next);
      setSaved(next);
      setKey(undefined);
      setState("saved");
    } catch {
      setState("failed");
    }
  }
  return (
    <fieldset disabled={state === "pending"}>
      <section>
        <h3>
          {view.assistantName ?? "助理"}服务状态 ·{" "}
          {saved.status ? statusNames[saved.status] : "未知"}
        </h3>
        <label htmlFor="assistant-name">
          显示名
          <Input
            id="assistant-name"
            placeholder="助理"
            value={draft.displayName}
            onChange={(e) => edit({ displayName: e.target.value })}
          />
        </label>
        <label htmlFor="assistant-provider">
          模型服务
          <Input
            id="assistant-provider"
            list="assistant-providers"
            value={draft.provider}
            onChange={(e) => edit({ provider: e.target.value })}
          />
        </label>
        <datalist id="assistant-providers">
          {mindKeyProviders.map((item) => (
            <option key={item} value={item} />
          ))}
        </datalist>
        <label htmlFor="assistant-model">
          模型
          <Input
            id="assistant-model"
            value={draft.model}
            onChange={(e) => edit({ model: e.target.value })}
          />
        </label>
        <div className={styles.row}>
          思考深度
          <OptionList
            label="思考深度"
            value={draft.reasoningEffort}
            change={(reasoningEffort) => edit({ reasoningEffort })}
            items={[
              { value: "", label: "默认" },
              { value: "low", label: "低" },
              { value: "medium", label: "中" },
              { value: "high", label: "高" },
            ]}
          />
        </div>
        <label htmlFor="assistant-key">
          API Key · {key === "" ? "保存后清除" : configured ? "已配置" : "未配置"}
          <Input
            id="assistant-key"
            disabled={!provider}
            autoComplete="new-password"
            type="password"
            placeholder="留空保持原值"
            value={key ?? ""}
            onChange={(e) => {
              setState(undefined);
              setKey(e.target.value.trim() || undefined);
            }}
          />
        </label>
        <div className={styles.row}>
          <p>
            {provider ? "密钥保存到 Hub，仅用于当前模型服务" : "请选择支持设置密钥的模型服务。"}
          </p>
          <Button
            disabled={!configured}
            onClick={() => {
              setState(undefined);
              setKey(key === "" ? undefined : "");
            }}
          >
            {key === "" ? "撤销清除" : "清除密钥"}
          </Button>
        </div>
      </section>
      <section>
        <label htmlFor="assistant-principles">
          人格与长期原则
          <TextArea
            id="assistant-principles"
            rows={6}
            value={draft.soulMarkdown}
            onChange={(e) => edit({ soulMarkdown: e.target.value })}
          />
        </label>
      </section>
      <div className={styles.actions}>
        {state === "failed" && <span role="alert">未保存，请检查模型服务、模型和连接后重试。</span>}
        {state === "saved" && <span role="status">已保存</span>}
        <Button
          onClick={() => {
            setDraft(saved);
            setKey(undefined);
            setState(undefined);
          }}
        >
          还原
        </Button>
        <Button
          variant="primary"
          data-settings-action={settingsGesture(request)}
          disabled={
            !Object.keys(patch).length ||
            patch.model === "" ||
            patch.provider === "" ||
            (key !== undefined && !provider)
          }
          loading={state === "pending"}
          onClick={save}
        >
          保存
        </Button>
      </div>
    </fieldset>
  );
}
function UpdateSettings({ bridge, view }: SettingsProps) {
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  return (
    <section>
      <div className={styles.row}>
        <h3>软件更新</h3>
        {(["check", "local"] as const).map((action) => {
          const request = { kind: "update" as const, action, targetKey: view.targetKey ?? "" };
          return (
            <Button
              key={action}
              disabled={pending}
              data-settings-action={settingsGesture(request)}
              onClick={async () => {
                setPending(true);
                setNotice("正在检查更新…");
                try {
                  const result = await bridge.settings?.(request);
                  if (!result || !("update" in result)) throw Error();
                  setNotice(result.update.message);
                } catch {
                  setNotice("无法检查更新，请稍后再试。");
                } finally {
                  setPending(false);
                }
              }}
            >
              {action === "check" ? "检查更新" : "选择更新包…"}
            </Button>
          );
        })}
      </div>
      <p role="status">{notice || "验证更新包后，会请你确认安装和重新启动"}</p>
    </section>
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
  return <AssistantForm view={view} bridge={bridge} initial={data} />;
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
