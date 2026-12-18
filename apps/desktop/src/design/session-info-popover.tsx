import { Button, Icon, Popover } from "@koto/design";
import { useCallback, useEffect, useState } from "react";
import { type Editor, editors } from "../settings-access.ts";
import type { MachineMetricsSample } from "../system-types.ts";
import type { Session } from "./scenes.ts";

export interface SessionInfoBridge {
  remote: boolean;
  connected: boolean;
  editor: Editor;
  changedFilesCount?: number | undefined;
  openDirectory: (editor: Editor | "finder") => Promise<string | undefined>;
  selectEditor?: ((editor: Editor) => Promise<void>) | undefined;
  editorActionGesture?: ((editor: Editor) => string | undefined) | undefined;
  readMetrics?: (() => Promise<MachineMetricsSample | undefined>) | undefined;
}

export interface SessionInfoPopoverProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  session: Session;
  live: boolean;
  info?: SessionInfoBridge | undefined;
  extra?: React.ReactNode;
  onOpenDiff: () => void;
  onOpenHandoff?: (() => void) | undefined;
  onRename: () => void;
  onDelete: () => void;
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

function editorOpenLabel(editor: Editor): string {
  if (editor === "system") return "在 Finder 中打开";
  return `在 ${editors[editor]} 中打开`;
}

function editorOptionLabel(editor: Editor): string {
  if (editor === "system") return "Finder（系统默认）";
  return editors[editor];
}

