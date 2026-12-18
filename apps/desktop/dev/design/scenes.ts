import type { AssistantMessage, AssistantWaitingVariant } from "./assistant-bubble.ts";
import type {
  ComposerAttachment,
  QueuedMessage,
  SessionUsageTelemetry,
} from "./composer-panel.tsx";
import type { CodingTurn } from "./message-views.tsx";
import { ISOLATION_PROBE_HTML } from "./workbench-mock-data.ts";
import { createEmptyWorkbenchState, type WorkbenchState } from "./workbench-state.ts";

export const groups = ["需要关注", "进行中", "已完成"] as const;
export const projects = [
  { device: "林间的 MacBook", name: "潮汐", root: "/Users/lin/tide" },
  { device: "工作室 Mac mini", name: "潮汐", root: "/Users/studio/tide" },
  { device: "工作室 Mac mini", name: "岛屿手记", root: "/Users/studio/islands" },
] as const;
export type Project = { device: string; name: string; root: string };
export type Tool = "Codex" | "Claude" | "Antigravity" | "ACP";

export function session(
  project: Project,
  title: string,
  tool: Tool,
  group: (typeof groups)[number],
  time: string,
  directory: string = project.root,
  branch = "feat/tide-scale",
) {
  return {
    id: JSON.stringify([project.device, project.root, directory, title, time]),
    project,
    title,
    tool,
    group,
    time,
    directory,
    branch,
  };
}

export const samples = [
  session(
    projects[0],
    "调整潮位图的时间刻度",
    "Codex",
    "需要关注",
    "刚刚",
    "/Users/lin/tide",
    "feat/tide-scale",
  ),
  session(
    projects[1],
    "调整潮位图的时间刻度",
    "Claude",
    "进行中",
    "3 分钟",
    "/Users/studio/tide",
    "fix/mac-mini-sync",
  ),
  session(
    projects[0],
    "优化离线缓存",
    "Claude",
    "进行中",
    "16 分钟",
    "/Users/lin/tide-cache",
    "feat/offline-cache",
  ),
  session(
    projects[2],
    "整理海岛照片索引",
    "Codex",
    "已完成",
    "2 小时",
    "/Users/studio/islands",
    "main",
  ),
  session(
    projects[0],
    "补齐深色主题",
    "Codex",
    "已完成",
    "昨天",
    "/Users/lin/tide",
    "feat/dark-theme",
  ),
];
export type Session = ReturnType<typeof session> & {
  running?: boolean | undefined;
  runningSinceMs?: number | undefined;
  attention?: boolean | undefined;
  online?: boolean | undefined;
  worktreeId?: string | undefined;
  harnessId?: string | undefined;
};

export function openingMessage(id: string) {
  if (id === "mind") return "你好，今天想一起做点什么？";
  const sample = samples.find((s) => s.id === id);
  return sample
    ? `我整理了「${sample.project.name}」的修改方案。可以先查看对应的代码，再对照页面效果。`
    : "";
}

export const file = "src/chart.ts:18";
export const views = ["文件", "变更", "终端", "HTML 预览"] as const;

export interface ReceiverRequest {
  kind: "file" | "html";
  targetSurface: "workbench-file" | "workbench-html" | "assistant-html-overlay";
  sessionId: string;
  sessionTitle: string;
  device: string;
  projectName: string;
  directory: string;
  path?: string | undefined;
  line?: number | undefined;
  title?: string | undefined;
  html?: string | undefined;
  timestampMs: number;
}

export type Workspace = {
  draft: string;
  selectionStart: number;
  selectionEnd: number;
  expanded: boolean;
  attachments: ComposerAttachment[];
  references: string[];
  width: number;
  open: boolean;
  view: (typeof views)[number];
  located: boolean;
  locatedPath: string;
  locatedLine: number;
  messages: string[];
  pending: boolean;
  model: string;
  effort: string;
  queue: QueuedMessage[];
  codingTurns: CodingTurn[];
  assistantMessages: AssistantMessage[];
  assistantWaiting: AssistantWaitingVariant;
  usage: SessionUsageTelemetry;
  canSteer: boolean;
  htmlPreviewTitle?: string | undefined;
  htmlPreviewCode?: string | undefined;
  htmlStopped?: boolean | undefined;
  htmlShowSource?: boolean | undefined;
  htmlReloadCount?: number | undefined;
  lastReceiverRequest?: ReceiverRequest | undefined;
  workbench: WorkbenchState;
};

