import type { ProjectSettingsData } from "@koto/client-core";
import { Button, Dialog, Icon, Input, Popover, Select, Switch } from "@koto/design";
import {
  type AuthorizationLevel,
  minAuthorizationLevel,
  minRuntimeMode,
  parseKotoUri,
  RUNTIME_MODES,
  type RuntimeMode,
} from "@koto/protocol";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type {
  DesktopBridge,
  Device,
  HubStatus,
  Intent,
  Mode,
  ProjectSettingsRequest,
  Snapshot,
  View,
} from "../access.ts";
import { copyFailure, copyText } from "../clipboard.ts";
import { machineIcon } from "../design/machine-icon.ts";

import type { ServiceAction, ServiceReport } from "../service-settings.ts";
import { runtimeNames } from "../session-actions.ts";
import { type Editor, editors, settingsGesture } from "../settings-access.ts";
import type { SystemResult } from "../system-types.ts";
import { useCopyFeedback } from "../use-copy-feedback.ts";
import { LinkDetails, latency, useDiagnostics } from "./connection-details.tsx";
import { DeviceTabs, deviceLabel } from "./device-tabs.tsx";
import type { DevRuntimeMeta } from "./runtime.ts";

export interface DailySettingsToast {
  readonly message: string;
  readonly tone?: "default" | "danger" | undefined;
}

export const AUTHORIZATION_LEVELS: readonly AuthorizationLevel[] = [
  "context-only",
  "read-only",
  "approve-required",
  "auto-dispatch",
];

export const authorizationLabels: Record<AuthorizationLevel, string> = {
  "context-only": "仅上下文",
  "read-only": "只读",
  "approve-required": "需审批",
  "auto-dispatch": "自动派发",
};

const MODE_LABELS: Record<Mode, string> = {
  embedded: "应用托管",
  cli: "外部 CLI",
  remote: "仅远程",
};

const MODE_GUIDANCE: Record<Mode, string> = {
  embedded: "由 Koto 管理本机后台服务，可同时连接远程设备",
  cli: "使用已运行的外部 CLI，本机后台服务由你自行管理",
  remote: "仅连接 Hub，不启停本机后台服务",
};

const HUB_STATUS_LABELS: Record<HubStatus, string> = {
  connected: "已连接 Hub",
  unpaired: "尚未配对 Hub",
  offline: "Hub 已断开",
  waiting: "正在确认本机身份",
  reconnect: "请重新配对 Hub",
};

export interface SettingsSelectOption<T extends string> {
  readonly value: T;
  readonly label: string;
  readonly disabled?: boolean | undefined;
}

