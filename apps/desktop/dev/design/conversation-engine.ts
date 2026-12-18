export type ActivityKind =
  | "read"
  | "ls"
  | "edit"
  | "delete"
  | "search"
  | "fetch"
  | "lint"
  | "mcp"
  | "browser"
  | "image"
  | "command"
  | "agent"
  | "thinking"
  | "askQuestion"
  | "task"
  | "approval"
  | "other";

export type ActivityStatus = "running" | "done" | "error" | "aborted" | "skipped" | "pending";

export interface InlineDiffLine {
  lineNumber: number;
  kind: "context" | "removed" | "added";
  text: string;
  /** Optional inline changed substring range [start, end) for Grok Build-style word highlight */
  highlight?: readonly [number, number] | undefined;
}

export interface ToolFileChange {
  path: string;
  kind: "add" | "delete" | "update";
  added: number;
  removed: number;
  diff?: string | undefined;
}

export interface ActivityTurnItem {
  id: string;
  toolCallId?: string | undefined;
  kind: ActivityKind;
  label: string;
  path?: string | undefined;
  subLabel?: string | undefined;
  detail?: string | undefined;
  diffLines?: readonly InlineDiffLine[] | undefined;
  diffText?: string | undefined;
  fileChanges?: readonly ToolFileChange[] | undefined;
  command?: string | undefined;
  cwd?: string | undefined;
  output?: string | undefined;
  exitCode?: number | undefined;
  progressMessage?: string | undefined;
  errorMessage?: string | undefined;
  lineRange?: { start: number; end?: number | undefined } | undefined;
  mcpServer?: string | undefined;
  mcpTool?: string | undefined;
  rawInputText?: string | undefined;
  rawOutputText?: string | undefined;
  status: ActivityStatus;
  startMs: number;
  completedAtMs?: number | undefined;
  added?: number | undefined;
  removed?: number | undefined;
  created?: boolean | undefined;
  deleted?: boolean | undefined;
  standalone?: boolean | undefined;
  parseHeaders?: boolean | undefined;
  approvalTitle?: string | undefined;
  approvalDetail?: string | undefined;
  approvalCommand?: string | undefined;
  approvalDecision?:
    | "accept"
    | "acceptForSession"
    | "acceptAlways"
    | "decline"
    | "cancelled"
    | undefined;
}

export interface MarkdownTurnItem {
  id: string;
  kind: "markdown";
  text: string;
  streaming?: boolean | undefined;
  startMs: number;
  completedAtMs?: number | undefined;
}

export type TurnItem = ActivityTurnItem | MarkdownTurnItem;

export type ConversationDensity = "compact-all-grouped" | "detailed";

export type GroupedRow =
  | {
      type: "markdown";
      id: string;
      item: MarkdownTurnItem;
      count: 1;
    }
  | {
      type: "activity";
      id: string;
      item: ActivityTurnItem;
      count: 1;
    }
  | {
      type: "activityGroup";
      id: string;
      channel: "default" | "browser" | "thinking";
      items: ActivityTurnItem[];
      count: number;
      activeTail?: boolean | undefined;
    };

export type RenderedTurnRow =
  | GroupedRow
  | {
      type: "workGroup";
      id: string;
      children: GroupedRow[];
      durationMs: number;
      sourceIds: string[];
      hasError?: boolean | undefined;
      errorSummary?: string | undefined;
    };

const MAX_NON_BROWSER_GROUP = 200;

function isStandaloneBreaker(item: ActivityTurnItem): boolean {
  return (
    Boolean(item.standalone) ||
    item.kind === "askQuestion" ||
    item.kind === "task" ||
    (item.kind === "approval" && item.status === "pending")
  );
}

function channelFor(item: ActivityTurnItem): "browser" | "shell" | "fileChange" | "default" {
  if (item.kind === "browser") return "browser";
  if (item.kind === "command") return "shell";
  if (item.kind === "edit" || item.kind === "delete") return "fileChange";
  return "default";
}

function isPureThinking(items: readonly ActivityTurnItem[]): boolean {
  return items.length > 0 && items.every((item) => item.kind === "thinking");
}

function flushNonBrowserBuffer(buffer: ActivityTurnItem[], out: GroupedRow[]): void {
  if (buffer.length === 0) return;
  if (buffer.length === 1 && buffer[0]) {
    const single = buffer[0];
    if (single.kind === "thinking") {
      out.push({
        type: "activityGroup",
        id: `ag:${single.id}`,
        channel: "thinking",
        items: [single],
        count: 1,
      });
    } else {
      out.push({
        type: "activity",
        id: `a:${single.id}`,
        item: single,
        count: 1,
      });
    }
  } else {
    const first = buffer[0];
    if (first) {
      out.push({
        type: "activityGroup",
        id: `ag:${first.id}`,
        channel: isPureThinking(buffer) ? "thinking" : "default",
        items: [...buffer],
        count: buffer.length,
      });
    }
  }
  buffer.length = 0;
}

function flushBrowserBuffer(buffer: ActivityTurnItem[], out: GroupedRow[]): void {
  if (buffer.length === 0) return;
  const browserCount = buffer.filter((item) => item.kind === "browser").length;
  if (browserCount >= 2) {
    const first = buffer[0];
    if (first) {
      out.push({
        type: "activityGroup",
        id: `ag:browser:${first.id}`,
        channel: "browser",
        items: [...buffer],
        count: buffer.length,
      });
    }
  } else {
    for (const item of buffer) {
      if (item.kind === "thinking") {
        out.push({
          type: "activityGroup",
          id: `ag:${item.id}`,
          channel: "thinking",
          items: [item],
          count: 1,
        });
      } else {
        out.push({
          type: "activity",
          id: `a:${item.id}`,
          item,
          count: 1,
        });
      }
    }
  }
  buffer.length = 0;
}