export const SAMPLE_HTML_SNIPPET = ISOLATION_PROBE_HTML;

export const SAMPLE_LONG_TS_CODE = `export interface TideTick {
  readonly timestampMs: number;
  readonly label: string;
  readonly heightMeters: number;
  readonly major: boolean;
}

export function buildTideScale(startMs: number, stepHours: number, samples: readonly number[]): TideTick[] {
  const stepMs = stepHours * 3_600_000;
  return samples.map((heightMeters, index) => {
    const timestampMs = startMs + index * stepMs;
    const date = new Date(timestampMs);
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    const major = date.getHours() % 6 === 0;
    return {
      timestampMs,
      label: \`\${hh}:\${mm}\`,
      heightMeters: Number(heightMeters.toFixed(2)),
      major,
    };
  });
}`;

const WIDE_TABLE_MD = `| 观测站点 | 所属海域 | 高潮时刻 | 高潮高度(m) | 低潮时刻 | 低潮高度(m) | 潮差说明与航道建议 |
| --- | --- | --- | --- | --- | --- | --- |
| 东澳湾南堤 | 珠海万山群岛 | 16:30 | 2.42 | 10:15 | 0.68 | 大潮期，15:30 后栈桥水位明显抬升，建议提前收帆 |
| 桂山岛客运港 | 珠江口外海 | 16:48 | 2.15 | 10:32 | 0.74 | 港内涌浪温和，靠泊窗口集中在 14:00 至 18:00 |
| 外伶仃北湾 | 伶仃洋东南 | 16:12 | 2.38 | 09:58 | 0.61 | 礁石区退潮显露，傍晚返航注意西侧浅滩标识 |
| 庙湾渔村码头 | 担杆列岛 | 16:05 | 2.51 | 09:44 | 0.55 | 外海潮差偏大，锚泊绳长度建议按 3.5 倍水深预留 |`;

const LONG_USER_PROMPT = [
  "调整潮位图的时间刻度，并补充以下核对项：",
  "1. 统一按 24 小时制显示整点与半点刻度，避免跨午夜出现日期跳变。",
  "2. 横轴在 360px 到 1184px 不同窗口宽度下保持刻度标签不重叠。",
  "3. 高潮与低潮极值点显示两位小数潮高（单位 m），使用等宽数字对齐。",
  "4. 导出数据表时保留东澳湾、桂山岛、外伶仃和庙湾四个站点完整列。",
  "5. 代码块保留行号和一键复制，长代码默认折叠以保持阅读节奏。",
  "6. 回复中的 HTML 潮位卡片默认只展示源码，不要自动运行脚本。",
  "7. 点击预览按钮后在右侧工作台独立页签渲染，并提供刷新、停止与源码切换。",
  "8. 确认宽表格只在表格区域内部横向滚动，不要撑破消息外框。",
  "9. 核对连续读取多个文件时的步骤聚合，以及公开中间说明与最终结论的层级。",
  "10. 补充潮汐调和公式与当日潮位曲线示意图。",
  "11. 变更摘要首屏最多展示 5 个文件，超过时提供展开其余文件入口。",
  "12. 保持本次修改仅作用于当前设备的工作目录，不影响另一台设备的同名项目。",
  "13. 完成后请给出可以直接定位到 src/chart.ts:18 的文件链接。",
  "14. 以上全部项在深色与浅色主题下都要清晰可读。",
].join("\n");

