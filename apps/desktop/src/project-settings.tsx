import type { ProjectSettingsData } from "@koto/client-core";
import { Button, Icon, Select, Switch, TextArea } from "@koto/design";
import { minAuthorizationLevel, minRuntimeMode } from "@koto/protocol";
import { useEffect, useId, useState } from "react";
import type { DesktopBridge, Device, Intent, ProjectSettingsRequest, View } from "./access.ts";
import styles from "./project-settings.module.css";
import { runtimeNames } from "./session-actions.ts";
import { useCopyFeedback } from "./use-copy-feedback.ts";

interface Props {
  bridge: DesktopBridge;
  view: View;
  run: (intent: Intent) => Promise<View | undefined>;
  busy: boolean;
}
type Machine = ProjectSettingsData["machine"];
type Project = ProjectSettingsData["projects"][number];
const levels = {
  "context-only": "仅上下文",
  "read-only": "只读",
  "approve-required": "需审批",
  "auto-dispatch": "自动派发",
};
function Choice<T extends string>({
  label,
  value,
  items,
  allowed,
  set,
  disabled = false,
}: {
  label: string;
  value: T;
  items: Record<T, string>;
  allowed?: (value: T) => boolean;
  disabled?: boolean;
  set: (value: T) => void;
}) {
  const id = useId();
  return (
    <label htmlFor={id}>
      {label}
      <Select.Root disabled={disabled} value={value} onValueChange={(v) => set(v as T)}>
        <Select.Trigger id={id} aria-label={label}>
          <Select.Value />
          <Select.Icon />
        </Select.Trigger>
        <Select.Content>
          {(Object.keys(items) as T[]).map((id) => (
            <Select.Item key={id} disabled={allowed && !allowed(id)} value={id}>
              {items[id]}
            </Select.Item>
          ))}
        </Select.Content>
      </Select.Root>
    </label>
  );
}
interface ActionProps {
  send: (action: ProjectSettingsRequest) => void;
  action: ProjectSettingsRequest;
  label: string;
  confirm?: string;
}
function Action({ action, label, send, confirm }: ActionProps) {
  const [ask, setAsk] = useState(false);
  if (confirm && !ask) return <Button onClick={() => setAsk(true)}>{label}</Button>;
  return (
    <div className={styles.actions}>
      {confirm && <Button onClick={() => setAsk(false)}>取消</Button>}
      <Button
        data-projects-action={JSON.stringify(action)}
        onClick={() => {
          setAsk(false);
          send(action);
        }}
      >
        {confirm ?? label}
      </Button>
    </div>
  );
}
type Editor = { machine: Machine; targetKey: string; name: string; send: ActionProps["send"] };
function Draft({ project: p, machine: m, targetKey, send, name }: Editor & { project: Project }) {
  const scriptId = useId(),
    mainId = useId();
  const [command, set] = useState(p.worktreeSetupCommand ?? "");
  const [main, toggle] = useState(!!p.allowMainWorkspaceDispatch);
  const selected = {
    machineId: m.machineId,
    epochId: m.epochId,
    projectId: p.projectId,
    updatedAt: p.updatedAt,
    rootPath: p.rootPath,
    targetKey,
  };
  const dirty =
    command !== (p.worktreeSetupCommand ?? "") || main !== !!p.allowMainWorkspaceDispatch;
  return (
    <section>
      <h3>{p.name}</h3>
      <p>{p.rootPath}</p>
      <label htmlFor={scriptId}>
        Worktree 初始化脚本
        <TextArea
          id={scriptId}
          rows={3}
          maxLength={65536}
          value={command}
          onChange={(e) => set(e.target.value)}
        />
      </label>
      <p>新建 Worktree 后会自动执行，只填写你信任的命令</p>
      <label htmlFor={mainId}>
        <Switch
          id={mainId}
          aria-label={`允许${name}在主目录派发任务`}
          checked={main}
          onCheckedChange={toggle}
        />
        允许{name}在主目录派发任务
      </label>
      {dirty && (
        <div className={styles.actions}>
          <Button
            onClick={() => {
              set(p.worktreeSetupCommand ?? "");
              toggle(!!p.allowMainWorkspaceDispatch);
            }}
          >
            取消
          </Button>
          <Action
            send={send}
            label="保存项目"
            action={{
              ...selected,
              kind: "edit",
              worktreeSetupCommand: command,
              allowMainWorkspaceDispatch: main,
            }}
          />
        </div>
      )}
      <p>仅从列表移除，不删除本地文件</p>
      <Action
        send={send}
        label="移除项目"
        confirm="确认移除"
        action={{ ...selected, kind: "remove" }}
      />
    </section>
  );
}
function Permissions({
  machine: m,
  project: p,
  targetKey,
  name,
  send,
  ceiling = false,
}: Editor & { project?: Project; ceiling?: boolean }) {
  const authCap = p
    ? minAuthorizationLevel(m.localCeiling, m.effectiveAuthorizationLevel ?? "context-only")
    : m.localCeiling;
  const maxCap = p ? m.maxRuntimeMode : "full-access";
  const mindCap = minRuntimeMode(
    m.mindMaxRuntimeMode,
    m.maxRuntimeMode,
    p ? (m.effectiveMindMaxRuntimeMode ?? "approval-required") : "full-access",
  );
  const initialAuth = ceiling
    ? m.localCeiling
    : minAuthorizationLevel(
        authCap,
        p ? (p.authorizationLevel ?? authCap) : (m.effectiveAuthorizationLevel ?? "context-only"),
      );
  const initialMax = minRuntimeMode(maxCap, p?.maxRuntimeMode ?? m.maxRuntimeMode);
  const initialMind = ceiling
    ? m.mindMaxRuntimeMode
    : minRuntimeMode(
        mindCap,
        initialMax,
        p
          ? (p.mindMaxRuntimeMode ?? mindCap)
          : (m.effectiveMindMaxRuntimeMode ?? "approval-required"),
      );
  const [auth, setAuth] = useState(initialAuth);
  const [max, setMax] = useState(initialMax);
  const [mind, setMind] = useState(initialMind);
  const terminalId = useId();
  const [terminal, setTerminal] = useState(m.allowRemoteTerminal);
  const dirty =
    auth !== initialAuth ||
    max !== initialMax ||
    mind !== initialMind ||
    terminal !== m.allowRemoteTerminal;
  const target = {
    machineId: m.machineId,
    epochId: m.epochId,
    targetKey,
    mindMaxRuntimeMode: mind,
  };
  const action: ProjectSettingsRequest = ceiling
    ? {
        ...target,
        kind: "ceiling",
        localCeiling: auth,
        maxRuntimeMode: max,
        allowRemoteTerminal: terminal,
      }
    : p
      ? {
          ...target,
          kind: "policy",
          authorizationLevel: auth,
          maxRuntimeMode: max,
          projectId: p.projectId,
          rootPath: p.rootPath,
          updatedAt: p.updatedAt,
        }
      : { ...target, kind: "grant", authorizationLevel: auth };
  return (
    <section>
      <h3>{ceiling ? "本机安全上限" : p ? `项目授权 · ${p.name}` : "设备授权"}</h3>
      {p && <p>{p.rootPath}</p>}
      {!ceiling && (
        <p>
          授权上限为{levels[authCap]}，{name}执行权限最高可选{runtimeNames[mindCap]}
        </p>
      )}
      <Choice
        label={`${name}跨设备授权`}
        items={levels}
        value={auth}
        allowed={(id) => ceiling || minAuthorizationLevel(id, authCap) === id}
        set={setAuth}
      />
      {(ceiling || p) && (
        <Choice
          label="会话执行权限"
          items={runtimeNames}
          value={max}
          allowed={(id) => minRuntimeMode(id, maxCap) === id}
          set={(value) => {
            setMax(value);
            if (!ceiling) setMind(minRuntimeMode(value, mind));
          }}
        />
      )}
      <Choice
        label={`${name}执行权限`}
        items={runtimeNames}
        value={mind}
        allowed={(id) => ceiling || minRuntimeMode(id, mindCap, max) === id}
        set={setMind}
      />
      {ceiling && (
        <label htmlFor={terminalId}>
          <Switch
            id={terminalId}
            aria-label="允许远程终端"
            checked={terminal}
            onCheckedChange={setTerminal}
          />
          允许远程终端，关闭后将断开现有远程终端
        </label>
      )}
      {dirty && (
        <div className={styles.actions}>
          <Button
            onClick={() => {
              setAuth(initialAuth);
              setMax(initialMax);
              setMind(initialMind);
              setTerminal(m.allowRemoteTerminal);
            }}
          >
            取消
          </Button>
          <Action label={ceiling ? "保存上限" : "保存授权"} action={action} send={send} />
        </div>
      )}
    </section>
  );
}
function DeviceEditor({
  view,
  bridge,
  run,
  busy,
  device,
  hub,
}: { device: Device; hub: boolean } & Props) {
  const targetKey = view.targetKey ?? "";
  const machineId = device.machineId;
  const [data, show] = useState<ProjectSettingsData>();
  const [pending, wait] = useState(true);
  const [error, fail] = useState("");
  const [notice, tell] = useState("");
  const request = () => ({ targetKey, machineId, kind: "read" as const });
  const [query, refresh] = useState(request);
  const read = bridge.projects;
  useEffect(() => {
    let current = true;
    wait(true);
    fail("");
    tell("");
    if (!read) {
      fail("设备连接失败，请刷新重试");
      wait(false);
      return;
    }
    void read(query)
      .then((result) => {
        if (current) show(result);
      })
      .catch(() => {
        if (current) {
          fail("设备连接失败，请刷新重试");
          show(undefined);
        }
      })
      .finally(() => {
        if (current) wait(false);
      });
    return () => {
      current = false;
    };
  }, [read, query]);
  async function send(action: ProjectSettingsRequest) {
    wait(true);
    fail("");
    tell("");
    try {
      const result = await bridge.projects?.(action);
      if (!result) throw Error();
      show(result);
      tell(action.kind === "remove" ? "已移除项目" : "已保存");
    } catch {
      fail("操作失败，请核对设备连接和授权上限后重试");
    } finally {
      wait(false);
    }
  }
  async function add() {
    wait(true);
    fail("");
    tell("");
    try {
      const result = await run({ kind: "pick", targetKey });
      if (!result || result.error) throw Error();
      refresh(request());
    } catch {
      fail("无法添加项目，请检查文件夹和设备连接");
      wait(false);
    }
  }
  const props = data && {
    machine: data.machine,
    targetKey,
    name: view.assistantName || "助理",
    send,
  };
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <fieldset disabled={busy || pending}>
        <div className={styles.actions}>
          <Button onClick={() => refresh(request())}>刷新</Button>
          {!hub && device.local && !view.remote && <Button onClick={add}>添加项目文件夹</Button>}
        </div>
        {data && props && (
          <>
            {hub && device.local && (
              <Permissions key={`ceiling${JSON.stringify(data.machine)}`} {...props} ceiling />
            )}
            {hub && <Permissions key={`grant${JSON.stringify(data.machine)}`} {...props} />}
            {data.projects.length === 0 && <p>该设备上还没有项目</p>}
            {data.projects.map((p) =>
              hub ? (
                <Permissions key={JSON.stringify([data.machine, p])} {...props} project={p} />
              ) : (
                <Draft key={JSON.stringify(p)} {...props} project={p} />
              ),
            )}
          </>
        )}
      </fieldset>
    </>
  );
}
function Devices(props: Props & { hub: boolean }) {
  const { view, busy } = props;
  const items = view.machines ?? [];
  const [id, choose] = useState(view.machineId);
  const device = items.find((d) => d.machineId === id) ?? items[0];
  if (!device) return <p>连接设备后即可管理项目和授权</p>;
  return (
    <div className={styles.rows}>
      <Choice
        disabled={busy}
        label="选择设备"
        value={device.machineId}
        items={Object.fromEntries(
          items.map((item) => [
            item.machineId,
            item.local ? "本机" : `${item.name} · ${item.machineId}`,
          ]),
        )}
        set={choose}
      />
      <DeviceEditor
        {...props}
        key={JSON.stringify([view.targetKey, device.machineId])}
        device={device}
      />
    </div>
  );
}
export function ProjectSettings(props: Props) {
  return <Devices {...props} hub={false} />;
}
export function HubSettings(props: Props) {
  const { bridge, view, run, busy } = props;
  const [error, fail] = useState("");
  const [notice, tell] = useState("");
  const [pending, wait] = useState(false);
  const targetKey = view.targetKey ?? "";
  const [copied, confirmCopy] = useCopyFeedback();
  const status = view.hubStatus ?? "unpaired";
  async function send(action: ProjectSettingsRequest | { kind: "pair" | "reconnectHub" }) {
    wait(true);
    fail("");
    tell("");
    try {
      if (!("targetKey" in action)) {
        const result = await run({ ...action, targetKey });
        if (result?.error) {
          fail(result.error);
          return;
        }
        if (!result || (action.kind === "reconnectHub" && result.hubStatus !== "connected"))
          throw Error();
      } else {
        if (!bridge.projects) throw Error();
        const projects = bridge.projects;
        if (action.kind === "copyLink") {
          if (!(await confirmCopy("link", () => projects(action)))) return;
        } else await projects(action);
        tell(
          action.kind === "copyLink"
            ? "已复制一次性设备配对链接"
            : action.kind === "enrollLocal"
              ? "本机已配对"
              : "已解除配对",
        );
      }
    } catch {
      fail("操作失败，请检查连接后重试");
    } finally {
      wait(false);
    }
  }
  return (
    <>
      <section className={styles.rows}>
        <h3>
          {
            {
              connected: "已连接 Hub",
              unpaired: "尚未配对 Hub",
              offline: "Hub 已断开",
              waiting: "正在确认本机身份",
              reconnect: "请重新配对 Hub",
            }[status]
          }
        </h3>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        <fieldset disabled={busy || pending}>
          {(status === "unpaired" || status === "reconnect") && (
            <Button onClick={() => send({ kind: "pair" })}>粘贴配对链接</Button>
          )}
          {status === "offline" && (
            <Button onClick={() => send({ kind: "reconnectHub" })}>重连 Hub</Button>
          )}
          {status === "connected" && (
            <>
              <p>为另一台设备生成一次性配对链接，10 分钟内有效，请勿分享给他人</p>
              <Button
                data-projects-action={JSON.stringify({ targetKey, kind: "copyLink" })}
                onClick={() => void send({ targetKey, kind: "copyLink" })}
              >
                <Icon name={copied ? "check" : "copy"} size="sm" />
                复制配对链接
              </Button>
              {view.machines?.some((m) => m.local && m.connected) && (
                <Action
                  action={{ targetKey, kind: "enrollLocal" }}
                  label="配对本机"
                  confirm="确认配对"
                  send={send}
                />
              )}
            </>
          )}
          {status !== "unpaired" && (
            <>
              <p>解除配对会移除此客户端的连接凭证，保留本机项目和离线草稿</p>
              <Action
                action={{ targetKey, kind: "unpair" }}
                label="解除配对"
                confirm="确认解除"
                send={send}
              />
            </>
          )}
        </fieldset>
      </section>
      <Devices {...props} hub />
    </>
  );
}
