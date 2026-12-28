import { Button, Dialog, Icon, Popover, Switch, type ToastInput } from "@koto/design";
import { createContext, type ReactNode, useContext, useEffect, useRef, useState } from "react";
import type { DesktopBridge } from "../access.ts";
import { copyFailure, copyText } from "../clipboard.ts";
import { useDelayedVisible } from "../design/waiting.tsx";
import { settingsGesture } from "../settings-access.ts";
import { newer } from "../update.ts";
import type { Feed, UpdateCommand, UpdateState } from "../update-feed.ts";
import "./software-update.css";

type Command = (
  action: UpdateCommand,
  version?: string,
) => { "data-settings-action": string | undefined; onClick: () => void; disabled: boolean };
const Updates = createContext<{
  state: UpdateState | undefined;
  command: Command;
  show: () => void;
  badge: boolean;
} | null>(null);
const mb = (n: number) => (n / 1048576).toFixed(1) + " MB";

export function UpdateBadge() {
  const ctx = useContext(Updates);
  return ctx?.badge ? <span className="updateDot" role="img" aria-label="有可用更新" /> : null;
}
export function UpdateShortcut() {
  const ctx = useContext(Updates);
  const s = ctx?.state;
  if (!ctx || !s) return null;
  if (s.stage === "download" || s.stage === "verify") {
    const percent = Math.min(100, (100 * s.bytes) / (s.partial?.size || 1));
    return (
      <Button shape="circle" variant="ghost" aria-label="查看更新进度" onClick={ctx.show}>
        {s.stage === "verify" ? (
          <progress aria-label="正在准备更新" className="updateRing" />
        ) : (
          <span
            className="updateRing"
            style={{ background: "conic-gradient(currentColor " + percent + "%, transparent 0)" }}
          />
        )}
      </Button>
    );
  }
  if (s.stage === "install")
    return (
      <Button size="sm" variant="secondary" disabled>
        正在安装…
      </Button>
    );
  if (s.ready)
    return (
      <Button size="sm" variant="secondary" {...ctx.command("install", s.ready.version)}>
        重启更新
      </Button>
    );
  return null;
}
export function SoftwareSettings() {
  const ctx = useContext(Updates);
  const s = ctx?.state;
  const checking = useDelayedVisible(!!s?.checking);
  if (!ctx) return null;
  const { command, show } = ctx;
  const automatic = s?.automatic ?? true;
  const active = s?.stage === "download" || s?.stage === "verify";
  const available = s?.latest?.version !== s?.skipped ? s?.latest : null;
  const ready =
    !active && !s?.partial && s?.ready && (!available || available.version === s.ready.version)
      ? s.ready
      : null;
  const actionable = active || !!s?.ready || !!available;
  const status = () => {
    if (s?.stage === "download" && s.partial)
      return (
        "正在下载 Koto " +
        s.partial.version +
        " · " +
        Math.floor((s.bytes * 100) / s.partial.size) +
        "%"
      );
    if (s?.stage === "verify") return "正在准备更新";
    if (s?.stage === "install") return "正在安装并重启";
    if (available && available.version !== s?.ready?.version)
      return "有新版本 " + available.version + " 可用";
    if (s?.ready) return "Koto " + s.ready.version + " 已准备就绪";
    if (s?.checked)
      return (
        "上次检查于 " +
        new Date(s.checked).toLocaleString("zh-CN", { dateStyle: "short", timeStyle: "short" })
      );
    return "";
  };
  const detail = status();
  return (
    <>
      <div className="row dailySettingsRow softwareUpdateRow" data-setting-id="general-updates">
        <span className="dailySettingsRowText">
          <strong>软件更新</strong>
          {detail && <small>{detail}</small>}
        </span>
        <div className="updateControls">
          {actionable ? (
            <Button
              size="sm"
              variant={active ? "secondary" : "primary"}
              {...(ready ? command("install", ready.version) : { onClick: show })}
            >
              {active ? "查看进度" : ready ? "安装并重启" : "查看更新"}
            </Button>
          ) : (
            <Button
              size="sm"
              className="checkUpdateButton"
              variant="secondary"
              {...command("check")}
            >
              {checking ? "检查中…" : "检查更新"}
            </Button>
          )}
          <Popover.Root>
            <Popover.Trigger asChild>
              <Button
                size="sm"
                variant="ghost"
                shape="circle"
                aria-label="更多更新操作"
                title="更多更新操作"
              >
                <Icon name="more-horizontal" size="sm" />
              </Button>
            </Popover.Trigger>
            <Popover.Content align="end" aria-label="更新操作" className="updateOptions">
              {actionable && (
                <Popover.Close asChild>
                  <Button size="sm" variant="ghost" {...command("check")}>
                    检查更新
                  </Button>
                </Popover.Close>
              )}
              <Popover.Close asChild>
                <Button size="sm" variant="ghost" {...command("history")}>
                  查看更新日志
                </Button>
              </Popover.Close>
              <Popover.Close asChild>
                <Button size="sm" variant="ghost" {...command("local")}>
                  选择更新包…
                </Button>
              </Popover.Close>
            </Popover.Content>
          </Popover.Root>
        </div>
      </div>
      <div className="row dailySettingsRow" data-setting-id="about-auto-update">
        <span>自动检查更新</span>
        <Switch
          aria-label="自动检查更新"
          checked={automatic}
          {...command(automatic ? "disable" : "enable")}
        />
      </div>
    </>
  );
}
function Notes({ feed, installed }: { feed: Feed; installed: string }) {
  return (
    <div className="releaseNotes">
      {[feed, ...feed.history.filter((n) => newer(n.version, installed))].map((n, i) => (
        <details key={n.version} open={i === 0}>
          <summary>
            Koto {n.version} <time>{new Date(n.date).toLocaleDateString("zh-CN")}</time>
          </summary>
          {n.notes
            .split(/\n+/)
            .map((line, index) => ({ line, key: n.version + "-" + index }))
            .map(({ line, key }) =>
              line.startsWith("#") ? (
                <strong key={key}>{line.replace(/^#+\s*/, "")}</strong>
              ) : (
                <p key={key}>{line.replace(/^[-*] /, "• ").replaceAll("**", "")}</p>
              ),
            )}
        </details>
      ))}
    </div>
  );
}
export function UpdateProvider({
  children,
  bridge,
  targetKey,
  toast,
  busy,
}: {
  children: ReactNode;
  bridge: DesktopBridge;
  targetKey: string;
  toast: (input: ToastInput) => void;
  busy: boolean;
}) {
  const [state, set] = useState<UpdateState>();
  const [mode, open] = useState<"update" | "failure" | "completed" | null>(null);
  const [pending, wait] = useState<UpdateCommand | null>(null);
  const [problem, report] = useState("");
  const last = useRef<UpdateState | undefined>(undefined);
  const visible = useRef(false);
  visible.current = !!mode;

  useEffect(
    () =>
      bridge.onUpdates?.((next) => {
        const previous = last.current;
        last.current = next;
        set(next);
        if (next.stage === "download")
          wait((action) => (action === "download" || action === "resume" ? null : action));
        if (next.completed && !previous?.completed)
          toast({
            message: "已更新到 Koto " + next.completed.version,
            undoLabel: "查看更新内容",
            onUndo: () => open("completed"),
          });
        if (
          previous?.stage === "verify" &&
          !previous.preparing &&
          next.ready &&
          next.ready.version !== previous.ready?.version &&
          !visible.current
        )
          toast({ message: "更新已准备就绪", undoLabel: "查看更新", onUndo: () => open("update") });
        if (
          previous &&
          previous.stage !== "idle" &&
          next.error &&
          !visible.current &&
          next.stage === "idle"
        )
          toast({ message: next.error, tone: "danger" });
      }),
    [bridge, toast],
  );
  const command: Command = (action, version) => {
    const request = { kind: "update" as const, targetKey, action, ...(version ? { version } : {}) };
    return {
      "data-settings-action": settingsGesture(request),
      disabled:
        !!pending ||
        !targetKey ||
        ((action === "install" || action === "local") &&
          (busy || (!!state && state.stage !== "idle"))) ||
        (action === "check" && !!state?.checking),
      onClick: async () => {
        wait(action);
        report("");
        try {
          const res = await bridge.settings?.(request);
          if (!res || !("update" in res)) throw Error();
          const result = res.update;
          if (result.cancelled) {
            if (action !== "local") open(null);
            return;
          }
          if (action === "check" && last.current) {
            if (!result.ok) {
              if (visible.current) {
                report(result.message);
                open("failure");
              } else
                toast({
                  message: result.message,
                  tone: "danger",
                  undoLabel: "查看详情",
                  onUndo: () => {
                    report(result.message);
                    open("failure");
                  },
                });
              return;
            }
            if (last.current.latest) {
              open("update");
              return;
            }
            open(null);
          }
          if (action === "skip" || action === "cancel") open(null);
          if (result.message) {
            if (!result.ok && visible.current) report(result.message);
            else toast({ message: result.message, tone: result.ok ? "default" : "danger" });
          }
        } catch {
          const message = "操作未完成，请稍后重试。";
          if (visible.current) report(message);
          else toast({ message, tone: "danger" });
        } finally {
          wait((active) => (active === action ? null : active));
        }
      },
    };
  };
  const s = state;
  const downloading = s?.stage === "download" || s?.stage === "verify";
  const badge = !!s && !downloading && !!(s.ready || (s.latest && s.latest.version !== s.skipped));
  const readOnly = mode === "completed";
  const feed = readOnly
    ? s?.completed
    : downloading
      ? (s.preparing ?? s.partial)
      : (s?.latest ?? s?.ready ?? s?.partial);
  const failure = mode === "failure";
  const installing = s?.stage === "install";
  function title() {
    if (failure) return "无法检查更新";
    if (readOnly) return "更新内容";
    if (installing) return "正在安装并重启";
    if (s?.stage === "download") return "正在下载更新";
    if (s?.stage === "verify") return "正在准备更新";
    if (s?.ready && s.ready.version === feed?.version) return "更新已准备就绪";
    return "发现新版本";
  }
  const show = () => {
    report("");
    open("update");
  };
  const close = () => {
    if (downloading || pending === "download" || pending === "resume")
      void bridge
        .settings?.({ kind: "update", targetKey, action: "background" })
        .catch(() => toast({ message: "未能切换到后台下载，请检查更新进度。", tone: "danger" }));
    report("");
    open(null);
  };
  return (
    <Updates.Provider value={{ state, command, show, badge }}>
      {children}
      <Dialog.Root
        open={!!mode}
        onOpenChange={(value) => {
          if (!value && !installing) close();
        }}
      >
        <Dialog.Content className="softwareUpdate" dismissOnOutside={false}>
          <div className="updateHeading">
            <Dialog.Title>{title()}</Dialog.Title>
            {!installing && (
              <Dialog.Close asChild>
                <Button variant="ghost" shape="circle" aria-label="关闭更新窗口">
                  <Icon name="x" size="sm" />
                </Button>
              </Dialog.Close>
            )}
          </div>
          <Dialog.Description>
            {failure
              ? "暂时无法获取版本信息。"
              : readOnly
                ? "已更新至 Koto " + s?.installed
                : "当前版本 " + s?.installed + (feed ? " · 更新包 " + mb(feed.size) : "")}
          </Dialog.Description>
          <div className="updateBody">
            {!failure && feed && <Notes feed={feed} installed={s?.installed ?? ""} />}
            {!failure && (
              <Button variant="ghost" size="sm" {...command("history")}>
                查看完整更新日志
              </Button>
            )}
          </div>
          {!failure && !readOnly && s && (
            <>
              {s.stage === "verify" && <progress aria-label="正在准备更新" />}
              {s.stage === "download" && feed && (
                <div role="status">
                  <progress max={feed.size} value={s.bytes} />
                  <small>
                    {Math.floor((s.bytes * 100) / feed.size)}% · {mb(s.bytes)} / {mb(feed.size)} ·{" "}
                    {mb(s.rate)}/秒
                  </small>
                </div>
              )}
              {!downloading && !installing && feed && feed.version !== s.ready?.version && (
                <p>准备完成后将自动安装并重启 Koto。如果会中断本机工作，会先询问你。</p>
              )}
              {s.ready && s.ready.version === feed?.version && !downloading && !installing && (
                <p>
                  Koto {s.ready.version}{" "}
                  已准备就绪。安装时将重新启动应用，必要时会先安全停止本机后台服务。项目和会话会保留。
                </p>
              )}
            </>
          )}
          {!readOnly && (problem || s?.error) && (
            <div role="alert">
              {problem || s?.error}
              {s?.detail && (
                <details>
                  <summary>查看详细信息</summary>
                  <div>{s.detail}</div>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      void copyText(s.detail).then(
                        () => toast({ message: "已复制诊断信息" }),
                        () => toast({ message: copyFailure, tone: "danger" }),
                      )
                    }
                  >
                    复制诊断信息
                  </Button>
                </details>
              )}
            </div>
          )}
          <div className="updateFooter">
            {installing ? (
              <span role="status">正在安装并重启…</span>
            ) : failure ? (
              <>
                <Button onClick={close}>关闭</Button>
                <Button variant="primary" {...command("check")}>
                  重新检查
                </Button>
              </>
            ) : readOnly ? (
              <Button onClick={close}>完成</Button>
            ) : downloading ? (
              <>
                <Button {...command("cancel")}>
                  {s?.stage === "verify" ? "取消更新" : "取消下载"}
                </Button>
                <Button variant="primary" onClick={close}>
                  {s?.stage === "verify" ? "后台准备" : "后台下载"}
                </Button>
              </>
            ) : (
              <>
                {feed && !s?.ready && (
                  <Button variant="ghost" {...command("skip", feed.version)}>
                    跳过此版本
                  </Button>
                )}
                <Button onClick={close}>{s?.ready ? "稍后安装" : "稍后再说"}</Button>
                {s?.ready && (
                  <Button
                    variant={s.ready.version === feed?.version ? "primary" : "secondary"}
                    {...command("install", s.ready.version)}
                  >
                    {s.ready.version === feed?.version
                      ? "安装并重启"
                      : "安装 " + s.ready.version + " 并重启"}
                  </Button>
                )}
                {s?.partial && (
                  <Button {...command("resume", s.partial.version)}>
                    继续更新 {s.partial.version}
                  </Button>
                )}
                {feed &&
                  feed.version !== s?.ready?.version &&
                  feed.version !== s?.partial?.version && (
                    <Button variant="primary" {...command("download", feed.version)}>
                      {s?.ready ? "立即更新至 " + feed.version : "立即更新"}
                    </Button>
                  )}
              </>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Root>
    </Updates.Provider>
  );
}
