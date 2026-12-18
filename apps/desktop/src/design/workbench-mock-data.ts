export interface MockFileNode {
  path: string;
  name: string;
  kind: "file" | "directory";
  language?: string | undefined;
  previewable?: boolean | undefined;
  content?: string | undefined;
  children?: MockFileNode[] | undefined;
}

export interface DiffLineEntry {
  id: string;
  kind: "context" | "added" | "removed";
  oldLine?: number | undefined;
  newLine?: number | undefined;
  text: string;
  highlight?: [number, number] | undefined;
}

export interface DiffHunk {
  id: string;
  header: string;
  hiddenAboveCount?: number | undefined;
  hiddenAboveLines?: DiffLineEntry[] | undefined;
  lines: DiffLineEntry[];
  hiddenBelowCount?: number | undefined;
  hiddenBelowLines?: DiffLineEntry[] | undefined;
}

export interface MockCommit {
  id: string;
  sha: string;
  title: string;
  added: number;
  removed: number;
  files: string[];
}

export interface MockDiffFile {
  path: string;
  status: "modified" | "added" | "deleted";
  added: number;
  removed: number;
  staged: boolean;
  unstaged: boolean;
  reviewed: boolean;
  discarded: boolean;
  branchOnly?: boolean | undefined;
  lastTurn?: boolean | undefined;
  hunks: DiffHunk[];
}

export interface SessionWorkbenchFixtures {
  rootLabel: string;
  directory: string;
  device: string;
  branch: string;
  baseBranch: string;
  availableBaseBranches: string[];
  commits: MockCommit[];
  tree: MockFileNode[];
  filesByPath: Record<string, MockFileNode>;
  diffs: MockDiffFile[];
}