function buildCodingSeed(sample: Session): CodingTurn[] {
  const now = Date.now();
  const tBase = now - 4 * 60_000;

  if (sample.id === samples[0]?.id) {
    return [
      {
        id: "turn-seed-1",
        userText: LONG_USER_PROMPT,
        userTimestampMs: tBase,
        userReferences: ["src/chart.ts:18-24"],
        isGenerating: false,
        completedAtMs: tBase + 18_200,
        items: [
          {
            id: "t1",
            kind: "thinking",
            label: "思考了 片刻",
            detail:
              "先核对潮位图当前的主刻度步长与跨午夜格式逻辑，确认 src/chart.ts 和 src/scale.ts 的依赖边界后再统一调整。",
            status: "done",
            startMs: tBase + 200,
            completedAtMs: tBase + 500,
          },
          {
            id: "r1",
            kind: "read",
            label: "读取刻度配置",
            path: "src/chart.ts",
            detail: "src/chart.ts:1-42\nexport const step = 6;\nexport const format = 'HH:mm';",
            status: "done",
            startMs: tBase + 500,
            completedAtMs: tBase + 2_200,
          },
          {
            id: "r2",
            kind: "read",
            label: "读取坐标格式化模块",
            path: "src/scale.ts",
            detail: "src/scale.ts:1-38\n检查 24 小时刻度与跨午夜标签逻辑。",
            status: "done",
            startMs: tBase + 2_200,
            completedAtMs: tBase + 4_100,
          },
          {
            id: "m-mid",
            kind: "markdown",
            text: "已确认原刻度步长为 6 小时，接下来同步调整主刻度密度、宽表对照数据及 HTML 预报示例。",
            startMs: tBase + 4_200,
            completedAtMs: tBase + 5_000,
          },
          {
            id: "r3",
            kind: "read",
            label: "读取主题样式变量",
            path: "src/theme.css",
            detail: "核对浅色与深色主题下的曲线与网格色阶。",
            status: "done",
            startMs: tBase + 5_200,
            completedAtMs: tBase + 6_500,
          },
          {
            id: "e1",
            kind: "edit",
            label: "更新刻度步长与标签格式化",
            path: "src/chart.ts",
            added: 24,
            removed: 8,
            detail: "将主刻度间隔改为自适应，并统一使用两位等宽小时分钟格式。",
            diffLines: [
              { lineNumber: 16, kind: "context", text: "export function formatTick(date: Date) {" },
              {
                lineNumber: 17,
                kind: "removed",
                text: "  const hh = String(date.getHours() % 12);",
                highlight: [13, 39],
              },
              {
                lineNumber: 17,
                kind: "added",
                text: '  const hh = String(date.getHours()).padStart(2, "0");',
                highlight: [13, 53],
              },
              {
                lineNumber: 18,
                kind: "context",
                text: '  const mm = String(date.getMinutes()).padStart(2, "0");',
              },
              { lineNumber: 19, kind: "context", text: "  return `${hh}:${mm}`;" },
              { lineNumber: 20, kind: "context", text: "}" },
            ],
            status: "done",
            startMs: tBase + 6_600,
            completedAtMs: tBase + 9_000,
          },
          {
            id: "e2",
            kind: "edit",
            label: "补充宽屏标签防重叠逻辑",
            path: "src/scale.ts",
            added: 18,
            removed: 4,
            diffLines: [
              {
                lineNumber: 22,
                kind: "context",
                text: "export function pickStepHours(widthPx: number) {",
              },
              { lineNumber: 23, kind: "removed", text: "  return 6;", highlight: [9, 10] },
              {
                lineNumber: 23,
                kind: "added",
                text: "  return widthPx < 520 ? 6 : 3;",
                highlight: [9, 30],
              },
              { lineNumber: 24, kind: "context", text: "}" },
            ],
            status: "done",
            startMs: tBase + 9_100,
            completedAtMs: tBase + 10_400,
          },
          {
            id: "e3",
            kind: "edit",
            label: "新增站点潮汐预设",
            path: "src/stations.ts",
            added: 32,
            removed: 0,
            created: true,
            status: "done",
            startMs: tBase + 10_500,
            completedAtMs: tBase + 11_600,
          },
          {
            id: "e4",
            kind: "edit",
            label: "校准暗色网格对比度",
            path: "src/theme.css",
            added: 6,
            removed: 2,
            status: "done",
            startMs: tBase + 11_700,
            completedAtMs: tBase + 12_500,
          },
          {
            id: "e5",
            kind: "edit",
            label: "补充刻度单元测试",
            path: "src/scale.test.ts",
            added: 28,
            removed: 3,
            status: "done",
            startMs: tBase + 12_600,
            completedAtMs: tBase + 14_000,
          },
          {
            id: "e6",
            kind: "edit",
            label: "更新潮汐说明文档",
            path: "docs/tide-chart.md",
            added: 12,
            removed: 1,
            status: "done",
            startMs: tBase + 14_100,
            completedAtMs: tBase + 15_200,
          },
          {
            id: "cmd1",
            kind: "command",
            label: "pnpm test src/scale.test.ts",
            detail: "✓ 6 passed (42ms)",
            status: "done",
            startMs: tBase + 15_300,
            completedAtMs: tBase + 17_200,
          },
          {
            id: "m-final",
            kind: "markdown",
            text: [
              `我整理了「${sample.project.name}」的修改方案。可以先查看 \`src/chart.ts:18\` 对应的代码，再对照页面效果，或查阅 [潮汐刻度接口说明](https://tide.example/api/scale)。`,
              "",
              "### 1. 潮位调和公式与曲线",
              "",
              "半日潮高度按主分潮叠加计算（基准潮位 $h_0 = 1.48\\text{ m}$）：",
              "",
              "$$h(t) = h_0 + \\frac{A_1 \\cos(\\omega_1 t - \\phi_1) + A_2 \\cos(\\omega_2 t - \\phi_2)}{2}$$",
              "",
              "```chart 东澳湾当日潮位曲线（24h）",
              "东澳湾潮位",
              "```",
              "",
              "```mermaid 刻度计算流程",
              "流程",
              "```",
              "",
              "### 2. 多站点高低潮对照表（可横滚 / 复制 / 放大）",
              "",
              WIDE_TABLE_MD,
              "",
              "### 3. 核心刻度实现（长代码默认折叠）",
              "",
              "```ts file=src/chart.ts",
              SAMPLE_LONG_TS_CODE,
              "```",
              "",
              "跨片连续代码示例（首片复制完整两段，后续片段不重复显示复制按钮）：",
              "",
              "```ts chunk=first:tide-split start=1",
              "export const MAJOR_STEP_HOURS = 6;",
              "export const MINOR_STEP_HOURS = 1;",
              "```",
              "",
              "```ts chunk=end:tide-split start=3",
              "export function isMajorHour(hour: number) {",
              "  return hour % MAJOR_STEP_HOURS === 0;",
              "}",
              "```",
              "",
              "### 4. 交互式 HTML 预报源码（默认不执行）",
              "",
              "```html file=preview/tide-card.html",
              SAMPLE_HTML_SNIPPET,
              "```",
            ].join("\n"),
            startMs: tBase + 17_400,
            completedAtMs: tBase + 18_200,
          },
        ],
      },
      {
        id: "turn-seed-approval",
        userText: "[skill:潮汐核对] 顺便把图表配色也同步更新到深浅主题。",
        userTimestampMs: now - 45_000,
        isGenerating: false,
        items: [
          {
            id: "approval-chart-style",
            kind: "approval",
            label: "允许更新图表样式吗？",
            approvalTitle: "允许更新图表样式吗？",
            approvalDetail: "将在 林间的 MacBook /Users/lin/tide 中修改 src/chart.ts 第 18–24 行。",
            status: "pending",
            startMs: now - 35_000,
          },
        ],
      },
    ];
  }

  if (sample.id === samples[2]?.id) {
    return [
      {
        id: "turn-cache-fail",
        userText: "检查离线缓存命中率并运行回归测试",
        userTimestampMs: now - 16 * 60_000,
        isGenerating: false,
        errorKind: "business",
        errorMessage: "离线缓存过期测试未通过（src/cache.test.ts:44 期望 3600s，实际 1800s）",
        completedAtMs: now - 15 * 60_000,
        items: [
          {
            id: "c-r1",
            kind: "read",
            label: "读取缓存策略",
            path: "src/cache.ts",
            detail: "TTL 当前配置为 1800 秒。",
            status: "done",
            startMs: now - 16 * 60_000 + 400,
            completedAtMs: now - 16 * 60_000 + 1800,
          },
          {
            id: "c-cmd1",
            kind: "command",
            label: "pnpm test src/cache.test.ts",
            detail: "FAIL src/cache.test.ts:44 Expected 3600 to be 1800",
            status: "error",
            startMs: now - 16 * 60_000 + 2000,
            completedAtMs: now - 15 * 60_000,
          },
          {
            id: "c-md",
            kind: "markdown",
            text: `已定位到 \`src/cache.ts:12\` 的缓存过期时间与测试期望不一致，确认后可重试修复。`,
            startMs: now - 15 * 60_000,
          },
        ],
      },
    ];
  }

  return [
    {
      id: `turn-seed-${sample.title}`,
      userText: sample.title,
      userTimestampMs: tBase,
      isGenerating: false,
      completedAtMs: tBase + 5_200,
      items: [
        {
          id: `${sample.id}-r1`,
          kind: "read",
          label: "读取项目入口",
          path: "src/chart.ts",
          detail: `${sample.project.device} · ${sample.directory}/src/chart.ts`,
          status: "done",
          startMs: tBase + 500,
          completedAtMs: tBase + 2_000,
        },
        {
          id: `${sample.id}-r2`,
          kind: "read",
          label: "读取配置文件",
          path: "package.json",
          detail: "确认脚本与构建配置",
          status: "done",
          startMs: tBase + 2_100,
          completedAtMs: tBase + 3_500,
        },
        {
          id: `${sample.id}-m1`,
          kind: "markdown",
          text: `我整理了「${sample.project.name}」的修改方案。可以先查看 \`src/chart.ts:18\` 对应的代码，再对照页面效果。`,
          startMs: tBase + 4_000,
          completedAtMs: tBase + 5_200,
        },
      ],
    },
  ];
}

