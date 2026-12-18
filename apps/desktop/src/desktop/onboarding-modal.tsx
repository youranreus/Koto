import { Button, Dialog, Icon } from "@koto/design";
import type { HarnessId } from "@koto/protocol";
import { useEffect, useRef, useState } from "react";
import type { DesktopBridge, Intent, View } from "../access.ts";
import { HARNESS_ORDER, HarnessMark, toolForHarnessId } from "../design/harness-meta.tsx";
import { settingsGesture } from "../settings-access.ts";
import type { SystemIntent } from "../system-types.ts";
import {
  type DailySettingsToast,
  LocalServiceSection,
  ModeChoiceSection,
  SystemPermissionsSection,
} from "./daily-settings-panels.tsx";
import type { DevRuntimeMeta } from "./runtime.ts";

const TERMINAL_ACTIONS: Record<
  HarnessId,
  readonly {
    readonly intent: Extract<SystemIntent, { kind: "terminal" }>;
    readonly label: string;
  }[]
> = {
  codex: [
    { intent: { kind: "terminal", harness: "codex", action: "install" }, label: "安装" },
    { intent: { kind: "terminal", harness: "codex", action: "login" }, label: "登录" },
  ],
  claude: [
    { intent: { kind: "terminal", harness: "claude", action: "install" }, label: "安装" },
    { intent: { kind: "terminal", harness: "claude", action: "login" }, label: "登录" },
  ],
  antigravity: [
    { intent: { kind: "terminal", harness: "antigravity", action: "check" }, label: "检查版本" },
    { intent: { kind: "terminal", harness: "antigravity", action: "login" }, label: "登录" },
  ],
  acp: [{ intent: { kind: "terminal", harness: "acp", action: "start" }, label: "启动" }],
};