export function groupActivities(
  items: readonly TurnItem[],
  density: ConversationDensity = "compact-all-grouped",
): GroupedRow[] {
  const out: GroupedRow[] = [];
  const normalBuf: ActivityTurnItem[] = [];
  const browserBuf: ActivityTurnItem[] = [];

  for (const item of items) {
    if (item.kind === "markdown") {
      flushBrowserBuffer(browserBuf, out);
      flushNonBrowserBuffer(normalBuf, out);
      out.push({ type: "markdown", id: `md:${item.id}`, item, count: 1 });
      continue;
    }

    if (isStandaloneBreaker(item)) {
      flushBrowserBuffer(browserBuf, out);
      flushNonBrowserBuffer(normalBuf, out);
      out.push({ type: "activity", id: `a:${item.id}`, item, count: 1 });
      continue;
    }

    const ch = channelFor(item);

    if (ch === "browser") {
      flushNonBrowserBuffer(normalBuf, out);
      browserBuf.push(item);
      continue;
    }

    // Thinking inside an active browser run stays attached to the browser buffer (Appendix B)
    if (item.kind === "thinking" && browserBuf.length > 0) {
      browserBuf.push(item);
      continue;
    }

    // Leaving browser mode
    if (browserBuf.length > 0) {
      flushBrowserBuffer(browserBuf, out);
    }

    if (density === "detailed" && (ch === "shell" || ch === "fileChange")) {
      flushNonBrowserBuffer(normalBuf, out);
      out.push({ type: "activity", id: `a:${item.id}`, item, count: 1 });
      continue;
    }

    if (normalBuf.length >= MAX_NON_BROWSER_GROUP) {
      flushNonBrowserBuffer(normalBuf, out);
    }
    normalBuf.push(item);
  }

  flushBrowserBuffer(browserBuf, out);
  flushNonBrowserBuffer(normalBuf, out);
  return out;
}

function collectSourceIds(rows: readonly GroupedRow[]): string[] {
  const ids: string[] = [];
  for (const row of rows) {
    if (row.type === "markdown") ids.push(row.item.id);
    else if (row.type === "activity") ids.push(row.item.id);
    else for (const item of row.items) ids.push(item.id);
  }
  return ids;
}

function hasPendingApproval(row: GroupedRow): boolean {
  if (row.type === "activity") return row.item.kind === "approval" && row.item.status === "pending";
  if (row.type === "activityGroup")
    return row.items.some((item) => item.kind === "approval" && item.status === "pending");
  return false;
}

function isSettledUnparsedThinkingGroup(row: GroupedRow): boolean {
  if (row.type !== "activityGroup") return false;
  return row.items.every(
    (item) => item.kind === "thinking" && item.status !== "running" && !item.parseHeaders,
  );
}

export interface BuildTurnRowsOptions {
  isGenerating: boolean;
  density?: ConversationDensity | undefined;
  showPublicProseAlways?: boolean | undefined;
}

export function buildTurnRows(
  items: readonly TurnItem[],
  options: BuildTurnRowsOptions,
): RenderedTurnRow[] {
  const grouped = groupActivities(items, options.density ?? "compact-all-grouped");

  if (options.isGenerating) {
    // Mark active tail on the last non-empty activityGroup unless it is a single thinking item
    let lastIdx = grouped.length - 1;
    while (lastIdx >= 0) {
      const candidate = grouped[lastIdx];
      if (candidate?.type === "markdown" && !candidate.item.text.trim()) {
        lastIdx--;
        continue;
      }
      break;
    }
    const last = lastIdx >= 0 ? grouped[lastIdx] : undefined;
    if (last && last.type === "activityGroup") {
      const singleThinking = last.items.length === 1 && last.items[0]?.kind === "thinking";
      if (!singleThinking) {
        return grouped.map((row, idx) => (idx === lastIdx ? { ...last, activeTail: true } : row));
      }
    }
    return grouped;
  }

  // Completed turn: trim trailing settled pure-thinking groups (Appendix B)
  const settled = [...grouped];
  while (settled.length > 0) {
    const tail = settled[settled.length - 1];
    if (tail && isSettledUnparsedThinkingGroup(tail)) {
      settled.pop();
    } else {
      break;
    }
  }
  if (settled.length === 0) return [];

  // Find last markdown index
  let lastMarkdownIdx = -1;
  for (let i = settled.length - 1; i >= 0; i--) {
    if (settled[i]?.type === "markdown") {
      lastMarkdownIdx = i;
      break;
    }
  }

  if (lastMarkdownIdx <= 0) return settled;

  // Find nearest work row before lastMarkdownIdx
  let lastWorkBeforeIdx = -1;
  for (let i = lastMarkdownIdx - 1; i >= 0; i--) {
    if (settled[i]?.type !== "markdown") {
      lastWorkBeforeIdx = i;
      break;
    }
  }

  if (lastWorkBeforeIdx < 0) return settled;

  const prefix = settled.slice(0, lastWorkBeforeIdx + 1);
  const rest = settled.slice(lastWorkBeforeIdx + 1);

  // Never fold pending approvals or standalone breakers into WorkGroup
  if (
    prefix.some(
      (row) =>
        hasPendingApproval(row) || (row.type === "activity" && isStandaloneBreaker(row.item)),
    )
  ) {
    return settled;
  }

  // Q46: When user prefers public intermediate prose always visible, keep markdown rows outside WorkGroups
  if (options.showPublicProseAlways) {
    const out: RenderedTurnRow[] = [];
    let workSegment: GroupedRow[] = [];
    const flushWorkSegment = () => {
      if (workSegment.length === 0) return;
      const shouldWrap =
        workSegment.length > 1 ||
        (workSegment.length === 1 &&
          workSegment[0]?.type === "activityGroup" &&
          workSegment[0].items.length > 1);
      if (shouldWrap) {
        const segmentItems = flattenGrouped(workSegment);
        out.push({
          type: "workGroup",
          id: `wg:${workSegment[0]?.id ?? "seg"}`,
          children: [...workSegment],
          durationMs: computeWorkDurationMs(segmentItems),
          sourceIds: collectSourceIds(workSegment),
        });
      } else {
        out.push(...workSegment);
      }
      workSegment = [];
    };

    for (const row of prefix) {
      if (row.type === "markdown") {
        flushWorkSegment();
        out.push(row);
      } else {
        workSegment.push(row);
      }
    }
    flushWorkSegment();
    return [...out, ...rest];
  }

  // Unwrap single-child WorkGroup unless that single child is a multi-source activityGroup (Appendix B dZe)
  if (prefix.length === 1) {
    const only = prefix[0];
    if (only?.type !== "activityGroup" || only.items.length < 2) {
      return settled;
    }
  }

  const prefixItems = flattenGrouped(prefix);
  const failedStep = prefixItems.find(
    (item): item is ActivityTurnItem => item.kind !== "markdown" && item.status === "error",
  );
  const workGroup: RenderedTurnRow = {
    type: "workGroup",
    id: `wg:${prefix[0]?.id ?? "turn"}`,
    children: prefix,
    durationMs: computeWorkDurationMs(items),
    sourceIds: collectSourceIds(prefix),
    hasError: Boolean(failedStep),
    errorSummary: failedStep?.label,
  };

  return [workGroup, ...rest];
}