export const ISOLATION_PROBE_HTML = `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <title>潮位卡片</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 18px;
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif;
      background: var(--koto-preview-bg, #ffffff);
      color: var(--koto-preview-fg, #1c1c1c);
      line-height: 1.55;
    }
    .card {
      border: 1px solid var(--koto-preview-border, rgba(28, 28, 28, 0.12));
      border-radius: 14px;
      padding: 16px;
      background: var(--koto-preview-card, #f7f7f7);
      display: grid;
      gap: 12px;
    }
    h2 { margin: 0; font-size: 16px; }
    .peak { margin: 0; font-size: 20px; font-weight: 600; font-variant-numeric: tabular-nums; }
    .meta { margin: 0; font-size: 12px; opacity: 0.72; font-variant-numeric: tabular-nums; }
    .row { display: flex; flex-wrap: wrap; gap: 8px; }
    button {
      border: 1px solid var(--koto-preview-border, rgba(28, 28, 28, 0.16));
      background: var(--koto-preview-btn, #ffffff);
      color: inherit;
      border-radius: 8px;
      padding: 6px 12px;
      font-size: 13px;
      cursor: pointer;
    }
    button.primary {
      background: #1680f3;
      border-color: #1680f3;
      color: #ffffff;
    }
    .probe-list {
      margin: 0;
      padding: 10px 12px;
      list-style: none;
      border-radius: 10px;
      background: var(--koto-preview-bg, #ffffff);
      border: 1px solid var(--koto-preview-border, rgba(28, 28, 28, 0.1));
      font-size: 12px;
      display: grid;
      gap: 6px;
    }
    .probe-item { display: flex; justify-content: space-between; gap: 8px; }
    .ok { color: #00854a; font-weight: 600; }
    .warn { color: #cd2834; font-weight: 600; }
  </style>
</head>
<body>
  <section class="card">
    <h2>东澳湾潮位卡片</h2>
    <p class="peak" id="peak">下一次涨潮 · 16:30（2.42 m）</p>
    <p class="meta">实时心跳：<span id="tick">0</span> 次</p>
    <div class="row">
      <button type="button" class="primary" id="switch-port">切换至 桂山岛</button>
      <button type="button" id="reset-port">切回 东澳湾</button>
      <button type="button" id="run-probes">运行隔离自检</button>
    </div>
    <ul class="probe-list" id="probe-results" aria-label="隔离自检结果">
      <li class="probe-item"><span>状态</span><span id="probe-status">点击「运行隔离自检」验证边界</span></li>
    </ul>
  </section>
  <script>
    (function () {
      var tickEl = document.getElementById("tick");
      var peakEl = document.getElementById("peak");
      var probeEl = document.getElementById("probe-results");
      var count = 0;
      setInterval(function () {
        count += 1;
        if (tickEl) tickEl.textContent = String(count);
      }, 220);

      document.getElementById("switch-port").addEventListener("click", function () {
        peakEl.textContent = "桂山岛高潮 · 16:48（2.15 m）";
      });
      document.getElementById("reset-port").addEventListener("click", function () {
        peakEl.textContent = "下一次涨潮 · 16:30（2.42 m）";
      });

      function addRow(label, blocked, detail) {
        var li = document.createElement("li");
        li.className = "probe-item";
        li.setAttribute("data-probe", label);
        li.setAttribute("data-blocked", blocked ? "true" : "false");
        li.innerHTML =
          "<span>" + label + "</span>" +
          "<span class='" + (blocked ? "ok" : "warn") + "'>" +
          (blocked ? "已拦截" : "未拦截") + " · " + detail +
          "</span>";
        probeEl.appendChild(li);
      }

      async function runProbes() {
        probeEl.innerHTML = "";

        // 1. Host DOM access
        var hostBlocked = false;
        var hostDetail = "";
        try {
          var t = window.parent.document.title;
          hostDetail = "读取到 " + t;
        } catch (err) {
          hostBlocked = true;
          hostDetail = err && err.name ? err.name : "SecurityError";
        }
        addRow("宿主 DOM", hostBlocked, hostDetail);

        // 2. Host localStorage / storage
        var storageBlocked = false;
        var storageDetail = "";
        try {
          window.localStorage.setItem("__probe__", "1");
          storageDetail = "写入成功";
        } catch (err) {
          storageBlocked = true;
          storageDetail = err && err.name ? err.name : "SecurityError";
        }
        addRow("本地存储", storageBlocked, storageDetail);

        // 3. Host bridge / Electron API
        var hostApiMissing = typeof window.koto === "undefined" && typeof window.electron === "undefined";
        addRow("宿主接口", hostApiMissing, hostApiMissing ? "不可见" : "存在暴露");

        // 4. External network fetch (falsifiably verified via SecurityPolicyViolationEvent on connect-src!)
        var cspConnectBlocked = false;
        var onViolation = function (ev) {
          if (ev && String(ev.violatedDirective || "").indexOf("connect-src") !== -1) {
            cspConnectBlocked = true;
          }
        };
        window.addEventListener("securitypolicyviolation", onViolation);
        var netBlocked = false;
        var netDetail = "";
        try {
          await fetch("https://example.com/koto-csp-probe");
          netDetail = "请求成功";
        } catch (err) {
          await new Promise(function (r) { setTimeout(r, 20); });
          netBlocked = cspConnectBlocked;
          netDetail = cspConnectBlocked ? "CSP connect-src" : (err && err.name ? err.name : "TypeError");
        }
        window.removeEventListener("securitypolicyviolation", onViolation);
        addRow("外部网络", netBlocked, netDetail);

        // 5. Local file protocol fetch
        var fileBlocked = false;
        var fileDetail = "";
        try {
          await fetch("file:///etc/hosts");
          fileDetail = "读取成功";
        } catch (err) {
          fileBlocked = true;
          fileDetail = err && err.name ? err.name : "TypeError";
        }
        addRow("本地文件", fileBlocked, fileDetail);
      }

      document.getElementById("run-probes").addEventListener("click", function () {
        runProbes();
      });
    })();
  </script>
</body>
</html>`;

function indexFiles(
  nodes: MockFileNode[],
  map: Record<string, MockFileNode> = {},
): Record<string, MockFileNode> {
  for (const node of nodes) {
    if (node.kind === "file") {
      map[node.path] = node;
    } else if (node.children) {
      indexFiles(node.children, map);
    }
  }
  return map;
}

