import { Button, Input, Switch, TextArea } from "@koto/design";
import type { HarnessConfigRecord, HarnessId } from "@koto/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DesktopBridge, Snapshot, View } from "./access.ts";
import type { ServiceAction, ServiceReport } from "./service-settings.ts";
import { thinkingLevelName } from "./session-options.tsx";
import styles from "./settings.module.css";
import type { SettingsProps } from "./settings.tsx";
import { type Editor, editors, settingsGesture } from "./settings-access.ts";
import { OptionList } from "./settings-choice.tsx";
import type { SystemIntent, SystemResult } from "./system-types.ts";

export function EditorPreference({ view, bridge }: SettingsProps) {
  const [editor, setEditor] = useState<Editor>(view.editor ?? "vscode");
  const [notice, report] = useState<string>();
  const request = { kind: "editor" as const, editor, targetKey: view.targetKey ?? "" };
  return (
    <div className={styles.row}>
      默认外部编辑器
      <OptionList
        label="默认外部编辑器"
        value={editor}
        items={Object.entries(editors).map(([value, label]) => ({ value, label }))}
        change={(v) => {
          setEditor(v as Editor);
          report(undefined);
        }}
      />
      <Button
        data-settings-action={settingsGesture(request)}
        disabled={editor === (view.editor ?? "vscode")}
        onClick={async () => {
          const result = await bridge.settings?.(request).catch(() => undefined);
          report(
            result && "editor" in result && result.editor === editor
              ? "已保存"
              : "未保存，请检查本机文件权限。",
          );
        }}
      >
        保存偏好
      </Button>
      {notice && <span role="status">{notice}</span>}
    </div>
  );
}
export function BrowserPreference({ bridge }: { bridge: DesktopBridge }) {
  const [info, setInfo] = useState<SystemResult>();
  const [draft, edit] = useState("");
  const [notice, report] = useState<string>();
  useEffect(() => {
    void bridge.system?.({ kind: "browsers" }).then(
      (result) => {
        setInfo(result);
        edit(result.browserId ?? "");
      },
      () => report("无法读取浏览器设置。"),
    );
  }, [bridge]);
  async function save() {
    const result = await bridge
      .system?.({ kind: "browser", browserId: draft })
      .catch(() => undefined);
    if (!result || result.browserId !== draft) return report("未保存，请检查浏览器是否仍可用。");
    setInfo(result);
    report("已保存");
  }
  return (
    <div className={styles.row}>
      网页浏览器
      <OptionList
        label="网页浏览器"
        value={draft}
        items={[
          { label: "系统默认", value: "" },
          ...(info?.browsers ?? []).map((value) => ({ value, label: value })),
        ]}
        change={(v) => {
          edit(v);
          report(undefined);
        }}
      />
      <Button disabled={draft === (info?.browserId ?? "")} onClick={save}>
        保存偏好
      </Button>
      {notice && <span role="status">{notice}</span>}
    </div>
  );
}

export function Permissions({ bridge }: SettingsProps) {
  const [info, setInfo] = useState<Snapshot | null>();
  const [error, setError] = useState(false);
  const generation = useRef(0);
  const refresh = useCallback(() => {
    const request = ++generation.current;
    setInfo(undefined);
    void bridge.readStatus().then(
      (result) => {
        if (request === generation.current) setInfo(result);
      },
      () => {
        if (request === generation.current) setInfo(null);
      },
    );
  }, [bridge]);
  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    return () => {
      generation.current++;
      window.removeEventListener("focus", refresh);
    };
  }, [refresh]);
  const labels = { granted: "已允许", denied: "未允许", unknown: "未确定" };
  return (
    <section>
      <div className={styles.row}>
        <h3>系统授权</h3>
        <Button disabled={info === undefined} onClick={refresh}>
          重新检查
        </Button>
      </div>
      <div className={styles.row}>
        完全磁盘访问权限 · {info ? labels[info.disk] : "未确定"}
        <Button
          onClick={() =>
            void bridge.system?.({ kind: "privacy", pane: "disk" }).then(
              (r) => setError(!!r.message),
              () => setError(true),
            )
          }
        >
          打开系统设置
        </Button>
      </div>
      {(error || info === null) && <p role="alert">请检查系统设置与访问权限后重试。</p>}
    </section>
  );
}

