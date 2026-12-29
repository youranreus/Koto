import { Button, Icon, Input, Switch } from "@koto/design";
import { useEffect, useRef, useState } from "react";
import type { DesktopBridge, View } from "./access.ts";
import { useAssistantName } from "./assistant-name.tsx";
import { AssistantPermissions } from "./assistant-permissions.tsx";
import { AssistantAvatar } from "./desktop/assistant-avatar.tsx";
import {
  type AssistantPreferences,
  type SettingsRequest,
  settingsGesture,
} from "./settings-access.ts";
import "./assistant-settings.css";

type Patch = Extract<SettingsRequest, { kind: "updateAssistant" }>["patch"];
type Props = {
  bridge: DesktopBridge;
  view: View;
  initial: AssistantPreferences;
  onToast?: (toast: { message: string; tone?: "default" | "danger" }) => void;
};

async function prepareAvatar(file: File) {
  if (file.size > 12 * 1024 * 1024) throw Error();
  const bitmap = await createImageBitmap(file);
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = Math.min(256, side);
    const ctx = canvas.getContext("2d");
    if (!ctx || !side) throw Error();
    ctx.fillStyle = "white";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      canvas.width,
      canvas.height,
    );
    for (const quality of [0.9, 0.75, 0.55]) {
      const data = canvas.toDataURL("image/jpeg", quality);
      if (atob(data.slice(data.indexOf(",") + 1)).length <= 64 * 1024) return data;
    }
    throw Error();
  } finally {
    bitmap.close();
  }
}

