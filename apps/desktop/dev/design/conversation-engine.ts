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

export interface ActivityTurnItem {
  id: string;
  kind: ActivityKind;
  label: string;
  path?: string | undefined;
  detail?: string | undefined;
  diffLines?: readonly InlineDiffLine[] | undefined;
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
  return Boolean(item.standalone) || item.kind === "askQuestion" || item.kind === "task";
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
    // Mark active tail on the last activityGroup unless it is a single thinking item
    const last = grouped[grouped.length - 1];
    if (last && last.type === "activityGroup") {
      const singleThinking = last.items.length === 1 && last.items[0]?.kind === "thinking";
      if (!singleThinking) {
        return [...grouped.slice(0, -1), { ...last, activeTail: true }];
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
    if (item.status !== "done" || !item.path) continue;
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
