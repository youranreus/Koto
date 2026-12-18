import { Button, Icon, Input, Switch } from "@koto/design";
import { type ReactNode, useRef, useState } from "react";
import logo from "../../../../apple/Apps/KotoMac/Assets.xcassets/AppIcon.appiconset/icon-128.png";
import { type Project, projects, type Tool } from "./scenes.ts";
import { nextSettingsNavIndex } from "./settings-nav.ts";
import { Choice, Modal } from "./shared.tsx";

const sections = [
  ["常规", "外观", "对话", "工作台"],
  ["编码工具", "助理", "执行权限"],
  ["设备", "项目", "服务连接"],
  ["快捷键", "关于"],
] as const;
const connectedSectionsFull = [
  ["常规", "外观", "对话"],
  ["编码工具", "执行权限"],
  ["项目"],
  ["关于"],
] as const;
const connectedSectionsNoHarness = [
  ["常规", "外观", "对话"],
  ["执行权限"],
  ["项目"],
  ["关于"],
] as const;
const searchKeywords: Record<string, string> = {
  常规: "常规 主题 浅色 深色 跟随系统 滚动条 减少动态效果 编辑器 外部编辑器",
  外观: "外观 主题 字体 字号 行高 代码字号 终端字体 排版 预览",
  对话: "对话 宽对话 发送快捷键 Enter 公开中间说明 折叠长代码块 阅读 输入",
  工作台: "工作台 文件显示 代码字号",
  编码工具: "编码工具 智能体 Codex Claude Antigravity 模型 环境变量 CLI Home",
  助理: "助理 显示名称",
  执行权限: "执行权限 权限 需审批 自动改文件 自动执行 完全访问 权限上限",
  设备: "设备 连接状态 机器",
  项目: "项目 文件夹 Worktree 分支 初始化脚本 权限上限 移除项目",
  服务连接: "服务连接 服务器 地址",
  快捷键: "快捷键 新建会话",
  关于: "关于 版本 诊断 后台服务 状态",
};
const icons = {
  常规: "settings",
  外观: "sliders",
  对话: "messages-square",
  工作台: "panel-right",
  编码工具: "code",
  助理: "sparkles",
  执行权限: "shield-check",
  设备: "laptop",
  项目: "folder",
  服务连接: "network",
  快捷键: "columns-2",
  关于: "info",
} as const;
const defaults = {
  uiSize: 13,
  messageSize: 15,
  unifiedLineHeight: 24,
  codeSize: 12,
  terminal: 13,
  terminalFont: "系统等宽",
  agent: 15,
  auto: true,
  font: "系统默认",
};
export const themes = { 跟随系统: "system", 浅色: "light", 深色: "dark" } as const;
export type ThemeChoice = keyof typeof themes;
export const motions = { 跟随系统: "user", 始终减少: "always", 从不减少: "never" } as const;
export const scrollbars = {
  跟随系统: "system",
  滚动时显示: "overlay",
  始终显示: "always",
} as const;
export const initial = {
  motion: "跟随系统" as keyof typeof motions,
  scrollbar: "跟随系统" as keyof typeof scrollbars,
  shared: defaults,
  local: null as typeof defaults | null,
  theme: "浅色" as ThemeChoice,
  tool: "Codex" as Tool,
  name: "",
  shortcut: "Mod+N",
  sendShortcut: "Enter 发送" as "Enter 发送" | "⌘/Ctrl+Enter 发送",
  showPublicProseAlways: false,
  collapseLongCode: true,
  address: "https://hub.example",
  wide: false,
  permissions: { device: "需审批", project: "需审批", assistant: "需审批" },
};
export type Preferences = typeof initial;
type Patch = (next: Partial<Preferences>) => void;
function NumberField({
  label,
  value,
  min,
  max,
  reset,
  change,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  reset: number;
  change: (n: number) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [draft, set] = useState<string>();
  return (
    <div className="row">
      <label htmlFor={label}>
        {label}
        <Input
          id={label}
          type="number"
          min={min}
          max={max}
          ref={input}
          value={draft ?? value}
          onChange={(e) => {
            set(e.target.value);
            if (e.target.value && e.target.validity.valid) change(e.target.valueAsNumber);
          }}
          onBlur={() => set(undefined)}
        />
      </label>
      <Button
        variant="ghost"
        size="sm"
        type="button"
        onClick={() => {
          set(undefined);
          change(reset);
          input.current?.focus();
        }}
      >
        重置
      </Button>
    </div>
  );
}
function Appearance({ prefs, patch }: { prefs: Preferences; patch: Patch }) {
  const p = prefs.local ?? prefs.shared;
  function edit(next: Partial<typeof defaults>) {
    patch({ [prefs.local ? "local" : "shared"]: { ...p, ...next } });
  }
  function size(
    key: "uiSize" | "messageSize" | "unifiedLineHeight" | "codeSize" | "terminal" | "agent",
    label: string,
    min = 10,
    max = 22,
  ) {
    return (
      <NumberField
        label={label}
        min={min}
        max={max}
        value={p[key]}
        reset={defaults[key]}
        change={(n) => edit({ [key]: n })}
      />
    );
  }
  return (
    <>
      <h4>显示</h4>
      <div className="formGroup">
        <Choice
          label="主题"
          items={["跟随系统", "浅色", "深色"] as const}
          value={prefs.theme}
          change={(theme) => patch({ theme })}
        />
      </div>
      <h4>排版偏好</h4>
      <div className="formGroup">
        <label htmlFor="local-type">
          仅在本机覆盖排版
          <Switch
            id="local-type"
            checked={!!prefs.local}
            onCheckedChange={(checked) => patch({ local: checked ? { ...prefs.shared } : null })}
          />
        </label>
        <small>
          另一台设备 · 界面 {prefs.shared.uiSize} · 消息 {prefs.shared.messageSize} · 代码{" "}
          {prefs.shared.codeSize}
        </small>
      </div>
      <h4>字体与字号</h4>
      <div className="formGroup" key={String(!!prefs.local)}>
        <Choice
          label="界面字体"
          items={["系统默认", "宋体", "海风体"]}
          value={p.font}
          change={(font) => edit({ font })}
        />
        {p.font === "海风体" && <small>本机缺少海风体，已使用系统默认字体</small>}
        {size("uiSize", "界面字号", 12, 16)}
        {size("messageSize", "消息字号", 12, 22)}
        <label htmlFor="auto-height">
          自动行高
          <Switch
            id="auto-height"
            checked={p.auto}
            onCheckedChange={(checked) => edit({ auto: checked })}
          />
        </label>
        {!p.auto && size("unifiedLineHeight", "消息行高", 20, 40)}
      </div>
      <div className="formGroup">
        {size("codeSize", "代码字号")}
        <Choice
          label="终端字体"
          items={["系统等宽", "SF Mono", "Menlo"]}
          value={p.terminalFont}
          change={(terminalFont) => edit({ terminalFont })}
        />
        {size("terminal", "终端字号")}
        {size("agent", "工具消息字号")}
      </div>
      <h4>实时预览</h4>
      <div
        className="sample"
        style={{ fontFamily: p.font === "宋体" ? "STSong, serif" : "var(--koto-font-sans)" }}
      >
        <div className="message assistant">潮水正缓缓退去。</div>
        <div className="message">时间刻度已更新。</div>
        <code>const step = 6</code>
        <div
          style={{
            fontSize: p.terminal,
            fontFamily:
              p.terminalFont === "SF Mono"
                ? '"SF Mono", ui-monospace, monospace'
                : p.terminalFont === "Menlo"
                  ? "Menlo, ui-monospace, monospace"
                  : "var(--koto-font-mono)",
          }}
        >
          ❯ tide
        </div>
        <small style={{ fontSize: p.agent }}>已读取文件</small>
      </div>

      <Button type="button" onClick={() => patch({ [prefs.local ? "local" : "shared"]: defaults })}>
        恢复默认排版
      </Button>
    </>
  );
}
const levels = ["需审批", "自动改文件", "自动执行", "完全访问"];
function Permissions({
  prefs,
  patch,
  recover,
}: {
  prefs: Preferences;
  patch: Patch;
  recover: (reason: "权限不足" | "离线") => void;
}) {
  const [draft, set] = useState(prefs.permissions);
  const [confirm, ask] = useState(false);
  const cap = (level: string) => levels.slice(0, levels.indexOf(level) + 1);
  const limit = (value: string, max: string) => (cap(max).includes(value) ? value : max);
  return (
    <>
      <Choice
        label="设备上限"
        value={draft.device}
        items={levels}
        change={(device) =>
          set({
            device,
            project: limit(draft.project, device),
            assistant: limit(draft.assistant, device),
          })
        }
      />
      <Choice
        label="项目会话"
        value={draft.project}
        items={cap(draft.device)}
        change={(project) => set({ ...draft, project, assistant: limit(draft.assistant, project) })}
      />
      <Choice
        label={`${prefs.name || "助理"}执行权限`}
        value={draft.assistant}
        items={cap(draft.project)}
        change={(assistant) => set({ ...draft, assistant })}
      />
      <p>已保存 · {Object.values(prefs.permissions).join(" / ")}</p>
      <Button type="button" variant="primary" onClick={() => ask(true)}>
        申请授权
      </Button>
      {confirm && (
        <Modal title="确认授权" close={() => ask(false)}>
          <p>后续会话将使用以下权限，直到再次修改。</p>
          <p>{Object.values(draft).join(" / ")}</p>
          <div className="dialogActions">
            <Button type="button" onClick={() => ask(false)}>
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              onClick={() => {
                patch({ permissions: draft });
                ask(false);
                recover("权限不足");
              }}
            >
              确认授权
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
function VerifiedField({
  shortcut,
  prefs,
  patch,
  offline,
}: {
  shortcut: boolean;
  prefs: Preferences;
  patch: Patch;
  offline: boolean;
}) {
  const saved = shortcut ? prefs.shortcut : prefs.address;
  const [value, set] = useState(saved);
  const [result, report] = useState("");
  function save() {
    if (shortcut) {
      if (!/^Mod\+[A-Z]$/.test(value) || /^Mod\+[ACFKLQRTVWXZ]$/.test(value))
        return report("请使用未占用的组合键，例如 Mod+J");
      patch({ shortcut: value });
    } else {
      if (offline || !["https://hub.example", "https://studio.example"].includes(value))
        return report("连接失败，请检查设备或使用 https://hub.example");
      patch({ address: value });
    }
    report("已保存");
  }
  return (
    <>
      <label htmlFor="verifiedValue">
        {shortcut ? "新建会话" : "服务地址"}
        <Input
          invalid={!!result && result !== "已保存"}
          id="verifiedValue"
          value={value}
          onChange={(e) => {
            set(e.target.value);
            report("");
          }}
        />
      </label>
      <p className="note">
        {shortcut
          ? "Mod 代表 Command 或 Ctrl"
          : "示例服务 https://hub.example 或 https://studio.example"}
      </p>
      <Button type="button" variant="primary" onClick={save}>
        {shortcut ? "保存快捷键" : "验证并保存"}
      </Button>
      <p role="status" data-invalid={!!result && result !== "已保存"}>
        {result}
      </p>
    </>
  );
}
export function Settings({
  connectedPermissions,
  connectedHarnesses,
  connectedGeneral,
  connectedProjects,
  connectedAbout,
  prefs,
  patch,
  available,
  offline,
  recover,
  start,
  narrow,
}: {
  prefs: Preferences;
  patch: Patch;
  available: Project[];
  offline: boolean;
  recover: (reason: "权限不足" | "离线") => void;
  connectedPermissions?: ReactNode;
  connectedHarnesses?: ReactNode;
  connectedGeneral?: ReactNode;
  connectedProjects?: ReactNode;
  connectedAbout?: ReactNode;
  start: string;
  narrow: boolean;
}) {
  const [page, go] = useState(start);
  const [searchQuery, setSearchQuery] = useState("");
  const detail = useRef<HTMLElement>(null);
  const navRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const { local, shared } = prefs;
  const p = local ?? shared;
  const rawGroups = connectedPermissions
    ? connectedHarnesses
      ? connectedSectionsFull
      : connectedSectionsNoHarness
    : sections;
  const normalizedQuery = searchQuery.trim().toLowerCase();
  const groups = normalizedQuery
    ? rawGroups
        .map((group) =>
          group.filter((name) => {
            const haystack = `${name} ${searchKeywords[name] ?? ""}`.toLowerCase();
            return haystack.includes(normalizedQuery);
          }),
        )
        .filter((group) => group.length > 0)
    : rawGroups;
  const allPages = groups.flat();
  const activePage = page || "常规";
  return (
    <div className="settings">
      {(!narrow || !page) && (
        <nav
          className="koto-scroll-area"
          aria-label="设置分类"
          onKeyDown={(e) => {
            const idx = navRefs.current.indexOf(e.target as HTMLButtonElement);
            if (idx < 0) return;
            const nextIdx = nextSettingsNavIndex(idx, allPages.length, e.key);
            if (nextIdx === null) return;
            e.preventDefault();
            navRefs.current[nextIdx]?.focus();
          }}
        >
          <div className="settingsSearchBox">
            <Icon name="search" size="xs" />
            <input
              type="search"
              aria-label="搜索设置"
              placeholder="搜索设置"
              value={searchQuery}
              onChange={(e) => {
                const nextQ = e.target.value;
                setSearchQuery(nextQ);
                const trimmed = nextQ.trim().toLowerCase();
                if (trimmed) {
                  const firstMatch = rawGroups
                    .flat()
                    .find((name) =>
                      `${name} ${searchKeywords[name] ?? ""}`.toLowerCase().includes(trimmed),
                    );
                  if (firstMatch && firstMatch !== activePage) {
                    go(firstMatch);
                  }
                }
              }}
            />
            {searchQuery && (
              <button
                type="button"
                className="settingsSearchClear"
                aria-label="清除设置搜索"
                onClick={() => setSearchQuery("")}
              >
                <Icon name="x" size="xs" />
              </button>
            )}
          </div>
          {groups.length === 0 ? (
            <p className="settingsNavEmpty" role="status">
              无匹配设置项
            </p>
          ) : (
            groups.map((group) => (
              <div key={group.join()} className="settingsNavGroup">
                {group.map((name) => {
                  const navIndex = allPages.indexOf(name);
                  return (
                    <Button
                      ref={(el) => {
                        navRefs.current[navIndex] = el;
                      }}
                      type="button"
                      variant="ghost"
                      id={`settings-${name}`}
                      key={name}
                      aria-current={activePage === name}
                      onClick={() => {
                        go(name);
                        requestAnimationFrame(() => detail.current?.focus());
                      }}
                    >
                      <Icon name={icons[name]} size="sm" />
                      {name}
                    </Button>
                  );
                })}
              </div>
            ))
          )}
        </nav>
      )}
      {(!narrow || page) && (
        <section className="koto-scroll-area" ref={detail} tabIndex={-1} key={page}>
          {narrow && (
            <Button
              type="button"
              onClick={() => {
                go("");
                requestAnimationFrame(() => document.getElementById(`settings-${page}`)?.focus());
              }}
            >
              返回设置
            </Button>
          )}
          <div className="settingsContent">
            {activePage === "编码工具" && connectedHarnesses ? (
              connectedHarnesses
            ) : activePage === "项目" && connectedProjects ? (
              connectedProjects
            ) : activePage === "关于" && connectedAbout ? (
              connectedAbout
            ) : (
              <>
                <h3>{activePage}</h3>
                {activePage !== "外观" && (
                  <h4>
                    {
                      {
                        常规: "应用",
                        对话: "阅读与输入",
                        工作台: "文件显示",
                        编码工具: "新建会话",
                        助理: "显示",
                        执行权限: "授权范围",
                        设备: "连接状态",
                        项目: "项目文件夹",
                        服务连接: "服务器",
                        快捷键: "会话操作",
                        关于: "应用信息",
                      }[activePage]
                    }
                  </h4>
                )}
                <div className={activePage === "外观" ? "appearance" : "formGroup"}>
                  {activePage === "常规" && (
                    <>
                      <Choice
                        label="主题"
                        items={["跟随系统", "浅色", "深色"] as const}
                        value={prefs.theme}
                        change={(theme) => patch({ theme })}
                      />
                      <Choice
                        label="滚动条"
                        items={["跟随系统", "滚动时显示", "始终显示"] as const}
                        value={prefs.scrollbar}
                        change={(scrollbar) => patch({ scrollbar })}
                      />
                      <Choice
                        label="减少动态效果"
                        items={["跟随系统", "始终减少", "从不减少"] as const}
                        value={prefs.motion}
                        change={(motion) => patch({ motion })}
                      />
                    </>
                  )}
                  {page === "外观" && <Appearance prefs={prefs} patch={patch} />}
                  {page === "对话" && (
                    <>
                      <label htmlFor="wide-chat">
                        <span>
                          宽对话<small>在大窗口中增加消息的显示宽度</small>
                        </span>
                        <Switch
                          id="wide-chat"
                          checked={prefs.wide}
                          onCheckedChange={(checked) => patch({ wide: checked })}
                        />
                      </label>
                      <Choice
                        label="发送快捷键"
                        items={["Enter 发送", "⌘/Ctrl+Enter 发送"] as const}
                        value={prefs.sendShortcut}
                        change={(sendShortcut) => patch({ sendShortcut })}
                      />
                      <label htmlFor="public-prose-always">
                        <span>
                          公开中间说明始终可见
                          <small>完成后仍保留执行过程中的公开说明文字</small>
                        </span>
                        <Switch
                          id="public-prose-always"
                          checked={prefs.showPublicProseAlways}
                          onCheckedChange={(checked) => patch({ showPublicProseAlways: checked })}
                        />
                      </label>
                      <label htmlFor="collapse-long-code">
                        <span>
                          默认折叠长代码块
                          <small>超过 14 行的代码块自动收起以保持正文连贯</small>
                        </span>
                        <Switch
                          id="collapse-long-code"
                          checked={prefs.collapseLongCode}
                          onCheckedChange={(checked) => patch({ collapseLongCode: checked })}
                        />
                      </label>
                    </>
                  )}
                  {page === "工作台" && (
                    <NumberField
                      label="代码字号"
                      value={p.codeSize}
                      min={10}
                      max={22}
                      reset={12}
                      change={(codeSize) =>
                        patch({ [local ? "local" : "shared"]: { ...p, codeSize } })
                      }
                    />
                  )}
                  {page === "编码工具" && (
                    <Choice
                      label="默认工具"
                      items={["Codex", "Claude", "Antigravity"] as const}
                      value={prefs.tool}
                      change={(tool) => patch({ tool })}
                    />
                  )}
                  {page === "助理" && (
                    <label htmlFor="assistantName">
                      <span>
                        显示名称<small>在导航和对话标题中使用</small>
                      </span>
                      <Input
                        id="assistantName"
                        placeholder="助理"
                        value={prefs.name}
                        onChange={(e) => patch({ name: e.target.value })}
                      />
                    </label>
                  )}
                  {page === "执行权限" &&
                    (connectedPermissions ?? (
                      <Permissions prefs={prefs} patch={patch} recover={recover} />
                    ))}
                  {page === "设备" && (
                    <>
                      {Array.from(new Set(projects.map((x) => x.device))).map((d) => (
                        <p key={d}>
                          <Icon name="laptop" />
                          {d}
                          <small className="deviceStatus">{offline ? "未连接" : "已连接"}</small>
                        </p>
                      ))}
                      {offline && (
                        <Button type="button" onClick={() => recover("离线")}>
                          重新连接
                        </Button>
                      )}
                    </>
                  )}
                  {page === "项目" &&
                    (available.length
                      ? available.map((x) => (
                          <p key={x.root}>
                            <Icon name="folder" />
                            <span>
                              {x.name} · {x.device}
                              <small>{x.root}</small>
                            </span>
                          </p>
                        ))
                      : "还没有项目，请从导航底部添加项目文件夹")}
                  {["服务连接", "快捷键"].includes(page) && (
                    <VerifiedField
                      shortcut={page === "快捷键"}
                      prefs={prefs}
                      patch={patch}
                      offline={offline}
                    />
                  )}
                  {page === "关于" && (
                    <>
                      <p className="about">
                        <img src={logo} width="44" height="44" alt="" />
                        <span>
                          Koto Design<small>桌面预览 · 所有设备与操作均为模拟</small>
                        </span>
                      </p>
                      <p>
                        演示控制<small className="deviceStatus">⌘ ⇧ D</small>
                      </p>
                    </>
                  )}
                </div>
                {activePage === "常规" && connectedGeneral}
              </>
            )}
          </div>
        </section>
      )}
    </div>
  );
}