export function AssistantSettingsForm({ bridge, view, initial, onToast }: Props) {
  const targetKey = view.targetKey ?? "";
  const [saved, setSaved] = useState(initial);
  const [preview, setPreview] = useState<string | null>();
  const [command, setCommand] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [pending, setPending] = useState(new Set<string>());
  const [errors, setErrors] = useState<Record<string, string>>({});
  const picker = useRef<HTMLInputElement>(null);
  const binding = view.assistant?.binding;
  useEffect(() => {
    if (binding) setSaved(binding);
  }, [binding]);
  const { bindingId, displayName, grants = [], capabilities } = saved;
  const localId =
    view.machines?.find((machine) => machine.local)?.machineId ??
    (view.remote === false ? view.machineId : undefined);
  const machines = grants
    .filter((g) => !g.projectId)
    .sort((a, b) => Number(b.machineId === localId) - Number(a.machineId === localId));
  const update = (patch: Patch) => ({ kind: "updateAssistant", targetKey, patch }) as const;
  const profile = useAssistantName(bridge, targetKey, displayName, onToast);
  const avatar = update({ bindingId: bindingId ?? "", avatar: preview ?? null });
  const pair = { kind: "pairAssistant", targetKey } as const;
  const remove = { kind: "disconnectAssistant", targetKey, bindingId: bindingId ?? "" } as const;
  function error(key: string, message = "") {
    setErrors((old) => ({ ...old, [key]: message }));
  }
  async function run(key: string, input: SettingsRequest) {
    if (pending.has(key)) return;
    setPending((old) => new Set(old).add(key));
    error(key);
    try {
      const result = await bridge.settings?.(input);
      if (result && "assistant" in result) {
        setSaved(result.assistant);
        if (key === "avatar") setPreview(undefined);
        if (key === "remove") {
          setConfirm(false);
          setCommand("");
        }
      } else if (result && "command" in result) setCommand(result.command);
      else throw Error();
    } catch {
      error(key, "操作未完成，请检查 Hub 连接后重试");
    } finally {
      setPending((old) => {
        const next = new Set(old);
        next.delete(key);
        return next;
      });
    }
  }
  function feedback(key: string) {
    return (
      errors[key] && (
        <small className="assistantError" role="alert">
          {errors[key]}
        </small>
      )
    );
  }
  function toggle(key: string, patch: Patch, enabled: boolean, label: string) {
    const request = update(patch);
    return (
      <Switch
        aria-label={label}
        checked={pending.has(key) ? !enabled : enabled}
        disabled={pending.has(key)}
        data-settings-action={settingsGesture(request)}
        onCheckedChange={() => void run(key, request)}
      />
    );
  }
  const adapter = saved.adapter === "hermes" ? "Hermes" : saved.adapter;
  const hasTools = capabilities.includes("context") || capabilities.includes("dispatch");
  const connected = saved.status === "online";
  return (
    <div className="dailyAssistantForm" data-assistant-settings-form="true">
      <h4>基础信息</h4>
      <div className="formGroup">
        <div className="row dailySettingsRow" data-setting-id="assistant-name">
          <button
            type="button"
            className="assistantPhoto m7AvatarTrigger"
            title="更换头像"
            aria-label="更换头像"
            disabled={!bindingId || pending.has("avatar")}
            onClick={() => picker.current?.click()}
          >
            <AssistantAvatar
              size={48}
              avatar={preview === undefined ? saved.avatar : (preview ?? undefined)}
            />
            {bindingId && (
              <span className="m7AvatarTriggerOverlay" aria-hidden="true">
                <Icon name="pencil" size="xs" />
              </span>
            )}
          </button>
          <input
            hidden
            ref={picker}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = "";
              if (!file) return;
              error("avatar");
              try {
                setPreview(await prepareAvatar(file));
              } catch {
                error("avatar", "请选择不超过 12 MB 的 JPG、PNG 或 WebP 图片");
              }
            }}
          />
          <div className="dailySettingsRowText">
            {profile.editing ? (
              profile.input("assistantInlineName", "显示名")
            ) : (
              <strong className="assistantTitle assistantInlineName" title={profile.name}>
                {profile.name}
              </strong>
            )}
            <small>
              {[adapter, bindingId ? (connected ? "在线" : "离线") : "未接入"]
                .filter(Boolean)
                .join(" · ")}
            </small>
            {profile.error && <small role="alert">{profile.error}</small>}
            {feedback("avatar")}
          </div>
          {bindingId && (
            <Button
              size="sm"
              disabled={profile.saving}
              style={{ visibility: profile.editing ? "hidden" : "visible" }}
              onClick={profile.edit}
            >
              编辑名称
            </Button>
          )}
        </div>
        {bindingId && preview !== undefined && (
          <div className="row dailySettingsRow">
            <span>{preview ? "头像预览" : "恢复默认头像"}</span>
            <div className="dailySettingsActions">
              <Button
                size="sm"
                disabled={pending.has("avatar")}
                onClick={() => setPreview(undefined)}
              >
                取消
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={pending.has("avatar")}
                data-settings-action={settingsGesture(avatar)}
                onClick={() => void run("avatar", avatar)}
              >
                使用头像
              </Button>
            </div>
          </div>
        )}
        {bindingId && preview === undefined && saved.avatar && (
          <div className="row dailySettingsRow">
            <span>自定义头像</span>
            <Button size="sm" onClick={() => setPreview(null)}>
              恢复默认
            </Button>
          </div>
        )}
      </div>
      {bindingId && hasTools && (
        <>
          <h4>设备与项目</h4>
          <div className="formGroup" data-setting-id="assistant-devices">
            {!machines.length && <div className="settingsEmptyRow">暂无已连接的设备</div>}
            {machines.map((g) => {
              const id = g.machineId;
              const open = expanded.has(id);
              return (
                <AssistantPermissions
                  key={id}
                  bridge={bridge}
                  view={view}
                  name={displayName}
                  deviceGrant={g}
                  grants={grants}
                  expanded={open}
                  deviceSwitch={toggle(
                    id,
                    { bindingId, machineId: id, enabled: !g.enabled },
                    g.enabled,
                    `${g.name}跨设备授权`,
                  )}
                >
                  {(count) => (
                    <button
                      type="button"
                      className="assistantDevice"
                      aria-expanded={open}
                      onClick={() =>
                        setExpanded((old) => {
                          const next = new Set(old);
                          if (open) next.delete(id);
                          else next.add(id);
                          return next;
                        })
                      }
                    >
                      <Icon name={open ? "chevron-down" : "chevron-right"} size="sm" />
                      <span className="dailySettingsRowText">
                        <strong className="dailyDeviceNameRow">
                          <span className="dailyDeviceNameText" title={g.name}>
                            {g.name}
                          </span>
                          {id === localId && (
                            <span className="dailyDeviceLocalTag is-static">
                              <span className="dailyDeviceLocalTagLabel">本机</span>
                            </span>
                          )}
                        </strong>
                        <small>{count} 个项目</small>
                        {feedback(id)}
                      </span>
                    </button>
                  )}
                </AssistantPermissions>
              );
            })}
          </div>
          <h4>其他设置</h4>
          <div className="formGroup" data-setting-id="assistant-channels">
            <div className="row dailySettingsRow">
              <span className="dailySettingsRowText">
                <strong>允许其他可信渠道使用工具</strong>
                <small>仅接受已核验的请求，仍受设备和项目权限限制</small>
                {feedback("trusted")}
              </span>
              {toggle(
                "trusted",
                { bindingId, trustedChannels: !saved.trustedChannels },
                !!saved.trustedChannels,
                "允许其他可信渠道使用工具",
              )}
            </div>
          </div>
        </>
      )}
      <h4>连接管理</h4>
      <div className="formGroup" data-setting-id="assistant-status">
        <div className="row dailySettingsRow">
          <span className="dailySettingsRowText">
            <strong>{bindingId ? "更换智能体" : "接入智能体"}</strong>
            <small>
              {bindingId
                ? "更换后将开始新会话，沿用设备和项目授权"
                : "在智能体所在环境运行一次性配对命令"}
            </small>
            {feedback("pair")}
          </span>
          <Button
            size="sm"
            disabled={pending.has("pair")}
            data-settings-action={settingsGesture(pair)}
            onClick={() => void run("pair", pair)}
          >
            {bindingId ? "更换" : "生成命令"}
          </Button>
        </div>
        {command && (
          <div className="row dailySettingsRow">
            <Input
              readOnly
              aria-label="配对命令"
              value={command}
              onFocus={(e) => e.target.select()}
            />
            <Button
              onClick={() =>
                void navigator.clipboard.writeText(command).then(
                  () => onToast?.({ message: "已复制配对命令" }),
                  () => error("pair", "请手动复制配对命令"),
                )
              }
            >
              复制
            </Button>
          </div>
        )}
        {bindingId && (
          <div className="row dailySettingsRow">
            <span className="dailySettingsRowText">
              <strong>解除配对</strong>
              <small>现有授权将失效，已启动的开发会话继续运行</small>
              {feedback("remove")}
            </span>
            {confirm ? (
              <div className="dailySettingsActions">
                <Button size="sm" onClick={() => setConfirm(false)}>
                  取消
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={pending.has("remove")}
                  data-settings-action={settingsGesture(remove)}
                  onClick={() => void run("remove", remove)}
                >
                  确认解除
                </Button>
              </div>
            ) : (
              <Button size="sm" onClick={() => setConfirm(true)}>
                解除
              </Button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