export function SessionInfoPopover({
  open,
  onOpenChange,
  session,
  live,
  info,
  extra,
  onOpenDiff,
  onOpenHandoff,
  onRename,
  onDelete,
  onNotify,
}: SessionInfoPopoverProps) {
  const remote = info ? info.remote : session.project.device !== "本机";
  const connected = info ? info.connected : true;
  const [localEditor, setLocalEditor] = useState<Editor>(info?.editor ?? "cursor");
  const [editorPickerOpen, setEditorPickerOpen] = useState(false);
  const [metrics, setMetrics] = useState<MachineMetricsSample | undefined>(
    live ? undefined : PREVIEW_METRICS,
  );

  useEffect(() => {
    if (info?.editor) {
      setLocalEditor(info.editor);
    }
  }, [info?.editor]);

  useEffect(() => {
    if (!open) {
      setEditorPickerOpen(false);
    }
  }, [open]);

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
      setEditorPickerOpen(false);
    },
    [info, onNotify, session.directory],
  );

  const handleSelectAndOpenEditor = useCallback(
    async (nextEditor: Editor) => {
      setLocalEditor(nextEditor);
      setEditorPickerOpen(false);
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

  const copyDirectory = useCallback(() => {
    try {
      void navigator.clipboard?.writeText(session.directory);
    } catch {
      // Ignore in headless environments
    }
    onNotify(`已复制工作目录：${session.directory}`);
  }, [onNotify, session.directory]);

  const cpuPct = metrics ? Math.min(100, Math.max(0, metrics.cpuUsagePercent)) : 0;
  const memPct = metrics ? Math.min(100, Math.max(0, metrics.memoryUsagePercent)) : 0;
  const diskPct = metrics ? Math.min(100, Math.max(0, metrics.diskUsagePercent)) : 0;

  return (
    <Popover.Root open={open} onOpenChange={onOpenChange}>
      <Popover.Trigger asChild>
        <Button
          variant="ghost"
          shape="circle"
          aria-label="会话信息"
          aria-pressed={open}
          data-session-info-trigger="true"
        >
          <Icon name="info" />
        </Button>
      </Popover.Trigger>
      <Popover.Content
        align="end"
        side="bottom"
        sideOffset={8}
        className="sessionInfoPopover"
        aria-label="会话信息"
        data-session-info-popover="true"
      >
        {/* 1. Machine & Open-In Actions */}
        <div className="sessionInfoGroup">
          <div className="sessionInfoMachineRow">
            <span className="sessionInfoRowIcon">
              <Icon name={remote ? "server-rack" : "desktop"} size="sm" />
            </span>
            <span className="sessionInfoMachineName" title={session.directory}>
              {session.project.device}
            </span>
            {remote && <span className="sessionInfoBadge">远程</span>}
            {!connected && <span className="sessionInfoBadge isWarn">离线</span>}
            {!remote ? (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                shape="square"
                className="sessionInfoInlineIconBtn"
                aria-label="在 Finder 中打开"
                title={`在 Finder 中打开：${session.directory}`}
                disabled={!connected}
                onClick={() => void handleOpenDirectory("finder")}
              >
                <Icon name="folder" size="sm" />
              </Button>
            ) : (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                shape="square"
                className="sessionInfoInlineIconBtn"
                aria-label="复制工作目录"
                title={`复制工作目录：${session.directory}`}
                onClick={copyDirectory}
              >
                <Icon name="copy" size="sm" />
              </Button>
            )}
          </div>

          {!remote && (
            <div className="sessionInfoEditorWrap">
              <div className="sessionInfoEditorSplit">
                <button
                  type="button"
                  className="sessionInfoActionRow"
                  disabled={!connected}
                  title={`用 ${activeEditor === "system" ? "Finder" : editors[activeEditor]} 打开：${session.directory}`}
                  onClick={() =>
                    void handleOpenDirectory(activeEditor === "system" ? "finder" : activeEditor)
                  }
                >
                  <span className="sessionInfoRowIcon">
                    <Icon name="square-arrow-up-right" size="sm" />
                  </span>
                  <span className="sessionInfoRowTitle">{editorOpenLabel(activeEditor)}</span>
                </button>
                <button
                  type="button"
                  className="sessionInfoEditorChevron"
                  aria-label="选择打开方式"
                  aria-expanded={editorPickerOpen}
                  disabled={!connected}
                  onClick={() => setEditorPickerOpen((v) => !v)}
                >
                  <Icon name={editorPickerOpen ? "chevron-up" : "chevron-down"} size="xs" />
                </button>
              </div>
              {editorPickerOpen && (
                <div className="sessionInfoEditorMenu" role="menu" aria-label="选择打开方式">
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
                        <span>{editorOptionLabel(opt)}</span>
                        {selected && <Icon name="check" size="xs" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </div>

        <hr className="sessionInfoDivider" />

        {/* 2. Git, Changes & Session Meta */}
        <div className="sessionInfoGroup">
          <div className="sessionInfoStaticRow" title={session.branch || "无 Git 分支"}>
            <span className="sessionInfoRowIcon">
              <Icon name={session.worktreeId ? "git-fork" : "git-branch"} size="sm" />
            </span>
            <span className="sessionInfoRowMono">{session.branch || "无 Git 分支"}</span>
            {session.worktreeId && <span className="sessionInfoBadge">Worktree</span>}
          </div>

          <button
            type="button"
            className="sessionInfoActionRow"
            onClick={() => {
              onOpenChange(false);
              onOpenDiff();
            }}
          >
            <span className="sessionInfoRowIcon">
              <Icon name="diff" size="sm" />
            </span>
            <span className="sessionInfoRowTitle">更改</span>
            <span className="sessionInfoRowMeta">
              {typeof info?.changedFilesCount === "number" && info.changedFilesCount > 0
                ? `${info.changedFilesCount} 个文件`
                : "查看"}
            </span>
            <span className="sessionInfoRowChevron">
              <Icon name="chevron-right" size="xs" />
            </span>
          </button>

          <div className="sessionInfoStaticRow" title={`${session.project.name} · ${session.tool}`}>
            <span className="sessionInfoRowIcon">
              <Icon name="cpu" size="sm" />
            </span>
            <span className="sessionInfoRowTitle">{session.tool}</span>
            <span className="sessionInfoRowMeta">{session.project.name}</span>
          </div>

          {extra && <div className="sessionInfoExtra">{extra}</div>}

          <div className="sessionInfoQuickActions">
            {onOpenHandoff && (
              <button
                type="button"
                className="sessionInfoQuickBtn"
                onClick={() => {
                  onOpenChange(false);
                  onOpenHandoff();
                }}
              >
                <Icon name="arrow-left-right" size="xs" />
                <span>交接</span>
              </button>
            )}
            <button
              type="button"
              className="sessionInfoQuickBtn"
              onClick={() => {
                onOpenChange(false);
                onRename();
              }}
            >
              <Icon name="pencil" size="xs" />
              <span>重命名</span>
            </button>
            <button
              type="button"
              className="sessionInfoQuickBtn isDanger"
              onClick={() => {
                onOpenChange(false);
                onDelete();
              }}
            >
              <Icon name="trash" size="xs" />
              <span>删除</span>
            </button>
          </div>
        </div>

        <hr className="sessionInfoDivider" />

        {/* 3. Machine Runtime Status (CPU / Memory / Disk) */}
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
      </Popover.Content>
    </Popover.Root>
  );
}