type LocalProps = SettingsProps & { setup?: boolean };
export function ServiceSettings({ bridge, view, busy, run, setup }: LocalProps) {
  const [report, setReport] = useState<ServiceReport>();
  const [pending, setPending] = useState<ServiceAction>();
  const targetKey = view.targetKey ?? "";
  const refresh = useCallback(() => {
    if (setup) return;
    setPending("inspect");
    void bridge
      .settings?.({ kind: "service", action: "inspect", targetKey })
      .then(
        (result) => {
          if ("service" in result) setReport(result.service);
        },
        () => {
          setReport({ ok: false, message: "无法检查服务，请重试。" });
        },
      )
      .finally(() => {
        setPending(undefined);
      });
  }, [bridge, targetKey, setup]);
  useEffect(refresh, [refresh]);
  function control(action: ServiceAction, label: string) {
    const request = { kind: "service" as const, action, targetKey };
    const cancel = action === "cancelDrain";
    return (
      <Button
        disabled={busy || (!cancel && !!pending)}
        data-settings-action={settingsGesture(request)}
        onClick={async () => {
          if (!cancel) setPending(action);
          try {
            const result = await bridge.settings?.(request);
            if (!result || !("service" in result)) throw Error();
            if (!cancel) setReport((old) => ({ ...old, ...result.service }));
          } catch {
            setReport({ ok: false, message: "操作未完成，请检查服务状态后重试。" });
          } finally {
            if (!cancel) setPending(undefined);
          }
        }}
      >
        {label}
      </Button>
    );
  }
  function connect(kind: "enable" | "connect") {
    void run({ kind }).then(refresh);
  }
  const waiting = pending === "disable" || pending === "reset";
  return (
    <section>
      <div className={styles.row}>
        <h3>本机后台服务</h3>
        {!setup && (
          <Button disabled={!!pending || busy} onClick={refresh}>
            检查状态
          </Button>
        )}
      </div>
      {pending ? (
        <p role="status">{waiting ? "正在等待服务停止…" : "正在检查…"}</p>
      ) : (
        report && <p role={report.ok ? "status" : "alert"}>{report.message}</p>
      )}
      <div className={styles.row}>
        {waiting ? (
          control("cancelDrain", "取消等待")
        ) : (
          <>
            <Button disabled={busy || !!pending} onClick={() => connect("connect")}>
              {view.connected ? "重新连接" : "连接本机"}
            </Button>
            {view.mode !== "cli" && (
              <>
                {!view.connected && (
                  <Button disabled={busy || !!pending} onClick={() => connect("enable")}>
                    启用服务
                  </Button>
                )}
                {!setup && (
                  <>
                    {control("disable", "关闭服务")}
                    {control("reset", "重置数据")}
                  </>
                )}
              </>
            )}
          </>
        )}
      </div>
      {!setup && (
        <div className={styles.row}>
          命令链接
          {report?.link === "conflict" ? (
            <span role="alert">已有同名文件或目录</span>
          ) : report?.link === "installed" ? (
            control("removeLink", "移除链接")
          ) : report?.link === "absent" ? (
            control("installLink", "安装链接")
          ) : null}
        </div>
      )}
    </section>
  );
}