function buildLinTideTree(): MockFileNode[] {
  return [
    {
      path: "src",
      name: "src",
      kind: "directory",
      children: [
        {
          path: "src/chart.ts",
          name: "chart.ts",
          kind: "file",
          language: "ts",
          content: [
            'import { pickStepHours } from "./scale";',
            'import { DONG_AO_STATION, type StationPreset } from "./stations";',
            "",
            "export interface TideTick {",
            "  readonly timestampMs: number;",
            "  readonly label: string;",
            "  readonly heightMeters: number;",
            "  readonly major: boolean;",
            "}",
            "",
            "export const DEFAULT_STATION: StationPreset = DONG_AO_STATION;",
            "export const TIMEZONE_OFFSET_MINUTES = 480;",
            "",
            "export function formatTick(date: Date): string {",
            '  const hh = String(date.getHours()).padStart(2, "0");',
            '  const mm = String(date.getMinutes()).padStart(2, "0");',
            "  return `${hh}:${mm}`;",
            "}",
            "",
            "export function buildTideScale(",
            "  startMs: number,",
            "  widthPx: number,",
            "  samples: readonly number[],",
            "): TideTick[] {",
            "  const stepHours = pickStepHours(widthPx);",
            "  const stepMs = stepHours * 3_600_000;",
            "  return samples.map((heightMeters, index) => {",
            "    const timestampMs = startMs + index * stepMs;",
            "    const date = new Date(timestampMs);",
            "    return {",
            "      timestampMs,",
            "      label: formatTick(date),",
            "      heightMeters: Number(heightMeters.toFixed(2)),",
            "      major: date.getHours() % 6 === 0,",
            "    };",
            "  });",
            "}",
          ].join("\n"),
        },
        {
          path: "src/scale.ts",
          name: "scale.ts",
          kind: "file",
          language: "ts",
          content: [
            "export const MIN_LABEL_GAP_PX = 44;",
            "",
            "export function pickStepHours(widthPx: number): number {",
            "  if (widthPx < 420) return 6;",
            "  if (widthPx < 720) return 3;",
            "  return 2;",
            "}",
            "",
            "export function isMidnightBoundary(hour: number): boolean {",
            "  return hour === 0 || hour === 24;",
            "}",
            "",
            "export function clampTickCount(widthPx: number): number {",
            "  return Math.max(4, Math.floor(widthPx / MIN_LABEL_GAP_PX));",
            "}",
          ].join("\n"),
        },
        {
          path: "src/chart",
          name: "chart",
          kind: "directory",
          children: [
            {
              path: "src/chart/index.ts",
              name: "index.ts",
              kind: "file",
              language: "ts",
              content: [
                "// 目录：src/chart/index.ts（林间的 MacBook）",
                'export { buildTideScale, formatTick } from "../chart";',
                'export const MODULE_TAG = "chart-entry-macbook";',
              ].join("\n"),
            },
          ],
        },
        {
          path: "src/cache",
          name: "cache",
          kind: "directory",
          children: [
            {
              path: "src/cache/index.ts",
              name: "index.ts",
              kind: "file",
              language: "ts",
              content: [
                "// 目录：src/cache/index.ts（林间的 MacBook）",
                "export const CACHE_TTL_SECONDS = 3600;",
                "export function isExpired(savedAtMs: number, nowMs: number): boolean {",
                "  return nowMs - savedAtMs > CACHE_TTL_SECONDS * 1000;",
                "}",
              ].join("\n"),
            },
          ],
        },
        {
          path: "src/stations.ts",
          name: "stations.ts",
          kind: "file",
          language: "ts",
          content: [
            "export interface StationPreset {",
            "  readonly id: string;",
            "  readonly name: string;",
            "  readonly highTideTime: string;",
            "  readonly highTideMeters: number;",
            "}",
            "",
            "export const DONG_AO_STATION: StationPreset = {",
            '  id: "dongao",',
            '  name: "东澳湾南堤",',
            '  highTideTime: "16:30",',
            "  highTideMeters: 2.42,",
            "};",
          ].join("\n"),
        },
        {
          path: "src/theme.css",
          name: "theme.css",
          kind: "file",
          language: "css",
          content: [
            ".tide-grid {",
            "  stroke: var(--koto-border-tertiary);",
            "  stroke-dasharray: 2 4;",
            "}",
            ".tide-curve {",
            "  stroke: var(--koto-dv-0);",
            "  stroke-width: 2px;",
            "}",
          ].join("\n"),
        },
      ],
    },
    {
      path: "docs",
      name: "docs",
      kind: "directory",
      children: [
        {
          path: "docs/tide-chart.md",
          name: "tide-chart.md",
          kind: "file",
          language: "md",
          previewable: true,
          content: [
            "# 潮位图时间刻度说明",
            "",
            "本说明覆盖东澳湾与桂山岛 24 小时潮位刻度规则。",
            "",
            "## 刻度密度策略",
            "",
            "- 窄视图（`< 420px`）：每 `6` 小时标注主刻度",
            "- 标准视图（`420px–719px`）：每 `3` 小时标注主刻度",
            "- 宽视图（`≥ 720px`）：每 `2` 小时标注主刻度",
            "",
            "## 实现核对点",
            "",
            "核心格式化函数位于 `src/chart.ts:15`，统一使用两位补零的 24 小时制并开启等宽数字对齐。",
          ].join("\n"),
        },
      ],
    },
    {
      path: "preview",
      name: "preview",
      kind: "directory",
      children: [
        {
          path: "preview/tide-card.html",
          name: "tide-card.html",
          kind: "file",
          language: "html",
          previewable: true,
          content: ISOLATION_PROBE_HTML,
        },
      ],
    },
    {
      path: "package.json",
      name: "package.json",
      kind: "file",
      language: "json",
      content: [
        "{",
        '  "name": "tide-web",',
        '  "private": true,',
        '  "scripts": {',
        '    "dev": "vite",',
        '    "test": "vitest run"',
        "  }",
        "}",
      ].join("\n"),
    },
  ];
}

