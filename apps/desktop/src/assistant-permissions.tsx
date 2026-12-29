import type { ProjectSettingsData } from "@koto/client-core";
import { Button, HoverTip, Select } from "@koto/design";
import {
  type MindBindingStatus,
  minAuthorizationLevel,
  minRuntimeMode,
  RUNTIME_MODES,
} from "@koto/protocol";
import { type ReactNode, useEffect, useState } from "react";
import type { DesktopBridge, ProjectSettingsRequest, View } from "./access.ts";
import { AUTHORIZATION_LEVELS, authorizationLabels } from "./desktop/daily-settings-panels.tsx";
import { runtimeNames } from "./session-actions.ts";

type Props = {
  bridge: DesktopBridge;
  view: View;
  deviceGrant: NonNullable<MindBindingStatus["grants"]>[number];
  children: (projectCount: number) => ReactNode;
  deviceSwitch: ReactNode;
  expanded: boolean;
  name: string;
  grants: NonNullable<MindBindingStatus["grants"]>;
};

export function AssistantPermissions(props: Props) {
  const {
    deviceGrant: { machineId },
    view,
    bridge,
  } = props;
  const targetKey = view.targetKey ?? "";
  const device = view.machines?.find((item) => item.machineId === machineId);
  const online = device
    ? device.connected ||
      (!device.local &&
        (device.hubPresence ?? device.presence) === "online" &&
        view.hubStatus === "connected")
    : view.machineId === machineId && view.connected;
  const editable = !!(online && targetKey && bridge.projects);
  const [retry, setRetry] = useState(0);
  return (
    <DevicePermissions
      key={JSON.stringify([machineId, targetKey, editable, retry])}
      {...props}
      targetKey={targetKey}
      editable={editable}
      retry={() => setRetry(retry + 1)}
    />
  );
}

function DevicePermissions({
  bridge,
  deviceGrant,
  children,
  deviceSwitch,
  expanded,
  name,
  grants,
  targetKey,
  editable,
  retry,
}: Props & { targetKey: string; editable: boolean; retry: () => void }) {
  const { machineId } = deviceGrant;
  const [data, setData] = useState<ProjectSettingsData | null>();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    if (!editable || !bridge.projects) return;
    let active = true;
    setData(undefined);
    void bridge.projects({ kind: "read", machineId, targetKey }).then(
      (result) => {
        if (active) setData(result?.machine.machineId === machineId ? result : null);
      },
      () => {
        if (active) setData(null);
      },
    );
    return () => {
      active = false;
    };
  }, [bridge, editable, machineId, targetKey]);

  async function save(action: ProjectSettingsRequest) {
    if (saving) return;
    setSaving(true);
    setError(false);
    try {
      const next = await bridge.projects?.(action);
      if (next?.machine.machineId !== machineId) throw Error();
      setData(next);
    } catch {
      setError(true);
    } finally {
      setSaving(false);
    }
  }

  const cached = grants.filter((g) => g.machineId === machineId && g.projectId);
  const projects = data?.projects ?? cached;
  const reason = !editable
    ? "设备连接后可编辑授权"
    : data === null
      ? "无法读取设备授权"
      : "正在读取设备授权";
  const common = { name, targetKey, save, saving };
  return (
    <>
      <div className="row dailySettingsRow assistantMachineRow">
        {children(projects.length)}
        {data ? (
          <PermissionControls {...common} machine={data.machine} />
        ) : (
          <DisabledControls grant={deviceGrant} title="设备授权" reason={reason} />
        )}
        {deviceSwitch}
      </div>
      {expanded &&
        projects.map((project) => (
          <div className="row dailySettingsRow assistantProjectRow" key={project.projectId}>
            <span className="dailySettingsRowText">
              <strong
                className="assistantTitle"
                title={
                  "rootPath" in project ? `${project.name} · ${project.rootPath}` : project.name
                }
              >
                {project.name}
              </strong>
            </span>
            {"rootPath" in project ? (
              data && <PermissionControls {...common} machine={data.machine} project={project} />
            ) : (
              <DisabledControls grant={project} title={project.name} reason={reason} />
            )}
          </div>
        ))}
      {data === null && (
        <div className="row dailySettingsRow" role="alert">
          无法读取设备授权
          <Button size="sm" onClick={retry}>
            重试
          </Button>
        </div>
      )}
      {error && (
        <div className="row dailySettingsRow" role="alert">
          未能保存，请重新读取设备授权
          <Button size="sm" onClick={retry}>
            重新读取
          </Button>
        </div>
      )}
    </>
  );
}