const terminalActions: Record<HarnessId, Extract<SystemIntent, { kind: "terminal" }>[]> = {
  codex: [
    { kind: "terminal", harness: "codex", action: "install" },
    { kind: "terminal", harness: "codex", action: "login" },
  ],
  claude: [
    { kind: "terminal", harness: "claude", action: "install" },
    { kind: "terminal", harness: "claude", action: "login" },
  ],
  antigravity: [
    { kind: "terminal", harness: "antigravity", action: "check" },
    { kind: "terminal", harness: "antigravity", action: "login" },
  ],
  cursor: [],
  acp: [{ kind: "terminal", harness: "acp", action: "start" }],
};
const actionNames = { install: "安装", login: "登录", check: "检查版本", start: "启动" };
function ToolForm({
  initial,
  bridge,
  view,
  setup,
}: {
  initial: HarnessConfigRecord;
  bridge: DesktopBridge;
  view: View;
  setup?: boolean | undefined;
}) {
  const { harnessId } = initial;
  const tool = view.harnesses.find((item) => item.id === harnessId);
  const [saved, setSaved] = useState(initial);
  const [draft, setDraft] = useState(initial);
  const [args, setArgs] = useState(initial.cliArgs?.join("\n") ?? "");
  const [notice, report] = useState<string>();
  const [pending, setPending] = useState(false);
  const model = tool?.models.find((item) => item.id === (draft.defaultModel || tool.defaultModel));
  const patch = {
    harnessId,
    enabled: draft.enabled,
    cliPath: draft.cliPath?.trim() ?? "",
    cliArgs: args
      .split("\n")
      .map((v) => v.trim())
      .filter(Boolean),
    defaultModel: draft.defaultModel ?? "",
    defaultThinkingLevel: draft.defaultThinkingLevel ?? "",
  };
  const request = { kind: "tool" as const, patch, targetKey: view.targetKey ?? "" };
  function restore(value: HarnessConfigRecord) {
    setDraft(value);
    setArgs(value.cliArgs?.join("\n") ?? "");
    report(undefined);
  }
  async function save() {
    setPending(true);
    try {
      const result = await bridge.settings?.(request);
      const next =
        result && "tools" in result && result.tools.find((item) => item.harnessId === harnessId);
      if (!next) throw Error();
      setSaved(next);
      restore(next);
      report(result.catalogStale ? "已保存，智能体列表刷新失败，请重新探测。" : "已保存");
    } catch {
      report("未保存，请检查路径、参数和本机连接后重试。");
    } finally {
      setPending(false);
    }
  }
  const models = (tool?.models ?? []).map((item) => ({ value: item.id, label: item.name }));
  if (draft.defaultModel && !model)
    models.push({ value: draft.defaultModel, label: draft.defaultModel });
  const levels = model?.levels ?? [];
  const label =
    tool?.name ??
    {
      codex: "Codex",
      claude: "Claude",
      antigravity: "Antigravity",
      cursor: "Grok Build",
      acp: "ACP",
    }[harnessId];
  return (
    <fieldset disabled={pending} onChange={() => report(undefined)}>
      <section>
        <div className={styles.row}>
          <h3>{label}</h3>
          <span>{tool ? (tool.unavailable ?? "可用") : "尚未探测"}</span>
          {!setup && (
            <Switch
              aria-label={`启用 ${label}`}
              checked={draft.enabled}
              onCheckedChange={(enabled) => {
                report(undefined);
                setDraft({ ...draft, enabled });
              }}
            />
          )}
        </div>
        {!setup && (
          <>
            <div className={styles.row}>
              默认模型
              <OptionList
                label="默认模型"
                value={draft.defaultModel ?? ""}
                items={[{ value: "", label: "自动选择" }, ...models]}
                change={(defaultModel) => {
                  report(undefined);
                  setDraft({ ...draft, defaultModel, defaultThinkingLevel: "" });
                }}
              />
            </div>
            {(levels.length > 0 || draft.defaultThinkingLevel) && (
              <div className={styles.row}>
                思考深度
                <OptionList
                  label="思考深度"
                  value={draft.defaultThinkingLevel ?? ""}
                  items={[
                    { value: "", label: "默认" },
                    ...levels.map(({ value, label }) => ({
                      value,
                      label: thinkingLevelName(value, label),
                    })),
                  ]}
                  change={(defaultThinkingLevel) => {
                    report(undefined);
                    setDraft({ ...draft, defaultThinkingLevel });
                  }}
                />
              </div>
            )}
            {harnessId !== "cursor" && tool?.capabilities?.requiresCliPath !== false && (
              <>
                <label htmlFor={`cli-${harnessId}`}>
                  CLI 路径
                  <Input
                    id={`cli-${harnessId}`}
                    value={draft.cliPath ?? ""}
                    placeholder="自动查找"
                    onChange={(e) => setDraft({ ...draft, cliPath: e.target.value })}
                  />
                </label>
                <label htmlFor={`args-${harnessId}`}>
                  启动参数
                  <TextArea
                    id={`args-${harnessId}`}
                    rows={2}
                    value={args}
                    placeholder="每行一个参数，留空清除"
                    onChange={(e) => setArgs(e.target.value)}
                  />
                </label>
              </>
            )}
          </>
        )}
        <div className={styles.row}>
          {terminalActions[harnessId].map((action) => (
            <Button
              key={action.action}
              onClick={() =>
                void bridge.system?.(action).then(
                  (r) => report(r.message),
                  () => report("无法执行操作，请重试。"),
                )
              }
            >
              {actionNames[action.action]}
            </Button>
          ))}
          {!setup && (
            <>
              <Button onClick={() => restore(saved)}>还原</Button>
              <Button
                variant="primary"
                data-settings-action={settingsGesture(request)}
                onClick={save}
              >
                保存
              </Button>
            </>
          )}
        </div>
        {notice && <p role={notice === "已保存" ? "status" : "alert"}>{notice}</p>}
      </section>
    </fieldset>
  );
}
export function ToolSettings({ bridge, view, setup }: LocalProps) {
  const [tools, setTools] = useState<HarnessConfigRecord[]>();
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  const targetKey = view.targetKey ?? "";
  useEffect(() => {
    if (view.remote || !view.connected) return;
    let current = true;
    void bridge.settings?.({ kind: "tools", targetKey }).then(
      (result) => {
        if (current && "tools" in result) setTools(result.tools);
      },
      () => {
        if (current) setError(true);
      },
    );
    return () => {
      current = false;
    };
  }, [bridge, targetKey, view.remote, view.connected]);
  if (view.remote)
    return (
      <section>
        <p>请在对应设备上管理智能体。</p>
        {view.harnesses.map((tool) => (
          <p key={tool.id}>
            {tool.name} · {tool.unavailable ?? "可用"}
          </p>
        ))}
      </section>
    );
  if (!view.connected) return <p>连接本机后即可探测智能体。</p>;
  const request = { kind: "probe" as const, targetKey };
  return (
    <>
      <div className={styles.row}>
        <h3>本机智能体</h3>
        <Button
          loading={pending}
          data-settings-action={settingsGesture(request)}
          onClick={async () => {
            setPending(true);
            try {
              const result = await bridge.settings?.(request);
              if (!result || !("tools" in result)) throw Error();
              setTools(result.tools);
              setError(false);
            } catch {
              setError(true);
            } finally {
              setPending(false);
            }
          }}
        >
          重新探测
        </Button>
      </div>
      {error && <p role="alert">无法读取智能体，请检查连接后重新探测。</p>}
      {tools?.length === 0 && <p>尚未找到智能体，可稍后重新探测。</p>}
      {tools?.map((tool) => (
        <ToolForm key={tool.harnessId} initial={tool} view={view} bridge={bridge} setup={setup} />
      ))}
    </>
  );
}