function flattenGrouped(rows: readonly GroupedRow[]): TurnItem[] {
  const result: TurnItem[] = [];
  for (const row of rows) {
    if (row.type === "markdown") result.push(row.item);
    else if (row.type === "activity") result.push(row.item);
    else result.push(...row.items);
  }
  return result;
}

export function resolveFoldOpen(params: {
  overrides: readonly (boolean | undefined)[];
  groupOverride?: boolean | undefined;
  defaultOpen: boolean;
}): boolean {
  // R5 semantics: any explicit true in source overrides wins, then any explicit false, then groupOverride, then defaultOpen
  const defined = params.overrides.filter((v): v is boolean => v !== undefined);
  if (defined.includes(true)) return true;
  if (defined.length > 0) return false;
  if (params.groupOverride !== undefined) return params.groupOverride;
  return params.defaultOpen;
}

export interface PendingApprovalSummary {
  current: ActivityTurnItem | null;
  queuedBehind: number;
  all: ActivityTurnItem[];
}

export function extractPendingApprovals(
  items: readonly TurnItem[],
  preferredId?: string | undefined,
): PendingApprovalSummary {
  const seen = new Set<string>();
  const pending: ActivityTurnItem[] = [];
  for (const item of items) {
    if (item.kind === "approval" && item.status === "pending" && !seen.has(item.id)) {
      seen.add(item.id);
      pending.push(item);
    }
  }
  if (pending.length === 0) {
    return { current: null, queuedBehind: 0, all: [] };
  }
  const current =
    (preferredId ? pending.find((item) => item.id === preferredId) : undefined) ??
    pending[0] ??
    null;
  return {
    current,
    queuedBehind: Math.max(0, pending.length - 1),
    all: pending,
  };
}

export function computeWorkDurationMs(items: readonly TurnItem[]): number {
  let earliestWorkStart = Number.POSITIVE_INFINITY;
  let latestWorkEnd = 0;
  let latestFinalProseStart = 0;

  for (const item of items) {
    if (item.kind === "markdown") {
      if (item.startMs > latestFinalProseStart) latestFinalProseStart = item.startMs;
    } else {
      if (item.startMs < earliestWorkStart) earliestWorkStart = item.startMs;
      const end = item.completedAtMs ?? item.startMs;
      if (end > latestWorkEnd) latestWorkEnd = end;
    }
  }

  if (!Number.isFinite(earliestWorkStart)) return 0;
  const end = Math.max(latestWorkEnd, latestFinalProseStart);
  return Math.max(0, end - earliestWorkStart);
}

