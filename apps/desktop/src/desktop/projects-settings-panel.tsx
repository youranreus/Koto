import type { ProjectSettingsData } from "@koto/client-core";
import { Button, Icon, Switch, TextArea } from "@koto/design";
import {
  type AuthorizationLevel,
  minAuthorizationLevel,
  minRuntimeMode,
  PROTOCOL_VERSION,
  RUNTIME_MODES,
  type RuntimeMode,
} from "@koto/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import logo from "../../assets/app-icon/icon-128.png";
import type { DesktopBridge, ProjectSettingsRequest, View } from "../access.ts";
import { copyText } from "../clipboard.ts";
import { runtimeNames } from "../session-actions.ts";
import { useCopyFeedback } from "../use-copy-feedback.ts";
import {
  AUTHORIZATION_LEVELS,
  authorizationLabels,
  SettingsSelectField,
} from "./daily-settings-panels.tsx";
import { DeviceTabs } from "./device-tabs.tsx";
import type { DevRuntimeMeta } from "./runtime.ts";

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

function ProjectAuthorizationCard({
  row,
  detail,
  machineDetail,
  targetKey,
  assistantName,
  busy,
  saving,
  onSendAction,
}: {
  row: ProjectRowView;
  detail: ProjectSettingsData["projects"][number];
  machineDetail: ProjectSettingsData["machine"];
  targetKey: string;
  assistantName: string;
  busy: boolean;
  saving: boolean;
  onSendAction: (
    projectId: string,
    action: ProjectSettingsRequest,
    successMessage: string,
  ) => Promise<void>;
}) {
  const authCap = minAuthorizationLevel(
    machineDetail.localCeiling,
    machineDetail.effectiveAuthorizationLevel ?? "context-only",
  );
  const maxCap = machineDetail.maxRuntimeMode;
  const mindCap = minRuntimeMode(
    machineDetail.mindMaxRuntimeMode,
    machineDetail.maxRuntimeMode,
    machineDetail.effectiveMindMaxRuntimeMode ?? "approval-required",
  );

  const initialAuth = minAuthorizationLevel(authCap, detail.authorizationLevel ?? authCap);
  const initialMax = minRuntimeMode(maxCap, detail.maxRuntimeMode ?? maxCap);
  const initialMind = minRuntimeMode(mindCap, initialMax, detail.mindMaxRuntimeMode ?? mindCap);
  const initialInstructions = detail.projectInstructions ?? "";
  const [instructions, setInstructions] = useState(initialInstructions);
  const initialSetup = detail.worktreeSetupCommand ?? "";
  const initialMainDispatch = Boolean(detail.allowMainWorkspaceDispatch);

  const [auth, setAuth] = useState<AuthorizationLevel>(initialAuth);
  const [maxMode, setMaxMode] = useState<RuntimeMode>(initialMax);
  const [mindMode, setMindMode] = useState<RuntimeMode>(initialMind);
  const [setupDraft, setSetupDraft] = useState<string>(initialSetup);
  const [mainDispatch, setMainDispatch] = useState<boolean>(initialMainDispatch);
  const [confirmRemove, setConfirmRemove] = useState(false);

  useEffect(() => {
    setAuth(initialAuth);
    setMaxMode(initialMax);
    setMindMode(initialMind);
  }, [initialAuth, initialMax, initialMind]);
  useEffect(() => setInstructions(initialInstructions), [initialInstructions]);
  useEffect(() => {
    setSetupDraft(initialSetup);
    setMainDispatch(initialMainDispatch);
  }, [initialSetup, initialMainDispatch]);

  const baseAction = {
    machineId: machineDetail.machineId,
    epochId: machineDetail.epochId,
    projectId: detail.projectId,
    updatedAt: detail.updatedAt,
    rootPath: detail.rootPath,
    targetKey,
  };

  const policyDirty = auth !== initialAuth || maxMode !== initialMax || mindMode !== initialMind;
  const editDirty = setupDraft !== initialSetup || mainDispatch !== initialMainDispatch;

  const policyAction: ProjectSettingsRequest = {
    ...baseAction,
    kind: "policy",
    authorizationLevel: auth,
    maxRuntimeMode: maxMode,
    mindMaxRuntimeMode: minRuntimeMode(mindMode, maxMode),
  };

  const editAction: ProjectSettingsRequest = {
    ...baseAction,
    kind: "edit",
    worktreeSetupCommand: setupDraft,
    allowMainWorkspaceDispatch: mainDispatch,
  };

  const instructionAction: ProjectSettingsRequest = {
    ...baseAction,
    kind: "instructions",
    projectInstructions: instructions,
  };
  const removeAction: ProjectSettingsRequest = {
    ...baseAction,
    kind: "remove",
  };

  const disabled = busy || saving;

  return (
    <div className="projectSettingsDetail">
      <SettingsSelectField
        label="项目权限上限"
        description={`不得超过当前设备上限（${runtimeNames[maxCap]}）`}
        value={maxMode}
        disabled={disabled}
        pickerId={row.id}
        options={RUNTIME_MODES.map((mode) => ({
          value: mode,
          label: runtimeNames[mode],
          disabled: minRuntimeMode(mode, maxCap) !== mode,
        }))}
        onValueChange={(mode) => {
          setMaxMode(mode);
          setMindMode((prev) => minRuntimeMode(prev, mode));
        }}
      />

      <SettingsSelectField
        label={`${assistantName}跨设备授权`}
        description={`受本机与设备上限约束（最高「${authorizationLabels[authCap]}」）`}
        value={auth}
        disabled={disabled}
        options={AUTHORIZATION_LEVELS.map((level) => ({
          value: level,
          label: authorizationLabels[level],
          disabled: minAuthorizationLevel(level, authCap) !== level,
        }))}
        onValueChange={setAuth}
      />

      <SettingsSelectField
        label={`${assistantName}执行权限`}
        description={`最高可选「${runtimeNames[minRuntimeMode(mindCap, maxMode)]}」`}
        value={mindMode}
        disabled={disabled}
        options={RUNTIME_MODES.map((mode) => ({
          value: mode,
          label: runtimeNames[mode],
          disabled: minRuntimeMode(mode, mindCap, maxMode) !== mode,
        }))}
        onValueChange={setMindMode}
      />

      {policyDirty && (
        <div className="dailySettingsActions">
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => {
              setAuth(initialAuth);
              setMaxMode(initialMax);
              setMindMode(initialMind);
            }}
          >
            取消
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={disabled}
            data-projects-action={JSON.stringify(policyAction)}
            onClick={() => void onSendAction(row.id, policyAction, `已保存「${row.name}」项目授权`)}
          >
            保存授权
          </Button>
        </div>
      )}

      <div className="projectDetailCol">
        <span className="projectDetailLabel">
          项目提示词
          <small>适用于主目录和所有 Worktree 的编程会话，保存后从下一轮生效</small>
        </span>
        <div className="projectSetupRow">
          <TextArea
            aria-label={`${row.name} 项目提示词`}
            rows={5}
            value={instructions}
            disabled={disabled}
            data-projects-action={JSON.stringify(instructionAction)}
            onChange={(e) => setInstructions(e.target.value)}
            onBlur={() => {
              if (!disabled && instructions !== initialInstructions)
                void onSendAction(row.id, instructionAction, "已保存项目提示词");
            }}
          />
        </div>
      </div>
      <div className="projectDetailCol">
        <span className="projectDetailLabel">
          Worktree 初始化脚本
          <small>新建 Worktree 后自动执行，仅填写你信任的命令</small>
        </span>
        <div className="projectSetupRow">
          <TextArea
            aria-label={`${row.name} Worktree 初始化脚本`}
            rows={2}
            maxLength={65536}
            placeholder="例如：pnpm install"
            value={setupDraft}
            disabled={busy}
            onChange={(e) => setSetupDraft(e.target.value)}
          />
        </div>
      </div>

      <label className="projectMainDispatchRow" htmlFor={`main-dispatch-${row.id}`}>
        <span className="projectDetailLabel">
          允许{assistantName}在主目录派发任务
          <small>关闭时，{assistantName}仅在独立 Worktree 中创建或推进任务</small>
        </span>
        <Switch
          id={`main-dispatch-${row.id}`}
          aria-label={`允许${assistantName}在主目录派发任务`}
          checked={mainDispatch}
          disabled={disabled}
          onCheckedChange={setMainDispatch}
        />
      </label>

      {editDirty && (
        <div className="dailySettingsActions">
          <Button
            size="sm"
            variant="ghost"
            disabled={disabled}
            onClick={() => {
              setSetupDraft(initialSetup);
              setMainDispatch(initialMainDispatch);
            }}
          >
            取消
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={disabled}
            data-projects-action={JSON.stringify(editAction)}
            onClick={() => void onSendAction(row.id, editAction, `已保存「${row.name}」项目设置`)}
          >
            保存项目
          </Button>
        </div>
      )}

      <div className="projectDetailFooter">
        <small>仅从项目列表移除，不会删除本地目录与代码文件</small>
        {confirmRemove ? (
          <div className="projectRemoveConfirm">
            <Button
              size="sm"
              variant="ghost"
              disabled={disabled}
              onClick={() => setConfirmRemove(false)}
            >
              取消
            </Button>
            <Button
              size="sm"
              variant="danger"
              disabled={disabled}
              data-projects-action={JSON.stringify(removeAction)}
              onClick={() =>
                void onSendAction(row.id, removeAction, `已从列表移除项目「${row.name}」`).then(
                  () => setConfirmRemove(false),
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
            disabled={disabled}
            onClick={() => setConfirmRemove(true)}
          >
            移除项目
          </Button>
        )}
      </div>
    </div>
  );
}

export function ProjectsSettingsPanel({
  bridge,
  view,
  busy,
  onAddProject,
  onRequestRemoveWorktree,
  onToast,
}: {
  bridge: DesktopBridge;
  view: View;
  busy: boolean;
  onAddProject?: (() => Promise<void> | void) | undefined;
  onRequestRemoveWorktree: (wt: { id: string; branch: string; path: string }) => void;
  onToast: (toast: SettingsToastPayload) => void;
}) {
  const machines = view.machines ?? [];
  const [selectedMachineId, setSelectedMachineId] = useState<string | undefined>(view.machineId);
  const activeMachineId =
    machines.find((m) => m.machineId === selectedMachineId)?.machineId ??
    view.machineId ??
    machines[0]?.machineId;
  const activeMachine = machines.find((m) => m.machineId === activeMachineId);

  const [settingsData, setSettingsData] = useState<ProjectSettingsData | undefined>(undefined);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [savingId, setSavingId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const loadGenRef = useRef(0);

  const targetKey = view.targetKey;
  const activeMachineOnline = activeMachine
    ? activeMachine.connected ||
      (!activeMachine.local &&
        (activeMachine.hubPresence ?? activeMachine.presence) === "online" &&
        view.hubStatus === "connected")
    : view.connected;
  const loadProjects = useCallback(async () => {
    const reqId = ++loadGenRef.current;
    if (!bridge.projects || !targetKey || !activeMachineId || !activeMachineOnline) {
      setSettingsData(undefined);
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const data = await bridge.projects({ kind: "read", targetKey, machineId: activeMachineId });
      if (reqId !== loadGenRef.current) return;
      if (data) setSettingsData(data);
    } catch {
      if (reqId !== loadGenRef.current) return;
      // Fall back gracefully to view.directory/view.projects when bridge.projects is unavailable.
    } finally {
      if (reqId === loadGenRef.current) setLoading(false);
    }
  }, [bridge, targetKey, activeMachineId, activeMachineOnline]);

  useEffect(() => {
    void loadProjects();
  }, [loadProjects]);

  const rows = useMemo<ProjectRowView[]>(() => {
    if (settingsData && activeMachineId && settingsData.machine.machineId === activeMachineId) {
      return settingsData.projects.map((p) => ({
        id: p.projectId,
        name: p.name,
        path: p.rootPath,
        machineId: settingsData.machine.machineId,
        machineName: activeMachine?.local ? "本机" : (activeMachine?.name ?? "设备"),
        online: activeMachine ? activeMachine.connected : view.connected,
        detail: p,
      }));
    }
    const locations = view.directory?.locations ?? [];
    if (locations.length > 0) {
      const filtered = activeMachineId
        ? locations.filter((loc) => loc.machineId === activeMachineId)
        : locations;
      return filtered.flatMap((loc) =>
        loc.projects.map((p) => ({
          id: p.id,
          name: p.name,
          path: p.path,
          machineId: loc.machineId,
          machineName: loc.machine,
          online: loc.online,
        })),
      );
    }
    if (activeMachineId && activeMachineId !== view.machineId) return [];
    return view.projects.map((p) => ({
      id: p.id,
      name: p.name,
      path: p.path,
      machineId: view.machineId ?? "",
      machineName: "本机",
      online: view.connected,
    }));
  }, [
    settingsData,
    activeMachineId,
    activeMachine,
    view.directory?.locations,
    view.projects,
    view.machineId,
    view.connected,
  ]);

  const machineCount =
    machines.length > 1 ? machines.length : new Set(rows.map((r) => r.machineId)).size;
  const machineDetail = settingsData?.machine;
  const assistantName = view.assistantName || "助理";

  const sendProjectAction = async (
    projectId: string,
    action: ProjectSettingsRequest,
    successMessage: string,
  ) => {
    if (!bridge.projects) return;
    const generation = loadGenRef.current;
    setSavingId(projectId);
    try {
      const next = await bridge.projects(action);
      if (!next) throw Error();
      if (generation === loadGenRef.current) setSettingsData(next);
      onToast({ message: successMessage });
    } catch {
      onToast({
        message: "操作失败，请核对设备连接和授权上限后重试",
        tone: "danger",
      });
    } finally {
      setSavingId(null);
    }
  };

  const activeWorktrees =
    activeMachineId === view.machineId &&
    view.workspaceOptions?.git &&
    view.workspaceOptions.worktrees.length > 0
      ? view.workspaceOptions.worktrees
      : [];

  const canAddLocal = Boolean(
    onAddProject && !view.remote && view.connected && (!activeMachine || activeMachine.local),
  );

  return (
    <div className="projectsSettings" data-settings-projects="true">
      <div className="dailySettingsHeaderRow">
        <h3>项目</h3>
        <div className="dailySettingsActions">
          <Button
            size="sm"
            variant="ghost"
            disabled={busy || loading || !activeMachineOnline}
            onClick={() => void loadProjects()}
          >
            刷新
          </Button>
          {canAddLocal && (
            <Button
              size="sm"
              variant="secondary"
              disabled={busy}
              onClick={() => {
                void Promise.resolve(onAddProject?.()).then(() => void loadProjects());
              }}
            >
              <Icon name="folder-plus" size="xs" />
              添加项目文件夹
            </Button>
          )}
        </div>
      </div>

      <DeviceTabs
        devices={machines}
        selected={activeMachineId}
        onSelect={(id) => {
          setSelectedMachineId(id);
          setExpandedId(null);
        }}
      />

      <h4 className="dailyNumeric">已添加项目（{rows.length}）</h4>
      <div className="formGroup" data-setting-id="projects-list">
        {rows.length === 0 ? (
          <div className="settingsEmptyRow">
            <span>
              {activeMachine && !activeMachine.local
                ? "该设备上还没有项目"
                : "还没有项目，点击「添加项目文件夹」开始"}
            </span>
          </div>
        ) : (
          rows.map((row) => {
            const rowKey = `${row.machineId}:${row.id}`;
            const isExpanded = expandedId === rowKey;
            const detail = row.detail;
            const canManage = Boolean(bridge.projects && detail && machineDetail && targetKey);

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
                    {canManage && (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-expanded={isExpanded}
                        aria-label={`${isExpanded ? "收起" : "管理"}项目 ${row.name}`}
                        onClick={() => setExpandedId(isExpanded ? null : rowKey)}
                      >
                        <Icon name={isExpanded ? "chevron-up" : "chevron-down"} size="xs" />
                      </Button>
                    )}
                  </div>
                </div>

                {isExpanded && canManage && detail && machineDetail && targetKey && (
                  <ProjectAuthorizationCard
                    key={rowKey}
                    row={row}
                    detail={detail}
                    machineDetail={machineDetail}
                    targetKey={targetKey}
                    assistantName={assistantName}
                    busy={busy}
                    saving={savingId === row.id}
                    onSendAction={sendProjectAction}
                  />
                )}
              </div>
            );
          })
        )}
      </div>

      {activeWorktrees.length > 0 && (
        <>
          <h4 className="dailyNumeric">当前项目 Worktree（{activeWorktrees.length}）</h4>
          <div className="formGroup" data-setting-id="projects-worktrees">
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

declare const __KOTO_VERSION__: string;

export function AboutSettingsPanel({
  view,
  devRuntime,
  onToast,
}: {
  view: View;
  devRuntime?: DevRuntimeMeta | undefined;
  onToast: (toast: SettingsToastPayload) => void;
}) {
  const version = typeof __KOTO_VERSION__ === "string" ? __KOTO_VERSION__ : "开发版";
  const readyHarnesses = view.harnesses.filter((h) => h.id !== "acp" && !h.unavailable);
  const onlineMachines = (view.machines ?? []).filter((m) => m.connected).length;
  const totalMachines = Math.max(1, view.machines?.length ?? 1);
  const modeLabel = devRuntime
    ? `隔离开发模式（实例：${devRuntime.instance} · ${devRuntime.harnessMode === "test" ? "测试智能体" : "真实智能体"}）`
    : view.mode === "cli"
      ? "日常实例 · 外部 CLI 本机后台服务"
      : view.mode === "remote"
        ? "日常实例 · 仅远程模式"
        : "日常实例 · 应用托管本机后台服务";

  const [copied, confirmCopy] = useCopyFeedback();
  const copyDiagnostics = () => {
    const lines = [
      `Koto Desktop ${version}`,
      `协议版本: ${PROTOCOL_VERSION}`,
      `运行模式: ${modeLabel}`,
      `后台服务: ${view.connected ? "已连接" : "未连接"}`,
      `在线设备: ${onlineMachines}/${totalMachines}`,
      `已就绪编码工具: ${readyHarnesses.map((h) => h.name).join(", ") || "无"}`,
      ...(view.installationPath ? [`安装位置: ${view.installationPath}`] : []),
      ...(devRuntime
        ? [`隔离工作目录: ${devRuntime.workspaceDir}`, `隔离数据目录: ${devRuntime.desktopDataDir}`]
        : []),
    ];
    void confirmCopy("diagnostics", () => copyText(lines.join("\n"))).then((ok) => {
      if (ok) onToast({ message: "已复制诊断信息" });
    });
  };

  return (
    <div className="aboutSettings" data-settings-about="true">
      <h3>关于</h3>
      <h4>应用信息</h4>
      <div className="formGroup">
        <p className="about" data-setting-id="about-version">
          <img src={logo} width="44" height="44" alt="" />
          <span>
            Koto Desktop
            <small>
              <button
                type="button"
                className="aboutVersion"
                aria-label="复制版本信息"
                onClick={() =>
                  void confirmCopy("version", () => copyText(version)).then((ok) => {
                    if (ok) onToast({ message: "已复制版本信息" });
                  })
                }
              >
                {version}
                <Icon name={copied === "version" ? "check" : "copy"} size="sm" />
              </button>
            </small>
          </span>
        </p>
        <div className="row aboutKvRow" data-setting-id="about-mode">
          <span>运行模式</span>
          <small className="aboutValue">{modeLabel}</small>
        </div>
        <div className="row aboutKvRow" data-setting-id="about-machines">
          <span>在线设备</span>
          <small className="aboutValue aboutNumeric">
            {onlineMachines} / {totalMachines}
          </small>
        </div>
        <div className="row aboutKvRow" data-setting-id="about-harnesses">
          <span>可用编码工具</span>
          <small className="aboutValue aboutNumeric">
            {readyHarnesses.length} 个
            {readyHarnesses.length > 0 ? `（${readyHarnesses.map((h) => h.name).join("、")}）` : ""}
          </small>
        </div>
        {devRuntime && (
          <div className="row aboutKvRow" data-setting-id="about-workspace">
            <span>隔离工作目录</span>
            <small className="aboutValue aboutMono" title={devRuntime.workspaceDir}>
              {devRuntime.workspaceDir}
            </small>
          </div>
        )}
      </div>

      <h4>诊断</h4>
      <div className="formGroup">
        <div className="row aboutKvRow" data-setting-id="about-diagnostics">
          <span>
            诊断摘要
            <small>复制协议版本、连接状态与已就绪智能体清单，便于排查问题</small>
          </span>
          <Button size="sm" variant="secondary" onClick={copyDiagnostics}>
            <Icon name={copied === "diagnostics" ? "check" : "copy"} size="sm" />
            复制诊断信息
          </Button>
        </div>
      </div>
    </div>
  );
}
