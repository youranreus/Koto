import { Button, Dialog, Icon, Input, Switch } from "@koto/design";
import { type HarnessConfigPatch, type HarnessId, parseKotoUri } from "@koto/protocol";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import mascotWatermarkImg from "../../../../apple/Packages/KotoDesign/Sources/KotoDesign/Resources/onboarding-mascot.png";
import appIcon from "../../assets/app-icon/icon-256.png";
import type { DesktopBridge, Intent, Snapshot, View } from "../access.ts";
import { copyFailure, copyText } from "../clipboard.ts";
import { HARNESS_ORDER, HarnessMark, toolForHarnessId } from "../design/harness-meta.tsx";
import { machineIcon } from "../design/machine-icon.ts";
import type { ServiceReport } from "../service-settings.ts";
import { settingsGesture } from "../settings-access.ts";
import type { SystemIntent } from "../system-types.ts";
import type { DailySettingsToast } from "./daily-settings-panels.tsx";
import type { DevRuntimeMeta } from "./runtime.ts";
import { HARNESS_TERMINAL_ACTIONS } from "./system-controller.ts";

type OnboardingMode = "local" | "remote";
type OnboardingStep = "welcome" | "permissions" | "harnesses" | "ready" | "remoteHub";

const LOCAL_STEPS: readonly { readonly id: OnboardingStep; readonly label: string }[] = [
  { id: "welcome", label: "欢迎" },
  { id: "permissions", label: "环境与权限" },
  { id: "harnesses", label: "智能体探测" },
  { id: "ready", label: "项目与多机" },
];

const REMOTE_STEPS: readonly { readonly id: OnboardingStep; readonly label: string }[] = [
  { id: "welcome", label: "欢迎" },
  { id: "remoteHub", label: "连接 Hub" },
];

function localizeHarnessSubtitle(
  harnessId: string,
  status: string | undefined,
  statusMessage: string | undefined,
  defaultModel: string | undefined,
  isReady: boolean,
  authSource?: string | undefined,
): string {
  if (isReady) {
    if (harnessId === "cursor" && authSource === "api_key") {
      return defaultModel
        ? `默认模型：${defaultModel} · 通过 CURSOR_API_KEY 认证`
        : "已就绪 · 通过 CURSOR_API_KEY 认证";
    }
    return defaultModel ? `默认模型：${defaultModel}` : "已就绪";
  }
  if (status === "not_authenticated") {
    return harnessId === "cursor"
      ? "请先登录 Grok Build 或配置 API Key，完成后点击右侧重试"
      : "请先登录，完成后点击右侧重试";
  }
  if (status === "not_installed") {
    return "未检测到已安装的命令行工具，安装后可点击右侧重新探测";
  }
  if (!statusMessage) {
    return "探测异常，请检查本机环境后点击右侧重试";
  }
  if (/not found|ENOENT|cannot find/i.test(statusMessage)) {
    return "未检测到已安装的命令行工具，安装后可点击右侧重新探测";
  }
  if (/timed out|timeout/i.test(statusMessage)) {
    return "探测超时，请稍后点击右侧重试";
  }
  if (/[\u4e00-\u9fff]/.test(statusMessage)) {
    return statusMessage;
  }
  return "探测异常，请检查命令行环境后点击右侧重试";
}

function projectMonogram(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "K";
  return Array.from(trimmed)[0]?.toUpperCase() ?? "K";
}

