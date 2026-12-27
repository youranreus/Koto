import { Icon, MachineIcon, Popover } from "@koto/design";
import { useCallback, useEffect, useRef, useState } from "react";
import cursorLogo from "../../../../apple/Packages/KotoDesign/Sources/KotoDesign/Resources/editor-cursor.png";
import vscodeLogo from "../../../../apple/Packages/KotoDesign/Sources/KotoDesign/Resources/editor-vscode.png";
import zedLogo from "../../../../apple/Packages/KotoDesign/Sources/KotoDesign/Resources/editor-zed.png";
import { ChildTree } from "../desktop/children.tsx";
import { type Editor, editors } from "../settings-access.ts";
import type { MachineMetricsSample } from "../system-types.ts";
import type { Session } from "./scenes.ts";
import { SessionPlan } from "./session-plan.tsx";
import { UsageSection, type UsageSource, useSubscriptionUsage } from "./subscription-usage.tsx";

const SESSION_INFO_PANEL_WIDTH = 284;
const SESSION_INFO_RIGHT_INSET = 16;
const SESSION_INFO_LANE_CLEARANCE = 12;

export type SessionInfoPresentationMode = "inline" | "popover";

/**
 * Wide canvas with enough right-side margin beside the centered chat lane so the panel
 * does NOT overlap chat content -> persistent `inline` mode (clicking outside does not dismiss).
 * Narrow canvas or workbench open where the panel overlaps chat content -> dismissible `popover` mode.
 */
export function resolveSessionInfoMode(
  canvasWidth: number,
  workbenchOpen: boolean,
  laneMaxWidth = 780,
): SessionInfoPresentationMode {
  if (workbenchOpen) return "popover";
  const rightMargin = (canvasWidth - laneMaxWidth) / 2;
  const requiredRightSpace =
    SESSION_INFO_PANEL_WIDTH + SESSION_INFO_RIGHT_INSET + SESSION_INFO_LANE_CLEARANCE;
  return rightMargin >= requiredRightSpace ? "inline" : "popover";
}

export interface SessionInfoBridge {
  open?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  plan?: readonly import("@koto/protocol").SessionPlanStep[] | undefined;
  remote: boolean;
  connected: boolean;
  editor: Editor;
  openDirectory: (editor: Editor | "finder") => Promise<string | undefined>;
  selectEditor?: ((editor: Editor) => Promise<void>) | undefined;
  editorActionGesture?: ((editor: Editor) => string | undefined) | undefined;
  usage?: UsageSource | undefined;
  readMetrics?: (() => Promise<MachineMetricsSample | undefined>) | undefined;
}

export interface SessionInfoPanelProps {
  open: boolean;
  mode: SessionInfoPresentationMode;
  onClose: () => void;
  session: Session;
  live: boolean;
  info?: SessionInfoBridge | undefined;
  onNotify: (message: string) => void;
}

const PREVIEW_METRICS: MachineMetricsSample = {
  cpuUsagePercent: 10,
  cpuCoreCount: 10,
  memoryUsedBytes: Math.round(12.1 * 1024 ** 3),
  memoryTotalBytes: 16 * 1024 ** 3,
  memoryUsagePercent: 75.6,
  diskUsedBytes: 282 * 1024 ** 3,
  diskTotalBytes: 460 * 1024 ** 3,
  diskUsagePercent: 61.3,
  diskMountPath: "/",
};

const EDITOR_OPTIONS: readonly Editor[] = ["cursor", "vscode", "zed", "xcode", "system"];

function formatMemoryGB(bytes: number): string {
  const gb = Math.max(0, bytes) / 1024 ** 3;
  return `${gb.toFixed(1)} GB`;
}

function formatDiskGB(bytes: number): string {
  const gb = Math.max(0, bytes) / 1024 ** 3;
  if (gb >= 100) return `${Math.round(gb)} GB`;
  return `${gb.toFixed(1)} GB`;
}

function barSeverity(percent: number): "normal" | "warn" | "danger" {
  if (percent >= 90) return "danger";
  if (percent >= 70) return "warn";
  return "normal";
}

function editorDisplayName(editor: Editor): string {
  if (editor === "system") return "Finder";
  return editors[editor];
}

function EditorBrandIcon({ editor }: { editor: Editor }) {
  if (editor === "cursor") {
    return (
      <img
        src={cursorLogo}
        alt=""
        width={14}
        height={14}
        className="sessionInfoEditorLogo isTemplate"
      />
    );
  }
  if (editor === "vscode") {
    return <img src={vscodeLogo} alt="" width={14} height={14} className="sessionInfoEditorLogo" />;
  }
  if (editor === "zed") {
    return (
      <img
        src={zedLogo}
        alt=""
        width={14}
        height={14}
        className="sessionInfoEditorLogo isTemplate"
      />
    );
  }
  if (editor === "xcode") {
    return <Icon name="hammer" size="sm" />;
  }
  return <Icon name="folder" size="sm" />;
}