function buildAssistantSeed(): AssistantMessage[] {
  const now = Date.now();
  const yesterday = now - 24 * 3_600_000;
  const todayBase = now - 18 * 60_000;

  return [
    {
      id: "mind-y1",
      role: "user",
      text: "帮我记一下明天去东澳湾看涨潮要准备的事项。",
      timestampMs: yesterday,
    },
    {
      id: "mind-y2",
      role: "assistant",
      text: "好的，已经帮你记下东澳湾行程。明早我再结合最新潮汐表提醒你出发时间。",
      timestampMs: yesterday + 20_000,
    },
    {
      id: "mind-t1",
      role: "user",
      text: "早安，今天下午的潮位和参考链接帮我整理一下。",
      timestampMs: todayBase,
    },
    {
      id: "mind-t2",
      role: "user",
      text: "顺便附一张东澳湾的实景示意图和 HTML 预报卡片。",
      timestampMs: todayBase + 15_000,
    },
    {
      id: "mind-a1",
      role: "assistant",
      text: "你好，今天想一起做点什么？今天东澳湾高潮在 **16:30**，预计潮高 $2.42\\text{ m}$。",
      timestampMs: todayBase + 40_000,
    },
    {
      id: "mind-a2",
      role: "assistant",
      text: [
        "以下是今天四个观测站的高低潮简表（可悬停复制或独立放大）：",
        "",
        WIDE_TABLE_MD,
        "",
        "[东澳湾潮汐开放数据说明](https://tide.example/dongao) — 每日潮高、风向与栈桥通行参考",
      ].join("\n"),
      timestampMs: todayBase + 55_000,
    },
    {
      id: "mind-a3",
      role: "assistant",
      text: "",
      mediaOnly: true,
      imageCaption: "东澳湾 16:30 高潮水位实景",
      timestampMs: todayBase + 70_000,
    },
    {
      id: "mind-a4",
      role: "assistant",
      text: [
        "如果需要交互式预报卡片，可以先查看下面源码，再点击**预览 HTML**在独立浮层打开：",
        "",
        "```html file=dongao-forecast.html",
        SAMPLE_HTML_SNIPPET,
        "```",
      ].join("\n"),
      timestampMs: todayBase + 85_000,
    },
  ];
}