export function OnboardingModal({
  bridge,
  view,
  busy,
  firstRun,
  nativePanelOpen,
  devRuntime,
  onIntent,
  onProbe,
  onRunTerminalAction,
  onClose,
  onToast,
}: {
  bridge: DesktopBridge;
  view: View;
  busy: boolean;
  firstRun: boolean;
  nativePanelOpen: boolean;
  devRuntime?: DevRuntimeMeta | undefined;
  onIntent: (intent: Intent) => Promise<boolean>;
  onProbe: () => Promise<boolean>;
  onRunTerminalAction?: ((intent: Extract<SystemIntent, { kind: "terminal" }>) => void) | undefined;
  onClose: () => Promise<void>;
  onToast: (toast: DailySettingsToast) => void;
}) {
  const [step, setStep] = useState(0);
  const [probing, setProbing] = useState(false);
  const [closing, setClosing] = useState(false);
  const composingRef = useRef(false);
  const openerRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const start = () => {
      composingRef.current = true;
    };
    const end = () => {
      composingRef.current = false;
    };
    document.addEventListener("compositionstart", start, true);
    document.addEventListener("compositionend", end, true);
    document.addEventListener("blur", end, true);
    return () => {
      document.removeEventListener("compositionstart", start, true);
      document.removeEventListener("compositionend", end, true);
      document.removeEventListener("blur", end, true);
    };
  }, []);

  async function handleDismiss() {
    if (busy || closing || nativePanelOpen || composingRef.current) return;
    setClosing(true);
    try {
      await onClose();
    } finally {
      setClosing(false);
    }
  }

  const orderedHarnesses = view.harnesses
    .filter((h) => h.id !== "acp")
    .sort((a, b) => {
      const ai = HARNESS_ORDER.indexOf(a.id as (typeof HARNESS_ORDER)[number]);
      const bi = HARNESS_ORDER.indexOf(b.id as (typeof HARNESS_ORDER)[number]);
      return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
    });

  const targetKey = view.targetKey ?? "";
  const probeGesture = targetKey ? settingsGesture({ kind: "probe", targetKey }) : undefined;
  const hubStatus = view.hubStatus ?? "unpaired";

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) void handleDismiss();
      }}
    >
      <Dialog.Content
        className="sheet onboardingSheet"
        data-onboarding-modal="true"
        dismissOnOutside={false}
        onOpenAutoFocus={() => {
          openerRef.current =
            document.activeElement instanceof HTMLElement ? document.activeElement : null;
        }}
        onCloseAutoFocus={(event) => {
          if (!openerRef.current?.isConnected) return;
          event.preventDefault();
          openerRef.current.focus({ preventScroll: true });
        }}
        onEscapeKeyDown={(event) => {
          if (nativePanelOpen || composingRef.current || event.isComposing || busy || closing) {
            event.preventDefault();
          }
        }}
      >
        <header className="onboardingHeader">
          <div className="onboardingHeaderTitle">
            <Dialog.Title>初始设置</Dialog.Title>
            <Dialog.Description className="onboardingSubtitle">
              第 {step + 1} 步，共 3 步 · 随时可在「设置 → 常规」中重新打开
            </Dialog.Description>
          </div>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || closing}
            onClick={() => void handleDismiss()}
          >
            {firstRun ? "跳过" : "关闭"}
          </Button>
        </header>

        <div className="onboardingStepper" aria-hidden="true">
          {["本机服务", "系统与工具", "项目与多机"].map((label, idx) => (
            <div
              key={label}
              className={`onboardingStepPill${idx === step ? " isCurrent" : idx < step ? " isDone" : ""}`}
            >
              <span className="onboardingStepIndex">{idx + 1}</span>
              <span>{label}</span>
            </div>
          ))}
        </div>

        <div className="onboardingBody koto-scroll-area">
          {step === 0 && (
            <div className="onboardingStepContent">
              <ModeChoiceSection
                view={view}
                busy={busy}
                devRuntime={devRuntime}
                staged={false}
                onIntent={onIntent}
              />
              {!view.remote && (
                <LocalServiceSection
                  key={`setup-service-${view.targetKey ?? "none"}`}
                  bridge={bridge}
                  view={view}
                  busy={busy}
                  devRuntime={devRuntime}
                  setup
                  onIntent={onIntent}
                  onToast={onToast}
                />
              )}
            </div>
          )}

          {step === 1 && (
            <div className="onboardingStepContent">
              {!view.remote && (
                <SystemPermissionsSection bridge={bridge} compact onToast={onToast} />
              )}
              <div>
                <div className="dailySettingsSectionHead">
                  <h4>编码工具</h4>
                  <Button
                    size="sm"
                    variant="secondary"
                    data-settings-action={probeGesture}
                    disabled={busy || probing || !view.connected || !targetKey}
                    onClick={async () => {
                      setProbing(true);
                      try {
                        const ok = await onProbe();
                        onToast(
                          ok
                            ? { message: "已重新检查编码工具状态" }
                            : {
                                message: "暂时无法检查编码工具状态，请确认已安装并登录后重试。",
                                tone: "danger",
                              },
                        );
                      } finally {
                        setProbing(false);
                      }
                    }}
                  >
                    重新探测
                  </Button>
                </div>
                <div className="formGroup">
                  {orderedHarnesses.length === 0 ? (
                    <div className="settingsEmptyRow">
                      {view.connected
                        ? "未检测到编码工具，可点击上方「重新探测」"
                        : "连接本机后台服务后将自动检测可用编码工具"}
                    </div>
                  ) : (
                    orderedHarnesses.map((h) => {
                      const harnessId = h.id as HarnessId;
                      const actions = TERMINAL_ACTIONS[harnessId] ?? [];
                      return (
                        <div key={h.id} className="row dailySettingsRow">
                          <span className="dailySettingsRowText">
                            <strong className="onboardingHarnessTitle">
                              <HarnessMark tool={toolForHarnessId(h.id)} size={16} decorative />
                              <span>{h.name}</span>
                              <small>{h.unavailable ?? "可用"}</small>
                            </strong>
                            {h.unavailable && h.installHint && <small>{h.installHint}</small>}
                          </span>
                          {onRunTerminalAction && actions.length > 0 && (
                            <div className="dailySettingsActions">
                              {actions.map((item) => (
                                <Button
                                  key={item.intent.action}
                                  size="sm"
                                  variant="ghost"
                                  disabled={busy}
                                  onClick={() => onRunTerminalAction(item.intent)}
                                >
                                  {item.label}
                                </Button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="onboardingStepContent">
              {!view.remote && (
                <div>
                  <h4>项目文件夹</h4>
                  <div className="formGroup">
                    <div className="row dailySettingsRow">
                      <span className="dailySettingsRowText">
                        <strong>
                          {view.projects.length > 0
                            ? `已添加 ${view.projects.length} 个项目`
                            : "尚未添加项目"}
                        </strong>
                        <small>添加本地代码仓库或工作目录后即可发起编码会话</small>
                      </span>
                      <Button
                        size="sm"
                        variant="primary"
                        disabled={busy || !view.connected}
                        onClick={() => void onIntent({ kind: "pick" })}
                      >
                        <Icon name="folder-plus" size="xs" />
                        添加项目文件夹
                      </Button>
                    </div>
                    {view.projects.slice(0, 5).map((p) => (
                      <div key={p.id} className="row dailySettingsRow">
                        <span className="dailySettingsRowText">
                          <strong>{p.name}</strong>
                          <small className="aboutMono" title={p.path}>
                            {p.path}
                          </small>
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <h4>Hub 与多机（可选）</h4>
                <div className="formGroup">
                  <div className="row dailySettingsRow">
                    <span className="dailySettingsRowText">
                      <strong>
                        {hubStatus === "connected"
                          ? "已连接 Hub"
                          : hubStatus === "offline"
                            ? "Hub 已断开"
                            : "未连接 Hub 时本机工作台仍可独立使用"}
                      </strong>
                      <small>
                        {devRuntime
                          ? "隔离开发模式未启用 Hub 配对，以保护日常实例"
                          : "如需跨设备协作，请复制客户端配对链接后点击右侧按钮"}
                      </small>
                    </span>
                    {!devRuntime && (hubStatus === "unpaired" || hubStatus === "reconnect") && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => void onIntent({ kind: "pair" })}
                      >
                        粘贴配对链接
                      </Button>
                    )}
                    {!devRuntime && hubStatus === "offline" && (
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => void onIntent({ kind: "reconnectHub" })}
                      >
                        重连 Hub
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        <footer className="onboardingFooter">
          <div className="onboardingFooterLeft">
            {step > 0 && (
              <Button
                size="sm"
                variant="secondary"
                disabled={busy || closing}
                onClick={() => setStep(step - 1)}
              >
                上一步
              </Button>
            )}
          </div>
          <div className="onboardingFooterRight">
            {step < 2 ? (
              <Button
                size="sm"
                variant="primary"
                disabled={busy || closing}
                onClick={() => setStep(step + 1)}
              >
                下一步
              </Button>
            ) : (
              <Button
                size="sm"
                variant="primary"
                disabled={busy || closing}
                onClick={() => void handleDismiss()}
              >
                完成
              </Button>
            )}
          </div>
        </footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}
