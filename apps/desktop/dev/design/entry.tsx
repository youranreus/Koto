import "./style.css";
import { Button, DesignProvider, Icon, Input } from "@koto/design";
import { useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import logo from "../../../../apple/Apps/KotoMac/Assets.xcassets/AppIcon.appiconset/icon-128.png";
import { ConversationSearch } from "./conversation-search.tsx";
import { Navigation } from "./navigation.tsx";
import {
  type Fault,
  faults,
  file,
  openingMessage,
  type Project,
  projects,
  type Session,
  samples,
  session,
  type Tool,
  views,
  type Workspace,
  workspace,
} from "./scenes.ts";
import { initial, motions, Settings, scrollbars } from "./settings.tsx";
import { Choice, Modal } from "./shared.tsx";

function projectLabel(p: Project) {
  return `${p.name} · ${p.device}`;
}
function NewSession({
  available,
  tool,
  create,
}: {
  available: Project[];
  tool: Tool;
  create: (s: Session) => void;
}) {
  const [project, set] = useState(available[0]);
  const [selected, choose] = useState(tool);
  const [title, edit] = useState("");
  if (!project) return null;
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        create(session(project, title.trim() || "新会话", selected, "进行中", "刚刚"));
      }}
    >
      <label htmlFor="sessionTitle">
        标题
        <Input
          id="sessionTitle"
          value={title}
          placeholder="新会话"
          onChange={(e) => edit(e.target.value)}
        />
      </label>
      <Choice
        label="项目"
        value={projectLabel(project)}
        items={available.map(projectLabel)}
        change={(v) => set(available.find((item) => projectLabel(item) === v))}
      />
      <Choice
        label="编码工具"
        items={["Codex", "Claude"] as const}
        value={selected}
        change={choose}
      />
      <Button variant="primary" type="submit">
        创建会话
      </Button>
    </form>
  );
}

function Divider({
  label,
  value,
  min,
  max,
  resize,
  reverse = false,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  resize: (n: number) => void;
  reverse?: boolean;
}) {
  const origin = useRef({ x: 0, width: value });
  return (
    <input
      className="divider"
      type="range"
      aria-label={label}
      value={value}
      min={min}
      max={max}
      onChange={(e) => resize(e.target.valueAsNumber)}
      onPointerDown={(e) => {
        e.preventDefault();
        origin.current = { x: e.clientX, width: value };
        e.currentTarget.setPointerCapture(e.pointerId);
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
        const delta = e.clientX - origin.current.x;
        resize(Math.max(min, Math.min(max, origin.current.width + (reverse ? -delta : delta))));
      }}
    />
  );
}

const scenes = ["多机协作", "无项目", "新会话", "助理主对话"] as const;
type Scene = (typeof scenes)[number];
function Replay({
  id,
  speed,
  store,
}: {
  id: string;
  speed: string;
  store: React.Dispatch<React.SetStateAction<Record<string, Workspace>>>;
}) {
  useEffect(() => {
    const timer = setTimeout(
      () =>
        store((prev) => {
          const target = prev[id];
          if (!target?.pending) return prev;
          return {
            ...prev,
            [id]: {
              ...target,
              pending: false,
              messages: [...target.messages, "已收到，我会继续整理。"],
            },
          };
        }),
      1800 / Number.parseFloat(speed),
    );
    return () => clearTimeout(timer);
  }, [id, speed, store]);
  return null;
}