export function SettingsSelectField<T extends string>({
  label,
  description,
  value,
  options,
  disabled,
  settingId,
  pickerId,
  onValueChange,
}: {
  label: string;
  description?: string | undefined;
  value: T;
  options: readonly SettingsSelectOption<T>[];
  disabled?: boolean | undefined;
  settingId?: string | undefined;
  pickerId?: string | undefined;
  onValueChange: (next: T) => void;
}) {
  return (
    <div className="field" data-setting-id={settingId} data-project-policy-picker={pickerId}>
      <span>
        {label}
        {description && <small>{description}</small>}
      </span>
      <Select.Root
        value={value}
        disabled={Boolean(disabled)}
        onValueChange={(next) => {
          const matched = options.find((opt) => opt.value === next);
          if (matched && !matched.disabled) {
            onValueChange(matched.value);
          }
        }}
      >
        <Select.Trigger aria-label={label}>
          <Select.Value />
          <Select.Icon />
        </Select.Trigger>
        <Select.Content align="end" className="settingsSelectMenu">
          {options.map((opt) => (
            <Select.Item key={opt.value} value={opt.value} disabled={Boolean(opt.disabled)}>
              {opt.label}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
    </div>
  );
}

const HUB_STATUS_DESC: Record<HubStatus, string> = {
  unpaired: "在自建 Hub 复制一次性客户端配对链接，粘贴到下方并点击校验即可连接多台设备",
  reconnect: "配对凭据已失效，请粘贴新的配对链接重新配对，本机项目和草稿会保留",
  offline: "当前与 Hub 断开连接，本机项目与已保存会话仍可正常查看",
  connected: "已通过加密通道连接 Hub，可跨设备查看项目与同步会话",
  waiting: "正在等待确认本机身份，连接本机后即可同步远程设备",
};

function resolvePermissionBadge(
  info: Snapshot | null | undefined,
  devRuntime: DevRuntimeMeta | undefined,
): { label: string; tone: "granted" | "denied" | "muted"; icon?: "check" | "x"; title?: string } {
  if (info === undefined) {
    return { label: "检查中…", tone: "muted" };
  }
  if (info === null) {
    return { label: "检测失败", tone: "denied", icon: "x" };
  }
  const raw = info.disk;
  if (raw === "granted") {
    return { label: "已授权", tone: "granted", icon: "check" };
  }
  if (raw === "denied") {
    return { label: "未授权", tone: "denied", icon: "x" };
  }
  if (devRuntime) {
    return {
      label: "检测失败",
      tone: "denied",
      icon: "x",
      title: "隔离开发实例未加载原生权限检测模块，请在打包后的桌面应用中检查",
    };
  }
  return { label: "检测失败", tone: "denied", icon: "x" };
}

export function SystemPermissionsSection({
  bridge,
  devRuntime,
  compact = false,
  onToast,
}: {
  bridge: DesktopBridge;
  devRuntime?: DevRuntimeMeta | undefined;
  compact?: boolean;
  onToast?: ((toast: DailySettingsToast) => void) | undefined;
}) {
  const [info, setInfo] = useState<Snapshot | null | undefined>(undefined);
  const generation = useRef(0);

  const [checking, setChecking] = useState(false);
  const refresh = useCallback(
    (manual = false) => {
      const req = ++generation.current;
      setChecking(true);
      void bridge.readStatus().then(
        (result) => {
          if (req !== generation.current) return;
          setChecking(false);
          setInfo(result);
          if (manual)
            onToast?.({
              message: "完全磁盘访问权限：" + resolvePermissionBadge(result, devRuntime).label,
            });
        },
        () => {
          if (req === generation.current) {
            setChecking(false);
            setInfo((previous) => previous ?? null);
            if (manual)
              onToast?.({ message: "无法读取系统授权状态，请检查访问权限后重试", tone: "danger" });
          }
        },
      );
    },
    [bridge, devRuntime, onToast],
  );

  useEffect(() => {
    const check = () => refresh();
    check();
    window.addEventListener("focus", check);
    return () => {
      generation.current++;
      window.removeEventListener("focus", check);
    };
  }, [refresh]);

  const badge = resolvePermissionBadge(info, devRuntime);
  return (
    <div className={compact ? "onboardingSection" : undefined} data-setting-id="general-privacy">
      <div className="dailySettingsSectionHead">
        <h4>系统授权</h4>
        <Button size="sm" variant="ghost" disabled={checking} onClick={() => refresh(true)}>
          重新检查
        </Button>
      </div>
      <div className="formGroup">
        <div className="row dailySettingsRow" data-permission-pane="disk">
          <span className="dailySettingsRowText">
            <strong>完全磁盘访问权限</strong>
            <small>用于读取受保护目录与完整检查项目文件</small>
          </span>
          <span className="dailyPermStatusCol">
            <span
              className={`dailyPermStatusTag is-${badge.tone}`}
              data-permission-status={badge.tone}
              title={badge.title}
            >
              {badge.icon && <Icon name={badge.icon} size="xs" />}
              <span>{badge.label}</span>
            </span>
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={!bridge.system}
            onClick={() =>
              void bridge.system?.({ kind: "privacy", pane: "disk" }).then(
                (res) => {
                  refresh();
                  if (res.message) {
                    onToast?.({ message: res.message, tone: "danger" });
                  }
                },
                () => {
                  refresh();
                  onToast?.({
                    message: "无法打开系统设置，请手动前往系统设置检查权限",
                    tone: "danger",
                  });
                },
              )
            }
          >
            打开系统设置
          </Button>
        </div>
      </div>
    </div>
  );
}

export function ModeChoiceSection({
  view,
  busy,
  devRuntime,
  staged = true,
  onIntent,
}: {
  view: View;
  busy: boolean;
  devRuntime?: DevRuntimeMeta | undefined;
  staged?: boolean;
  onIntent: (intent: Intent) => Promise<boolean>;
}) {
  const saved = view.mode ?? "embedded";
  const baselineKey = `${view.targetKey ?? ""}:${saved}`;
  const [draftState, setDraftState] = useState<{ key: string; value: Mode } | undefined>(undefined);
  const mode = draftState?.key === baselineKey ? draftState.value : saved;

  return (
    <div data-setting-id="general-mode">
      <h4>运行方式</h4>
      <div className="formGroup">
        {devRuntime ? (
          <div className="row dailySettingsRow">
            <span className="dailySettingsRowText">
              <strong>隔离开发实例（{devRuntime.instance}）</strong>
              <small>
                当前以独立外部 CLI 联调，配置、会话与日志均保存在开发目录，绝不读写或回退到日常实例
              </small>
            </span>
          </div>
        ) : (
          <>
            <SettingsSelectField
              label="运行方式"
              description={MODE_GUIDANCE[mode]}
              value={mode}
              disabled={busy}
              options={(Object.entries(MODE_LABELS) as [Mode, string][]).map(([value, label]) => ({
                value,
                label,
              }))}
              onValueChange={(next) => {
                if (staged) setDraftState({ key: baselineKey, value: next });
                else void onIntent({ kind: "mode", mode: next });
              }}
            />
            {staged && mode !== saved && (
              <div className="row dailySettingsActions">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => setDraftState(undefined)}
                >
                  还原
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy}
                  onClick={() => {
                    void onIntent({ kind: "mode", mode }).then((ok) => {
                      if (ok) setDraftState(undefined);
                    });
                  }}
                >
                  保存方式
                </Button>
              </div>
            )}
            {mode === saved && mode !== "remote" && view.takeoverAvailable && (
              <div className="row dailySettingsRow">
                <span className="dailySettingsRowText">
                  <strong>接管外部 CLI 服务</strong>
                  <small>检测到本机正在运行外部 CLI 服务，可安全停止后由 Koto 接管</small>
                </span>
                <Button
                  size="sm"
                  variant="secondary"
                  disabled={busy}
                  onClick={() => void onIntent({ kind: "takeover" })}
                >
                  接管服务
                </Button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export function LocalServiceSection({
  bridge,
  view,
  busy,
  devRuntime,
  setup = false,
  onIntent,
  onToast,
}: {
  bridge: DesktopBridge;
  view: View;
  busy: boolean;
  devRuntime?: DevRuntimeMeta | undefined;
  setup?: boolean;
  onIntent: (intent: Intent) => Promise<boolean>;
  onToast?: ((toast: DailySettingsToast) => void) | undefined;
}) {
  const [report, setReport] = useState<ServiceReport | undefined>(undefined);
  const [pending, setPending] = useState<ServiceAction | undefined>(undefined);
  const targetKey = view.targetKey ?? "";

  const refresh = useCallback(
    async (manual = false) => {
      if (setup || devRuntime || !bridge.settings || !targetKey) return;
      setPending("inspect");
      try {
        const result = await bridge.settings({ kind: "service", action: "inspect", targetKey });
        if (!("service" in result)) throw Error();
        setReport(result.service);
        if (manual || !result.service.ok) {
          onToast?.({
            message: result.service.message,
            tone: result.service.ok ? "default" : "danger",
          });
        }
      } catch {
        onToast?.({ message: "无法检查本机后台服务状态，请重试。", tone: "danger" });
      } finally {
        setPending(undefined);
      }
    },
    [bridge, targetKey, setup, devRuntime, onToast],
  );

  useEffect(() => {
    refresh();
  }, [refresh]);

  function runServiceControl(
    action: ServiceAction,
    label: string,
    variant?: "secondary" | "danger" | "ghost",
  ) {
    const request = { kind: "service" as const, action, targetKey };
    const isCancel = action === "cancelDrain";
    return (
      <Button
        size="sm"
        variant={variant ?? "secondary"}
        disabled={busy || (!isCancel && Boolean(pending)) || !targetKey || !bridge.settings}
        data-settings-action={settingsGesture(request)}
        onClick={async () => {
          if (!isCancel) setPending(action);
          try {
            const result = await bridge.settings?.(request);
            if (!result || !("service" in result)) throw Error();
            if (!isCancel) {
              setReport((old) => ({ ...old, ...result.service }));
              onToast?.({
                message: result.service.message,
                tone: result.service.ok ? "default" : "danger",
              });
            }
          } catch {
            const msg = "操作未完成，请检查本机后台服务状态后重试。";
            onToast?.({ message: msg, tone: "danger" });
          } finally {
            if (!isCancel) setPending(undefined);
          }
        }}
      >
        {label}
      </Button>
    );
  }

  const localConnected =
    view.machines?.find((m) => m.local)?.connected ?? (!view.remote && view.connected);
  const waiting = pending === "disable" || pending === "reset";

  if (devRuntime) {
    return (
      <div data-setting-id="general-service">
        <h4>本机后台服务</h4>
        <div className="formGroup">
          <div className="row dailySettingsRow">
            <span className="dailySettingsRowText">
              <strong>
                {localConnected ? "开发后台服务已连接" : "开发后台服务未连接"}（实例：
                {devRuntime.instance}）
              </strong>
              <small title={devRuntime.discoveryHome}>数据目录：{devRuntime.desktopDataDir}</small>
            </span>
            {!localConnected && (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => void onIntent({ kind: "connect" })}
              >
                连接服务
              </Button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div data-setting-id="general-service">
      <div className="dailySettingsSectionHead">
        <h4>本机后台服务</h4>
        {!setup && (
          <Button
            size="sm"
            variant="ghost"
            disabled={Boolean(pending) || busy}
            onClick={() => void refresh(true)}
          >
            检查状态
          </Button>
        )}
      </div>
      <div className="formGroup">
        <div className="row dailySettingsRow">
          <span className="dailySettingsRowText">
            <strong>{localConnected ? "本机后台服务运行中" : "尚未连接本机后台服务"}</strong>
            {report?.registration === "requiresApproval" ? (
              <small role="alert">请在系统设置的登录项中批准 Koto 后台运行</small>
            ) : (
              <small>应用托管的服务在关闭窗口后继续运行，退出 Koto 时停止</small>
            )}
          </span>
          <div className="dailySettingsActions">
            {waiting ? (
              <>
                <span role="status">正在等待服务停止…</span>
                {runServiceControl("cancelDrain", "取消等待", "secondary")}
              </>
            ) : (
              <>
                {!localConnected && (
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy || Boolean(pending)}
                    onClick={() => void onIntent({ kind: "connect" }).then(() => refresh())}
                  >
                    连接本机
                  </Button>
                )}
                {view.mode !== "cli" && !localConnected && (
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={busy || Boolean(pending)}
                    onClick={() => void onIntent({ kind: "enable" }).then(() => refresh())}
                  >
                    启用服务
                  </Button>
                )}
              </>
            )}
          </div>
        </div>

        {!setup && view.mode !== "cli" && (
          <div className="row dailySettingsRow" data-setting-id="general-service-disable">
            <span className="dailySettingsRowText">
              <strong>关闭本机服务</strong>
              <small>停止运行中的本机后台服务，保留本地项目与会话数据</small>
            </span>
            {runServiceControl("disable", "关闭服务", "secondary")}
          </div>
        )}

        {!setup && (
          <div className="row dailySettingsRow" data-setting-id="general-command-link">
            <span className="dailySettingsRowText">
              <strong>命令链接</strong>
              <small>在 ~/.local/bin 中创建或移除命令行链接，关闭服务时保留原有数据</small>
            </span>
            {report?.link === "conflict" ? (
              <span className="dailySettingsInlineAlert" role="alert">
                已有同名文件或目录
              </span>
            ) : report?.link === "installed" ? (
              runServiceControl("removeLink", "移除链接", "ghost")
            ) : report?.link === "absent" ? (
              runServiceControl("installLink", "安装链接", "secondary")
            ) : (
              <small>待检查</small>
            )}
          </div>
        )}
      </div>
      {!setup && view.mode !== "cli" && (
        <>
          <h4>危险操作</h4>
          <div className="formGroup">
            <div className="row dailySettingsRow" data-setting-id="general-service-reset">
              <span className="dailySettingsRowText">
                <strong>重置本机数据</strong>
                <small>停止本机后台服务并清除本地服务配置与数据</small>
              </span>
              {runServiceControl("reset", "重置数据", "danger")}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

export function GeneralSystemSettings({
  bridge,
  view,
  busy,
  devRuntime,
  onIntent,
  onToast,
}: {
  bridge: DesktopBridge;
  view: View;
  busy: boolean;
  devRuntime?: DevRuntimeMeta | undefined;
  onIntent: (intent: Intent) => Promise<boolean>;
  onToast: (toast: DailySettingsToast) => void;
}) {
  const editorBaseline = `${view.targetKey ?? ""}:${view.editor ?? "system"}`;
  const [optimisticEditorState, setOptimisticEditorState] = useState<
    { key: string; value: Editor } | undefined
  >(undefined);
  const [editorMenuOpen, setEditorMenuOpen] = useState(false);
  const activeEditor: Editor =
    optimisticEditorState?.key === editorBaseline
      ? optimisticEditorState.value
      : (view.editor ?? "system");

  const [browserInfo, setBrowserInfo] = useState<SystemResult | undefined>(undefined);
  const [selectedBrowser, setSelectedBrowser] = useState<string>("");
  const [browserMenuOpen, setBrowserMenuOpen] = useState(false);

  useEffect(() => {
    if (!bridge.system) return;
    let active = true;
    void bridge.system({ kind: "browsers" }).then(
      (res) => {
        if (!active) return;
        setBrowserInfo(res);
        setSelectedBrowser(res.browserId ?? "");
      },
      () => {
        // Ignore unavailable browser enumeration
      },
    );
    return () => {
      active = false;
    };
  }, [bridge]);

  const targetKey = view.targetKey ?? "";

  const browserOptions = [
    { value: "", label: "系统默认" },
    ...(browserInfo?.browsers ?? []).map((id) => ({ value: id, label: id })),
  ];
  const activeBrowserLabel =
    browserOptions.find((item) => item.value === selectedBrowser)?.label ??
    (selectedBrowser || "系统默认");

  return (
    <>
      <h4>外部工具</h4>
      <div className="formGroup">
        {bridge.settings && targetKey && (
          <div className="field" data-setting-id="general-editor" data-editor-picker="true">
            <span>
              默认编辑器
              <small>点击文件路径或打开项目目录时优先唤起的本地编辑器</small>
            </span>
            <Popover.Root open={editorMenuOpen} onOpenChange={setEditorMenuOpen}>
              <Popover.Trigger asChild>
                <button
                  type="button"
                  role="combobox"
                  aria-expanded={editorMenuOpen}
                  aria-label="默认编辑器"
                  className="settingsSelectTrigger"
                  disabled={busy}
                >
                  <span>{editors[activeEditor]}</span>
                  <Icon name="chevron-down" size="xs" />
                </button>
              </Popover.Trigger>
              <Popover.Content
                align="end"
                side="bottom"
                sideOffset={6}
                className="settingsSelectMenu"
              >
                <div className="settingsSelectList" role="listbox" aria-label="默认编辑器选项">
                  {(Object.keys(editors) as Editor[]).map((editorKey) => {
                    const gesture = settingsGesture({
                      kind: "editor",
                      targetKey,
                      editor: editorKey,
                    });
                    const isSelected = activeEditor === editorKey;
                    return (
                      <button
                        key={editorKey}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        className="settingsSelectOption"
                        disabled={busy}
                        data-settings-action={gesture}
                        onClick={() => {
                          setEditorMenuOpen(false);
                          if (isSelected || !bridge.settings) return;
                          const prev = optimisticEditorState;
                          setOptimisticEditorState({ key: editorBaseline, value: editorKey });
                          void bridge
                            .settings({ kind: "editor", targetKey, editor: editorKey })
                            .catch(() => {
                              setOptimisticEditorState(prev);
                              onToast({
                                message: "保存默认编辑器失败，请检查文件权限后重试",
                                tone: "danger",
                              });
                            });
                        }}
                      >
                        <span>{editors[editorKey]}</span>
                        {isSelected && <Icon name="check" size="sm" />}
                      </button>
                    );
                  })}
                </div>
              </Popover.Content>
            </Popover.Root>
          </div>
        )}

        {bridge.system && (
          <div className="field" data-setting-id="general-browser">
            <span>
              默认网页浏览器
              <small>打开外部网页链接时优先使用的本机浏览器</small>
            </span>
            <Popover.Root open={browserMenuOpen} onOpenChange={setBrowserMenuOpen}>
              <Popover.Trigger asChild>
                <button
                  type="button"
                  role="combobox"
                  aria-expanded={browserMenuOpen}
                  aria-label="默认网页浏览器"
                  className="settingsSelectTrigger"
                  disabled={busy}
                >
                  <span>{activeBrowserLabel}</span>
                  <Icon name="chevron-down" size="xs" />
                </button>
              </Popover.Trigger>
              <Popover.Content
                align="end"
                side="bottom"
                sideOffset={6}
                className="settingsSelectMenu"
              >
                <div className="settingsSelectList" role="listbox" aria-label="网页浏览器选项">
                  {browserOptions.map((item) => {
                    const isSelected = selectedBrowser === item.value;
                    return (
                      <button
                        key={item.value || "system-default"}
                        type="button"
                        role="option"
                        aria-selected={isSelected}
                        className="settingsSelectOption"
                        disabled={busy}
                        onClick={() => {
                          setBrowserMenuOpen(false);
                          if (isSelected || !bridge.system) return;
                          const prev = selectedBrowser;
                          setSelectedBrowser(item.value);
                          void bridge.system({ kind: "browser", browserId: item.value }).then(
                            (res) => {
                              if (res.browserId !== item.value) {
                                setSelectedBrowser(prev);
                                onToast({
                                  message: "未保存，请检查该浏览器是否仍可用",
                                  tone: "danger",
                                });
                                return;
                              }
                              setBrowserInfo(res);
                            },
                            () => {
                              setSelectedBrowser(prev);
                              onToast({
                                message: "保存默认浏览器失败，请重试",
                                tone: "danger",
                              });
                            },
                          );
                        }}
                      >
                        <span>{item.label}</span>
                        {isSelected && <Icon name="check" size="sm" />}
                      </button>
                    );
                  })}
                </div>
              </Popover.Content>
            </Popover.Root>
          </div>
        )}
      </div>

      <ModeChoiceSection
        view={view}
        busy={busy}
        devRuntime={devRuntime}
        staged
        onIntent={onIntent}
      />
    </>
  );
}

export function AdvancedSettings({
  bridge,
  view,
  busy,
  devRuntime,
  onIntent,
  onReopenSetup,
  onToast,
}: {
  bridge: DesktopBridge;
  view: View;
  busy: boolean;
  devRuntime?: DevRuntimeMeta | undefined;
  onIntent: (intent: Intent) => Promise<boolean>;
  onReopenSetup: () => void;
  onToast: (toast: DailySettingsToast) => void;
}) {
  return (
    <>
      <h4>初始设置</h4>
      <div className="formGroup">
        <div className="row dailySettingsRow" data-setting-id="general-onboarding">
          <span className="dailySettingsRowText">
            <strong>初始设置向导</strong>
            <small>重新检查运行方式、系统授权、编码工具与项目文件夹</small>
          </span>
          <Button size="sm" variant="secondary" disabled={busy} onClick={onReopenSetup}>
            重新打开
          </Button>
        </div>
      </div>
      {!view.remote && (
        <SystemPermissionsSection bridge={bridge} devRuntime={devRuntime} onToast={onToast} />
      )}
      {!view.remote && (
        <LocalServiceSection
          key={`service-${view.targetKey ?? "none"}`}
          bridge={bridge}
          view={view}
          busy={busy}
          devRuntime={devRuntime}
          onIntent={onIntent}
          onToast={onToast}
        />
      )}
    </>
  );
}

function MachineAuthorizationEditor({
  machine,
  device,
  targetKey,
  assistantName,
  busy,
  onSend,
}: {
  machine: ProjectSettingsData["machine"];
  device: Device;
  targetKey: string;
  assistantName: string;
  busy: boolean;
  onSend: (action: ProjectSettingsRequest, successMessage: string) => Promise<void>;
}) {
  const [ceilingAuth, setCeilingAuth] = useState<AuthorizationLevel>(machine.localCeiling);
  const [ceilingMax, setCeilingMax] = useState<RuntimeMode>(machine.maxRuntimeMode);
  const [ceilingMind, setCeilingMind] = useState<RuntimeMode>(machine.mindMaxRuntimeMode);
  const [saveHistory, setSaveHistory] = useState(machine.saveTerminalHistory !== false);
  const [clearHistory, setClearHistory] = useState(false);
  const [allowRemoteTerminal, setAllowRemoteTerminal] = useState<boolean>(
    machine.allowRemoteTerminal,
  );

  const authCap = machine.localCeiling;
  const mindCap = minRuntimeMode(machine.mindMaxRuntimeMode, machine.maxRuntimeMode);
  const initialGrantAuth = minAuthorizationLevel(
    authCap,
    machine.effectiveAuthorizationLevel ?? "context-only",
  );
  const initialGrantMind = minRuntimeMode(
    mindCap,
    machine.effectiveMindMaxRuntimeMode ?? "approval-required",
  );
  const [grantAuth, setGrantAuth] = useState<AuthorizationLevel>(initialGrantAuth);
  const [grantMind, setGrantMind] = useState<RuntimeMode>(initialGrantMind);

  useEffect(() => {
    setCeilingAuth(machine.localCeiling);
    setCeilingMax(machine.maxRuntimeMode);
    setCeilingMind(machine.mindMaxRuntimeMode);
    setAllowRemoteTerminal(machine.allowRemoteTerminal);
    setSaveHistory(machine.saveTerminalHistory !== false);
    setClearHistory(false);
    setGrantAuth(
      minAuthorizationLevel(
        machine.localCeiling,
        machine.effectiveAuthorizationLevel ?? "context-only",
      ),
    );
    setGrantMind(
      minRuntimeMode(
        minRuntimeMode(machine.mindMaxRuntimeMode, machine.maxRuntimeMode),
        machine.effectiveMindMaxRuntimeMode ?? "approval-required",
      ),
    );
  }, [machine]);

  const historyDirty = saveHistory !== (machine.saveTerminalHistory !== false) || clearHistory;
  const ceilingDirty =
    ceilingAuth !== machine.localCeiling ||
    ceilingMax !== machine.maxRuntimeMode ||
    ceilingMind !== machine.mindMaxRuntimeMode ||
    historyDirty ||
    allowRemoteTerminal !== machine.allowRemoteTerminal;

  const grantDirty = grantAuth !== initialGrantAuth || grantMind !== initialGrantMind;

  const ceilingAction: ProjectSettingsRequest = {
    kind: "ceiling",
    machineId: machine.machineId,
    epochId: machine.epochId,
    targetKey,
    localCeiling: ceilingAuth,
    maxRuntimeMode: ceilingMax,
    mindMaxRuntimeMode: ceilingMind,
    allowRemoteTerminal,
    ...(historyDirty ? { saveTerminalHistory: saveHistory } : {}),
    ...(clearHistory && !saveHistory ? { clearTerminalHistory: true as const } : {}),
  };

  const grantAction: ProjectSettingsRequest = {
    kind: "grant",
    machineId: machine.machineId,
    epochId: machine.epochId,
    targetKey,
    authorizationLevel: grantAuth,
    mindMaxRuntimeMode: grantMind,
  };

  return (
    <>
      {device.local && (
        <div data-setting-id="permissions-ceiling">
          <h4>本机安全上限</h4>
          <div className="formGroup">
            <SettingsSelectField
              label={`${assistantName}跨设备授权上限`}
              description="远程设备与项目授权均不得超过此本机上限"
              value={ceilingAuth}
              disabled={busy}
              options={AUTHORIZATION_LEVELS.map((level) => ({
                value: level,
                label: authorizationLabels[level],
              }))}
              onValueChange={setCeilingAuth}
            />

            <SettingsSelectField
              label="本机会话最高执行权限"
              description="限制本机所有编码会话可选的最高执行权限"
              value={ceilingMax}
              disabled={busy}
              options={RUNTIME_MODES.map((mode) => ({
                value: mode,
                label: runtimeNames[mode],
              }))}
              onValueChange={setCeilingMax}
            />

            <SettingsSelectField
              label={`${assistantName}最高执行权限`}
              description={`限制由${assistantName}发起或续写会话的最高执行权限`}
              value={ceilingMind}
              disabled={busy}
              options={RUNTIME_MODES.map((mode) => ({
                value: mode,
                label: runtimeNames[mode],
              }))}
              onValueChange={setCeilingMind}
            />

            <label htmlFor="allow-remote-terminal-switch">
              <span>
                允许远程终端
                <small>关闭后将立即断开当前已连接的远程终端</small>
              </span>
              <Switch
                id="allow-remote-terminal-switch"
                aria-label="允许远程终端"
                checked={allowRemoteTerminal}
                disabled={busy}
                onCheckedChange={setAllowRemoteTerminal}
              />
            </label>

            {machine.saveTerminalHistory !== undefined && (
              <>
                <label htmlFor="terminal-history-save">
                  <span>
                    保存终端历史
                    <small>在本机保存最近的终端输出，可能包含敏感信息。关闭后停止写入磁盘。</small>
                  </span>
                  <Switch
                    id="terminal-history-save"
                    aria-label="保存终端历史"
                    checked={saveHistory}
                    disabled={busy}
                    onCheckedChange={(value) => {
                      setSaveHistory(value);
                      setClearHistory(false);
                    }}
                  />
                </label>
                {!saveHistory && (
                  <label htmlFor="terminal-history-clear">
                    <span>
                      同时删除已保存的终端历史
                      <small>保存后会删除本机所有终端的历史记录，无法撤销。</small>
                    </span>
                    <Switch
                      id="terminal-history-clear"
                      aria-label="同时删除已保存的终端历史"
                      checked={clearHistory}
                      disabled={busy}
                      onCheckedChange={setClearHistory}
                    />
                  </label>
                )}
              </>
            )}
            {ceilingDirty && (
              <div className="row dailySettingsActions">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setCeilingAuth(machine.localCeiling);
                    setCeilingMax(machine.maxRuntimeMode);
                    setCeilingMind(machine.mindMaxRuntimeMode);
                    setAllowRemoteTerminal(machine.allowRemoteTerminal);
                    setSaveHistory(machine.saveTerminalHistory !== false);
                    setClearHistory(false);
                  }}
                >
                  取消
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy}
                  data-projects-action={JSON.stringify(ceilingAction)}
                  onClick={() =>
                    void onSend(
                      ceilingAction,
                      historyDirty ? "已保存本机设置" : "已保存本机安全上限",
                    )
                  }
                >
                  {clearHistory ? "确认删除并保存" : historyDirty ? "保存设置" : "保存上限"}
                </Button>
              </div>
            )}
          </div>
        </div>
      )}

      <div data-setting-id="permissions-grant">
        <h4>设备授权（{device.local ? "本机" : device.name}）</h4>
        <div className="formGroup">
          <SettingsSelectField
            label={`${assistantName}跨设备授权`}
            description={`受本机上限约束，最高可选「${authorizationLabels[authCap]}」`}
            value={grantAuth}
            disabled={busy}
            options={AUTHORIZATION_LEVELS.map((level) => ({
              value: level,
              label: authorizationLabels[level],
              disabled: minAuthorizationLevel(level, authCap) !== level,
            }))}
            onValueChange={setGrantAuth}
          />

          <SettingsSelectField
            label={`${assistantName}执行权限`}
            description={`受本机上限约束，最高可选「${runtimeNames[mindCap]}」`}
            value={grantMind}
            disabled={busy}
            options={RUNTIME_MODES.map((mode) => ({
              value: mode,
              label: runtimeNames[mode],
              disabled: minRuntimeMode(mode, mindCap) !== mode,
            }))}
            onValueChange={setGrantMind}
          />

          {grantDirty && (
            <div className="row dailySettingsActions">
              <Button
                size="sm"
                variant="ghost"
                disabled={busy}
                onClick={() => {
                  setGrantAuth(initialGrantAuth);
                  setGrantMind(initialGrantMind);
                }}
              >
                取消
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={busy}
                data-projects-action={JSON.stringify(grantAction)}
                onClick={() => void onSend(grantAction, "已保存设备授权")}
              >
                保存授权
              </Button>
            </div>
          )}
        </div>
      </div>
    </>
  );
}

export function MachinePermissionsSection({
  bridge,
  view,
  busy,
  onToast,
}: {
  bridge: DesktopBridge;
  view: View;
  busy: boolean;
  onToast: (toast: DailySettingsToast) => void;
}) {
  const devices = view.machines ?? [];
  const [selectedMachineId, setSelectedMachineId] = useState<string | undefined>(view.machineId);
  const device =
    devices.find((d) => d.machineId === selectedMachineId) ??
    devices.find((d) => d.machineId === view.machineId) ??
    devices[0];
  const [data, setData] = useState<ProjectSettingsData | undefined>(undefined);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const loadGenRef = useRef(0);

  const targetKey = view.targetKey ?? "";
  const machineId = device?.machineId ?? view.machineId;
  const deviceOnline = device ? device.connected : view.connected;

  const load = useCallback(async () => {
    const reqId = ++loadGenRef.current;
    if (!bridge.projects || !targetKey || !machineId || !deviceOnline) {
      setData(undefined);
      setLoadFailed(false);
      setLoading(false);
      return;
    }
    setLoading(true);
    setLoadFailed(false);
    try {
      const next = await bridge.projects({ kind: "read", targetKey, machineId });
      if (reqId !== loadGenRef.current) return;
      setData(next);
      setLoadFailed(!next);
    } catch {
      if (reqId !== loadGenRef.current) return;
      setData(undefined);
      setLoadFailed(true);
    } finally {
      if (reqId === loadGenRef.current) setLoading(false);
    }
  }, [bridge, targetKey, machineId, deviceOnline]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!device || !targetKey || !bridge.projects) return null;

  const assistantName = view.assistantName || "助理";

  async function send(action: ProjectSettingsRequest, successMessage: string) {
    if (!bridge.projects) return;
    setSaving(true);
    try {
      const next = await bridge.projects(action);
      if (!next) throw Error();
      setData(next);
      setLoadFailed(false);
      onToast({ message: successMessage });
    } catch {
      onToast({ message: "操作失败，请核对设备连接和授权上限后重试", tone: "danger" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="dailyMachinePermissions">
      <DeviceTabs devices={devices} selected={device.machineId} onSelect={setSelectedMachineId} />
      {loading && !data ? (
        <div className="formGroup">
          <div className="settingsEmptyRow">正在读取设备授权配置…</div>
        </div>
      ) : !deviceOnline ? (
        <div className="formGroup">
          <div className="settingsEmptyRow">该设备当前未连接，连接后可管理授权配置</div>
        </div>
      ) : loadFailed ? (
        <div className="formGroup">
          <div className="row dailySettingsRow">
            <span className="dailySettingsRowText">
              <strong>无法读取设备授权配置</strong>
              <small>请检查设备连接后重试</small>
            </span>
            <Button size="sm" variant="secondary" disabled={loading} onClick={() => void load()}>
              重试
            </Button>
          </div>
        </div>
      ) : data ? (
        <MachineAuthorizationEditor
          key={`${data.machine.machineId}:${data.machine.epochId}`}
          machine={data.machine}
          device={device}
          targetKey={targetKey}
          assistantName={assistantName}
          busy={busy || saving}
          onSend={send}
        />
      ) : null}
    </div>
  );
}

function formatCacheSize(bytes: number) {
  if (bytes < 1024) return `${bytes} 字节`;
  if (bytes < 1024 ** 2) return `${Math.ceil(bytes / 1024)} KB`;
  const unit = bytes >= 1024 ** 3 ? "GB" : "MB";
  return `${(bytes / (unit === "GB" ? 1024 ** 3 : 1024 ** 2)).toFixed(1)} ${unit}`;
}

function HistorySettings({ bridge, view }: { bridge: DesktopBridge; view: View }) {
  const [size, setSize] = useState<number>();
  const [clearing, setClearing] = useState(false);
  const [error, setError] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const targetKey = view.targetKey;
  useEffect(() => {
    if (!targetKey || !bridge.local) return;
    let stale = false;
    setConfirm(false);
    void bridge
      .local({ kind: "cacheUsage", targetKey })
      .then((value) => {
        if (!stale) {
          setSize(value.cacheBytes);
          setError(value.cacheBytes === undefined);
        }
      })
      .catch(() => {
        if (!stale) setError(true);
      });
    return () => {
      stale = true;
    };
  }, [bridge, targetKey]);
  return (
    <div className="row dailySettingsRow">
      <span className="dailySettingsRowText">
        <strong>离线历史</strong>
        <small>
          {size !== undefined && !error && !confirm && `占用 ${formatCacheSize(size)}，`}
          {size === undefined && !error && "正在统计，"}
          {error
            ? "无法访问缓存，请检查本机文件权限"
            : confirm
              ? `将移除已下载的会话和${view.assistantName || "助理"}历史。已打开的会话可能重新缓存。`
              : "清理后保留草稿、待发消息和未确认的消息"}
        </small>
      </span>
      {confirm && (
        <Button size="sm" variant="ghost" onClick={() => setConfirm(false)}>
          取消
        </Button>
      )}
      <Button
        size="sm"
        variant={confirm ? "danger" : "secondary"}
        disabled={clearing || !size || !targetKey}
        onClick={async () => {
          if (!confirm || !targetKey) {
            setConfirm(true);
            return;
          }
          setConfirm(false);
          setClearing(true);
          try {
            setSize((await bridge.local({ kind: "clearCache", targetKey })).cacheBytes);
            setError(false);
          } catch {
            setError(true);
          } finally {
            setClearing(false);
          }
        }}
      >
        {confirm ? "确认清理" : "清理缓存"}
      </Button>
    </div>
  );
}

function HubConnections({
  view,
  bridge,
  onToast,
}: {
  view: View;
  bridge: DesktopBridge;
  onToast: (toast: DailySettingsToast) => void;
}) {
  const { data: diagnostics, status } = useDiagnostics(bridge, view);
  const reading = (value: Parameters<typeof latency>[0]) =>
    status && !value ? "—" : latency(value);
  const [selected, select] = useState<string>();
  const trigger = useRef<HTMLButtonElement | null>(null);
  function showDetails(id: string, button: HTMLButtonElement) {
    trigger.current = button;
    select(id);
  }
  const beamId = useId();
  const paired = view.machines?.filter(
    (m) => !m.local || view.localEnrolled || (m.hubPresence && m.hubPresence !== "unknown"),
  );
  if (!paired || view.hubStatus === "unpaired") return null;
  const presence = (item: Device) => item.hubPresence ?? (!item.local ? item.presence : undefined);
  return (
    <fieldset aria-label="Hub 连接图" className="hubConnections">
      <div className="hubTree" style={{ minWidth: paired.length * 112 }}>
        <button
          type="button"
          onClick={(event) => showDetails("client", event.currentTarget)}
          className="hubRoot"
          aria-haspopup="dialog"
          aria-expanded={selected === "client"}
        >
          <Icon name="server-rack" size="lg" />
          Hub · 本机客户端 {reading(diagnostics?.client)}
        </button>
        {view.assistant?.binding?.bindingId && (
          <Button
            size="sm"
            variant="ghost"
            aria-haspopup="dialog"
            aria-expanded={selected === "mind"}
            onClick={(event) => showDetails("mind", event.currentTarget)}
          >
            {view.assistantName || "助理"} · {reading(diagnostics?.mind)}
          </Button>
        )}
        <svg
          className="hubLinks"
          aria-hidden="true"
          viewBox="0 0 100 64"
          preserveAspectRatio="none"
        >
          <defs>
            <linearGradient id={beamId} x1="0" x2="0" y1="0" y2="64" gradientUnits="userSpaceOnUse">
              <stop stopColor="var(--koto-accent-text)" stopOpacity="0" />
              <stop offset="0.32" stopColor="var(--koto-accent-text)" />
              <stop offset="0.9" stopColor="var(--koto-status-online)" />
            </linearGradient>
          </defs>
          {paired.map((item, index) => {
            const x = (100 * (index + 0.5)) / paired.length;
            const d = `M50 0 C50 36 ${x} 28 ${x} 64`;
            const online = view.hubStatus === "connected" && presence(item) === "online";
            return (
              <g key={item.machineId} data-online={online}>
                <path d={d} vectorEffect="non-scaling-stroke" />
                {online && (
                  <path
                    className="hubBeam"
                    stroke={`url(#${beamId})`}
                    d={d}
                    vectorEffect="non-scaling-stroke"
                    pathLength="100"
                  />
                )}
              </g>
            );
          })}
        </svg>
        <div className="hubBranches">
          {paired.map((item) => {
            const status = view.hubStatus === "connected" ? presence(item) : undefined;
            const label =
              status === "online"
                ? "在线"
                : status === "offline"
                  ? "离线"
                  : status === "degraded"
                    ? "连接异常"
                    : status === "draining"
                      ? "正在断开"
                      : "状态未知";
            return (
              <button
                type="button"
                onClick={(event) => showDetails(item.machineId, event.currentTarget)}
                key={item.machineId}
                className="hubBranch"
                aria-haspopup="dialog"
                aria-expanded={selected === item.machineId}
                data-online={status === "online"}
              >
                <div className="hubNode">
                  <Icon name={machineIcon(item.formFactor)} size="lg" />
                </div>
                <span>{deviceLabel(item)}</span>
                <small>
                  {label} · {reading(diagnostics?.machines[item.machineId])}
                </small>
              </button>
            );
          })}
        </div>
      </div>
      <Dialog.Root
        open={!!selected}
        onOpenChange={(open) => {
          if (!open) select(undefined);
        }}
      >
        <Dialog.Content
          className="connectionDialog"
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            trigger.current?.focus({ preventScroll: true });
          }}
        >
          <div className="connectionHeading">
            <Dialog.Title>连接详情</Dialog.Title>
            <Dialog.Close asChild>
              <Button size="sm" variant="ghost" shape="square" aria-label="关闭连接详情">
                <Icon name="x" size="sm" />
              </Button>
            </Dialog.Close>
          </div>
          {status && <div role="status">{status}</div>}
          {selected && (
            <LinkDetails onToast={onToast} view={view} id={selected} data={diagnostics} />
          )}
        </Dialog.Content>
      </Dialog.Root>
    </fieldset>
  );
}

export function HubAndDevicesSettingsPanel({
  bridge,
  view,
  busy,
  devRuntime,
  onIntent,
  onToast,
}: {
  bridge: DesktopBridge;
  view: View;
  busy: boolean;
  devRuntime?: DevRuntimeMeta | undefined;
  onIntent: (intent: Intent) => Promise<boolean>;
  onToast: (toast: DailySettingsToast) => void;
}) {
  const [pending, setPending] = useState(false);
  const [confirmAction, setConfirmAction] = useState<"unpair" | "enrollLocal" | null>(null);
  const [pairLink, setPairLink] = useState("");
  const [pairInvalid, setPairInvalid] = useState(false);
  const [editingMachineId, setEditingMachineId] = useState<string | null>(null);
  const [nameDraft, setNameDraft] = useState("");
  const [optimisticName, setOptimisticName] = useState<{
    machineId: string;
    baseline: string;
    name: string;
  } | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const renameCommittedRef = useRef(false);
  const status: HubStatus = view.hubStatus ?? "unpaired";
  const targetKey = view.targetKey ?? "";
  const devices = view.machines ?? [];

  useEffect(() => {
    if (!editingMachineId) return;
    const input = renameInputRef.current;
    if (!input) return;
    input.focus({ preventScroll: true });
    input.select();
  }, [editingMachineId]);

  function localDeviceBaseName(item: Device) {
    const raw = item.name.trim();
    return !raw || raw === item.machineId ? "本机" : raw;
  }

  function startRename(item: Device, currentDisplayName: string) {
    renameCommittedRef.current = false;
    setNameDraft(currentDisplayName);
    setEditingMachineId(item.machineId);
  }

  function cancelRename() {
    renameCommittedRef.current = true;
    setEditingMachineId(null);
  }

  async function commitRename(item: Device, serverBaseline: string) {
    if (renameCommittedRef.current) return;
    renameCommittedRef.current = true;
    setEditingMachineId(null);
    const trimmed = nameDraft.trim();
    if (!trimmed || trimmed === serverBaseline) return;
    if (!bridge.projects || !targetKey) return;
    setOptimisticName({ machineId: item.machineId, baseline: serverBaseline, name: trimmed });
    try {
      await bridge.projects({
        targetKey,
        machineId: item.machineId,
        kind: "renameMachine",
        name: trimmed,
      });
    } catch {
      setOptimisticName(null);
      onToast({ message: "修改设备名称失败，请检查本机服务连接后重试", tone: "danger" });
    }
  }

  async function verifyAndPair() {
    const trimmed = pairLink.trim();
    if (!trimmed) {
      setPairInvalid(true);
      return;
    }
    try {
      const parsed = parseKotoUri(trimmed);
      if (parsed.kind !== "enroll" || parsed.role !== "client") {
        throw Error("invalid_enroll_uri");
      }
    } catch {
      setPairInvalid(true);
      return;
    }
    setPairInvalid(false);
    setPending(true);
    try {
      try {
        await copyText(trimmed);
      } catch {
        onToast({ message: copyFailure, tone: "danger" });
        return;
      }
      const ok = await onIntent({ kind: "pair" });
      if (ok) setPairLink("");
    } finally {
      setPending(false);
    }
  }

  const confirmCopy = useCopyFeedback();
  async function runHubProjectAction(action: ProjectSettingsRequest, successMessage?: string) {
    if (!bridge.projects) return;
    setPending(true);
    try {
      const projects = bridge.projects;
      if (action.kind === "copyLink") {
        if (!(await confirmCopy(() => projects(action)))) return;
      } else await projects(action);
      setConfirmAction(null);
      if (successMessage) onToast({ message: successMessage });
    } catch {
      onToast({ message: "操作失败，请检查网络连接后重试", tone: "danger" });
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="dailyServicePanel" data-settings-service="true">
      <h3>服务连接</h3>

      <h4>Hub 与多机</h4>
      <div className="formGroup" data-setting-id="service-address">
        <HubConnections onToast={onToast} view={view} bridge={bridge} />
        <div className="row dailySettingsStack">
          <span className="dailySettingsRowText">
            <strong>{HUB_STATUS_LABELS[status]}</strong>
            <small>
              {devRuntime && (status === "unpaired" || status === "reconnect")
                ? "当前为隔离开发实例，已暂停 Hub 配对校验以保护日常实例数据"
                : HUB_STATUS_DESC[status]}
            </small>
          </span>
          {(status === "unpaired" || status === "reconnect") && (
            <>
              <div className="dailyHubPairRow">
                <Input
                  aria-label="客户端配对链接"
                  placeholder="粘贴一次性客户端配对链接（koto://enroll?...）"
                  value={pairLink}
                  invalid={pairInvalid}
                  disabled={busy || pending || Boolean(devRuntime)}
                  onChange={(e) => {
                    setPairLink(e.target.value);
                    if (pairInvalid) setPairInvalid(false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !devRuntime && !busy && !pending && pairLink.trim()) {
                      e.preventDefault();
                      void verifyAndPair();
                    }
                  }}
                />
                <Button
                  size="md"
                  variant="primary"
                  disabled={busy || pending || Boolean(devRuntime) || !pairLink.trim()}
                  onClick={() => void verifyAndPair()}
                >
                  {status === "reconnect" ? "重新校验" : "校验配对"}
                </Button>
              </div>
              {pairInvalid && <small role="alert">请粘贴有效的一次性客户端配对链接</small>}
            </>
          )}
          {status !== "unpaired" && status !== "reconnect" && (
            <div className="dailySettingsActions">
              {status === "offline" && (
                <Button
                  size="sm"
                  variant="primary"
                  disabled={busy || pending}
                  onClick={() => void onIntent({ kind: "reconnectHub" })}
                >
                  重连 Hub
                </Button>
              )}
              {status === "connected" && targetKey && bridge.projects && (
                <>
                  <Button
                    size="sm"
                    variant="accent"
                    disabled={busy || pending}
                    data-projects-action={JSON.stringify({ targetKey, kind: "copyLink" })}
                    onClick={() => void runHubProjectAction({ targetKey, kind: "copyLink" })}
                  >
                    <Icon name="copy" />
                    复制配对链接
                  </Button>
                  <small>一次性链接，10 分钟内有效</small>
                  {!view.localEnrolled &&
                    devices.some((m) => m.local && m.connected) &&
                    (confirmAction === "enrollLocal" ? (
                      <>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={pending}
                          onClick={() => setConfirmAction(null)}
                        >
                          取消
                        </Button>
                        <Button
                          size="sm"
                          variant="primary"
                          disabled={busy || pending}
                          data-projects-action={JSON.stringify({ targetKey, kind: "enrollLocal" })}
                          onClick={() =>
                            void runHubProjectAction(
                              { targetKey, kind: "enrollLocal" },
                              "本机已完成配对",
                            )
                          }
                        >
                          确认配对
                        </Button>
                      </>
                    ) : (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy || pending}
                        onClick={() => setConfirmAction("enrollLocal")}
                      >
                        配对本机
                      </Button>
                    ))}
                </>
              )}
              {targetKey &&
                bridge.projects &&
                (confirmAction === "unpair" ? (
                  <>
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={pending}
                      onClick={() => setConfirmAction(null)}
                    >
                      取消
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={busy || pending}
                      data-projects-action={JSON.stringify({ targetKey, kind: "unpair" })}
                      onClick={() =>
                        void runHubProjectAction(
                          { targetKey, kind: "unpair" },
                          "已解除配对，本机项目和离线草稿已保留",
                        )
                      }
                    >
                      确认解除
                    </Button>
                  </>
                ) : (
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy || pending}
                    onClick={() => setConfirmAction("unpair")}
                  >
                    解除配对
                  </Button>
                ))}
            </div>
          )}
          {status === "reconnect" && targetKey && bridge.projects && (
            <div className="dailySettingsActions">
              {confirmAction === "unpair" ? (
                <>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={pending}
                    onClick={() => setConfirmAction(null)}
                  >
                    取消
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={busy || pending}
                    data-projects-action={JSON.stringify({ targetKey, kind: "unpair" })}
                    onClick={() =>
                      void runHubProjectAction(
                        { targetKey, kind: "unpair" },
                        "已解除配对，本机项目和离线草稿已保留",
                      )
                    }
                  >
                    确认解除
                  </Button>
                </>
              ) : (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy || pending}
                  onClick={() => setConfirmAction("unpair")}
                >
                  解除配对
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      <details className="serviceDeviceList" open={view.hubStatus === "unpaired" || undefined}>
        <summary className="dailyNumeric">设备列表（{devices.length}）</summary>
        <div className="formGroup" data-setting-id="devices-list">
          {devices.length === 0 ? (
            <div className="settingsEmptyRow">尚未发现可用设备，请连接本机后台服务或配对 Hub</div>
          ) : (
            devices.map((item) => {
              const duplicateName =
                !item.local &&
                devices.filter((other) => !other.local && other.name === item.name).length > 1;
              const serverName = item.local ? localDeviceBaseName(item) : deviceLabel(item);
              const displayName =
                item.local &&
                optimisticName &&
                optimisticName.machineId === item.machineId &&
                optimisticName.baseline === serverName
                  ? optimisticName.name
                  : serverName;
              const isEditing = item.local && editingMachineId === item.machineId;
              const canRename = Boolean(
                item.local && item.connected && targetKey && bridge.projects && !busy,
              );
              return (
                <div key={item.machineId} className="row dailySettingsRow">
                  <span className="dailySettingsRowText">
                    <strong className="dailyDeviceNameRow">
                      <Icon name={machineIcon(item.formFactor)} size="sm" />
                      {isEditing ? (
                        <input
                          ref={renameInputRef}
                          type="text"
                          className="dailyDeviceNameInput"
                          aria-label="本机设备名称"
                          data-projects-action={JSON.stringify({
                            targetKey,
                            machineId: item.machineId,
                            kind: "renameMachine",
                            name: nameDraft.trim(),
                          })}
                          value={nameDraft}
                          maxLength={256}
                          size={Math.max(1, nameDraft.length)}
                          onChange={(e) => setNameDraft(e.target.value)}
                          onBlur={() => void commitRename(item, serverName)}
                          onKeyDown={(e) => {
                            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                            if (e.key === "Enter") {
                              e.preventDefault();
                              void commitRename(item, serverName);
                            } else if (e.key === "Escape") {
                              e.preventDefault();
                              e.stopPropagation();
                              cancelRename();
                            }
                          }}
                        />
                      ) : (
                        <span className="dailyDeviceNameText">
                          {displayName}
                          {duplicateName ? `（${item.machineId.slice(0, 8)}）` : ""}
                        </span>
                      )}
                      {item.local &&
                        (isEditing || !canRename ? (
                          <span className="dailyDeviceLocalTag is-static">
                            <span className="dailyDeviceLocalTagLabel">本机</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="dailyDeviceLocalTag"
                            aria-label="编辑本机名称"
                            title="编辑本机名称"
                            onClick={() => startRename(item, displayName)}
                          >
                            <span className="dailyDeviceLocalTagLabel">本机</span>
                            <span className="dailyDeviceLocalTagIcon" aria-hidden="true">
                              <Icon name="pencil" size="sm" />
                            </span>
                          </button>
                        ))}
                    </strong>
                    <small>
                      {item.connected
                        ? "已连接"
                        : item.presence === "online"
                          ? "在线，暂时无法访问"
                          : item.presence === "offline"
                            ? "离线"
                            : "暂时无法访问"}
                    </small>
                  </span>
                </div>
              );
            })
          )}
        </div>
      </details>
      <h4>高级</h4>
      <div className="formGroup">
        <HistorySettings key={view.targetKey} view={view} bridge={bridge} />
      </div>
    </div>
  );
}

function buildShortcutGroups(assistantName: string): readonly {
  readonly title: string;
  readonly items: readonly {
    readonly id: string;
    readonly label: string;
    readonly desc: string;
    readonly keys: readonly string[];
  }[];
}[] {
  return [
    {
      title: "会话与窗口",
      items: [
        {
          id: "shortcut-assistant",
          label: `切换到${assistantName}会话`,
          desc: `直达跨设备${assistantName}会话`,
          keys: ["⌘", "1"],
        },
        {
          id: "shortcut-kanban",
          label: "切换全屏任务看板",
          desc: "在三列任务看板中筛选和管理任务",
          keys: ["⇧", "⌘", "K"],
        },
        {
          id: "shortcut-new-session",
          label: "新建会话",
          desc: "在当前项目发起新会话",
          keys: ["⌘", "N"],
        },
        {
          id: "shortcut-search",
          label: "搜索会话",
          desc: "按标题或项目快速切换会话",
          keys: ["⌘", "K"],
        },
        {
          id: "shortcut-settings",
          label: "打开设置",
          desc: "打开应用与本机服务设置",
          keys: ["⌘", ","],
        },
        {
          id: "shortcut-info",
          label: "项目与会话信息",
          desc: "展开或收起右侧会话信息面板",
          keys: ["⌘", "I"],
        },
        {
          id: "shortcut-refresh",
          label: "刷新工作台",
          desc: "重新同步项目、会话与工具状态",
          keys: ["⌘", "R"],
        },
      ],
    },
    {
      title: "编码工作台",
      items: [
        {
          id: "shortcut-files",
          label: "打开文件视图",
          desc: "在右侧工作台浏览或检索项目文件",
          keys: ["⇧", "⌘", "E"],
        },
        {
          id: "shortcut-diff",
          label: "打开变更审阅",
          desc: "查看未提交更改与分支差异",
          keys: ["⇧", "⌘", "D"],
        },
        {
          id: "shortcut-terminal",
          label: "打开终端",
          desc: "聚焦或切换当前会话的终端页签",
          keys: ["⌘", "J"],
        },
        {
          id: "shortcut-esc",
          label: "关闭浮层 / 收起工作台",
          desc: "终端聚焦与中文组词期间不触发",
          keys: ["Esc"],
        },
      ],
    },
  ];
}

export function ShortcutsSettingsPanel({
  sendShortcut,
  assistantName = "助理",
  onChangeSendShortcut,
}: {
  sendShortcut: "Enter 发送" | "⌘/Ctrl+Enter 发送";
  assistantName?: string | undefined;
  onChangeSendShortcut: (next: "Enter 发送" | "⌘/Ctrl+Enter 发送") => void;
}) {
  const shortcutGroups = buildShortcutGroups(assistantName.trim() || "助理");
  return (
    <div className="dailyShortcutsPanel" data-settings-shortcuts="true">
      <h3>快捷键</h3>
      <h4>消息发送</h4>
      <div className="formGroup">
        <SettingsSelectField
          settingId="shortcut-send"
          label="发送快捷键"
          description="中文输入法组词回车不会误发"
          value={sendShortcut}
          options={[
            { value: "Enter 发送", label: "Enter 发送" },
            { value: "⌘/Ctrl+Enter 发送", label: "⌘/Ctrl+Enter 发送" },
          ]}
          onValueChange={onChangeSendShortcut}
        />
      </div>

      {shortcutGroups.map((group) => (
        <div key={group.title}>
          <h4>{group.title}</h4>
          <div className="formGroup">
            {group.items.map((item) => (
              <div key={item.id} className="row dailySettingsRow" data-setting-id={item.id}>
                <span className="dailySettingsRowText">
                  <strong>{item.label}</strong>
                  <small>{item.desc}</small>
                </span>
                <span className="shortcutKeycaps">
                  {item.keys.map((k) => (
                    <kbd key={k} className="shortcutKeycap">
                      {k}
                    </kbd>
                  ))}
                </span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
