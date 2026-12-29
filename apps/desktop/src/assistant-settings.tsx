import { Button, Input } from "@koto/design";
import { useEffect, useState } from "react";
import type { DesktopBridge, View } from "./access.ts";
import { runtimeNames } from "./session-actions.ts";
import {
  type AssistantPreferences,
  type SettingsRequest,
  settingsGesture,
} from "./settings-access.ts";

const authorizationNames = {
  "context-only": "仅上下文",
  "read-only": "只读",
  "approve-required": "需审批",
  "auto-dispatch": "自动派发",
};
const labels = {
  streaming: "流式回复",
  interrupt: "中断回复",
  questions: "补充提问",
  kanban: "任务看板",
  context: "跨设备上下文",
  dispatch: "派发任务",
};
export function AssistantSettingsForm({
  bridge,
  view,
  initial,
  onToast,
}: {
  bridge: DesktopBridge;
  view: View;
  initial: AssistantPreferences;
  onToast?: (toast: { message: string; tone?: "default" | "danger" }) => void;
}) {
  const targetKey = view.targetKey ?? "";
  const [saved, setSaved] = useState(initial);
  const [name, setName] = useState(initial.displayName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [command, setCommand] = useState("");
  const [confirm, setConfirm] = useState(false);
  const binding = view.assistant?.binding;
  useEffect(() => {
    if (binding) setSaved(binding);
  }, [binding]);
  useEffect(() => {
    setName(saved.displayName);
  }, [saved.displayName]);
  const pair = { kind: "pairAssistant", targetKey } as const;
  const rename = {
    kind: "updateAssistant",
    targetKey,
    patch: { displayName: name.trim() || "助理" },
  } as const;
  const remove = {
    kind: "disconnectAssistant",
    targetKey,
    bindingId: saved.bindingId ?? "",
  } as const;
  async function run(input: SettingsRequest) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await bridge.settings?.(input);
      if (!result) throw Error();
      if ("assistant" in result) {
        setSaved(result.assistant);
        setConfirm(false);
      } else if ("command" in result) setCommand(result.command);
    } catch {
      setError(
        input.kind === "updateAssistant" && "displayName" in input.patch
          ? "名称未保存，请重试"
          : "操作未完成，请检查 Hub 连接后重试",
      );
    } finally {
      setBusy(false);
    }
  }
  function toggle(
    patch: Extract<SettingsRequest, { kind: "updateAssistant" }>["patch"],
    enabled: boolean,
    label: string,
  ) {
    const request = { kind: "updateAssistant", targetKey, patch } as const;
    return (
      <Button
        size="sm"
        role="switch"
        aria-label={label}
        aria-checked={enabled}
        disabled={busy}
        data-settings-action={settingsGesture(request)}
        onClick={() => void run(request)}
      >
        {enabled ? "已开启" : "已关闭"}
      </Button>
    );
  }
  return (
    <div className="dailyAssistantForm" data-assistant-settings-form="true">
      <div className="formGroup">
        {saved.bindingId && (
          <div className="row dailySettingsRow" data-setting-id="assistant-name">
            <strong>显示名</strong>
            <Input
              aria-label="助理显示名"
              placeholder="助理"
              maxLength={128}
              value={name}
              onChange={(e) => setName(e.target.value)}
              disabled={busy}
              data-settings-action={settingsGesture(rename)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) void run(rename);
              }}
            />
            <Button
              size="sm"
              data-settings-action={settingsGesture(rename)}
              disabled={busy || name === saved.displayName}
              onClick={() => void run(rename)}
            >
              保存设置
            </Button>
          </div>
        )}
        <div className="row dailySettingsRow" data-setting-id="assistant-status">
          <span className="dailySettingsRowText">
            <strong>
              {saved.displayName} ·{" "}
              {saved.status === "online" ? "在线" : saved.status === "offline" ? "离线" : "未接入"}
            </strong>
            {saved.adapter && <small>智能体类型 · {saved.adapter}</small>}
            {saved.bindingId && (
              <small>
                支持功能 · {["基础对话", ...saved.capabilities.map((c) => labels[c])].join("、")}
              </small>
            )}
            {saved.lastConnectedAt && (
              <small>上次连接 · {new Date(saved.lastConnectedAt).toLocaleString()}</small>
            )}
            <small>在智能体所在环境运行 koto-pa doctor 诊断连接</small>
          </span>
        </div>
        {saved.bindingId && (
          <>
            {(saved.capabilities.includes("context") ||
              saved.capabilities.includes("dispatch")) && (
              <div className="row dailySettingsRow">
                <span className="dailySettingsRowText">
                  <strong>允许其他可信渠道使用工具</strong>
                  <small>仅允许已核验来源的请求，仍按设备和项目授权执行</small>
                </span>
                {toggle(
                  { bindingId: saved.bindingId, trustedChannels: !saved.trustedChannels },
                  !!saved.trustedChannels,
                  "允许其他可信渠道使用工具",
                )}
              </div>
            )}
            {saved.grants?.map((g) => (
              <div
                className="row dailySettingsRow"
                key={JSON.stringify([g.machineId, g.projectId])}
              >
                <span className="dailySettingsRowText">
                  <strong>
                    {g.projectId ? "项目" : "设备"} · {g.name}
                  </strong>
                  <small>
                    {g.enabled ? "" : "仅上下文，开启后可用 · "}
                    {authorizationNames[g.authorizationLevel]} · 执行上限 ·{" "}
                    {runtimeNames[g.mindMaxRuntimeMode]}
                  </small>
                </span>
                {!g.projectId &&
                  toggle(
                    {
                      bindingId: saved.bindingId ?? "",
                      machineId: g.machineId,
                      enabled: !g.enabled,
                    },
                    g.enabled,
                    `${g.name}跨设备授权`,
                  )}
              </div>
            ))}
          </>
        )}
        <div className="row dailySettingsRow">
          <span className="dailySettingsRowText">
            <strong>在智能体所在环境运行一次性配对命令</strong>
            {saved.bindingId && <small>更换后将开始新会话，沿用已有的设备和项目授权</small>}
          </span>
          <Button
            size="sm"
            disabled={busy}
            data-settings-action={settingsGesture(pair)}
            onClick={() => void run(pair)}
          >
            {saved.bindingId ? "更换智能体" : "生成命令"}
          </Button>
        </div>
        {command && (
          <div className="row dailySettingsRow">
            <Input
              readOnly
              aria-label="配对命令"
              value={command}
              onFocus={(e) => e.currentTarget.select()}
            />
            <Button
              size="sm"
              onClick={() =>
                void navigator.clipboard.writeText(command).then(
                  () => onToast?.({ message: "已复制配对命令" }),
                  () => setError("请手动复制配对命令"),
                )
              }
            >
              复制
            </Button>
          </div>
        )}
      </div>
      {saved.bindingId && (
        <div className="formGroup">
          <div className="row dailySettingsRow">
            <span className="dailySettingsRowText">
              <strong>解除配对</strong>
              <small>现有授权将失效，已启动的开发会话继续运行</small>
            </span>
            {confirm ? (
              <>
                <Button onClick={() => setConfirm(false)}>取消</Button>
                <Button
                  disabled={busy}
                  data-settings-action={settingsGesture(remove)}
                  onClick={() => void run(remove)}
                >
                  确认解除
                </Button>
              </>
            ) : (
              <Button onClick={() => setConfirm(true)}>解除配对</Button>
            )}
          </div>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}
