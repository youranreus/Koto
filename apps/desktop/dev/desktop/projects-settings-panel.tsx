import type { ProjectSettingsData } from "@koto/client-core";
import { Button, Icon, Input } from "@koto/design";
import { minRuntimeMode, PROTOCOL_VERSION, RUNTIME_MODES, type RuntimeMode } from "@koto/protocol";
import { useCallback, useEffect, useMemo, useState } from "react";
import logo from "../../../../apple/Apps/KotoMac/Assets.xcassets/AppIcon.appiconset/icon-128.png";
import type { DesktopBridge, ProjectSettingsRequest, View } from "../../src/access.ts";
import { runtimeNames } from "../../src/session-actions.ts";
import type { DevRuntimeMeta } from "../dev-ipc.ts";

export interface SettingsToastPayload {
  readonly message: string;
  readonly tone?: "default" | "danger" | undefined;
}

interface ProjectRowView {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly machineId: string;
  readonly machineName: string;
  readonly online: boolean;
  readonly detail?: ProjectSettingsData["projects"][number] | undefined;
}

export function ProjectsSettingsPanel({
  bridge,
  view,
  busy,
  canAdd,
  onAddProject,
  onStartSession,
  onRequestRemoveWorktree,
  onToast,
}: {
  bridge: DesktopBridge;
  view: View;
  busy: boolean;
  canAdd: boolean;
  onAddProject: () => void;
  onStartSession: (machineId: string, projectId: string, projectPath: string) => void;
  onRequestRemoveWorktree: (wt: { id: string; branch: string; path: string }) => void;
  onToast: (toast: SettingsToastPayload) => void;
}) {
  const [settingsData, setSettingsData] = useState<ProjectSettingsData | undefined>(undefined);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [setupDrafts, setSetupDrafts] = useState<Record<string, string>>({});
  const [savingId, setSavingId] = useState<string | null>(null);

  const targetKey = view.targetKey;
  const activeMachineId = view.machineId;
  const loadProjects = useCallback(async () => {
    if (!bridge.projects || !targetKey || !activeMachineId || !view.connected) return;
    try {
      const data = await bridge.projects({ kind: "read", targetKey, machineId: activeMachineId });
      if (data) setSettingsData(data);
    } catch {
      // Fall back gracefully to view.directory/view.projects when bridge.projects is unavailable.
    }
  }, [bridge, targetKey, activeMachineId, view.connected]);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  const rows = useMemo<ProjectRowView[]>(() => {
    const detailById = new Map(
      (settingsData?.projects ?? []).map((item) => [item.projectId, item]),
    );
    const locations = view.directory?.locations ?? [];
    if (locations.length > 0) {
      return locations.flatMap((loc) =>
        loc.projects.map((p) => ({
          id: p.id,
          name: p.name,
          path: p.path,
          machineId: loc.machineId,
          machineName: loc.machine,
          online: loc.online,
          detail: detailById.get(p.id),
        })),
      );
    }
    return view.projects.map((p) => ({
      id: p.id,
      name: p.name,
      path: p.path,
      machineId: view.machineId ?? "",
      machineName: "本机",
      online: view.connected,
      detail: detailById.get(p.id),
    }));
  }, [settingsData, view.directory?.locations, view.projects, view.machineId, view.connected]);

  const machineCount = new Set(rows.map((r) => r.machineId)).size;
  const machineDetail = settingsData?.machine;
  const machineCeiling: RuntimeMode =
    machineDetail?.maxRuntimeMode ?? view.maxRuntimeMode ?? "full-access";
  const allowedModes = useMemo(() => {
    const maxIdx = RUNTIME_MODES.indexOf(machineCeiling);
    return maxIdx >= 0 ? RUNTIME_MODES.slice(0, maxIdx + 1) : [...RUNTIME_MODES];
  }, [machineCeiling]);

  const sendProjectAction = async (
    projectId: string,
    action: ProjectSettingsRequest,
    successMessage: string,
  ) => {
    if (!bridge.projects) return;
    setSavingId(projectId);
    try {
      const next = await bridge.projects(action);
      if (next) setSettingsData(next);
      else await loadProjects();
      setConfirmRemoveId(null);
      onToast({ message: successMessage });
    } catch (err) {
      onToast({
        message: err instanceof Error && err.message ? err.message : "保存项目设置失败，请重试",
        tone: "danger",
      });
    } finally {
      setSavingId(null);
    }
  };

  const activeWorktrees =
    view.workspaceOptions?.git && view.workspaceOptions.worktrees.length > 0
      ? view.workspaceOptions.worktrees
      : [];

  return (
    <div className="projectsSettings" data-settings-projects="true">
      <div className="settingsPageHead">
        <h3>项目</h3>
        {canAdd && !view.remote && (
          <Button size="sm" variant="secondary" disabled={busy} onClick={onAddProject}>
            <Icon name="folder-plus" size="xs" />
            添加项目文件夹
          </Button>
        )}
      </div>

      <h4>已注册项目（{rows.length}）</h4>
      <div className="formGroup">
        {rows.length === 0 ? (
          <div className="settingsEmptyRow">
            <span>还没有项目文件夹，点击上方「添加项目文件夹」添加本地目录</span>
          </div>
        ) : (
          rows.map((row) => {
            const isExpanded = expandedId === `${row.machineId}:${row.id}`;
            const rowKey = `${row.machineId}:${row.id}`;
            const detail = row.detail;
            const canManage = Boolean(bridge.projects && detail && machineDetail && targetKey);
            const currentSetup = setupDrafts[row.id] ?? detail?.worktreeSetupCommand ?? "";
            const setupDirty =
              detail !== undefined && currentSetup !== (detail.worktreeSetupCommand ?? "");
            const effectiveMode: RuntimeMode = detail?.maxRuntimeMode
              ? minRuntimeMode(detail.maxRuntimeMode, machineCeiling)
              : machineCeiling;
            const baseAction =
              detail && machineDetail && targetKey
                ? {
                    machineId: machineDetail.machineId,
                    epochId: machineDetail.epochId,
                    projectId: detail.projectId,
                    updatedAt: detail.updatedAt,
                    rootPath: detail.rootPath,
                    targetKey,
                  }
                : null;
            const editAction: ProjectSettingsRequest | null = baseAction
              ? {
                  ...baseAction,
                  kind: "edit",
                  worktreeSetupCommand: currentSetup,
                  allowMainWorkspaceDispatch: detail?.allowMainWorkspaceDispatch ?? false,
                }
              : null;
            const removeAction: ProjectSettingsRequest | null = baseAction
              ? { ...baseAction, kind: "remove" }
              : null;

            return (
              <div key={rowKey} className="projectSettingsItem" data-project-row={row.id}>
                <div className="projectSettingsHeader">
                  <Icon name="folder" size="sm" />
                  <div className="projectSettingsMeta">
                    <strong>
                      {row.name}
                      {machineCount > 1 && (
                        <span className="projectMachineTag">{row.machineName}</span>
                      )}
                    </strong>
                    <small title={row.path}>{row.path}</small>
                  </div>
                  <div className="projectSettingsActions">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy || !row.online}
                      onClick={() => onStartSession(row.machineId, row.id, row.path)}
                    >
                      新建会话
                    </Button>
                    {canManage && (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-expanded={isExpanded}
                        aria-label={`${isExpanded ? "收起" : "管理"}项目 ${row.name}`}
                        onClick={() => {
                          setConfirmRemoveId(null);
                          setExpandedId(isExpanded ? null : rowKey);
                        }}
                      >
                        <Icon name={isExpanded ? "chevron-up" : "chevron-down"} size="xs" />
                      </Button>
                    )}
                  </div>
                </div>

                {isExpanded && canManage && baseAction && machineDetail && (
                  <div className="projectSettingsDetail">
                    <div className="projectDetailCol">
                      <span className="projectDetailLabel">
                        项目权限上限
                        <small>不得超过当前设备上限（{runtimeNames[machineCeiling]}）</small>
                      </span>
                      <div className="settingsPillGroup" data-project-policy-picker={row.id}>
                        {RUNTIME_MODES.map((mode) => {
                          const permitted = allowedModes.includes(mode);
                          const policyAction: ProjectSettingsRequest = {
                            ...baseAction,
                            kind: "policy",
                            authorizationLevel:
                              detail?.authorizationLevel ?? machineDetail.localCeiling,
                            mindMaxRuntimeMode: minRuntimeMode(
                              detail?.mindMaxRuntimeMode ?? machineDetail.mindMaxRuntimeMode,
                              mode,
                            ),
                            maxRuntimeMode: mode,
                          };
                          return (
                            <button
                              key={mode}
                              type="button"
                              className={`settingsPillBtn ${mode === effectiveMode ? "active" : ""}`}
                              aria-pressed={mode === effectiveMode}
                              disabled={busy || savingId === row.id || !permitted}
                              data-projects-action={JSON.stringify(policyAction)}
                              onClick={() => {
                                if (!permitted || mode === effectiveMode) return;
                                void sendProjectAction(
                                  row.id,
                                  policyAction,
                                  `已更新「${row.name}」权限上限为${runtimeNames[mode]}`,
                                );
                              }}
                            >
                              {runtimeNames[mode]}
                            </button>
                          );
                        })}
                      </div>
                    </div>

                    <div className="projectDetailCol">
                      <span className="projectDetailLabel">
                        Worktree 初始化脚本
                        <small>新建 Worktree 后自动执行，仅填写你信任的命令</small>
                      </span>
                      <div className="projectSetupRow">
                        <Input
                          aria-label={`${row.name} Worktree 初始化脚本`}
                          placeholder="例如：pnpm install"
                          value={currentSetup}
                          disabled={busy || savingId === row.id}
                          onChange={(e) =>
                            setSetupDrafts((prev) => ({ ...prev, [row.id]: e.target.value }))
                          }
                        />
                        {setupDirty && editAction && (
                          <Button
                            size="sm"
                            variant="primary"
                            disabled={busy || savingId === row.id}
                            data-projects-action={JSON.stringify(editAction)}
                            onClick={() =>
                              void sendProjectAction(
                                row.id,
                                editAction,
                                `已保存「${row.name}」初始化脚本`,
                              )
                            }
                          >
                            保存
                          </Button>
                        )}
                      </div>
                    </div>

                    <div className="projectDetailFooter">
                      <small>仅从项目列表移除，不会删除本地目录与代码文件</small>
                      {removeAction &&
                        (confirmRemoveId === row.id ? (
                          <div className="projectRemoveConfirm">
                            <Button
                              size="sm"
                              variant="ghost"
                              onClick={() => setConfirmRemoveId(null)}
                            >
                              取消
                            </Button>
                            <Button
                              size="sm"
                              variant="danger"
                              disabled={busy || savingId === row.id}
                              data-projects-action={JSON.stringify(removeAction)}
                              onClick={() =>
                                void sendProjectAction(
                                  row.id,
                                  removeAction,
                                  `已从列表移除项目「${row.name}」`,
                                )
                              }
                            >
                              确认移除
                            </Button>
                          </div>
                        ) : (
                          <Button
                            size="sm"
                            variant="ghost"
                            disabled={busy || savingId === row.id}
                            onClick={() => setConfirmRemoveId(row.id)}
                          >
                            移除项目
                          </Button>
                        ))}
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>

      {activeWorktrees.length > 0 && (
        <>
          <h4>当前项目 Worktree（{activeWorktrees.length}）</h4>
          <div className="formGroup">
            {activeWorktrees.map((wt) => (
              <div key={wt.id} className="projectSettingsItem">
                <div className="projectSettingsHeader">
                  <Icon name="git-fork" size="sm" />
                  <div className="projectSettingsMeta">
                    <strong>{wt.branch || "Worktree"}</strong>
                    <small title={wt.path}>{wt.path}</small>
                  </div>
                  <div className="projectSettingsActions">
                    <Button
                      size="sm"
                      variant="ghost"
                      disabled={busy}
                      onClick={() => onRequestRemoveWorktree(wt)}
                    >
                      移除…
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export function AboutSettingsPanel({
  view,
  devRuntime,
  onToast,
}: {
  view: View;
  devRuntime?: DevRuntimeMeta | undefined;
  onToast: (toast: SettingsToastPayload) => void;
}) {
  const readyHarnesses = view.harnesses.filter((h) => h.id !== "acp" && !h.unavailable);
  const onlineMachines = (view.machines ?? []).filter((m) => m.connected).length;
  const totalMachines = Math.max(1, view.machines?.length ?? 1);
  const modeLabel = devRuntime
    ? `隔离开发模式（实例：${devRuntime.instance} · ${devRuntime.harnessMode === "test" ? "测试智能体" : "真实智能体"}）`
    : view.mode === "cli"
      ? "独立本机后台服务"
      : view.mode === "embedded"
        ? "应用内置后台服务"
        : "本地桌面模式";

  const copyDiagnostics = () => {
    const lines = [
      `Koto Desktop`,
      `协议版本: ${PROTOCOL_VERSION}`,
      `运行模式: ${modeLabel}`,
      `连接状态: ${view.connected ? "已连接" : "未连接"}`,
      `在线设备: ${onlineMachines}/${totalMachines}`,
      `已就绪编码工具: ${readyHarnesses.map((h) => h.name).join(", ") || "无"}`,
      ...(devRuntime ? [`工作目录: ${devRuntime.workspaceDir}`] : []),
    ];
    void navigator.clipboard?.writeText(lines.join("\n")).then(
      () => onToast({ message: "已复制诊断信息" }),
      () => onToast({ message: "复制失败，请检查剪贴板权限", tone: "danger" }),
    );
  };

  return (
    <div className="aboutSettings" data-settings-about="true">
      <h3>关于</h3>
      <h4>应用信息</h4>
      <div className="formGroup">
        <p className="about">
          <img src={logo} width="44" height="44" alt="" />
          <span>
            Koto Desktop
            <small>
              协议版本 {PROTOCOL_VERSION} · {view.connected ? "后台服务已连接" : "后台服务未连接"}
            </small>
          </span>
        </p>
        <div className="row aboutKvRow">
          <span>运行模式</span>
          <small className="aboutValue">{modeLabel}</small>
        </div>
        <div className="row aboutKvRow">
          <span>在线设备</span>
          <small className="aboutValue aboutNumeric">
            {onlineMachines} / {totalMachines}
          </small>
        </div>
        <div className="row aboutKvRow">
          <span>可用编码工具</span>
          <small className="aboutValue aboutNumeric">
            {readyHarnesses.length} 个
            {readyHarnesses.length > 0 ? `（${readyHarnesses.map((h) => h.name).join("、")}）` : ""}
          </small>
        </div>
        {devRuntime && (
          <div className="row aboutKvRow">
            <span>隔离工作目录</span>
            <small className="aboutValue aboutMono" title={devRuntime.workspaceDir}>
              {devRuntime.workspaceDir}
            </small>
          </div>
        )}
      </div>

      <h4>诊断</h4>
      <div className="formGroup">
        <div className="row aboutKvRow">
          <span>
            诊断摘要
            <small>复制协议版本、连接状态与已就绪智能体清单，便于排查问题</small>
          </span>
          <Button size="sm" variant="secondary" onClick={copyDiagnostics}>
            复制诊断信息
          </Button>
        </div>
      </div>
    </div>
  );
}