export function OnboardingModal({
  bridge,
  view,
  busy,
  firstRun,
  nativePanelOpen,
  devRuntime,
  onIntent,
  onProbe,
  onSaveTool,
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
  onSaveTool?: ((patch: HarnessConfigPatch) => Promise<boolean>) | undefined;
  onRunTerminalAction?: ((intent: Extract<SystemIntent, { kind: "terminal" }>) => void) | undefined;
  onClose: () => Promise<void>;
  onToast: (toast: DailySettingsToast) => void;
}) {
  const reducedMotion = useReducedMotion();
  const [mode, setMode] = useState<OnboardingMode>(() => (view.remote ? "remote" : "local"));
  const [step, setStep] = useState<OnboardingStep>("welcome");
  const [direction, setDirection] = useState<1 | -1>(1);
  const [closing, setClosing] = useState(false);

  const navigateStep = useCallback((nextStep: OnboardingStep, dir: 1 | -1) => {
    setDirection(dir);
    setStep(nextStep);
  }, []);
  const [probingAll, setProbingAll] = useState(false);
  const [probingHarnessId, setProbingHarnessId] = useState<string | null>(null);
  const [showOptionalHub, setShowOptionalHub] = useState(false);
  const [pairLink, setPairLink] = useState("");
  const [pairInvalid, setPairInvalid] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [permissions, setPermissions] = useState<Snapshot | null | undefined>(undefined);
  const [serviceReport, setServiceReport] = useState<ServiceReport | undefined>(undefined);
  const [togglingHarnessId, setTogglingHarnessId] = useState<string | null>(null);
  const [cursorLogin, setCursorLogin] = useState<{ loginId: string } | undefined>(undefined);
  const [cursorAuthBusy, setCursorAuthBusy] = useState(false);

  const cursorPollInflightRef = useRef(false);
  useEffect(() => {
    if (!cursorLogin || !bridge.settings || !view.targetKey || !view.connected) return;
    let active = true;
    const poll = async () => {
      if (!active || cursorPollInflightRef.current || !bridge.settings || !view.targetKey) return;
      cursorPollInflightRef.current = true;
      try {
        const res = await bridge.settings({
          kind: "harnessAuth",
          targetKey: view.targetKey,
          action: "poll",
          harnessId: "cursor",
          loginId: cursorLogin.loginId,
        });
        if (!active || !res || !("authPoll" in res)) return;
        if (res.authPoll.status === "completed") {
          setCursorLogin(undefined);
          onToast({ message: "已登录 Grok Build" });
          void onProbe();
        } else if (res.authPoll.status === "failed") {
          setCursorLogin(undefined);
          onToast({ message: "Grok Build 登录失败，请重试", tone: "danger" });
        } else if (res.authPoll.status === "cancelled") {
          setCursorLogin(undefined);
          onToast({ message: "已取消登录" });
        }
      } catch {
        // Keep polling while browser login is pending.
      } finally {
        cursorPollInflightRef.current = false;
      }
    };
    const timer = window.setInterval(() => {
      void poll();
    }, 1500);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [cursorLogin, bridge, view.targetKey, view.connected, onProbe, onToast]);

  const composingRef = useRef(false);
  const openerRef = useRef<HTMLElement | null>(null);
  const permGenRef = useRef(0);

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

  const refreshPermissions = useCallback(() => {
    const req = ++permGenRef.current;
    void bridge.readStatus().then(
      (res) => {
        if (req === permGenRef.current) setPermissions(res);
      },
      () => {
        if (req === permGenRef.current) setPermissions(null);
      },
    );
  }, [bridge]);

  const inspectService = useCallback(() => {
    if (devRuntime || !bridge.settings || !view.targetKey) return;
    void bridge.settings({ kind: "service", action: "inspect", targetKey: view.targetKey }).then(
      (res) => {
        if ("service" in res) setServiceReport(res.service);
      },
      () => {
        // Ignore unavailable/unfocused inspect
      },
    );
  }, [bridge, devRuntime, view.targetKey]);

  useEffect(() => {
    refreshPermissions();
  }, [refreshPermissions]);

  useEffect(() => {
    if (step !== "permissions") return;
    refreshPermissions();
    inspectService();
    const onFocus = () => {
      refreshPermissions();
      inspectService();
    };
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
    };
  }, [step, refreshPermissions, inspectService]);

  const triggerInitialProbe = useCallback(() => {
    if (!view.connected || probingAll) return;
    setProbingAll(true);
    void onProbe()
      .then((ok) => {
        if (!ok) {
          onToast({
            message: "暂时无法完成探测，可在对应智能体卡片上点击重试。",
            tone: "danger",
          });
        }
      })
      .finally(() => setProbingAll(false));
  }, [view.connected, probingAll, onProbe, onToast]);

  async function handleDismiss() {
    if (busy || closing || nativePanelOpen || composingRef.current) return;
    setClosing(true);
    try {
      await onClose();
    } finally {
      setClosing(false);
    }
  }

  async function beginFlow() {
    if (busy || closing) return;
    if (mode === "remote") {
      if (!devRuntime && view.mode !== "remote") {
        await onIntent({ kind: "mode", mode: "remote" });
      }
      navigateStep("remoteHub", 1);
      return;
    }
    if (!devRuntime && view.mode === "remote") {
      await onIntent({ kind: "mode", mode: "embedded" });
    }
    navigateStep("permissions", 1);
  }

  function goBack() {
    if (step === "permissions" || step === "remoteHub") navigateStep("welcome", -1);
    else if (step === "harnesses") navigateStep("permissions", -1);
    else if (step === "ready") navigateStep("harnesses", -1);
  }

  const orderedHarnesses = useMemo(
    () =>
      view.harnesses
        .filter((h) => h.id !== "acp")
        .sort((a, b) => {
          const ai = HARNESS_ORDER.indexOf(a.id as (typeof HARNESS_ORDER)[number]);
          const bi = HARNESS_ORDER.indexOf(b.id as (typeof HARNESS_ORDER)[number]);
          return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
        }),
    [view.harnesses],
  );

  const readyEnabledCount = orderedHarnesses.filter(
    (h) => h.enabled !== false && !h.unavailable && h.models.length > 0,
  ).length;

  const steps = mode === "remote" ? REMOTE_STEPS : LOCAL_STEPS;
  const currentStepIndex = Math.max(
    0,
    steps.findIndex((s) => s.id === step),
  );
  const assistantName = view.assistantName || "助理";
  const targetKey = view.targetKey ?? "";
  const probeGesture = targetKey ? settingsGesture({ kind: "probe", targetKey }) : undefined;
  const hubStatus = view.hubStatus ?? "unpaired";
  const hubConfigured = hubStatus === "connected";

  const serviceStatus = serviceReport?.registration ?? permissions?.service;
  const permissionsChecking = permissions === undefined;
  const diskGranted = permissions?.disk === "granted";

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
    setPairing(true);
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
      setPairing(false);
    }
  }

  function openPrivacyPane(pane: "disk") {
    if (!bridge.system) return;
    void bridge.system({ kind: "privacy", pane }).then(
      (res) => {
        refreshPermissions();
        if (res.message) onToast({ message: res.message, tone: "danger" });
      },
      () => {
        refreshPermissions();
        onToast({ message: "无法打开系统设置，请手动前往系统设置检查权限", tone: "danger" });
      },
    );
  }

  const localServiceTitle =
    serviceStatus === "requiresApproval"
      ? "本机后台服务（需系统批准）"
      : serviceReport?.message?.includes("应用程序")
        ? "将 Koto 移入「应用程序」"
        : "本机后台服务";

  const localServiceDescription = devRuntime
    ? `当前为隔离开发实例（${devRuntime.instance}），与日常后台服务和数据完全隔离。`
    : view.connected
      ? `退出窗口后仍在后台保持在线，不中断活跃会话、iOS 端与${assistantName}连接。`
      : serviceStatus === "requiresApproval"
        ? "请在「系统设置 → 通用 → 登录项与扩展」中允许 Koto 在后台运行。"
        : serviceReport?.message || "本地优先启动本机后台服务，无需先部署 Hub 即可直接开始使用。";

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) void handleDismiss();
      }}
    >
      <Dialog.Content
        className="onboardingFullscreen"
        data-onboarding-modal="true"
        data-onboarding-step={step}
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
          if (
            nativePanelOpen ||
            composingRef.current ||
            event.isComposing ||
            event.keyCode === 229 ||
            busy ||
            closing
          ) {
            event.preventDefault();
          }
        }}
      >
        <Dialog.Title className="onboardingSrOnly">初始设置</Dialog.Title>
        <Dialog.Description className="onboardingSrOnly">
          Koto 初始引导向导，完成运行方式、系统授权、智能体探测与项目添加。
        </Dialog.Description>

        {/* Ambient radial glow & bottom-left peeking mascot watermark */}
        <div
          className={`onboardingAmbientGlow${step === "welcome" ? " isHero" : " isStage"}`}
          aria-hidden="true"
        />
        <AnimatePresence initial={false}>
          {step !== "welcome" && (
            <motion.div
              key="onboarding-mascot"
              className="onboardingMascotWatermark"
              aria-hidden="true"
              initial={reducedMotion ? false : { opacity: 0, scale: 0.96 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={reducedMotion ? { opacity: 0 } : { opacity: 0, scale: 0.96 }}
              transition={{ duration: reducedMotion ? 0 : 0.24, ease: [0.22, 1, 0.36, 1] }}
            >
              <img src={mascotWatermarkImg} alt="" />
            </motion.div>
          )}
        </AnimatePresence>

        {/* Unobstructed 56px top drag region for native macOS traffic lights */}
        <div className="onboardingDragRegion" aria-hidden="true" />

        {/* Main stage */}
        <div className="onboardingStageWrap">
          <AnimatePresence mode="wait" initial={false} custom={direction}>
            <motion.div
              key={step}
              className="onboardingMotionStage"
              custom={direction}
              initial={
                reducedMotion
                  ? false
                  : {
                      opacity: 0,
                      x: direction * 22,
                    }
              }
              animate={{ opacity: 1, x: 0 }}
              exit={
                reducedMotion
                  ? { opacity: 0 }
                  : {
                      opacity: 0,
                      x: direction * -22,
                    }
              }
              transition={{ duration: reducedMotion ? 0 : 0.2, ease: [0.22, 1, 0.36, 1] }}
            >
              {step === "welcome" && (
                <div className="onboardingHeroStage">
                  <div className="onboardingHeroIconWrap">
                    <div className="onboardingHeroAura" aria-hidden="true" />
                    <img
                      className="onboardingHeroIcon"
                      src={appIcon}
                      width="92"
                      height="92"
                      alt="Koto"
                    />
                  </div>

                  <h1 className="onboardingHeroTitle">欢迎使用 Koto</h1>
                  <p className="onboardingHeroLead">
                    连接你的编码智能体与多台设备，
                    <br />
                    在一个安静、克制的原生工作台里推进每一次开发任务。
                  </p>

                  <div className="onboardingModeGrid">
                    {(
                      [
                        {
                          id: "local" as const,
                          icon: "desktop" as const,
                          title: "本机工作台",
                          badge: "推荐",
                          description:
                            "启用本机后台服务，无需先部署 Hub 即可直接使用本机已安装的智能体与项目。",
                        },
                        {
                          id: "remote" as const,
                          icon: "network" as const,
                          title: "仅连接远程 Hub",
                          badge: undefined,
                          description:
                            "不启用本机后台服务，作为客户端连接你已部署的自建 Hub 及多台设备。",
                        },
                      ] as const
                    ).map((item) => {
                      const selected = mode === item.id;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={selected}
                          disabled={Boolean(devRuntime && item.id === "remote")}
                          className={`onboardingModeCard${selected ? " isSelected" : ""}`}
                          onClick={() => setMode(item.id)}
                        >
                          <div className="onboardingModeCardTop">
                            <span
                              className={`onboardingModeIconBox${selected ? " isSelected" : ""}`}
                            >
                              <Icon name={item.icon} size="lg" />
                            </span>
                            <span className={`onboardingRadioDot${selected ? " isSelected" : ""}`}>
                              {selected && <Icon name="check" size="xs" />}
                            </span>
                          </div>
                          <div className="onboardingModeCardCopy">
                            <div className="onboardingModeCardHeading">
                              <strong>{item.title}</strong>
                              {item.badge && <span className="onboardingBadge">{item.badge}</span>}
                            </div>
                            <p>{item.description}</p>
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  <div className="onboardingHeroActions">
                    <Button
                      type="button"
                      variant="primary"
                      size="lg"
                      className="onboardingPrimaryPill"
                      disabled={busy || closing}
                      onClick={() => void beginFlow()}
                    >
                      <span>开始配置</span>
                      <Icon name="chevron-right" size="sm" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy || closing}
                      onClick={() => void handleDismiss()}
                    >
                      {firstRun ? "暂不配置，直接进入工作台" : "关闭引导"}
                    </Button>
                  </div>
                </div>
              )}

              {step === "permissions" && (
                <div className="onboardingSplitStage">
                  <div className="onboardingNarrative">
                    <h2>
                      解锁 Koto 的
                      <br />
                      完整能力
                    </h2>
                    <p className="onboardingLead">
                      完成以下基础授权，让本机后台服务与编码智能体在你的 Mac 上顺畅运行。
                    </p>
                    <div className="onboardingTrustList">
                      <div className="onboardingTrustBullet">
                        <Icon name="rotate-cw" size="sm" />
                        <span>在「系统设置」完成授权并切回 Koto，状态将自动刷新生效。</span>
                      </div>
                      <div className="onboardingTrustBullet">
                        <Icon name="info" size="sm" />
                        <span>除核心后台服务外，其余权限均可先跳过，随时在设置中补齐。</span>
                      </div>
                    </div>
                  </div>

                  <div className="onboardingInteractive">
                    <div className="onboardingPermList">
                      {/* Row 1: Local Machine */}
                      <div className="onboardingPermRow">
                        <span
                          className={`onboardingPermIconBox${view.connected ? " isGranted" : ""}`}
                        >
                          <Icon
                            name={machineIcon(
                              view.machines?.find((item) => item.local)?.formFactor,
                            )}
                            size="lg"
                          />
                        </span>
                        <div className="onboardingPermCopy">
                          <strong>{localServiceTitle}</strong>
                          <p>{localServiceDescription}</p>
                        </div>
                        <div className="onboardingPermActionCol">
                          {view.connected ? (
                            <span className="onboardingStatusPill isGranted">
                              <Icon name="check" size="xs" />
                              <span>已就绪</span>
                            </span>
                          ) : devRuntime ? (
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={busy}
                              onClick={() => void onIntent({ kind: "connect" })}
                            >
                              连接服务
                            </Button>
                          ) : view.mode === "cli" ? (
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={busy}
                              onClick={() => void onIntent({ kind: "connect" })}
                            >
                              连接本机
                            </Button>
                          ) : (
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={busy}
                              onClick={() =>
                                void onIntent({ kind: "enable" }).then(() => inspectService())
                              }
                            >
                              启用服务
                            </Button>
                          )}
                          <small>核心项</small>
                        </div>
                      </div>

                      {/* Row 2: Full Disk Access */}
                      <div className="onboardingPermRow">
                        <span className={`onboardingPermIconBox${diskGranted ? " isGranted" : ""}`}>
                          <Icon name="folder-search" size="lg" />
                        </span>
                        <div className="onboardingPermCopy">
                          <strong>完全磁盘访问</strong>
                          <p>
                            允许智能体顺畅读写「桌面」「文稿」「下载」等受保护目录中的代码项目，避免中途反复弹窗。
                          </p>
                        </div>
                        <div className="onboardingPermActionCol">
                          {diskGranted ? (
                            <span className="onboardingStatusPill isGranted">
                              <Icon name="check" size="xs" />
                              <span>已授权</span>
                            </span>
                          ) : permissionsChecking ? (
                            <span className="onboardingStatusPill isMuted">
                              <span>检查中…</span>
                            </span>
                          ) : (
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={!bridge.system}
                              onClick={() => openPrivacyPane("disk")}
                            >
                              前往授权
                            </Button>
                          )}
                          <small>推荐开启</small>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {step === "harnesses" && (
                <div className="onboardingSplitStage">
                  <div className="onboardingNarrative">
                    <h2>
                      已为你探测
                      <br />
                      本机智能体
                    </h2>
                    <p className="onboardingLead">
                      已为你开启探测就绪的编码智能体，未安装项默认关闭。未登录或新安装的工具，可随时完成配置后点击重试。
                    </p>
                  </div>

                  <div className="onboardingInteractive">
                    <div className="onboardingCardStack koto-scroll-area">
                      {!view.connected && (
                        <div className="onboardingConnectingBanner">
                          <Icon name="rotate-cw" size="sm" />
                          <span>正在等待本机后台服务就绪并扫描智能体…</span>
                        </div>
                      )}

                      {orderedHarnesses.length === 0 ? (
                        <div className="onboardingEmptyCard">
                          <strong>尚未检测到编码智能体</strong>
                          <p>连接本机后台服务后，可点击下方按钮重新探测本机已安装的智能体。</p>
                          <Button
                            size="sm"
                            variant="secondary"
                            data-settings-action={probeGesture}
                            disabled={!view.connected || probingAll || !targetKey}
                            onClick={() => {
                              setProbingAll(true);
                              void onProbe().finally(() => setProbingAll(false));
                            }}
                          >
                            重新探测
                          </Button>
                        </div>
                      ) : (
                        orderedHarnesses.map((entry) => {
                          const harnessId = entry.id as HarnessId;
                          const isProbing = probingAll || probingHarnessId === entry.id;
                          const isReady = !entry.unavailable && entry.status === "ready";
                          const isNotInstalled = entry.status === "not_installed";
                          const isAttention =
                            entry.status === "not_authenticated" || entry.status === "error";
                          const enabled = entry.enabled !== false;
                          const switchChecked = isNotInstalled ? false : enabled;
                          const switchDisabled =
                            !view.connected ||
                            togglingHarnessId === entry.id ||
                            (isNotInstalled && !enabled);
                          const toolGesture = targetKey
                            ? settingsGesture({
                                kind: "tool",
                                targetKey,
                                patch: { harnessId, enabled: !switchChecked },
                              })
                            : undefined;
                          const terminalActions = HARNESS_TERMINAL_ACTIONS[harnessId] ?? [];
                          const preferredAction =
                            entry.status === "not_authenticated"
                              ? (terminalActions.find((a) => a.intent.action === "login") ??
                                terminalActions[0])
                              : terminalActions[0];
                          const statusLabel = isProbing
                            ? "探测中…"
                            : isReady
                              ? "已就绪"
                              : entry.status === "not_authenticated"
                                ? "未登录"
                                : isNotInstalled
                                  ? "未安装"
                                  : "探测异常";
                          const subtitle = localizeHarnessSubtitle(
                            entry.id,
                            entry.status,
                            entry.statusMessage,
                            entry.defaultModel,
                            isReady,
                            entry.authSource,
                          );
                          const cursorStartGesture =
                            harnessId === "cursor" && targetKey
                              ? settingsGesture({
                                  kind: "harnessAuth",
                                  targetKey,
                                  action: "start",
                                  harnessId: "cursor",
                                })
                              : undefined;
                          const cursorCancelGesture =
                            harnessId === "cursor" && targetKey
                              ? settingsGesture({
                                  kind: "harnessAuth",
                                  targetKey,
                                  action: "cancel",
                                  harnessId: "cursor",
                                })
                              : undefined;

                          return (
                            <div
                              key={entry.id}
                              className={`onboardingHarnessCard${isAttention ? " isAttention" : ""}`}
                            >
                              <div className="onboardingHarnessTop">
                                <span className="onboardingHarnessIconBox">
                                  <HarnessMark
                                    tool={toolForHarnessId(entry.id)}
                                    size={20}
                                    decorative
                                  />
                                </span>
                                <div className="onboardingHarnessMeta">
                                  <div className="onboardingHarnessTitleRow">
                                    <strong>{entry.name}</strong>
                                    <span
                                      className={`onboardingProbePill${isReady ? " isReady" : isAttention ? " isAttention" : ""}`}
                                    >
                                      {statusLabel}
                                    </span>
                                    {isReady && entry.models.length > 0 && (
                                      <span className="onboardingModelCount dailyNumeric">
                                        {entry.models.length} 个模型
                                      </span>
                                    )}
                                  </div>
                                  <p>{subtitle}</p>
                                </div>
                                <div className="onboardingHarnessControls">
                                  {harnessId === "cursor" &&
                                    !isReady &&
                                    entry.authSource !== "api_key" &&
                                    bridge.settings &&
                                    targetKey &&
                                    (cursorLogin ? (
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        data-settings-action={cursorCancelGesture}
                                        disabled={busy || !view.connected}
                                        onClick={() => {
                                          const loginId = cursorLogin.loginId;
                                          setCursorLogin(undefined);
                                          void bridge
                                            .settings?.({
                                              kind: "harnessAuth",
                                              targetKey,
                                              action: "cancel",
                                              harnessId: "cursor",
                                              loginId,
                                            })
                                            .finally(() => onToast({ message: "已取消登录" }));
                                        }}
                                      >
                                        取消登录
                                      </Button>
                                    ) : (
                                      <Button
                                        size="sm"
                                        variant="secondary"
                                        data-settings-action={cursorStartGesture}
                                        disabled={busy || cursorAuthBusy || !view.connected}
                                        onClick={() => {
                                          setCursorAuthBusy(true);
                                          void bridge
                                            .settings?.({
                                              kind: "harnessAuth",
                                              targetKey,
                                              action: "start",
                                              harnessId: "cursor",
                                            })
                                            .then(
                                              (res) => {
                                                if (res && "authStart" in res) {
                                                  if (res.authStart.status === "completed") {
                                                    onToast({ message: "已登录 Grok Build" });
                                                    void onProbe();
                                                  } else if (res.authStart.status === "pending") {
                                                    setCursorLogin({
                                                      loginId: res.authStart.loginId,
                                                    });
                                                    onToast({
                                                      message: "已在浏览器中打开 Grok Build 登录页",
                                                    });
                                                  } else {
                                                    onToast({
                                                      message: "无法启动 Grok Build 登录，请重试",
                                                      tone: "danger",
                                                    });
                                                  }
                                                }
                                              },
                                              () => {
                                                onToast({
                                                  message: "无法启动 Grok Build 登录，请重试",
                                                  tone: "danger",
                                                });
                                              },
                                            )
                                            .finally(() => setCursorAuthBusy(false));
                                        }}
                                      >
                                        登录
                                      </Button>
                                    ))}
                                  {!isReady && onRunTerminalAction && preferredAction && (
                                    <Button
                                      size="sm"
                                      variant="secondary"
                                      disabled={busy}
                                      onClick={() => onRunTerminalAction(preferredAction.intent)}
                                    >
                                      {preferredAction.shortLabel}
                                    </Button>
                                  )}
                                  <button
                                    type="button"
                                    className="onboardingIconRefreshBtn"
                                    aria-label={`重新探测 ${entry.name}`}
                                    title={`重新探测 ${entry.name}`}
                                    data-settings-action={probeGesture}
                                    disabled={!view.connected || isProbing || !targetKey}
                                    onClick={() => {
                                      setProbingHarnessId(entry.id);
                                      void onProbe()
                                        .then((ok) => {
                                          onToast(
                                            ok
                                              ? { message: `已重新探测 ${entry.name}` }
                                              : {
                                                  message: "探测失败，请确认本机服务连接后重试",
                                                  tone: "danger",
                                                },
                                          );
                                        })
                                        .finally(() => setProbingHarnessId(null));
                                    }}
                                  >
                                    <span className={isProbing ? "harnessProbeSpin" : undefined}>
                                      <Icon name="rotate-cw" size="sm" />
                                    </span>
                                  </button>
                                  {onSaveTool && (
                                    <Switch
                                      aria-label={`启用 ${entry.name}`}
                                      title={
                                        isNotInstalled && !enabled
                                          ? "安装并重新探测后即可启用"
                                          : undefined
                                      }
                                      data-settings-action={toolGesture}
                                      checked={switchChecked}
                                      disabled={switchDisabled}
                                      onCheckedChange={(checked) => {
                                        setTogglingHarnessId(entry.id);
                                        void onSaveTool({ harnessId, enabled: checked })
                                          .then((ok) => {
                                            if (!ok)
                                              onToast({
                                                message: "保存失败，请检查本机服务连接后重试。",
                                                tone: "danger",
                                              });
                                          })
                                          .finally(() => setTogglingHarnessId(null));
                                      }}
                                    />
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                </div>
              )}

              {step === "ready" && (
                <div className="onboardingSplitStage">
                  <div className="onboardingNarrative">
                    <h2>
                      添加一个项目，
                      <br />
                      即刻开始工作
                    </h2>
                    <p className="onboardingLead">
                      选择你常用的代码仓库文件夹作为首批项目。也可以跳过这一步，随时在工作台左侧栏添加。
                    </p>
                    <div className="onboardingTrustList">
                      <div className="onboardingTrustBullet">
                        <Icon name="git-fork" size="sm" />
                        <span>自动识别 Git 仓库与分支，支持独立 Worktree 与行级变更审阅。</span>
                      </div>
                      <div className="onboardingTrustBullet">
                        <Icon name="settings" size="sm" />
                        <span>随时可在「设置 → 常规」重新打开本次初始化引导。</span>
                      </div>
                    </div>
                  </div>

                  <div className="onboardingInteractive">
                    <div className="onboardingCardStack koto-scroll-area">
                      {/* Projects card */}
                      <div className="onboardingSurfaceCard">
                        <div className="onboardingSurfaceHeader">
                          <div className="onboardingSurfaceCopy">
                            <strong>项目文件夹</strong>
                            <p className="dailyNumeric">
                              {view.projects.length === 0
                                ? "选择 1 个或多个代码目录（仅添加路径，不改动本地文件）"
                                : `已添加 ${view.projects.length} 个本地项目（仅添加路径，不改动文件）`}
                            </p>
                          </div>
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={busy || !view.connected || view.remote}
                            onClick={() => void onIntent({ kind: "pick" })}
                          >
                            <Icon name="folder-plus" size="xs" />
                            添加项目文件夹…
                          </Button>
                        </div>

                        <div className="onboardingSurfaceDivider" />

                        {view.projects.length === 0 ? (
                          <div className="onboardingProjectsEmpty">
                            <strong>暂未添加项目</strong>
                            <p>点击上方「添加项目文件夹…」，或直接进入工作台。</p>
                          </div>
                        ) : (
                          <div className="onboardingProjectList">
                            {view.projects.map((project) => (
                              <div key={project.id} className="onboardingProjectRow">
                                <span className="onboardingProjectMonogram" aria-hidden="true">
                                  {projectMonogram(project.name)}
                                </span>
                                <div className="onboardingProjectMeta">
                                  <strong>{project.name}</strong>
                                  <small title={project.path}>{project.path}</small>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Optional Hub card */}
                      <div className="onboardingSurfaceCard">
                        <div className="onboardingSurfaceHeader">
                          <div className="onboardingHubHeaderLeft">
                            <span
                              className={`onboardingHubIconBox${hubConfigured ? " isGranted" : ""}`}
                            >
                              <Icon name="network" size="lg" />
                            </span>
                            <div className="onboardingSurfaceCopy">
                              <strong>
                                {hubConfigured ? "已连接自建 Hub" : "连接自建 Hub（可选）"}
                              </strong>
                              <p>启用跨设备会话同步、iOS 端远程审批与「{assistantName}」功能</p>
                            </div>
                          </div>

                          {hubConfigured ? (
                            <span className="onboardingStatusPill isGranted isCompact">
                              <Icon name="check" size="xs" />
                              <span>已配对</span>
                            </span>
                          ) : (
                            <Button
                              size="sm"
                              variant="secondary"
                              disabled={Boolean(devRuntime)}
                              onClick={() => setShowOptionalHub((v) => !v)}
                            >
                              <span>{showOptionalHub ? "收起" : "配对 Hub"}</span>
                              <Icon
                                name={showOptionalHub ? "chevron-up" : "chevron-right"}
                                size="xs"
                              />
                            </Button>
                          )}
                        </div>

                        {showOptionalHub && !hubConfigured && (
                          <>
                            <div className="onboardingSurfaceDivider" />
                            <div className="onboardingHubBody">
                              <p>
                                {devRuntime
                                  ? "隔离开发模式未启用 Hub 配对，以保护日常实例。"
                                  : "在自建 Hub 复制一次性客户端配对链接，粘贴到下方并点击校验即可完成安全配对。"}
                              </p>
                              {!devRuntime &&
                                (hubStatus === "unpaired" || hubStatus === "reconnect") && (
                                  <>
                                    <div className="dailyHubPairRow">
                                      <Input
                                        aria-label="客户端配对链接"
                                        placeholder="粘贴一次性客户端配对链接（koto://enroll?...）"
                                        value={pairLink}
                                        invalid={pairInvalid}
                                        disabled={busy || pairing}
                                        onChange={(e) => {
                                          setPairLink(e.target.value);
                                          if (pairInvalid) setPairInvalid(false);
                                        }}
                                        onKeyDown={(e) => {
                                          if (
                                            e.key === "Enter" &&
                                            !busy &&
                                            !pairing &&
                                            pairLink.trim()
                                          ) {
                                            e.preventDefault();
                                            void verifyAndPair();
                                          }
                                        }}
                                      />
                                      <Button
                                        size="md"
                                        variant="primary"
                                        disabled={busy || pairing || !pairLink.trim()}
                                        onClick={() => void verifyAndPair()}
                                      >
                                        {hubStatus === "reconnect" ? "重新校验" : "校验配对"}
                                      </Button>
                                    </div>
                                    {pairInvalid && (
                                      <small role="alert">请粘贴有效的一次性客户端配对链接</small>
                                    )}
                                  </>
                                )}
                              {!devRuntime && hubStatus === "offline" && (
                                <div className="dailySettingsActions">
                                  <Button
                                    size="sm"
                                    variant="primary"
                                    disabled={busy}
                                    onClick={() => void onIntent({ kind: "reconnectHub" })}
                                  >
                                    重连 Hub
                                  </Button>
                                </div>
                              )}
                            </div>
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {step === "remoteHub" && (
                <div className="onboardingSplitStage">
                  <div className="onboardingNarrative">
                    <h2>
                      连接你的
                      <br />
                      自建 Hub
                    </h2>
                    <p className="onboardingLead">
                      粘贴一次性客户端配对链接，作为客户端访问多台远程设备与「{assistantName}」。
                    </p>
                    <div className="onboardingTrustList">
                      <div className="onboardingTrustBullet">
                        <Icon name="lock" size="sm" />
                        <span>配对凭证独立存入本机钥匙串，随时可在 Hub 侧单独吊销。</span>
                      </div>
                      <div className="onboardingTrustBullet">
                        <Icon name="settings" size="sm" />
                        <span>日后若需启用本机后台服务，可随时在「设置 → 常规」中一键切换。</span>
                      </div>
                    </div>
                  </div>

                  <div className="onboardingInteractive">
                    <div
                      className={`onboardingSurfaceCard${hubConfigured ? " isGrantedCard" : ""}`}
                    >
                      {hubConfigured ? (
                        <div className="onboardingRemoteConnected">
                          <span className="onboardingHubIconBox isGranted">
                            <Icon name="check" size="lg" />
                          </span>
                          <div className="onboardingSurfaceCopy">
                            <strong>已配对自建 Hub</strong>
                            <p>点击下方「开始使用 Koto」即可进入远程工作台。</p>
                          </div>
                        </div>
                      ) : (
                        <div className="onboardingHubBody">
                          <strong>一次性客户端配对</strong>
                          <p>
                            先在自建 Hub 复制一次性客户端配对链接（10
                            分钟内有效），粘贴到下方并点击校验即可完成安全配对。
                          </p>
                          {(hubStatus === "unpaired" || hubStatus === "reconnect") && (
                            <>
                              <div className="dailyHubPairRow">
                                <Input
                                  aria-label="客户端配对链接"
                                  placeholder="粘贴一次性客户端配对链接（koto://enroll?...）"
                                  value={pairLink}
                                  invalid={pairInvalid}
                                  disabled={busy || pairing}
                                  onChange={(e) => {
                                    setPairLink(e.target.value);
                                    if (pairInvalid) setPairInvalid(false);
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === "Enter" && !busy && !pairing && pairLink.trim()) {
                                      e.preventDefault();
                                      void verifyAndPair();
                                    }
                                  }}
                                />
                                <Button
                                  size="md"
                                  variant="primary"
                                  disabled={busy || pairing || !pairLink.trim()}
                                  onClick={() => void verifyAndPair()}
                                >
                                  {hubStatus === "reconnect" ? "重新校验" : "校验配对"}
                                </Button>
                              </div>
                              {pairInvalid && (
                                <small role="alert">请粘贴有效的一次性客户端配对链接</small>
                              )}
                            </>
                          )}
                          {hubStatus === "offline" && (
                            <div className="dailySettingsActions">
                              <Button
                                size="sm"
                                variant="primary"
                                disabled={busy}
                                onClick={() => void onIntent({ kind: "reconnectHub" })}
                              >
                                重连 Hub
                              </Button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}
            </motion.div>
          </AnimatePresence>
        </div>

        {/* Bottom 4px glowing pill progress navigation bar */}
        <footer className="onboardingBottomBar">
          <div className="onboardingBottomLeft">
            {step === "welcome" ? (
              <span className="onboardingBottomMeta">Koto</span>
            ) : (
              <Button size="sm" variant="ghost" disabled={busy || closing} onClick={goBack}>
                <Icon name="chevron-left" size="xs" />
                <span>上一步</span>
              </Button>
            )}
          </div>

          <div className="onboardingProgressPills" aria-hidden="true">
            {steps.map((s, idx) => {
              const isActive = idx === currentStepIndex;
              const isDone = idx < currentStepIndex;
              return (
                <span
                  key={s.id}
                  title={s.label}
                  className={`onboardingProgressPill${isActive ? " isActive" : isDone ? " isDone" : ""}`}
                />
              );
            })}
          </div>

          <div className="onboardingBottomRight">
            {step === "welcome" && <span className="onboardingBottomMeta">约需 1 分钟</span>}

            {step === "permissions" && (
              <>
                <Button
                  size="sm"
                  variant="ghost"
                  data-settings-action={probeGesture}
                  disabled={busy || closing}
                  onClick={() => {
                    triggerInitialProbe();
                    navigateStep("harnesses", 1);
                  }}
                >
                  稍后授权
                </Button>
                <Button
                  size="md"
                  variant="primary"
                  data-settings-action={probeGesture}
                  disabled={busy || closing}
                  onClick={() => {
                    triggerInitialProbe();
                    navigateStep("harnesses", 1);
                  }}
                >
                  <span>下一步</span>
                  <Icon name="chevron-right" size="xs" />
                </Button>
              </>
            )}

            {step === "harnesses" && (
              <Button
                size="md"
                variant="primary"
                disabled={busy || closing}
                onClick={() => navigateStep("ready", 1)}
              >
                <span>{readyEnabledCount > 0 ? "下一步" : "暂不配置，继续"}</span>
                <Icon name="chevron-right" size="xs" />
              </Button>
            )}

            {(step === "ready" || step === "remoteHub") && (
              <Button
                size="md"
                variant="primary"
                disabled={busy || closing}
                onClick={() => void handleDismiss()}
              >
                <span>开始使用 Koto</span>
                <Icon name="chevron-right" size="xs" />
              </Button>
            )}
          </div>
        </footer>
      </Dialog.Content>
    </Dialog.Root>
  );
}