export function workspace(sessionId = "", sample?: Session): Workspace {
  const isMind = sessionId === "mind";
  const matched = sample ?? samples.find((s) => s.id === sessionId);
  const isReliableUsage = matched?.id === samples[0]?.id;

  return {
    draft: "",
    selectionStart: 0,
    selectionEnd: 0,
    expanded: false,
    attachments: [],
    references: [],
    width: 480,
    open: false,
    view: "文件",
    located: false,
    locatedPath: "src/chart.ts",
    locatedLine: 18,
    messages: [],
    pending: false,
    model: matched?.tool === "Claude" ? "Claude Sonnet 4.6" : "GPT-5.3 Codex",
    effort: "Medium",
    queue: [],
    codingTurns: matched ? buildCodingSeed(matched) : [],
    assistantMessages: isMind ? buildAssistantSeed() : [],
    assistantWaiting: "none",
    usage: isReliableUsage
      ? {
          reportedTotal: 58000,
          capacity: 256000,
          categories: [
            { id: "system", label: "系统指令", tokens: 12000 },
            { id: "history", label: "对话历史", tokens: 34427 },
            { id: "tools", label: "工具输出", tokens: 12000 },
          ],
          cumulativeTokens: 142800,
        }
      : {
          categories: [],
          cumulativeTokens: isMind ? 28400 : 61200,
        },
    canSteer: true,
    htmlPreviewTitle: "潮汐预报",
    htmlPreviewCode: SAMPLE_HTML_SNIPPET,
    htmlStopped: false,
    htmlShowSource: false,
    htmlReloadCount: 1,
    workbench: createEmptyWorkbenchState(
      sessionId || "session",
      matched?.directory ?? "/Users/lin/tide",
      matched?.project.device,
      matched?.branch,
    ),
  };
}

export const faults = ["正常", "权限不足", "离线", "连接中断", "执行失败"] as const;
export type Fault = (typeof faults)[number];