function buildStudioTideTree(): MockFileNode[] {
  return [
    {
      path: "src",
      name: "src",
      kind: "directory",
      children: [
        {
          path: "src/chart.ts",
          name: "chart.ts",
          kind: "file",
          language: "ts",
          content: [
            "// 工作室 Mac mini · /Users/studio/tide/src/chart.ts",
            "export const DEVICE_TAG = 'studio-mac-mini';",
            "export const SYNC_INTERVAL_MS = 15_000;",
            "",
            "export function formatStudioTick(hour: number): string {",
            '  return `${String(hour).padStart(2, "0")}:00`;',
            "}",
          ].join("\n"),
        },
        {
          path: "src/sync.ts",
          name: "sync.ts",
          kind: "file",
          language: "ts",
          content: [
            "// 工作室 Mac mini 同步服务",
            "export async function pullStationSnapshot(stationId: string) {",
            "  return { stationId, source: 'studio-mac-mini', synced: true };",
            "}",
          ].join("\n"),
        },
        {
          path: "src/chart",
          name: "chart",
          kind: "directory",
          children: [
            {
              path: "src/chart/index.ts",
              name: "index.ts",
              kind: "file",
              language: "ts",
              content:
                '// 工作室 Mac mini · src/chart/index.ts\nexport const MODULE_TAG = "chart-entry-studio";',
            },
          ],
        },
      ],
    },
    {
      path: "docs",
      name: "docs",
      kind: "directory",
      children: [
        {
          path: "docs/sync-notes.md",
          name: "sync-notes.md",
          kind: "file",
          language: "md",
          previewable: true,
          content:
            "# 工作室同步说明\n\n仅用于工作室 Mac mini 的定时拉取任务，与林间的 MacBook 工作区互相隔离。",
        },
      ],
    },
  ];
}

