import { Button, Icon, Input, Switch } from "@koto/design";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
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
  ["编码工具", "助理", "执行权限"],
  ["项目", "服务连接"],
  ["快捷键", "关于"],
] as const;
const connectedSectionsNoHarness = [
  ["常规", "外观", "对话"],
  ["助理", "执行权限"],
  ["项目", "服务连接"],
  ["快捷键", "关于"],
] as const;
interface SettingSearchItem {
  readonly id: string;
  readonly tab: keyof typeof icons;
  readonly group: string;
  readonly label: string;
  readonly keywords: string;
  readonly connectedOnly?: boolean;
  readonly previewOnly?: boolean;
}

const SETTING_SEARCH_CATALOG: readonly SettingSearchItem[] = [
  // 常规
  {
    id: "general-theme",
    tab: "常规",
    group: "应用",
    label: "主题",
    keywords: "常规 主题 浅色 深色 跟随系统 外观 配色",
  },
  {
    id: "general-scrollbar",
    tab: "常规",
    group: "应用",
    label: "滚动条",
    keywords: "常规 滚动条 滚动时显示 始终显示 跟随系统",
  },
  {
    id: "general-motion",
    tab: "常规",
    group: "应用",
    label: "减少动态效果",
    keywords: "常规 减少动态效果 动画 动效 无障碍",
  },
  {
    id: "general-editor",
    tab: "常规",
    group: "外部工具",
    label: "默认编辑器",
    keywords: "常规 外部工具 默认编辑器 编辑器 VS Code Cursor Xcode 系统默认",
    connectedOnly: true,
  },
  {
    id: "general-browser",
    tab: "常规",
    group: "外部工具",
    label: "默认网页浏览器",
    keywords: "常规 外部工具 浏览器 网页浏览器 Chrome Safari Arc 系统默认",
    connectedOnly: true,
  },
  {
    id: "general-mode",
    tab: "常规",
    group: "运行方式",
    label: "运行方式与接管",
    keywords: "常规 运行方式 应用托管 外部 CLI 仅远程 接管服务 隔离开发",
    connectedOnly: true,
  },
  {
    id: "general-service",
    tab: "常规",
    group: "本机后台服务",
    label: "本机后台服务管理",
    keywords: "常规 本机后台服务 连接 启用 关闭 重置数据 排空 停服 登录项",
    connectedOnly: true,
  },
  {
    id: "general-command-link",
    tab: "常规",
    group: "本机后台服务",
    label: "命令链接",
    keywords: "常规 命令链接 CLI 安装链接 移除链接 命令行",
    connectedOnly: true,
  },
  {
    id: "general-privacy",
    tab: "常规",
    group: "系统授权",
    label: "系统授权（磁盘与终端）",
    keywords: "常规 系统授权 完全磁盘访问权限 终端自动化 重新检查 系统设置",
    connectedOnly: true,
  },
  {
    id: "general-onboarding",
    tab: "常规",
    group: "初始设置与安装",
    label: "重新打开初始设置",
    keywords: "常规 初始设置 首次引导 向导 重开",
    connectedOnly: true,
  },
  {
    id: "general-updates",
    tab: "常规",
    group: "初始设置与安装",
    label: "软件更新",
    keywords: "常规 软件更新 检查更新 更新包",
    connectedOnly: true,
  },
  // 外观
  {
    id: "appearance-theme",
    tab: "外观",
    group: "显示",
    label: "主题",
    keywords: "外观 显示 主题 浅色 深色 跟随系统",
  },
  {
    id: "appearance-local-override",
    tab: "外观",
    group: "排版偏好",
    label: "仅在本机覆盖排版",
    keywords: "外观 排版偏好 本机 覆盖 同步",
  },
  {
    id: "appearance-ui-font",
    tab: "外观",
    group: "字体与字号",
    label: "界面字体",
    keywords: "外观 字体 界面字体 宋体 系统默认",
  },
  {
    id: "appearance-ui-size",
    tab: "外观",
    group: "字体与字号",
    label: "界面字号",
    keywords: "外观 字号 界面字号 缩放",
  },
  {
    id: "appearance-msg-size",
    tab: "外观",
    group: "字体与字号",
    label: "消息字号",
    keywords: "外观 字号 消息字号 对话字号 正文字号",
  },
  {
    id: "appearance-auto-height",
    tab: "外观",
    group: "字体与字号",
    label: "自动行高",
    keywords: "外观 行高 自动行高 消息行高 排版",
  },
  {
    id: "appearance-code-size",
    tab: "外观",
    group: "字体与字号",
    label: "代码字号",
    keywords: "外观 代码 代码字号 等宽",
  },
  {
    id: "appearance-terminal-font",
    tab: "外观",
    group: "字体与字号",
    label: "终端字体",
    keywords: "外观 终端 终端字体 SF Mono Menlo 等宽",
  },
  {
    id: "appearance-terminal-size",
    tab: "外观",
    group: "字体与字号",
    label: "终端字号",
    keywords: "外观 终端 终端字号",
  },
  {
    id: "appearance-agent-size",
    tab: "外观",
    group: "字体与字号",
    label: "工具消息字号",
    keywords: "外观 工具 工具消息字号 步骤字号",
  },
  {
    id: "appearance-preview",
    tab: "外观",
    group: "实时预览",
    label: "实时预览",
    keywords: "外观 实时预览 预览 恢复默认排版",
  },
  // 对话
  {
    id: "chat-wide",
    tab: "对话",
    group: "阅读与输入",
    label: "宽对话",
    keywords: "对话 宽对话 宽度 阅读 大窗口",
  },
  {
    id: "chat-send-shortcut",
    tab: "对话",
    group: "阅读与输入",
    label: "发送快捷键",
    keywords: "对话 发送快捷键 Enter Command Ctrl 快捷键 输入",
  },
  {
    id: "chat-public-prose",
    tab: "对话",
    group: "阅读与输入",
    label: "公开中间说明始终可见",
    keywords: "对话 公开中间说明 中间说明 过程说明 折叠",
  },
  {
    id: "chat-collapse-code",
    tab: "对话",
    group: "阅读与输入",
    label: "默认折叠长代码块",
    keywords: "对话 折叠 代码块 长代码块 阅读",
  },
  // 工作台 (preview)
  {
    id: "workbench-code-size",
    tab: "工作台",
    group: "文件显示",
    label: "代码字号",
    keywords: "工作台 文件显示 代码字号",
    previewOnly: true,
  },
  // 编码工具
  {
    id: "harness-status",
    tab: "编码工具",
    group: "状态",
    label: "状态与启用",
    keywords: "编码工具 智能体 Codex Claude Antigravity 状态 启用 重新检查 默认工具",
    connectedOnly: true,
  },
  {
    id: "harness-display-name",
    tab: "编码工具",
    group: "状态",
    label: "显示名称",
    keywords: "编码工具 显示名称 别名",
    connectedOnly: true,
  },
  {
    id: "harness-runtime",
    tab: "编码工具",
    group: "运行环境",
    label: "CLI 路径与参数",
    keywords: "编码工具 运行环境 可执行文件路径 CLI 参数 CODEX_HOME CLAUDE_CONFIG_DIR",
    connectedOnly: true,
  },
  {
    id: "harness-env",
    tab: "编码工具",
    group: "环境变量",
    label: "自定义环境变量",
    keywords: "编码工具 环境变量 API Key URL 自定义变量",
    connectedOnly: true,
  },
  {
    id: "harness-models",
    tab: "编码工具",
    group: "模型",
    label: "模型列表与默认模型",
    keywords: "编码工具 模型 默认模型 自定义模型 隐藏模型",
    connectedOnly: true,
  },
  {
    id: "harness-default-tool",
    tab: "编码工具",
    group: "新建会话",
    label: "默认工具",
    keywords: "编码工具 默认工具 Codex Claude Antigravity",
    previewOnly: true,
  },
  // 助理
  {
    id: "assistant-name",
    tab: "助理",
    group: "基础与模型",
    label: "显示名称",
    keywords: "助理 显示名 显示名称 名称 模型 服务 API Key 思考深度",
  },
  {
    id: "assistant-provider",
    tab: "助理",
    group: "基础与模型",
    label: "模型服务与模型",
    keywords: "助理 模型服务 模型 API Key 思考深度 Hub",
    connectedOnly: true,
  },
  {
    id: "assistant-principles",
    tab: "助理",
    group: "人格与长期原则",
    label: "人格与长期原则",
    keywords: "助理 人格 长期原则 提示词 偏好",
    connectedOnly: true,
  },
  // 执行权限
  {
    id: "permissions-default",
    tab: "执行权限",
    group: "授权范围",
    label: "新会话默认权限",
    keywords: "执行权限 新会话默认权限 权限 需审批 自动改文件 自动执行 完全访问 权限上限",
    connectedOnly: true,
  },
  {
    id: "permissions-current",
    tab: "执行权限",
    group: "授权范围",
    label: "当前会话权限",
    keywords: "执行权限 当前会话 权限 需审批 自动改文件 自动执行 完全访问",
    connectedOnly: true,
  },
  {
    id: "permissions-ceiling",
    tab: "执行权限",
    group: "本机安全上限",
    label: "本机安全上限与远程终端",
    keywords: "执行权限 本机安全上限 上限 允许远程终端 跨设备授权",
    connectedOnly: true,
  },
  {
    id: "permissions-grant",
    tab: "执行权限",
    group: "设备授权",
    label: "设备跨设备授权",
    keywords: "执行权限 设备授权 跨设备授权 仅上下文 只读 需审批 自动派发",
    connectedOnly: true,
  },
  {
    id: "permissions-device",
    tab: "执行权限",
    group: "授权范围",
    label: "设备上限",
    keywords: "执行权限 设备上限 授权范围 权限 需审批 自动执行 完全访问",
    previewOnly: true,
  },
  // 设备 (preview)
  {
    id: "devices-list",
    tab: "设备",
    group: "连接状态",
    label: "连接状态",
    keywords: "设备 连接状态 机器 离线",
    previewOnly: true,
  },
  // 项目
  {
    id: "projects-list",
    tab: "项目",
    group: "已注册项目",
    label: "项目列表与权限上限",
    keywords: "项目 已注册项目 文件夹 权限上限 初始化脚本 Worktree 移除项目",
  },
  {
    id: "projects-worktrees",
    tab: "项目",
    group: "当前项目 Worktree",
    label: "Worktree 管理",
    keywords: "项目 Worktree 分支 移除 Worktree",
    connectedOnly: true,
  },
  // 服务连接 / 快捷键
  {
    id: "service-instance",
    tab: "服务连接",
    group: "运行实例与数据隔离",
    label: "运行实例与数据隔离",
    keywords: "服务连接 日常实例 隔离开发 数据隔离 Swift",
    connectedOnly: true,
  },
  {
    id: "service-address",
    tab: "服务连接",
    group: "Hub 与多机",
    label: "Hub 配对与连接",
    keywords: "服务连接 服务器 地址 Hub 配对链接 解除配对 重连 多机",
  },
  {
    id: "shortcut-send",
    tab: "快捷键",
    group: "消息发送",
    label: "发送快捷键",
    keywords: "快捷键 消息发送 Enter Command Ctrl 发送",
    connectedOnly: true,
  },
  {
    id: "shortcut-new-session",
    tab: "快捷键",
    group: "会话与窗口",
    label: "新建会话与工作台快捷键",
    keywords: "快捷键 会话操作 新建会话 搜索会话 文件 变更审阅 终端 刷新",
  },
  // 关于
  {
    id: "about-version",
    tab: "关于",
    group: "应用信息",
    label: "版本与连接状态",
    keywords: "关于 应用信息 版本 协议版本 Koto Desktop 后台服务 状态",
  },
  {
    id: "about-mode",
    tab: "关于",
    group: "应用信息",
    label: "运行模式",
    keywords: "关于 应用信息 运行模式 后台服务 开发模式",
    connectedOnly: true,
  },
  {
    id: "about-machines",
    tab: "关于",
    group: "应用信息",
    label: "在线设备",
    keywords: "关于 应用信息 在线设备 机器",
    connectedOnly: true,
  },
  {
    id: "about-harnesses",
    tab: "关于",
    group: "应用信息",
    label: "可用编码工具",
    keywords: "关于 应用信息 可用编码工具 智能体",
    connectedOnly: true,
  },
  {
    id: "about-diagnostics",
    tab: "关于",
    group: "诊断",
    label: "诊断摘要",
    keywords: "关于 诊断 诊断摘要 复制诊断信息 排查",
    connectedOnly: true,
  },
];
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
  change,
  settingId,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  change: (n: number) => void;
  settingId?: string | undefined;
}) {
  const [draft, set] = useState<string>();
  return (
    <div className="row" data-setting-id={settingId}>
      <label htmlFor={label}>
        {label}
        <Input
          id={label}
          type="number"
          min={min}
          max={max}
          value={draft ?? value}
          onChange={(e) => {
            set(e.target.value);
            if (e.target.value && e.target.validity.valid) change(e.target.valueAsNumber);
          }}
          onBlur={() => set(undefined)}
        />
      </label>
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
    settingId: string,
    min = 10,
    max = 22,
  ) {
    return (
      <NumberField
        label={label}
        settingId={settingId}
        min={min}
        max={max}
        value={p[key]}
        change={(n) => edit({ [key]: n })}
      />
    );
  }
  const terminalFontFamily =
    p.terminalFont === "SF Mono"
      ? '"SF Mono", ui-monospace, monospace'
      : p.terminalFont === "Menlo"
        ? "Menlo, ui-monospace, monospace"
        : "var(--koto-font-mono)";
  return (
    <>
      <h4>显示</h4>
      <div className="formGroup">
        <Choice
          settingId="appearance-theme"
          label="主题"
          items={["跟随系统", "浅色", "深色"] as const}
          value={prefs.theme}
          change={(theme) => patch({ theme })}
        />
      </div>
      <h4>排版偏好</h4>
      <div className="formGroup">
        <label htmlFor="local-type" data-setting-id="appearance-local-override">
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
          settingId="appearance-ui-font"
          label="界面字体"
          items={["系统默认", "宋体", "海风体"]}
          value={p.font}
          change={(font) => edit({ font })}
        />
        {p.font === "海风体" && <small>本机缺少海风体，已使用系统默认字体</small>}
        {size("uiSize", "界面字号", "appearance-ui-size", 12, 16)}
        {size("messageSize", "消息字号", "appearance-msg-size", 12, 22)}
        <label htmlFor="auto-height" data-setting-id="appearance-auto-height">
          自动行高
          <Switch
            id="auto-height"
            checked={p.auto}
            onCheckedChange={(checked) => edit({ auto: checked })}
          />
        </label>
        {!p.auto && size("unifiedLineHeight", "消息行高", "appearance-auto-height", 20, 40)}
      </div>
      <div className="formGroup">
        {size("codeSize", "代码字号", "appearance-code-size")}
        <Choice
          settingId="appearance-terminal-font"
          label="终端字体"
          items={["系统等宽", "SF Mono", "Menlo"]}
          value={p.terminalFont}
          change={(terminalFont) => edit({ terminalFont })}
        />
        {size("terminal", "终端字号", "appearance-terminal-size")}
        {size("agent", "工具消息字号", "appearance-agent-size")}
      </div>
      <h4>实时预览</h4>
      <div
        className="sample"
        data-setting-id="appearance-preview"
        style={{ fontFamily: p.font === "宋体" ? "STSong, serif" : "var(--koto-font-sans)" }}
      >
        <div className="sampleUserRow">
          <div className="userBubble sampleUserBubble">帮我更新潮汐刻度并运行验证。</div>
        </div>
        <div className="sampleAgentTurn">
          <div className="sampleStepRow" style={{ fontSize: p.agent }}>
            <Icon name="file-text" size="xs" />
            <span>已读取</span>
            <span className="sampleStepPath">src/tide.ts</span>
          </div>
          <div className="message assistant sampleAssistant">
            时间刻度已更新，可直接运行下方命令验证结果。
          </div>
          <pre className="sampleCodeBlock">
            <code>{"const step = 6;\nexport const nextTick = (t: number) => t + step;"}</code>
          </pre>
          <div
            className="sampleTerminalLine"
            style={{ fontSize: p.terminal, fontFamily: terminalFontFamily }}
          >
            <span className="sampleTerminalPrompt">❯</span>
            <span>pnpm test src/tide.test.ts</span>
          </div>
        </div>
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
        settingId="permissions-device"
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
      <label
        htmlFor="verifiedValue"
        data-setting-id={shortcut ? "shortcut-new-session" : "service-address"}
      >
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
  connectedAssistant,
  connectedGeneral,
  connectedProjects,
  connectedService,
  connectedShortcuts,
  connectedAbout,
  prefs,
  patch,
  available,
  offline,
  recover,
  start,
  startSeq,
  onPageChange,
  narrow,
}: {
  prefs: Preferences;
  patch: Patch;
  available: Project[];
  offline: boolean;
  recover: (reason: "权限不足" | "离线") => void;
  connectedPermissions?: ReactNode;
  connectedHarnesses?: ReactNode;
  connectedAssistant?: ReactNode;
  connectedGeneral?: ReactNode;
  connectedProjects?: ReactNode;
  connectedService?: ReactNode;
  connectedShortcuts?: ReactNode;
  connectedAbout?: ReactNode;
  start: string;
  startSeq?: number | undefined;
  onPageChange?: ((page: string) => void) | undefined;
  narrow: boolean;
}) {
  const [page, go] = useState(start);
  const lastExternalNavRef = useRef({ start, startSeq });
  const [searchQuery, setSearchQuery] = useState("");
  const [activeSearchIndex, setActiveSearchIndex] = useState(0);
  const [pendingJump, setPendingJump] = useState<{ id: string; seq: number } | null>(null);
  const detail = useRef<HTMLElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const navRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const searchOptionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const highlightCleanupRef = useRef<(() => void) | null>(null);
  const jumpSeqRef = useRef(0);
  const { local, shared } = prefs;
  const p = local ?? shared;
  const isConnected = Boolean(connectedPermissions);
  const rawGroups = connectedPermissions
    ? connectedHarnesses
      ? connectedSectionsFull
      : connectedSectionsNoHarness
    : sections;
  const visibleTabSet = useMemo(() => new Set<string>(rawGroups.flat()), [rawGroups]);
  const allPages = rawGroups.flat();
  const activePage = page || "常规";
  const normalizedQuery = searchQuery.trim().toLowerCase();

  const searchResults = useMemo(() => {
    if (!normalizedQuery) return [];
    const tokens = normalizedQuery.split(/\s+/).filter(Boolean);
    return SETTING_SEARCH_CATALOG.filter((item) => {
      if (!visibleTabSet.has(item.tab)) return false;
      if (item.connectedOnly && !isConnected) return false;
      if (item.previewOnly && isConnected) return false;
      const haystack = `${item.tab} ${item.group} ${item.label} ${item.keywords}`.toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [normalizedQuery, visibleTabSet, isConnected]);

  const clampedSearchIndex =
    searchResults.length > 0 ? Math.min(activeSearchIndex, searchResults.length - 1) : -1;

  // Keep active search option scrolled into view during keyboard navigation.
  useEffect(() => {
    if (clampedSearchIndex < 0) return;
    searchOptionRefs.current[clampedSearchIndex]?.scrollIntoView({ block: "nearest" });
  }, [clampedSearchIndex]);

  // Perform scroll & animated highlight after jumping to a setting item.
  useEffect(() => {
    if (!pendingJump) return;
    const { id } = pendingJump;
    let raf1 = 0;
    let raf2 = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const clearPrevious = () => {
      highlightCleanupRef.current?.();
      highlightCleanupRef.current = null;
    };
    clearPrevious();

    raf1 = requestAnimationFrame(() => {
      raf2 = requestAnimationFrame(() => {
        const container = detail.current;
        if (!container) return;
        const target = container.querySelector<HTMLElement>(
          `[data-setting-id="${CSS.escape(id)}"]`,
        );
        if (!target) return;
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        target.removeAttribute("data-setting-highlighted");
        // Force reflow so jumping to the same item twice replays the highlight animation.
        void target.offsetWidth;
        target.setAttribute("data-setting-highlighted", "true");
        const cleanup = () => {
          target.removeAttribute("data-setting-highlighted");
        };
        highlightCleanupRef.current = cleanup;
        timer = setTimeout(() => {
          cleanup();
          if (highlightCleanupRef.current === cleanup) highlightCleanupRef.current = null;
        }, 2200);
      });
    });

    return () => {
      cancelAnimationFrame(raf1);
      cancelAnimationFrame(raf2);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [pendingJump]);

  useEffect(() => {
    return () => {
      highlightCleanupRef.current?.();
      highlightCleanupRef.current = null;
    };
  }, []);

  useEffect(() => {
    const prev = lastExternalNavRef.current;
    if (prev.start === start && prev.startSeq === startSeq) return;
    lastExternalNavRef.current = { start, startSeq };
    go(start);
    setSearchQuery("");
    setActiveSearchIndex(0);
    requestAnimationFrame(() => detail.current?.focus());
  }, [start, startSeq]);

  function selectSearchItem(item: SettingSearchItem) {
    go(item.tab);
    onPageChange?.(item.tab);
    setSearchQuery("");
    setActiveSearchIndex(0);
    jumpSeqRef.current += 1;
    setPendingJump({ id: item.id, seq: jumpSeqRef.current });
  }

  return (
    <div className="settings">
      {(!narrow || !page) && (
        <nav
          className="koto-scroll-area"
          aria-label="设置分类"
          onKeyDown={(e) => {
            if (normalizedQuery) return;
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
              ref={searchInputRef}
              type="search"
              aria-label="搜索设置"
              data-escape-clears={searchQuery ? "true" : undefined}
              aria-autocomplete="list"
              aria-controls={normalizedQuery ? "settings-search-results" : undefined}
              aria-activedescendant={
                normalizedQuery && clampedSearchIndex >= 0
                  ? `settings-search-option-${searchResults[clampedSearchIndex]?.id}`
                  : undefined
              }
              placeholder="搜索设置"
              value={searchQuery}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setActiveSearchIndex(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape" && searchQuery) {
                  e.preventDefault();
                  e.stopPropagation();
                  setSearchQuery("");
                  setActiveSearchIndex(0);
                  return;
                }
                if (!normalizedQuery || searchResults.length === 0) return;
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setActiveSearchIndex((idx) => (idx + 1) % searchResults.length);
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setActiveSearchIndex(
                    (idx) => (idx - 1 + searchResults.length) % searchResults.length,
                  );
                } else if (e.key === "Enter") {
                  const chosen = searchResults[clampedSearchIndex];
                  if (chosen) {
                    e.preventDefault();
                    selectSearchItem(chosen);
                  }
                }
              }}
            />
            {searchQuery && (
              <button
                type="button"
                className="settingsSearchClear"
                aria-label="清除设置搜索"
                onClick={() => {
                  setSearchQuery("");
                  setActiveSearchIndex(0);
                  searchInputRef.current?.focus();
                }}
              >
                <Icon name="x" size="xs" />
              </button>
            )}
          </div>
          {normalizedQuery ? (
            searchResults.length === 0 ? (
              <p className="settingsNavEmpty" role="status">
                无匹配设置项
              </p>
            ) : (
              <div
                id="settings-search-results"
                className="settingsSearchResults"
                role="listbox"
                aria-label="设置搜索结果"
              >
                {searchResults.map((item, idx) => {
                  const isActive = idx === clampedSearchIndex;
                  const showGroup = item.group !== item.label && item.group !== item.tab;
                  return (
                    <button
                      key={item.id}
                      ref={(el) => {
                        searchOptionRefs.current[idx] = el;
                      }}
                      id={`settings-search-option-${item.id}`}
                      type="button"
                      role="option"
                      aria-selected={isActive}
                      className={`settingsSearchOption${isActive ? " isActive" : ""}`}
                      onMouseEnter={() => setActiveSearchIndex(idx)}
                      onClick={() => selectSearchItem(item)}
                    >
                      <Icon name={icons[item.tab]} size="sm" />
                      <span className="settingsSearchBreadcrumb">
                        <span className="settingsSearchTrail">
                          {item.tab}
                          <span className="settingsSearchSep" aria-hidden="true">
                            ›
                          </span>
                          {showGroup && (
                            <>
                              {item.group}
                              <span className="settingsSearchSep" aria-hidden="true">
                                ›
                              </span>
                            </>
                          )}
                        </span>
                        <span className="settingsSearchLabel">{item.label}</span>
                      </span>
                    </button>
                  );
                })}
              </div>
            )
          ) : (
            rawGroups.map((group) => (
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
                        onPageChange?.(name);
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
            ) : activePage === "助理" && connectedAssistant ? (
              connectedAssistant
            ) : activePage === "项目" && connectedProjects ? (
              connectedProjects
            ) : activePage === "服务连接" && connectedService ? (
              connectedService
            ) : activePage === "快捷键" && connectedShortcuts ? (
              connectedShortcuts
            ) : activePage === "执行权限" && connectedPermissions ? (
              connectedPermissions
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
                        settingId="general-theme"
                        label="主题"
                        items={["跟随系统", "浅色", "深色"] as const}
                        value={prefs.theme}
                        change={(theme) => patch({ theme })}
                      />
                      <Choice
                        settingId="general-scrollbar"
                        label="滚动条"
                        items={["跟随系统", "滚动时显示", "始终显示"] as const}
                        value={prefs.scrollbar}
                        change={(scrollbar) => patch({ scrollbar })}
                      />
                      <Choice
                        settingId="general-motion"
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
                      <label htmlFor="wide-chat" data-setting-id="chat-wide">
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
                        settingId="chat-send-shortcut"
                        label="发送快捷键"
                        items={["Enter 发送", "⌘/Ctrl+Enter 发送"] as const}
                        value={prefs.sendShortcut}
                        change={(sendShortcut) => patch({ sendShortcut })}
                      />
                      <label htmlFor="public-prose-always" data-setting-id="chat-public-prose">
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
                      <label htmlFor="collapse-long-code" data-setting-id="chat-collapse-code">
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
                      settingId="workbench-code-size"
                      label="代码字号"
                      value={p.codeSize}
                      min={10}
                      max={22}
                      change={(codeSize) =>
                        patch({ [local ? "local" : "shared"]: { ...p, codeSize } })
                      }
                    />
                  )}
                  {page === "编码工具" && (
                    <Choice
                      settingId="harness-default-tool"
                      label="默认工具"
                      items={["Codex", "Claude", "Antigravity"] as const}
                      value={prefs.tool}
                      change={(tool) => patch({ tool })}
                    />
                  )}
                  {page === "助理" && (
                    <label htmlFor="assistantName" data-setting-id="assistant-name">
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
                    <div data-setting-id="devices-list">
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
                    </div>
                  )}
                  {page === "项目" && (
                    <div data-setting-id="projects-list">
                      {available.length
                        ? available.map((x) => (
                            <p key={x.root}>
                              <Icon name="folder" />
                              <span>
                                {x.name} · {x.device}
                                <small>{x.root}</small>
                              </span>
                            </p>
                          ))
                        : "还没有项目，请从导航底部添加项目文件夹"}
                    </div>
                  )}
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
                      <p className="about" data-setting-id="about-version">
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