export function SessionInfoPanel({
  open,
  mode,
  onClose,
  session,
  live,
  info,
  onNotify,
}: SessionInfoPanelProps) {
  const remote = info ? info.remote : session.project.device !== "本机";
  const connected = info ? info.connected : true;
  const [localEditor, setLocalEditor] = useState<Editor>(info?.editor ?? "cursor");
  const [editorMenuOpen, setEditorMenuOpen] = useState(false);
  const [metrics, setMetrics] = useState<MachineMetricsSample | undefined>(
    live ? undefined : PREVIEW_METRICS,
  );
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (info?.editor) {
      setLocalEditor(info.editor);
    }
  }, [info?.editor]);

  useEffect(() => {
    if (!open) {
      setEditorMenuOpen(false);
    }
  }, [open]);

  // Dismiss on outside click ONLY in narrow/overlapping popover mode.
  // In wide inline mode, the panel stays persistent until toggled off by the info button.
  useEffect(() => {
    if (!open || mode !== "popover") return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      if (target.closest("[data-session-info-trigger='true']")) return;
      if (target.closest("[data-session-info-editor-menu='true']")) return;
      // Switching to another session/view from the sidebar should keep this session's
      // persisted panel state intact instead of closing it right before navigation.
      if (target.closest('nav[aria-label="会话导航"]')) return;
      onClose();
    };
    document.addEventListener("pointerdown", handlePointerDown, true);
    return () => document.removeEventListener("pointerdown", handlePointerDown, true);
  }, [open, mode, onClose]);

  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || editorMenuOpen) return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [open, editorMenuOpen, onClose]);

  const usage = useSubscriptionUsage(info?.usage, open, onNotify);
  const readMetrics = info?.readMetrics;

  useEffect(() => {
    if (!open) return;
    if (!live) {
      setMetrics(PREVIEW_METRICS);
      return;
    }
    if (remote || !connected || !readMetrics) {
      setMetrics(undefined);
      return;
    }
    let active = true;
    const poll = () => {
      void readMetrics()
        .then((sample) => {
          if (active && sample) setMetrics(sample);
        })
        .catch(() => {
          // Ignore transient sampling errors
        });
    };
    poll();
    const timer = window.setInterval(poll, 2000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, [open, live, remote, connected, readMetrics]);

  const activeEditor: Editor = info ? (localEditor ?? info.editor) : localEditor;

  const handleOpenDirectory = useCallback(
    async (target: Editor | "finder") => {
      if (info) {
        const message = await info.openDirectory(target);
        if (message) {
          onNotify(message);
        } else {
          onNotify(
            target === "finder" || target === "system"
              ? `已在 Finder 中打开：${session.directory}`
              : `已在 ${editors[target]} 中打开：${session.directory}`,
          );
        }
      } else {
        onNotify(
          target === "finder" || target === "system"
            ? `已在 Finder 中打开：${session.directory}`
            : `已在 ${editors[target]} 中打开：${session.directory}`,
        );
      }
    },
    [info, onNotify, session.directory],
  );

  const handleSelectAndOpenEditor = useCallback(
    async (nextEditor: Editor) => {
      setLocalEditor(nextEditor);
      setEditorMenuOpen(false);
      if (info?.selectEditor && nextEditor !== info.editor) {
        try {
          await info.selectEditor(nextEditor);
        } catch {
          // Still attempt to open in chosen editor even if preference save fails
        }
      }
      await handleOpenDirectory(nextEditor === "system" ? "finder" : nextEditor);
    },
    [info, handleOpenDirectory],
  );

  if (!open) return null;

  const cpuPct = metrics ? Math.min(100, Math.max(0, metrics.cpuUsagePercent)) : 0;
  const memPct = metrics ? Math.min(100, Math.max(0, metrics.memoryUsagePercent)) : 0;
  const diskPct = metrics ? Math.min(100, Math.max(0, metrics.diskUsagePercent)) : 0;

  return (
    <div
      ref={panelRef}
      role="dialog"
      aria-label="会话信息"
      className={`sessionInfoPanel is-${mode}`}
      data-session-info-popover="true"
      data-session-info-mode={mode}
    >
      {/* 1. Machine Name & Open-In Editor */}
      <div className="sessionInfoGroup">
        <div className="sessionInfoMachineRow" title={session.directory}>
          <span className="sessionInfoRowIcon">
            <MachineIcon target="current" size="sm" />
          </span>
          <span className="sessionInfoMachineName">{session.project.device}</span>
          {remote && <span className="sessionInfoBadge">远程</span>}
          {!connected && <span className="sessionInfoBadge isWarn">离线</span>}
        </div>

        {!remote && (
          <div className="sessionInfoEditorSplit">
            <button
              type="button"
              className="sessionInfoActionRow"
              disabled={!connected}
              title={`在 ${editorDisplayName(activeEditor)} 中打开：${session.directory}`}
              onClick={() =>
                void handleOpenDirectory(activeEditor === "system" ? "finder" : activeEditor)
              }
            >
              <span className="sessionInfoRowIcon">
                <EditorBrandIcon editor={activeEditor} />
              </span>
              <span className="sessionInfoRowTitle">
                在 {editorDisplayName(activeEditor)} 中打开
              </span>
            </button>

            <Popover.Root open={editorMenuOpen} onOpenChange={setEditorMenuOpen}>
              <Popover.Trigger asChild>
                <button
                  type="button"
                  className="sessionInfoEditorChevron"
                  aria-label="选择打开方式"
                  aria-expanded={editorMenuOpen}
                  disabled={!connected}
                >
                  <Icon name="chevron-down" size="xs" />
                </button>
              </Popover.Trigger>
              <Popover.Content
                align="end"
                side="bottom"
                sideOffset={6}
                className="sessionInfoEditorFloatMenu"
                data-session-info-editor-menu="true"
                onEscapeKeyDown={(event) => {
                  event.stopPropagation();
                }}
              >
                <div className="sessionInfoEditorMenuList" role="menu" aria-label="选择打开方式">
                  {EDITOR_OPTIONS.map((opt) => {
                    const selected = activeEditor === opt;
                    return (
                      <button
                        key={opt}
                        type="button"
                        role="menuitemradio"
                        aria-checked={selected}
                        className={`sessionInfoEditorOption ${selected ? "isSelected" : ""}`}
                        data-settings-action={info?.editorActionGesture?.(opt)}
                        onClick={() => void handleSelectAndOpenEditor(opt)}
                      >
                        <span className="sessionInfoEditorOptionLead">
                          <span className="sessionInfoRowIcon">
                            <EditorBrandIcon editor={opt} />
                          </span>
                          <span>{editorDisplayName(opt)}</span>
                        </span>
                        {selected && <Icon name="check" size="xs" />}
                      </button>
                    );
                  })}
                </div>
              </Popover.Content>
            </Popover.Root>
          </div>
        )}
      </div>

      <SessionPlan
        key={session.id}
        steps={info?.plan ?? []}
        running={Boolean(session.running && connected)}
      />
      <hr className="sessionInfoDivider" />

      <ChildTree key={`children:${session.id}`} tool={session.tool} />
      {info?.usage && <UsageSection model={info.usage.model} {...usage} />}
      {/* 2. Machine Runtime Status (CPU / Memory / Disk) */}
      <div className="sessionInfoGroup sessionInfoMetricsGroup" data-session-info-metrics="true">
        {remote ? (
          <div className="sessionInfoMetricsHint">远程设备，暂不采集运行状态</div>
        ) : !connected ? (
          <div className="sessionInfoMetricsHint">设备离线，暂无法获取运行状态</div>
        ) : !metrics ? (
          <div className="sessionInfoMetricsHint">正在获取运行状态…</div>
        ) : (
          <>
            <div
              className="sessionInfoMetricRow"
              title={`CPU：${metrics.cpuCoreCount} 核 · ${metrics.cpuUsagePercent.toFixed(1)}%`}
            >
              <span className="sessionInfoMetricLabel">CPU</span>
              <span className="sessionInfoMetricTrack" aria-hidden="true">
                <span
                  className={`sessionInfoMetricFill is-${barSeverity(cpuPct)}`}
                  style={{ width: `${Math.max(cpuPct > 0 ? 4 : 0, cpuPct)}%` }}
                />
              </span>
              <span className="sessionInfoMetricValue">{Math.round(cpuPct)}%</span>
            </div>

            <div
              className="sessionInfoMetricRow"
              title={`内存：${metrics.memoryUsagePercent.toFixed(1)}%`}
            >
              <span className="sessionInfoMetricLabel">内存</span>
              <span className="sessionInfoMetricTrack" aria-hidden="true">
                <span
                  className={`sessionInfoMetricFill is-${barSeverity(memPct)}`}
                  style={{ width: `${Math.max(memPct > 0 ? 4 : 0, memPct)}%` }}
                />
              </span>
              <span className="sessionInfoMetricValue">
                {formatMemoryGB(metrics.memoryUsedBytes)} /{" "}
                {formatMemoryGB(metrics.memoryTotalBytes)}
              </span>
            </div>

            <div
              className="sessionInfoMetricRow"
              title={`磁盘 (${metrics.diskMountPath})：${metrics.diskUsagePercent.toFixed(1)}%`}
            >
              <span className="sessionInfoMetricLabel">磁盘</span>
              <span className="sessionInfoMetricTrack" aria-hidden="true">
                <span
                  className={`sessionInfoMetricFill is-${barSeverity(diskPct)}`}
                  style={{ width: `${Math.max(diskPct > 0 ? 4 : 0, diskPct)}%` }}
                />
              </span>
              <span className="sessionInfoMetricValue">
                {formatDiskGB(metrics.diskUsedBytes)} / {formatDiskGB(metrics.diskTotalBytes)}
              </span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