function DisabledControls({
  grant,
  title,
  reason,
}: {
  grant: Props["deviceGrant"];
  title: string;
  reason: string;
}) {
  return (
    <div className="assistantPermissionControls">
      {[
        ["跨设备授权", authorizationLabels[grant.authorizationLevel]],
        ["执行权限", runtimeNames[grant.mindMaxRuntimeMode]],
      ].map(([label, value]) => (
        <HoverTip key={label} content={reason}>
          <Select.Root disabled>
            <Select.Trigger aria-label={`${title} · ${label}`} aria-description={reason}>
              <Select.Value placeholder={value} />
              <Select.Icon />
            </Select.Trigger>
          </Select.Root>
        </HoverTip>
      ))}
    </div>
  );
}

function PermissionControls({
  machine,
  project,
  name,
  targetKey,
  save,
  saving,
}: {
  machine: ProjectSettingsData["machine"];
  project?: ProjectSettingsData["projects"][number];
  name: string;
  targetKey: string;
  save: (action: ProjectSettingsRequest) => Promise<void>;
  saving: boolean;
}) {
  const deviceAuth = machine.effectiveAuthorizationLevel ?? "context-only";
  const deviceMode = machine.effectiveMindMaxRuntimeMode ?? "approval-required";
  const maxRuntimeMode = minRuntimeMode(
    machine.maxRuntimeMode,
    project?.maxRuntimeMode ?? machine.maxRuntimeMode,
  );
  const authCap = project
    ? minAuthorizationLevel(machine.localCeiling, deviceAuth)
    : machine.localCeiling;
  const modeCap = minRuntimeMode(
    machine.mindMaxRuntimeMode,
    maxRuntimeMode,
    project ? deviceMode : "full-access",
  );
  const initialAuth = minAuthorizationLevel(authCap, project?.authorizationLevel ?? deviceAuth);
  const initialMode = minRuntimeMode(modeCap, project?.mindMaxRuntimeMode ?? deviceMode);
  const [auth, setAuth] = useState(initialAuth);
  const [mode, setMode] = useState(initialMode);
  useEffect(() => {
    setAuth(minAuthorizationLevel(initialAuth, authCap));
    setMode(minRuntimeMode(initialMode, modeCap));
  }, [initialAuth, initialMode, authCap, modeCap]);
  const dirty = auth !== initialAuth || mode !== initialMode;
  const base = {
    machineId: machine.machineId,
    epochId: machine.epochId,
    targetKey,
    authorizationLevel: auth,
    mindMaxRuntimeMode: mode,
  };
  const action: ProjectSettingsRequest = project
    ? {
        ...base,
        kind: "policy",
        maxRuntimeMode,
        projectId: project.projectId,
        rootPath: project.rootPath,
        updatedAt: project.updatedAt,
      }
    : { ...base, kind: "grant" };
  const title = project?.name ?? "设备授权";
  return (
    <div className="assistantPermissionControls">
      <Select.Root
        value={auth}
        disabled={saving}
        onValueChange={(next) => {
          const level = AUTHORIZATION_LEVELS.find((value) => value === next);
          if (level) setAuth(level);
        }}
      >
        <Select.Trigger aria-label={`${title} · ${name}跨设备授权`}>
          <Select.Value />
          <Select.Icon />
        </Select.Trigger>
        <Select.Content align="end" className="settingsSelectMenu">
          {AUTHORIZATION_LEVELS.map((level) => (
            <Select.Item
              key={level}
              value={level}
              disabled={minAuthorizationLevel(level, authCap) !== level}
            >
              {authorizationLabels[level]}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
      <Select.Root
        value={mode}
        disabled={saving}
        onValueChange={(next) => {
          const value = RUNTIME_MODES.find((item) => item === next);
          if (value) setMode(value);
        }}
      >
        <Select.Trigger aria-label={`${title} · ${name}执行权限`}>
          <Select.Value />
          <Select.Icon />
        </Select.Trigger>
        <Select.Content align="end" className="settingsSelectMenu">
          {RUNTIME_MODES.map((value) => (
            <Select.Item
              key={value}
              value={value}
              disabled={minRuntimeMode(value, modeCap) !== value}
            >
              {runtimeNames[value]}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
      {dirty && (
        <Button
          size="sm"
          variant="primary"
          disabled={saving}
          data-projects-action={JSON.stringify(action)}
          onClick={() => void save(action)}
        >
          保存授权
        </Button>
      )}
    </div>
  );
}