function buildLinTideDiffs(): MockDiffFile[] {
  return [
    {
      path: "src/chart.ts",
      status: "modified",
      added: 4,
      removed: 2,
      staged: false,
      unstaged: true,
      reviewed: false,
      discarded: false,
      hunks: [
        {
          id: "h-chart-1",
          header: "@@ -14,9 +14,11 @@ export function formatTick(date: Date)",
          hiddenAboveCount: 6,
          hiddenAboveLines: [
            {
              id: "c-h1",
              kind: "context",
              oldLine: 8,
              newLine: 8,
              text: "  readonly major: boolean;",
            },
            { id: "c-h2", kind: "context", oldLine: 9, newLine: 9, text: "}" },
            {
              id: "c-h3",
              kind: "context",
              oldLine: 11,
              newLine: 11,
              text: "export const DEFAULT_STATION = DONG_AO_STATION;",
            },
          ],
          lines: [
            {
              id: "c-14",
              kind: "context",
              oldLine: 14,
              newLine: 14,
              text: "export function formatTick(date: Date): string {",
            },
            {
              id: "c-15-old",
              kind: "removed",
              oldLine: 15,
              text: "  const hh = String(date.getHours() % 12);",
              highlight: [13, 39],
            },
            {
              id: "c-15-new",
              kind: "added",
              newLine: 15,
              text: '  const hh = String(date.getHours()).padStart(2, "0");',
              highlight: [13, 53],
            },
            {
              id: "c-16",
              kind: "context",
              oldLine: 16,
              newLine: 16,
              text: '  const mm = String(date.getMinutes()).padStart(2, "0");',
            },
            {
              id: "c-17",
              kind: "context",
              oldLine: 17,
              newLine: 17,
              text: "  return `${hh}:${mm}`;",
            },
            { id: "c-18", kind: "context", oldLine: 18, newLine: 18, text: "}" },
            {
              id: "c-24-old",
              kind: "removed",
              oldLine: 24,
              text: "  const stepHours = 6;",
              highlight: [20, 21],
            },
            {
              id: "c-24-new",
              kind: "added",
              newLine: 24,
              text: "  const stepHours = pickStepHours(widthPx);",
              highlight: [20, 42],
            },
            {
              id: "c-25-new",
              kind: "added",
              newLine: 25,
              text: "  const stepMs = stepHours * 3_600_000;",
            },
            {
              id: "c-26-new",
              kind: "added",
              newLine: 26,
              text: "  // 24h 跨午夜安全刻度",
            },
          ],
          hiddenBelowCount: 4,
          hiddenBelowLines: [
            {
              id: "c-b1",
              kind: "context",
              oldLine: 30,
              newLine: 32,
              text: "      label: formatTick(date),",
            },
            {
              id: "c-b2",
              kind: "context",
              oldLine: 31,
              newLine: 33,
              text: "      heightMeters: Number(heightMeters.toFixed(2)),",
            },
          ],
        },
      ],
    },
    {
      path: "src/scale.ts",
      status: "modified",
      added: 3,
      removed: 1,
      staged: true,
      unstaged: false,
      reviewed: false,
      discarded: false,
      hunks: [
        {
          id: "h-scale-1",
          header: "@@ -3,5 +3,7 @@ export function pickStepHours(widthPx: number)",
          lines: [
            {
              id: "s-3",
              kind: "context",
              oldLine: 3,
              newLine: 3,
              text: "export function pickStepHours(widthPx: number): number {",
            },
            { id: "s-4-old", kind: "removed", oldLine: 4, text: "  return 6;", highlight: [9, 10] },
            {
              id: "s-4-new",
              kind: "added",
              newLine: 4,
              text: "  if (widthPx < 420) return 6;",
              highlight: [2, 30],
            },
            { id: "s-5-new", kind: "added", newLine: 5, text: "  if (widthPx < 720) return 3;" },
            { id: "s-6-new", kind: "added", newLine: 6, text: "  return 2;" },
            { id: "s-7", kind: "context", oldLine: 5, newLine: 7, text: "}" },
          ],
        },
      ],
    },
    {
      path: "src/stations.ts",
      status: "added",
      added: 6,
      removed: 0,
      staged: false,
      unstaged: true,
      reviewed: false,
      discarded: false,
      hunks: [
        {
          id: "h-sta-1",
          header: "@@ -0,0 +1,6 @@",
          lines: [
            { id: "st-1", kind: "added", newLine: 1, text: "export const DONG_AO_STATION = {" },
            { id: "st-2", kind: "added", newLine: 2, text: '  id: "dongao",' },
            { id: "st-3", kind: "added", newLine: 3, text: '  name: "东澳湾南堤",' },
            { id: "st-4", kind: "added", newLine: 4, text: '  highTideTime: "16:30",' },
            { id: "st-5", kind: "added", newLine: 5, text: "  highTideMeters: 2.42," },
            { id: "st-6", kind: "added", newLine: 6, text: "};" },
          ],
        },
      ],
    },
    {
      path: "docs/tide-chart.md",
      status: "modified",
      added: 2,
      removed: 1,
      staged: true,
      unstaged: false,
      reviewed: true,
      discarded: false,
      hunks: [
        {
          id: "h-doc-1",
          header: "@@ -5,4 +5,5 @@ ## 刻度密度策略",
          lines: [
            { id: "d-5", kind: "context", oldLine: 5, newLine: 5, text: "## 刻度密度策略" },
            {
              id: "d-6-old",
              kind: "removed",
              oldLine: 6,
              text: "- 固定每 6 小时标注主刻度",
              highlight: [2, 14],
            },
            {
              id: "d-6-new",
              kind: "added",
              newLine: 6,
              text: "- 窄视图（`< 420px`）：每 `6` 小时标注主刻度",
              highlight: [2, 26],
            },
            {
              id: "d-7-new",
              kind: "added",
              newLine: 7,
              text: "- 宽视图（`≥ 720px`）：每 `2` 小时标注主刻度",
            },
          ],
        },
      ],
    },
    {
      path: "src/theme.css",
      status: "modified",
      added: 2,
      removed: 1,
      staged: false,
      unstaged: false,
      reviewed: false,
      discarded: false,
      branchOnly: true,
      hunks: [
        {
          id: "h-theme-1",
          header: "@@ -1,5 +1,6 @@ (feat/tide-scale 相对 main 历史提交)",
          lines: [
            { id: "th-1", kind: "context", oldLine: 1, newLine: 1, text: ".tide-grid {" },
            {
              id: "th-2-old",
              kind: "removed",
              oldLine: 2,
              text: "  stroke: #d4d4d4;",
              highlight: [10, 17],
            },
            {
              id: "th-2-new",
              kind: "added",
              newLine: 2,
              text: "  stroke: var(--koto-border-tertiary);",
              highlight: [10, 37],
            },
            { id: "th-3-new", kind: "added", newLine: 3, text: "  stroke-dasharray: 2 4;" },
            { id: "th-4", kind: "context", oldLine: 3, newLine: 4, text: "}" },
          ],
        },
      ],
    },
  ];
}