export function formatWorkDuration(durationMs: number): string {
  if (durationMs <= 0) return "";
  const totalSeconds = Math.ceil(durationMs / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  if (hours > 0) {
    return minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`;
  }
  if (minutes > 0) {
    return seconds > 0 ? `${minutes} 分 ${seconds} 秒` : `${minutes} 分`;
  }
  return `${seconds} 秒`;
}

export function summarizeActivities(items: readonly ActivityTurnItem[]): string {
  const editedPaths = new Set<string>();
  let lsCount = 0;
  let readCount = 0;
  let searchCount = 0;
  let fetchCount = 0;
  let lintCount = 0;
  let mcpCount = 0;
  let browserCount = 0;
  let imageCount = 0;
  let commandCount = 0;
  let agentCount = 0;
  let otherCount = 0;
  let pendingApprovals = 0;

  for (const item of items) {
    if (item.kind === "approval" && item.status === "pending") {
      pendingApprovals++;
      continue;
    }
    if (item.status === "skipped") continue;
    switch (item.kind) {
      case "edit":
      case "delete":
        if (item.status !== "error" && item.path) editedPaths.add(item.path);
        break;
      case "ls":
        lsCount++;
        break;
      case "read":
        if (item.path) readCount++;
        break;
      case "search":
        searchCount++;
        break;
      case "fetch":
        fetchCount++;
        break;
      case "lint":
        lintCount++;
        break;
      case "mcp":
        if (item.status === "done" || item.status === "running") mcpCount++;
        break;
      case "browser":
        browserCount++;
        break;
      case "image":
        imageCount++;
        break;
      case "command":
        if (item.status !== "aborted") commandCount++;
        break;
      case "agent":
      case "task":
        agentCount++;
        break;
      case "thinking":
        break;
      default:
        otherCount++;
        break;
    }
  }

  // Canonical order from design-system.md:
  // 编辑 → 目录 → 文件 → 搜索 → 获取 → lint → MCP → 浏览器 → 图片 → 命令 → 智能体
  const parts: string[] = [];
  if (editedPaths.size > 0) parts.push(`编辑 ${editedPaths.size} 个文件`);
  if (lsCount > 0) parts.push(`查看 ${lsCount} 个目录`);
  if (readCount > 0) parts.push(`读取 ${readCount} 个文件`);
  if (searchCount > 0) parts.push(`搜索 ${searchCount} 次`);
  if (fetchCount > 0) parts.push(`获取 ${fetchCount} 次`);
  if (lintCount > 0) parts.push(`检查 ${lintCount} 项`);
  if (mcpCount > 0) parts.push(`调用 ${mcpCount} 次 MCP`);
  if (browserCount > 0) parts.push(`浏览 ${browserCount} 次`);
  if (imageCount > 0) parts.push(`处理 ${imageCount} 张图片`);
  if (commandCount > 0) parts.push(`执行 ${commandCount} 条命令`);
  if (agentCount > 0) parts.push(`运行 ${agentCount} 个智能体`);
  if (otherCount > 0) parts.push(`${otherCount} 个工具`);

  if (parts.length === 0) {
    if (pendingApprovals > 0) return `${pendingApprovals} 项待确认`;
    if (items.some((i) => i.kind === "thinking")) return "已思考";
    return "执行步骤";
  }

  return parts.join(", ");
}

export interface FileChangeEntry {
  path: string;
  added: number;
  removed: number;
  status: "added" | "modified" | "deleted";
}

export function aggregateFileChanges(items: readonly TurnItem[]): FileChangeEntry[] {
  const order: string[] = [];
  const map = new Map<
    string,
    {
      added: number;
      removed: number;
      created: boolean;
      deleted: boolean;
    }
  >();

  for (const item of items) {
    if (item.kind !== "edit" && item.kind !== "delete") continue;
    if (item.status !== "done") continue;

    if (item.fileChanges && item.fileChanges.length > 0) {
      for (const change of item.fileChanges) {
        if (!change.path) continue;
        if (change.path.includes("agent-tools/") || change.path.startsWith("/cursor/stores/"))
          continue;
        let entry = map.get(change.path);
        if (!entry) {
          entry = {
            added: 0,
            removed: 0,
            created: change.kind === "add",
            deleted: change.kind === "delete",
          };
          map.set(change.path, entry);
          order.push(change.path);
        } else {
          entry.deleted = change.kind === "delete";
        }
        entry.added += change.added;
        entry.removed += change.removed;
      }
      continue;
    }

    if (!item.path) continue;
    // Skip internal agent paths
    if (item.path.includes("agent-tools/") || item.path.startsWith("/cursor/stores/")) continue;

    let entry = map.get(item.path);
    if (!entry) {
      entry = {
        added: 0,
        removed: 0,
        created: Boolean(item.created),
        deleted: Boolean(item.deleted || item.kind === "delete"),
      };
      map.set(item.path, entry);
      order.push(item.path);
    } else {
      entry.deleted = Boolean(item.deleted || item.kind === "delete");
    }

    entry.added += item.added ?? 0;
    entry.removed += item.removed ?? 0;
  }

  return order.map((path) => {
    const entry = map.get(path);
    if (!entry) return { path, added: 0, removed: 0, status: "modified" };
    if (entry.deleted) {
      return { path, added: 0, removed: entry.removed, status: "deleted" };
    }
    if (entry.created) {
      return {
        path,
        added: Math.max(0, entry.added - entry.removed),
        removed: 0,
        status: "added",
      };
    }
    return {
      path,
      added: entry.added,
      removed: entry.removed,
      status: "modified",
    };
  });
}

export function estimateChangeSummaryHeight(fileCount: number): number {
  return 40 + 28 * Math.min(5, Math.max(0, fileCount));
}

/* ============================================================================
 * Grok Build 3.35.4 Exact Engines:
 *   1. Thinking header parser & duration formatter (xL / X4e / SL)
 *   2. Tool verb triplet & target formatter (DN.toolActions / vP)
 *   3. ActivityGroup / StepGroup summary formula (kL / c3e / OL / m3e / h3e / v3e)
 *   4. Generating TailStatus priority ladder & suppression (kit / qY / Mit / Pit / IY)
 *   5. ANSI stripping & unified diff inline parser
 * ============================================================================ */

const BOLD_HEADER_RE = /^\*\*(.+?)\*\*$/;
const MD_HEADER_RE = /^#{1,6}\s+(.+)$/;

function extractSingleHeader(line: string): string | null {
  const bold = line.match(BOLD_HEADER_RE);
  if (bold?.[1]) return bold[1].trim();
  const heading = line.match(MD_HEADER_RE);
  if (heading?.[1]) return heading[1].trim();
  return null;
}

export interface ParsedThinkingHeader {
  title: string;
  hasBodyContent: boolean;
  headerCount: number;
  body: string;
}

export function parseThinkingHeader(text: string): ParsedThinkingHeader {
  const trimmed = text.trim();
  if (!trimmed) {
    return { title: "", hasBodyContent: false, headerCount: 0, body: "" };
  }
  const lines = trimmed.split(/\r?\n/);
  let title = "";
  let hasBodyContent = false;
  let headerCount = 0;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const h = extractSingleHeader(line);
    if (h) {
      title = h;
      headerCount++;
    } else {
      hasBodyContent = true;
    }
  }

  let body = trimmed;
  if (headerCount === 1) {
    let firstNonEmpty = 0;
    while (firstNonEmpty < lines.length && !lines[firstNonEmpty]?.trim()) {
      firstNonEmpty++;
    }
    if (firstNonEmpty < lines.length && extractSingleHeader(lines[firstNonEmpty]?.trim() ?? "")) {
      body = lines
        .slice(firstNonEmpty + 1)
        .join("\n")
        .trimStart();
    }
  }

  return { title, hasBodyContent, headerCount, body };
}

export function formatThinkingDuration(durationMs: number | undefined, hasHeader: boolean): string {
  if (durationMs === undefined || durationMs <= 0) {
    return hasHeader ? "" : "片刻";
  }
  if (durationMs < 500) {
    return hasHeader ? "" : "片刻";
  }
  const roundedSec = Math.max(1, Math.round(durationMs / 1000));
  return formatWorkDuration(roundedSec * 1000);
}

export function basenameOf(path: string): string {
  const normalized = path.replace(/[\\/]+$/, "");
  const slash = Math.max(normalized.lastIndexOf("/"), normalized.lastIndexOf("\\"));
  return slash >= 0 ? normalized.slice(slash + 1) || normalized : normalized;
}

function skillNameFromPath(path: string): string | undefined {
  const normalized = path.replace(/\\/g, "/");
  const match = normalized.match(/(?:^|\/)([^/]+)\/SKILL\.md$/i);
  return match?.[1];
}

export interface ToolVerbAndTarget {
  verb: string;
  target: string;
  secondary?: string | undefined;
}

export function getToolVerbAndTarget(item: ActivityTurnItem): ToolVerbAndTarget {
  const loading = item.status === "running" || item.status === "pending";
  const failed = item.status === "error";
  const aborted = item.status === "aborted";
  const skipped = item.status === "skipped";

  const pickVerb = (vLoading: string, vDone: string, vFail: string): string => {
    if (aborted) return "已中止";
    if (skipped) return "已跳过";
    if (loading) return vLoading;
    if (failed) return vFail;
    return vDone;
  };

  switch (item.kind) {
    case "read": {
      if (item.path) {
        const skill = skillNameFromPath(item.path);
        if (skill) {
          return {
            verb: pickVerb("正在使用", "已使用", "使用失败"),
            target: skill,
          };
        }
      }
      const base = item.path ? basenameOf(item.path) : item.subLabel || item.label;
      const range =
        item.lineRange !== undefined
          ? item.lineRange.end && item.lineRange.end !== item.lineRange.start
            ? `L${item.lineRange.start}-${item.lineRange.end}`
            : `L${item.lineRange.start}`
          : undefined;
      return {
        verb: pickVerb("正在读取", "已读取", "读取失败"),
        target: base,
        ...(range ? { secondary: range } : {}),
      };
    }

    case "ls":
      return {
        verb: pickVerb("正在列出", "已列出", "列出失败"),
        target: item.path ? basenameOf(item.path) || item.path : item.subLabel || item.label,
      };

    case "edit": {
      const multiCount = item.fileChanges?.length ?? 0;
      const singleChange = multiCount === 1 ? item.fileChanges?.[0] : undefined;
      const isCreated = Boolean(item.created || singleChange?.kind === "add");
      const isDeleted = Boolean(item.deleted || singleChange?.kind === "delete");
      const target =
        multiCount > 1
          ? `${multiCount} 个文件`
          : singleChange?.path
            ? basenameOf(singleChange.path)
            : item.path
              ? basenameOf(item.path)
              : item.label;
      if (isCreated) {
        return { verb: pickVerb("正在创建", "已创建", "创建失败"), target };
      }
      if (isDeleted) {
        return { verb: pickVerb("正在删除", "已删除", "删除失败"), target };
      }
      return { verb: pickVerb("正在编辑", "已编辑", "编辑失败"), target };
    }

    case "delete":
      return {
        verb: pickVerb("正在删除", "已删除", "删除失败"),
        target: item.path ? basenameOf(item.path) : item.label,
      };

    case "command": {
      const target = (item.subLabel || item.command || item.path || item.label).trim();
      return {
        verb: pickVerb("正在运行", "已运行", "运行失败"),
        target: target.length > 96 ? `${target.slice(0, 96)}…` : target,
      };
    }

    case "search":
      return {
        verb: pickVerb("正在搜索", "已搜索", "搜索失败"),
        target: item.subLabel || item.path || item.label,
        ...(item.subLabel && item.path ? { secondary: basenameOf(item.path) } : {}),
      };

    case "fetch":
      return {
        verb: pickVerb("正在获取页面", "已获取页面", "获取失败"),
        target: item.subLabel || item.path || item.label,
      };

    case "lint":
      return {
        verb: pickVerb("正在检查代码", "已检查代码", "检查失败"),
        target: item.path ? basenameOf(item.path) : item.subLabel || "",
      };

    case "mcp": {
      const toolLabel = item.mcpTool || item.label;
      return {
        verb: pickVerb("正在调用", "已调用", "调用失败"),
        target: toolLabel,
        ...(item.mcpServer ? { secondary: item.mcpServer } : {}),
      };
    }

    case "browser":
      return {
        verb: pickVerb("正在浏览", "已浏览", "浏览失败"),
        target: item.subLabel || item.label,
      };

    case "image":
      return {
        verb: pickVerb("正在生成图片", "已生成图片", "生成失败"),
        target: item.subLabel || item.path || "",
      };

    case "task":
    case "agent":
      return {
        verb: pickVerb("正在执行任务", "已完成任务", "任务失败"),
        target: item.subLabel || item.label,
      };

    case "askQuestion":
      return {
        verb: loading ? "等待回复" : skipped ? "已跳过" : "已回答",
        target: item.label,
      };

    case "approval":
      return {
        verb:
          item.status === "pending"
            ? "等待审批"
            : item.status === "skipped" || item.approvalDecision === "decline"
              ? "已拒绝"
              : item.status === "aborted" || item.approvalDecision === "cancelled"
                ? "已取消"
                : "已允许",
        target: item.approvalTitle || item.label,
      };

    case "thinking":
      return {
        verb: loading ? "思考中" : "思考了",
        target: "",
      };

    default:
      return {
        verb: pickVerb("正在执行", "已完成", "执行失败"),
        target: item.path || item.subLabel || item.label,
      };
  }
}

export interface ActivityGroupSummary {
  loadingAction: string;
  completedAction: string;
  completedDetails?: string | undefined;
  completedFileChangeStats?: { additions: number; deletions: number } | undefined;
  isPureThinking: boolean;
  expandable: boolean;
  hasError: boolean;
  hasAborted: boolean;
}

function conciseCommandLabel(item: ActivityTurnItem): string | undefined {
  const raw = (item.subLabel || item.command || item.path || item.label).trim();
  if (!raw) return undefined;
  const firstLine = raw.split(/\r?\n/)[0]?.trim() ?? raw;
  return firstLine.length > 72 ? `${firstLine.slice(0, 72)}…` : firstLine;
}

export function computeActivityGroupSummary(
  items: readonly ActivityTurnItem[],
): ActivityGroupSummary {
  const toolSteps = items.filter((item) => item.kind !== "thinking");
  const hasError = items.some((item) => item.status === "error");
  const hasAborted = items.some((item) => item.status === "aborted");

  // 1. c3e: Pure thinking (no tool calls)
  if (toolSteps.length === 0) {
    const combined = items
      .map((i) => i.detail ?? "")
      .filter(Boolean)
      .join("\n");
    const parsed = parseThinkingHeader(combined);
    const parseHeaders = items.some((i) => i.parseHeaders);
    const headerOnly = parsed.title.length > 0 && !parsed.hasBodyContent;
    const useHeader = headerOnly || (parseHeaders && parsed.title.length > 0);
    const durationMs = computeWorkDurationMs(items);
    const details = formatThinkingDuration(durationMs, useHeader);
    return {
      loadingAction: "思考中",
      completedAction: useHeader ? parsed.title : "思考了",
      ...(details ? { completedDetails: details } : {}),
      isPureThinking: true,
      expandable: !headerOnly && combined.trim().length > 0,
      hasError,
      hasAborted,
    };
  }

  // 2. l3e: All browser actions
  if (toolSteps.every((i) => i.kind === "browser")) {
    return {
      loadingAction: "正在浏览",
      completedAction: "已浏览",
      completedDetails: `${toolSteps.length} 次浏览操作`,
      isPureThinking: false,
      expandable: true,
      hasError,
      hasAborted,
    };
  }

  // 3. OL: Shell-only group
  if (toolSteps.every((i) => i.kind === "command")) {
    const anyRan = toolSteps.some(
      (i) => i.status === "done" || i.status === "running" || i.status === "error",
    );
    const anyAborted = toolSteps.some((i) => i.status === "aborted");
    const anySkipped = toolSteps.some((i) => i.status === "skipped");
    const completedAction = anyRan
      ? "已运行"
      : anyAborted
        ? "已中止"
        : anySkipped
          ? "已跳过"
          : "已运行";
    const ranSteps = toolSteps.filter(
      (i) => i.status === "done" || i.status === "running" || i.status === "error",
    );
    const effective = ranSteps.length > 0 ? ranSteps : toolSteps;
    const singleLabel =
      effective.length === 1 && effective[0] ? conciseCommandLabel(effective[0]) : undefined;
    return {
      loadingAction: "正在运行",
      completedAction,
      completedDetails: singleLabel ?? `${effective.length} 条命令`,
      isPureThinking: false,
      expandable: true,
      hasError,
      hasAborted,
    };
  }

  // 3b. v3e: Pure images group
  if (toolSteps.every((i) => i.kind === "image")) {
    return {
      loadingAction: "正在生成图片",
      completedAction: "已生成",
      completedDetails: `${toolSteps.length} 张图片`,
      isPureThinking: false,
      expandable: true,
      hasError,
      hasAborted,
    };
  }

  // 4. f3e: All skipped
  if (toolSteps.every((i) => i.status === "skipped")) {
    const paths = new Set(toolSteps.map((i) => i.path).filter((p): p is string => Boolean(p)));
    const [singlePath] = paths;
    return {
      loadingAction: "已跳过",
      completedAction: "已跳过",
      completedDetails:
        paths.size === 1 && singlePath
          ? basenameOf(singlePath)
          : paths.size > 1
            ? `${paths.size} 个文件`
            : `${toolSteps.length} 项操作`,
      isPureThinking: false,
      expandable: true,
      hasError,
      hasAborted,
    };
  }

  // 4b. v3e: Failed / declined / aborted MCP-only group
  if (
    toolSteps.every((i) => i.kind === "mcp") &&
    toolSteps.every((i) => i.status === "error" || i.status === "aborted" || i.status === "skipped")
  ) {
    const anyAborted = toolSteps.some((i) => i.status === "aborted");
    const anyError = toolSteps.some((i) => i.status === "error");
    return {
      loadingAction: "正在调用",
      completedAction: anyAborted ? "已中止" : anyError ? "调用失败" : "已跳过",
      completedDetails: `${toolSteps.length} 次工具调用`,
      isPureThinking: false,
      expandable: true,
      hasError,
      hasAborted,
    };
  }

  // Gather counts in Grok Build's canonical slots (m3e + h3e + Q4e + $4e)
  const editedFiles = new Set<string>();
  const deletedFiles = new Set<string>();
  const createdFiles = new Set<string>();
  let totalAdditions = 0;
  let totalDeletions = 0;
  const directories: string[] = [];
  const readFiles: string[] = [];
  let searches = 0;
  let fetches = 0;
  let lints = 0;
  let mcpTools = 0;
  let browserActions = 0;
  let images = 0;
  let commands = 0;
  let agents = 0;
  let otherCount = 0;
  let pendingApprovals = 0;

  for (const item of toolSteps) {
    if (item.kind === "approval" && item.status === "pending") {
      pendingApprovals++;
      continue;
    }
    if (item.status === "skipped") continue;

    switch (item.kind) {
      case "edit":
      case "delete": {
        if (item.status === "error") break;
        if (item.fileChanges && item.fileChanges.length > 0) {
          for (const fc of item.fileChanges) {
            if (fc.kind === "delete") deletedFiles.add(fc.path);
            else {
              editedFiles.add(fc.path);
              if (fc.kind === "add") createdFiles.add(fc.path);
            }
            totalAdditions += fc.added;
            totalDeletions += fc.removed;
          }
        } else {
          const p = item.path || item.label;
          if (item.kind === "delete" || item.deleted) {
            deletedFiles.add(p);
          } else {
            editedFiles.add(p);
            if (item.created) createdFiles.add(p);
          }
          totalAdditions += item.added ?? 0;
          totalDeletions += item.removed ?? 0;
        }
        break;
      }
      case "ls":
        directories.push(item.path ? basenameOf(item.path) || item.path : ".");
        break;
      case "read":
        readFiles.push(item.path ? basenameOf(item.path) : item.label);
        break;
      case "search":
        searches++;
        break;
      case "fetch":
        fetches++;
        break;
      case "lint":
        lints++;
        break;
      case "mcp":
        if (item.status !== "aborted") mcpTools++;
        break;
      case "browser":
        browserActions++;
        break;
      case "image":
        images++;
        break;
      case "command":
        if (item.status !== "aborted") commands++;
        break;
      case "agent":
      case "task":
        agents++;
        break;
      default:
        otherCount++;
        break;
    }
  }

  const allChangedPaths = new Set([...editedFiles, ...deletedFiles]);
  const isEditLed = allChangedPaths.size > 0;
  const isCreateOnly = editedFiles.size === 1 && deletedFiles.size === 0 && createdFiles.size === 1;
  const isDeleteOnly = editedFiles.size === 0 && deletedFiles.size > 0;

  // All edit/delete items failed
  const allEditOrDelete = toolSteps.every((i) => i.kind === "edit" || i.kind === "delete");
  if (allEditOrDelete && !isEditLed) {
    const anyDelete = toolSteps.some((i) => i.kind === "delete" || i.deleted);
    return {
      loadingAction: anyDelete ? "正在删除" : "正在编辑",
      completedAction: anyDelete ? "删除失败" : "编辑失败",
      isPureThinking: false,
      expandable: true,
      hasError: true,
      hasAborted,
    };
  }

  const parts: string[] = [];

  if (isEditLed) {
    const [singleFile] = allChangedPaths;
    parts.push(
      allChangedPaths.size === 1 && singleFile
        ? basenameOf(singleFile)
        : `${allChangedPaths.size} 个文件`,
    );
  }

  // Q4e exploration clauses
  const explorationParts: string[] = [];
  if (directories.length > 0) {
    explorationParts.push(
      !isEditLed && directories.length === 1 && directories[0]
        ? directories[0]
        : `${directories.length} 个目录`,
    );
  }
  if (readFiles.length > 0) {
    explorationParts.push(
      !isEditLed && explorationParts.length === 0 && readFiles.length === 1 && readFiles[0]
        ? readFiles[0]
        : `${readFiles.length} 个文件`,
    );
  }
  if (searches > 0) explorationParts.push(`${searches} 次搜索`);
  if (fetches > 0) explorationParts.push(`${fetches} 个页面`);
  if (lints > 0) explorationParts.push("代码检查");
  if (mcpTools > 0) explorationParts.push(`${mcpTools} 次工具调用`);
  if (browserActions > 0) explorationParts.push(`${browserActions} 次浏览`);

  if (explorationParts.length > 0) {
    if (isEditLed) {
      explorationParts[0] = `已探索 ${explorationParts[0]}`;
    }
    parts.push(...explorationParts);
  }

  if (images > 0) parts.push(`${images} 张图片`);
  if (commands > 0) parts.push(`已运行 ${commands} 条命令`);
  if (agents > 0) parts.push(`${agents} 个子任务`);
  if (otherCount > 0 && parts.length === 0) parts.push(`${otherCount} 个工具`);
  if (pendingApprovals > 0) parts.push(`${pendingApprovals} 项待审批`);

  const loadingAction = isEditLed
    ? isCreateOnly
      ? "正在创建"
      : isDeleteOnly
        ? "正在删除"
        : "正在编辑"
    : "正在探索";

  const completedAction = isEditLed
    ? isCreateOnly
      ? "已创建"
      : isDeleteOnly
        ? "已删除"
        : "已编辑"
    : "已探索";

  const stats =
    totalAdditions > 0 || totalDeletions > 0
      ? { additions: totalAdditions, deletions: totalDeletions }
      : undefined;

  return {
    loadingAction,
    completedAction,
    ...(parts.length > 0 ? { completedDetails: parts.join(", ") } : {}),
    ...(stats ? { completedFileChangeStats: stats } : {}),
    isPureThinking: false,
    expandable: true,
    hasError,
    hasAborted,
  };
}

/* ---------- Grok Build TailStatus Priority Ladder (kit / qY / Mit / Pit / IY) ---------- */

export type TailStatusPriority = "blocking" | "running" | "generating" | "planning";
export type TailStatusPlacement = "tail" | "in-group" | "suppressed";

export interface TailStatusResult {
  priority: TailStatusPriority;
  label: string;
  detail?: string | undefined;
  placement: TailStatusPlacement;
  activatesGroupKey?: string | undefined;
  targetGroupKey?: string | undefined;
}

export interface ComputeTailStatusInput {
  isGenerating: boolean;
  isStopping?: boolean | undefined;
  isReconnecting?: boolean | undefined;
  startingLabel?: string | undefined;
  rows: readonly RenderedTurnRow[];
  pendingApprovalTitle?: string | undefined;
  pendingQuestionTitle?: string | undefined;
  hasVisibleBlockingCard?: boolean | undefined;
  expandedGroupKeys: ReadonlySet<string>;
}

export function computeTailStatus(input: ComputeTailStatusInput): TailStatusResult | null {
  if (!input.isGenerating) return null;

  // Priority 3: blocking (approval / user question)
  // Grok Build Pit: suppress duplicate tail status when the hoisted approval/question card is already rendered below
  if (input.pendingApprovalTitle) {
    return {
      priority: "blocking",
      label: "等待审批",
      detail: input.pendingApprovalTitle,
      placement: input.hasVisibleBlockingCard ? "suppressed" : "tail",
    };
  }
  if (input.pendingQuestionTitle) {
    return {
      priority: "blocking",
      label: "等待回复",
      detail: input.pendingQuestionTitle,
      placement: input.hasVisibleBlockingCard ? "suppressed" : "tail",
    };
  }

  // Stopping overrides non-blocking running/generating (Grok Build interrupting precedence)
  if (input.isStopping) {
    return {
      priority: "planning",
      label: "正在停止…",
      placement: "tail",
    };
  }

  // Reconnecting status
  if (input.isReconnecting) {
    return {
      priority: "planning",
      label: "正在重新连接…",
      placement: "tail",
    };
  }

  // Harness CLI cold-start status before first turn events arrive
  if (input.startingLabel && input.rows.length === 0) {
    return {
      priority: "planning",
      label: input.startingLabel,
      placement: "tail",
    };
  }

  const lastRow = input.rows[input.rows.length - 1];

  // Mit: suppress when assistant markdown is actively streaming non-empty text
  if (
    lastRow?.type === "markdown" &&
    lastRow.item.streaming &&
    lastRow.item.text.trim().length > 0
  ) {
    return {
      priority: "generating",
      label: "",
      placement: "suppressed",
    };
  }

  // Backward scan for active running tool (priority 2) or active thinking (priority 1)
  let foundRunning: {
    item: ActivityTurnItem;
    inGroupId?: string;
    standaloneVisible: boolean;
  } | null = null;
  let foundThinking: {
    item: ActivityTurnItem;
    inGroupId?: string;
    standaloneVisible: boolean;
  } | null = null;

  for (let i = input.rows.length - 1; i >= 0; i--) {
    const row = input.rows[i];
    if (!row || row.type === "markdown" || row.type === "workGroup") continue;
    if (row.type === "activity") {
      if (row.item.status === "running" || row.item.status === "pending") {
        if (row.item.kind === "thinking") {
          if (!foundThinking) foundThinking = { item: row.item, standaloneVisible: true };
        } else {
          foundRunning = { item: row.item, standaloneVisible: true };
          break;
        }
      }
    } else if (row.type === "activityGroup") {
      for (let j = row.items.length - 1; j >= 0; j--) {
        const item = row.items[j];
        if (!item) continue;
        if (item.status === "running" || item.status === "pending") {
          if (item.kind === "thinking") {
            if (!foundThinking) {
              const singleThinking = row.items.length === 1;
              foundThinking = {
                item,
                inGroupId: row.id,
                standaloneVisible: singleThinking,
              };
            }
          } else {
            foundRunning = {
              item,
              inGroupId: row.id,
              standaloneVisible: false,
            };
            break;
          }
        }
      }
      if (foundRunning) break;
    }
  }

  if (foundRunning) {
    const { verb, target } = getToolVerbAndTarget(foundRunning.item);
    const label = target ? `${verb} ${target}` : verb;
    // Pit: suppress if standalone visible OR inside an expanded ActivityGroup
    const isExpanded =
      foundRunning.standaloneVisible ||
      (foundRunning.inGroupId !== undefined && input.expandedGroupKeys.has(foundRunning.inGroupId));
    return {
      priority: "running",
      label,
      placement: isExpanded ? "suppressed" : "tail",
      ...(!isExpanded && foundRunning.inGroupId
        ? { activatesGroupKey: foundRunning.inGroupId }
        : {}),
    };
  }

  if (foundThinking) {
    const isExpanded =
      foundThinking.standaloneVisible ||
      (foundThinking.inGroupId !== undefined &&
        input.expandedGroupKeys.has(foundThinking.inGroupId));
    return {
      priority: "generating",
      label: "思考中",
      placement: isExpanded ? "suppressed" : "tail",
      ...(!isExpanded && foundThinking.inGroupId
        ? { activatesGroupKey: foundThinking.inGroupId }
        : {}),
    };
  }

  // Priority 0: planning fallback ("Planning next moves" -> "正在规划下一步")
  // IY: If last row is an expanded ActivityGroup, render planning status INSIDE the group!
  if (lastRow?.type === "activityGroup" && input.expandedGroupKeys.has(lastRow.id)) {
    return {
      priority: "planning",
      label: "正在规划下一步",
      placement: "in-group",
      targetGroupKey: lastRow.id,
    };
  }

  return {
    priority: "planning",
    label: "正在规划下一步",
    placement: "tail",
  };
}

/* ---------- ANSI Stripper & Unified Diff Parser ---------- */

// biome-ignore lint/suspicious/noControlCharactersInRegex: Intentionally strips ANSI CSI/OSC escape codes from terminal output.
const ANSI_RE = /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-Z\\-_])/g;

export function stripAnsi(text: string): string {
  return text.replace(ANSI_RE, "");
}

function computeInlineDiffHighlight(
  removed: string,
  added: string,
): [readonly [number, number] | undefined, readonly [number, number] | undefined] {
  let prefix = 0;
  const minLen = Math.min(removed.length, added.length);
  while (prefix < minLen && removed[prefix] === added[prefix]) prefix++;
  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    removed[removed.length - 1 - suffix] === added[added.length - 1 - suffix]
  ) {
    suffix++;
  }
  const remEnd = removed.length - suffix;
  const addEnd = added.length - suffix;
  return [
    remEnd > prefix ? [prefix, remEnd] : undefined,
    addEnd > prefix ? [prefix, addEnd] : undefined,
  ];
}

export interface ParsedUnifiedDiff {
  lines: InlineDiffLine[];
  additions: number;
  deletions: number;
}

export function parseUnifiedDiffLines(diffText: string, maxLines = 400): ParsedUnifiedDiff {
  const rawLines = diffText.split(/\r?\n/);
  const lines: InlineDiffLine[] = [];
  let oldLine = 1;
  let newLine = 1;
  let additions = 0;
  let deletions = 0;

  for (const raw of rawLines) {
    if (
      raw.startsWith("diff --git ") ||
      raw.startsWith("index ") ||
      raw.startsWith("--- ") ||
      raw.startsWith("+++ ") ||
      raw.startsWith("\\ No newline")
    ) {
      continue;
    }
    const hunk = raw.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (hunk) {
      oldLine = Number.parseInt(hunk[1] ?? "1", 10);
      newLine = Number.parseInt(hunk[2] ?? "1", 10);
      continue;
    }
    if (raw.startsWith("-")) {
      deletions++;
      if (lines.length < maxLines) {
        lines.push({ lineNumber: oldLine, kind: "removed", text: raw.slice(1) });
      }
      oldLine++;
    } else if (raw.startsWith("+")) {
      additions++;
      if (lines.length < maxLines) {
        lines.push({ lineNumber: newLine, kind: "added", text: raw.slice(1) });
      }
      newLine++;
    } else if (raw.startsWith(" ")) {
      if (lines.length < maxLines) {
        lines.push({ lineNumber: newLine, kind: "context", text: raw.slice(1) });
      }
      oldLine++;
      newLine++;
    }
  }

  // Pair adjacent 1-to-1 removed/added lines for Grok Build word highlights
  for (let i = 0; i + 1 < lines.length; i++) {
    const cur = lines[i];
    const next = lines[i + 1];
    if (cur?.kind === "removed" && next?.kind === "added") {
      const prevKind = lines[i - 1]?.kind;
      const afterKind = lines[i + 2]?.kind;
      if (prevKind !== "removed" && afterKind !== "added") {
        const [remHl, addHl] = computeInlineDiffHighlight(cur.text, next.text);
        if (remHl) cur.highlight = remHl;
        if (addHl) next.highlight = addHl;
      }
    }
  }

  return { lines, additions, deletions };
}