function Desktop({ reset }: { reset: () => void }) {
  const [prefs, update] = useState(initial);
  const [scene, setScene] = useState<Scene>("多机协作");
  const [fault, fail] = useState<Fault>("正常");
  const [speed, pace] = useState("1×");
  const [modal, show] = useState<
    "" | "搜索会话" | "会话导航" | "添加项目文件夹" | "新建会话" | "会话信息" | "设置" | "演示控制"
  >("");
  const [section, category] = useState("");
  const [width, measure] = useState(window.innerWidth);
  const [left, setLeft] = useState(268);

  const [available, setProjects] = useState<Project[]>([...projects]);
  const [sessions, setSessions] = useState(samples);
  const [active, activate] = useState(samples[0]?.id ?? "mind");
  const [spaces, store] = useState<Record<string, Workspace>>({});
  const draft = useRef<HTMLTextAreaElement>(null);
  const focusAfterSelection = useRef(false);
  const serial = useRef(0);
  const current = sessions.find((s) => s.id === active);
  const w = spaces[active] ?? workspace();
  const name = prefs.name.trim() || "助理";
  const p = prefs.local ?? prefs.shared;
  const offline = fault === "离线" || fault === "连接中断";
  const opened = !!current && w.open;
  const floating = width < (opened ? 920 : 628);
  const overlay = width < 700;
  const nav = floating ? 0 : Math.min(left, width - (opened ? 700 : 360));
  const panel = overlay ? width : Math.min(w.width, width - nav - 360);
  const identity = current ? (
    <>
      <span className="projectName">{current.project.name}</span>
      <span className="slash">/</span>
      <strong>{current.title}</strong>
    </>
  ) : (
    <>
      <img src={logo} width="22" height="22" alt="" />
      <strong>{name}</strong>
    </>
  );
  function patch(next: Partial<typeof prefs>) {
    update((prev) => ({ ...prev, ...next }));
  }
  function change(next: Partial<Workspace>, id = active) {
    store((prev) => ({ ...prev, [id]: { ...(prev[id] ?? workspace()), ...next } }));
  }
  function close() {
    show("");
  }
  function settings(page = "") {
    category(page);
    show("设置");
  }
  function select(id: string) {
    activate(id);
    if (modal === "搜索会话" && overlay) change({ open: false }, id);
    if (modal) {
      focusAfterSelection.current = true;
      close();
    } else requestAnimationFrame(() => draft.current?.focus());
  }
  function create(s: Session) {
    const row = { ...s, id: s.id + ++serial.current };
    setSessions((prev) => [row, ...prev]);
    select(row.id);
  }
  function start(next: Scene) {
    setScene(next);
    fail("正常");
    store({});
    setProjects(next === "无项目" ? [] : [...projects]);
    setSessions(next === "无项目" ? [] : samples);
    activate(next === "多机协作" && samples[0] ? samples[0].id : "mind");
    if (next === "新会话") {
      const fresh = session(projects[0], "新会话", prefs.tool, "进行中", "刚刚");
      setSessions([fresh, ...samples]);
      activate(fresh.id);
    }
  }
  function send() {
    if (!w.draft.trim() || w.pending || fault !== "正常") return;
    change({
      messages: [...w.messages, [...w.references, w.draft].join(" ")],
      draft: "",
      references: [],
      pending: true,
    });
  }
  useEffect(() => {
    function resize() {
      measure(window.innerWidth);
    }
    function key(e: KeyboardEvent) {
      if (e.isComposing || e.defaultPrevented) return;
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.code === "KeyD") {
        e.preventDefault();
        if (!modal || modal === "演示控制") show(modal ? "" : "演示控制");
        return;
      }
      if (modal) return;
      if (e.key === "Escape" && opened) {
        change({ open: false });
        requestAnimationFrame(() => draft.current?.focus());
      }
      if (!e.metaKey && !e.ctrlKey) return;
      if (e.code === `Key${prefs.shortcut.slice(-1)}`) {
        e.preventDefault();
        show(available.length ? "新建会话" : "添加项目文件夹");
      }
      if (e.key === ",") {
        e.preventDefault();
        settings();
      }
      if (e.code === "KeyK") {
        e.preventDefault();
        show("搜索会话");
      }
    }
    window.addEventListener("resize", resize);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("resize", resize);
      window.removeEventListener("keydown", key);
    };
  });
  const navigation = (
    <Navigation
      {...{ sessions, active, name, select, offline, settings }}
      create={() => show(available.length ? "新建会话" : "添加项目文件夹")}
      add={() => show("添加项目文件夹")}
      openSearch={() => show("搜索会话")}
    />
  );
  function reference() {
    change({ references: Array.from(new Set([...w.references, file])), open: !overlay && w.open });
    requestAnimationFrame(() => draft.current?.focus());
  }
  const recover = () => fail("正常");
  const opening = openingMessage(active);
  return (
    <DesignProvider
      reducedMotion={motions[prefs.motion]}
      scrollbarMode={scrollbars[prefs.scrollbar]}
      theme={prefs.theme === "深色" ? "dark" : "light"}
      typography={{ ...p, lineHeightMode: p.auto ? "auto" : "unified" }}
    >
      <div
        className="desktop"
        style={{ fontFamily: p.font === "宋体" ? "STSong, serif" : "var(--koto-font-sans)" }}
      >
        {!floating && (
          <div className="rail" style={{ width: nav }}>
            {navigation}
            <Divider
              label="导航宽度"
              min={220}
              max={width - (opened ? 700 : 360)}
              value={nav}
              resize={setLeft}
            />
          </div>
        )}
        <div className="chat" inert={overlay && opened}>
          <header className={current ? "chatBar" : "chatBar assistantBar"}>
            {floating ? (
              <button
                type="button"
                className="identity"
                onClick={() => show("会话导航")}
                title="会话导航"
              >
                {identity}
                <Icon name="chevron-down" size="sm" />
              </button>
            ) : (
              <div className="identity">{identity}</div>
            )}
            {current && (
              <div className="actions">
                <Button
                  variant="ghost"
                  shape="circle"
                  aria-label="会话信息"
                  onClick={() => show("会话信息")}
                >
                  <Icon name="info" />
                </Button>
                <Button
                  variant="ghost"
                  shape="circle"
                  aria-label="工作台"
                  aria-pressed={opened}
                  onClick={() => change({ open: !opened })}
                >
                  <Icon name="panel-right" />
                </Button>
              </div>
            )}
          </header>
          {fault !== "正常" && (
            <div className="warning" role="alert">
              <Icon name="circle-alert" />
              {fault}
              <button
                type="button"
                onClick={() => (fault === "权限不足" ? settings("执行权限") : recover())}
              >
                {fault === "权限不足" ? "前往设置" : offline ? "重新连接" : "重试"}
              </button>
            </div>
          )}
          <div className="scroll koto-scroll-area" key={active}>
            <div className="lane" style={{ maxWidth: prefs.wide ? 1200 : 780 }}>
              {!available.length ? (
                <>
                  <div className="empty">
                    <Icon name="folder-plus" size="hero" />
                    <h2>还没有项目</h2>
                  </div>
                  <Button type="button" variant="primary" onClick={() => show("添加项目文件夹")}>
                    添加项目文件夹
                  </Button>
                </>
              ) : current && !opening ? (
                !w.messages.length && (
                  <div className="empty">
                    <Icon name="message-square-plus" size="hero" />
                    输入消息，开始新会话
                  </div>
                )
              ) : current ? (
                <>
                  <p className="bubble message">{current.title}</p>
                  <small style={{ fontSize: p.agent }}>已读取 2 个文件</small>
                  <p className="message">{opening}</p>
                  <div className="row wrap">
                    <button
                      type="button"
                      className="chip"
                      onClick={() => change({ open: true, view: "文件", located: true })}
                    >
                      <Icon name="file-text" />
                      {file}
                    </button>
                    <button type="button" className="chip" onClick={reference}>
                      <Icon name="text-quote" />
                      追加引用
                    </button>
                    <button
                      type="button"
                      className="chip"
                      onClick={() => change({ open: true, view: "HTML 预览" })}
                    >
                      预览 HTML
                    </button>
                  </div>
                  {current.group === "需要关注" && (
                    <article>
                      允许更新图表样式吗？
                      <div className="row">
                        {["仅允许这次", "拒绝"].map((action, i) => (
                          <button
                            type="button"
                            key={action}
                            onClick={() => {
                              setSessions(
                                sessions.map((s) =>
                                  s === current ? { ...s, group: i ? "已完成" : "进行中" } : s,
                                ),
                              );
                              change({
                                messages: [
                                  ...w.messages,
                                  i ? "已取消更新。" : "正在更新图表样式。",
                                ],
                              });
                            }}
                          >
                            {action}
                          </button>
                        ))}
                      </div>
                    </article>
                  )}
                </>
              ) : (
                <p className="message assistant">{opening}</p>
              )}
              {w.messages.map((text, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: The transcript only appends rows.
                <p className="message" key={i}>
                  {text}
                </p>
              ))}
              {w.pending && <small>正在整理…</small>}
            </div>
          </div>
          <div className="composer">
            {w.references.map((r, i) => (
              <button
                type="button"
                key={r}
                onClick={() => change({ references: w.references.filter((_, j) => i !== j) })}
              >
                {r}
                <Icon name="x" />
              </button>
            ))}
            <div className="row">
              <textarea
                ref={draft}
                aria-label="消息"
                placeholder={current ? "描述要修改的内容" : `给${name}发消息`}
                value={w.draft}
                onChange={(e) => change({ draft: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    send();
                  }
                }}
              />
              <Button
                type="button"
                variant="primary"
                aria-label="发送"
                disabled={!w.draft.trim() || w.pending || fault !== "正常"}
                onClick={send}
              >
                <Icon name="arrow-up" />
              </Button>
            </div>
          </div>
        </div>
        <aside
          aria-label="工作台"
          aria-hidden={!opened}
          inert={!opened}
          style={{ width: opened ? panel : 0 }}
        >
          {opened && !overlay && (
            <Divider
              label="工作台宽度"
              reverse
              min={340}
              max={width - nav - 360}
              value={panel}
              resize={(width) => change({ width })}
            />
          )}
          {current && (
            <div style={{ width: panel }}>
              <header>
                <strong>工作台</strong>
                <button
                  type="button"
                  onClick={() => {
                    change({ open: false });
                    requestAnimationFrame(() => draft.current?.focus());
                  }}
                >
                  返回对话
                </button>
              </header>
              <div className="row">
                {views.map((view) => (
                  <button
                    type="button"
                    key={view}
                    aria-pressed={view === w.view}
                    onClick={() => change({ view })}
                  >
                    {view}
                  </button>
                ))}
              </div>
              <article>
                <small>
                  {current.project.device} · {current.directory}
                </small>
                <h3>{current.title}</h3>
                {w.view === "文件" &&
                  (w.located ? (
                    <>
                      <code>
                        {file}
                        <br />
                        const step = 6
                      </code>
                      <button type="button" onClick={reference}>
                        引用到对话
                      </button>
                    </>
                  ) : (
                    <button type="button" onClick={() => change({ located: true })}>
                      打开 {file}
                    </button>
                  ))}
                {w.view === "HTML 预览" && (
                  <div className="sample">
                    <h2>潮汐预报</h2>下一次涨潮 · 16:30
                  </div>
                )}
                {w.view === "终端" && (
                  <code style={{ fontSize: p.terminal }}>{current.directory} ❯</code>
                )}
                {w.view === "变更" && "暂无变更"}
              </article>
            </div>
          )}
        </aside>
      </div>
      {fault === "正常" &&
        Object.entries(spaces).map(
          ([id, space]) => space.pending && <Replay key={id} id={id} speed={speed} store={store} />,
        )}
      {modal && (
        <Modal
          key={modal}
          title={modal}
          close={close}
          wide={modal === "设置"}
          search={modal === "搜索会话"}
          restoreFocus={() => {
            if (!focusAfterSelection.current) return false;
            focusAfterSelection.current = false;
            draft.current?.focus();
            return true;
          }}
        >
          {modal === "搜索会话" && <ConversationSearch {...{ sessions, spaces, name, select }} />}
          {modal === "会话导航" && navigation}
          {modal === "会话信息" && current && (
            <>
              <h3>{current.title}</h3>
              <dl className="details">
                {[
                  ["项目", current.project.name],
                  ["设备", current.project.device],
                  ["编码工具", current.tool],
                  ["工作目录", current.directory],
                ].map(([key, value]) => (
                  <div key={key}>
                    <dt>{key}</dt>
                    <dd>{value}</dd>
                  </div>
                ))}
              </dl>
            </>
          )}
          {modal === "演示控制" && (
            <>
              <Choice label="场景" items={scenes} value={scene} change={start} />
              <Choice
                label="回放速度"
                items={["0.5×", "1×", "2×", "4×"]}
                value={speed}
                change={pace}
              />
              <Choice
                label="主题"
                items={["浅色", "深色"] as const}
                value={prefs.theme}
                change={(theme) => patch({ theme })}
              />
              <Choice label="异常" items={faults} value={fault} change={fail} />
              <Button variant="secondary" onClick={reset}>
                重置演示数据
              </Button>
            </>
          )}
          {modal === "设置" && (
            <Settings
              {...{ prefs, patch, available, offline }}
              start={section}
              narrow={width < 700}
              recover={(reason) => {
                if (reason === "权限不足" ? fault === reason : offline) recover();
              }}
            />
          )}
          {modal === "添加项目文件夹" &&
            projects.map((project) => (
              <button
                type="button"
                className="projectChoice"
                key={project.root}
                disabled={available.includes(project)}
                onClick={() => {
                  setProjects([...available, project]);
                  close();
                }}
              >
                <Icon name="folder" />
                {project.name} · {project.device}
                {available.includes(project) ? " · 已添加" : ""}
              </button>
            ))}
          {modal === "新建会话" && (
            <NewSession available={available} tool={prefs.tool} create={create} />
          )}
        </Modal>
      )}
    </DesignProvider>
  );
}
function App() {
  const [epoch, set] = useState(0);
  return <Desktop key={epoch} reset={() => set(epoch + 1)} />;
}
const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