function buildStudioTideDiffs(): MockDiffFile[] {
  return [
    {
      path: "src/sync.ts",
      status: "modified",
      added: 2,
      removed: 1,
      staged: false,
      unstaged: true,
      reviewed: false,
      discarded: false,
      hunks: [
        {
          id: "h-sync-1",
          header: "@@ -1,4 +1,5 @@",
          lines: [
            {
              id: "sy-1",
              kind: "context",
              oldLine: 1,
              newLine: 1,
              text: "// 工作室 Mac mini 同步服务",
            },
            {
              id: "sy-2-old",
              kind: "removed",
              oldLine: 2,
              text: "export async function pullStationSnapshot() {",
            },
            {
              id: "sy-2-new",
              kind: "added",
              newLine: 2,
              text: "export async function pullStationSnapshot(stationId: string) {",
            },
            {
              id: "sy-3-new",
              kind: "added",
              newLine: 3,
              text: "  return { stationId, source: 'studio-mac-mini', synced: true };",
            },
          ],
        },
      ],
    },
  ];
}

const LIN_COMMITS: MockCommit[] = [
  {
    id: "commit-1",
    sha: "a4f92c1e8b304d1f7a2c5098e6b1d4a3f28c9102",
    title: "feat(chart): 统一 24 小时跨午夜刻度与密度策略",
    added: 7,
    removed: 3,
    files: ["src/chart.ts", "src/scale.ts"],
  },
  {
    id: "commit-2",
    sha: "7d3e109b4a8c2e5f1b6d9023c4e7a18f3b2d5601",
    title: "feat(stations): 补充东澳湾与桂山岛潮位预设",
    added: 6,
    removed: 0,
    files: ["src/stations.ts"],
  },
  {
    id: "commit-3",
    sha: "2959c3d9839dfed3662fc20e1a4e1699e003754d",
    title: "style(theme): 对齐深色主题网格线令牌并补全文档",
    added: 4,
    removed: 2,
    files: ["src/theme.css", "docs/tide-chart.md"],
  },
];

const STUDIO_COMMITS: MockCommit[] = [
  {
    id: "studio-commit-1",
    sha: "8b12f4c09e2a7d31c5f0a8e4b6d2193c7e5a0418",
    title: "feat(sync): 按站点拉取工作室潮位快照",
    added: 2,
    removed: 1,
    files: ["src/sync.ts"],
  },
];

export function getWorkbenchFixtures(
  directory: string,
  device = "林间的 MacBook",
  branch = "feat/tide-scale",
): SessionWorkbenchFixtures {
  if (directory === "/Users/studio/tide" || device === "工作室 Mac mini") {
    const tree = buildStudioTideTree();
    return {
      rootLabel: directory.split("/").pop() || "tide",
      directory,
      device,
      branch,
      baseBranch: "main",
      availableBaseBranches: ["main", "develop", "origin/main", "release/1.4"],
      commits: STUDIO_COMMITS,
      tree,
      filesByPath: indexFiles(tree),
      diffs: buildStudioTideDiffs(),
    };
  }
  const tree = buildLinTideTree();
  return {
    rootLabel: directory.split("/").pop() || "tide",
    directory,
    device,
    branch,
    baseBranch: "main",
    availableBaseBranches: ["main", "develop", "origin/main", "release/1.4"],
    commits: LIN_COMMITS,
    tree,
    filesByPath: indexFiles(tree),
    diffs: buildLinTideDiffs(),
  };
}
