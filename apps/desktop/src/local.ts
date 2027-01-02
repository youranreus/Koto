import { statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, isAbsolute, relative, sep } from "node:path";
import {
  harnessCatalogGetResultSchema,
  isAsyncQuestion,
  type LocalClient,
  type LocalConnection,
  type LocalDraft,
  type LocalSnapshot,
  orderedSessionFrames,
  permissionDecisions,
  type RuntimeRequest,
  runtimeQuestions,
} from "@koto/client-core";
import {
  harnessAuthCancelResultSchema,
  harnessAuthLogoutResultSchema,
  harnessAuthPollResultSchema,
  harnessAuthStartResultSchema,
  runtimeRequestSchema,
  sessionContextCompactionPayloadSchema,
  sessionHandoffReceivedPayloadSchema,
  sessionPlanUpdatedPayloadSchema,
  sessionTelemetryUpdatedPayloadSchema,
} from "@koto/protocol";
import type { Intent, View } from "./access.ts";
import { DraftThumbnail } from "./attachment-display.ts";
import { attachmentError } from "./attachment-error.ts";
import type { AttachmentServices } from "./attachment-input.ts";
import { asPlainObject, extractToolData } from "./desktop/tool-data.ts";
import {
  canSwitchRuntimeModeForHarness,
  GROK_BUILD_CEILING_BLOCK_MESSAGE,
  GROK_BUILD_MID_SESSION_LOCK_MESSAGE,
  resolveRuntimeModeForHarness,
} from "./harness-permissions.ts";
import {
  type ComposerAction,
  decisionLabels,
  type FirstMessage,
  isDecision,
  type LocalView,
  type RequestCard,
} from "./onboarding-types.ts";
import { completedStepCount, planStatusLabels } from "./session-plan-summary.ts";
import type { HarnessAuthSettingsRequest, SettingsResult } from "./settings-access.ts";
import { snapshotRef } from "./snapshot-ref.ts";

function isDirectoryPath(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

function formatLocalPathToken(
  filePath: string,
  projectRoot: string | undefined,
  isDirectory: boolean,
): string {
  const suffix = isDirectory ? "/" : "";
  if (projectRoot) {
    const rel = relative(projectRoot, filePath);
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) {
      const normRel = rel.split(sep).join("/").replace(/\/+$/, "");
      const display = basename(filePath) || normRel;
      const escapedLabel = display.replaceAll("\\", "\\\\").replaceAll("]", "\\]");
      return `[${escapedLabel}](${normRel}${suffix})`;
    }
  }
  const normAbs = filePath.split(sep).join("/").replace(/\/+$/, "");
  const name = basename(filePath) || normAbs;
  const escapedLabel = name.replaceAll("\\", "\\\\").replaceAll("]", "\\]");
  return `[${escapedLabel}](${normAbs}${suffix})`;
}

interface Services extends AttachmentServices {
  readonly localPaths?: boolean | undefined;
  connection?(): LocalConnection | undefined;
  connect?(): Promise<LocalConnection>;
  enable?(): string;
  pick(): Promise<string | undefined>;
}

type Catalog = ReturnType<typeof harnessCatalogGetResultSchema.parse>["catalog"]["harnesses"];
const unavailable = {
  ready: undefined,
  not_installed: "尚未安装",
  not_authenticated: "请先登录",
  error: "暂时不可用",
};

const DEFAULT_HARNESS_NAMES: Readonly<Record<string, string>> = {
  antigravity: "Antigravity",
  codex: "Codex",
  claude: "Claude Code",
  cursor: "Grok Build",
  acp: "Custom ACP",
};

function tools(catalog: Catalog) {
  return catalog.map((entry) => {
    const hiddenSet = new Set(entry.hiddenModels ?? []);
    const customIds = new Set((entry.customModels ?? []).map((item) => item.id));
    const visibleModels = entry.models.filter((model) => !hiddenSet.has(model.id));
    const fallbackPool = visibleModels.length > 0 ? visibleModels : entry.models;
    const detectedDefault = entry.detectedDefaultModel ?? entry.models.find((m) => m.isDefault)?.id;
    const effectiveDefaultModel =
      entry.defaultModel ??
      (detectedDefault && !hiddenSet.has(detectedDefault) ? detectedDefault : undefined) ??
      fallbackPool.find((m) => m.isDefault)?.id ??
      fallbackPool[0]?.id ??
      detectedDefault;

    return {
      id: entry.harnessId,
      name: entry.displayName,
      ...(entry.customDisplayName ? { customDisplayName: entry.customDisplayName } : {}),
      defaultDisplayName: DEFAULT_HARNESS_NAMES[entry.harnessId] ?? entry.displayName,
      enabled: entry.enabled,
      status: entry.status,
      ...(entry.statusMessage ? { statusMessage: entry.statusMessage } : {}),
      ...(entry.installHint ? { installHint: entry.installHint } : {}),
      unavailable: !entry.enabled
        ? "未启用"
        : entry.status === "not_installed" && entry.statusMessage === "Not probed yet"
          ? "尚未检查"
          : unavailable[entry.status],
      ...(entry.version ? { version: entry.version } : {}),
      ...(entry.resolvedCliPath ? { resolvedCliPath: entry.resolvedCliPath } : {}),
      ...(entry.detectedHomeDir ? { detectedHomeDir: entry.detectedHomeDir } : {}),
      ...(entry.authSource ? { authSource: entry.authSource } : {}),
      ...(entry.account ? { account: entry.account } : {}),
      defaultModel: effectiveDefaultModel,
      ...(entry.defaultModel ? { configuredDefaultModel: entry.defaultModel } : {}),
      ...(detectedDefault ? { detectedDefaultModel: detectedDefault } : {}),
      ...(entry.hiddenModels?.length ? { hiddenModels: entry.hiddenModels } : {}),
      ...(entry.customModels?.length ? { customModels: entry.customModels } : {}),
      capabilities: {
        compactContext: entry.capabilities.compactContext,
        steerTurn: entry.capabilities.steerTurn,
        planStream: entry.capabilities.planStream,
        diffStream: entry.capabilities.diffStream,
        ...(entry.capabilities.slashCommands
          ? { slashCommands: entry.capabilities.slashCommands }
          : {}),
        ...(entry.capabilities.supportedRuntimeModes
          ? { supportedRuntimeModes: entry.capabilities.supportedRuntimeModes }
          : {}),
        ...(entry.capabilities.canSwitchRuntimeMode !== undefined
          ? { canSwitchRuntimeMode: entry.capabilities.canSwitchRuntimeMode }
          : {}),
        ...(entry.capabilities.requiresCliPath !== undefined
          ? { requiresCliPath: entry.capabilities.requiresCliPath }
          : {}),
      },
      models: entry.models.map(
        ({
          id,
          name,
          supportedThinkingLevels,
          supportsFastMode,
          contextWindows,
          preferredContextWindow,
          defaultThinkingLevel,
        }) => ({
          id,
          name,
          ...(contextWindows
            ? {
                contextWindows,
                ...(preferredContextWindow ? { preferredContextWindow } : {}),
                ...(defaultThinkingLevel ? { defaultThinkingLevel } : {}),
              }
            : {}),
          ...(supportsFastMode ? { supportsFastMode } : {}),
          ...(customIds.has(id) ? { custom: true } : {}),
          ...(supportedThinkingLevels.length
            ? { levels: supportedThinkingLevels.map(({ value, label }) => ({ value, label })) }
            : {}),
        }),
      ),
    };
  });
}

// A model change invalidates the previous session's advertised levels until
// the Machine confirms the new model. Use its catalog in that interval.
function strategyLevels(
  session: NonNullable<LocalSnapshot["session"]>,
  tool: ReturnType<typeof tools>[number] | undefined,
  modelId = session.model,
) {
  if (modelId === session.model && session.availableThinkingLevels?.length)
    return session.availableThinkingLevels.map(({ value, label }) => ({ value, label }));
  return tool?.models.find((m) => m.id === (modelId ?? tool.defaultModel))?.levels ?? [];
}

function requestTitle(title: string) {
  if (title === "Input required" || title === "Input Required") return "请补充信息";
  if (title.endsWith(": Input required"))
    return title.replace(/: Input required$/, " 需要补充信息");
  if (title === "Apply file changes") return "应用文件更改";
  if (
    title === "Run command" ||
    title === "Run shell command" ||
    title === "Run command: Run shell command"
  )
    return "运行命令";
  if (title === "Tool Call") return "调用工具";
  if (title === "Allow Bash" || title === "Allow PowerShell") return "允许运行命令";
  if (title === "Allow Edit" || title === "Allow MultiEdit" || title === "Allow NotebookEdit")
    return "允许编辑文件";
  if (title === "Allow Write") return "允许写入文件";
  if (title === "Allow Read") return "允许读取文件";
  if (title.startsWith("Allow ")) return `允许调用 ${title.slice("Allow ".length)}`;
  return title
    .replace(/^Run command: /, "运行命令：")
    .replace(/^Modify files in /, "修改以下目录中的文件：");
}

export function questionHistory(request: RuntimeRequest) {
  const questions = runtimeQuestions(request);
  return questions
    ?.map((q) => {
      const raw = request.responsePayload?.[q.id];
      const answers = (Array.isArray(raw) ? raw : [raw])
        .filter((value): value is string => typeof value === "string")
        .map((value) => q.options?.find((o) => (o.value ?? o.label) === value)?.label ?? value);
      return [q.question, answers.join("、")].filter(Boolean).join("\n");
    })
    .join("\n\n");
}

export function card(request: RuntimeRequest): RequestCard {
  const { sessionId, turnId, requestId, title, message, kind, toolCall } = request;
  const toolData = toolCall ? extractToolData(toolCall.rawInput, toolCall.rawOutput) : undefined;
  const origin = request.requestedSchema?.childOrigin;
  const child = origin && typeof origin === "object" && !Array.isArray(origin) ? origin : undefined;
  const header = {
    ...(child && typeof child.threadId === "string" && typeof child.label === "string"
      ? { childOrigin: { threadId: child.threadId, label: child.label } }
      : {}),
    sessionId,
    turnId,
    requestId,
    title: requestTitle(typeof child?.actionTitle === "string" ? child.actionTitle : title),
    message,
    ...(toolCall
      ? {
          toolCall: {
            toolCallId: toolCall.toolCallId,
            title: toolCall.title,
            ...(toolCall.kind ? { kind: toolCall.kind } : {}),
            ...(toolData ? { toolData } : {}),
          },
        }
      : {}),
  };
  if (
    request.status !== "pending" ||
    (kind !== "permission" && kind !== "elicitation") ||
    request.options.some((option) =>
      kind === "permission"
        ? !permissionDecisions({ ...request, options: [option] }).length
        : option.kind !== "choice" || option.decision !== undefined,
    )
  )
    return { ...header, kind: "unsupported" };
  if (kind === "permission")
    return {
      ...header,
      kind,
      decisions: permissionDecisions(request),
      permanentRefusal: !request.options.some(
        (option) =>
          (option.kind === "reject_once" || option.kind === "decline") &&
          (!option.decision || option.decision === "decline"),
      ),
    };
  const choices = request.options
    .filter((option) => option.kind === "choice" && !option.decision)
    .map(({ optionId, name }) => ({ id: optionId, name }));
  return {
    ...header,
    kind,
    choices,
    async: isAsyncQuestion(request),
    dismissible: request.requestedSchema?.dismissible === true,
    questions: runtimeQuestions(request),
  };
}

const toolStatuses = new Map([
  ["completed", "已完成"],
  ["failed", "失败"],
  ["cancelled", "已取消"],
  ["pending", "等待执行"],
  ["in_progress", "执行中"],
]);

function displayMessageFiles(files: unknown, seq: number) {
  return Array.isArray(files)
    ? files.map((file, index) => {
        if (!file || typeof file !== "object" || Array.isArray(file)) {
          return { id: `${seq}:att:${index}`, filename: "附件" };
        }
        const name =
          typeof file.filename === "string" && !/[/\\\r\n]/.test(file.filename)
            ? file.filename
            : "附件";
        const expired = file.status === "expired";
        const id =
          typeof file.attachmentId === "string" && file.attachmentId
            ? file.attachmentId
            : `${seq}:att:${index}`;
        const rotated = typeof file.imageOrientation === "number" && file.imageOrientation >= 5;
        const width = rotated ? file.pixelHeight : file.pixelWidth;
        const height = rotated ? file.pixelWidth : file.pixelHeight;
        const sized =
          typeof width === "number" && width > 0 && typeof height === "number" && height > 0;
        return {
          id,
          ...(file.kind === "image" || file.thumbnailId === id
            ? {
                thumbnail: file.thumbnailId === id,
                imageWidth: sized ? width : undefined,
                imageRatio: sized ? width / height : 1,
                imageVersion: String(file.sha256 ?? id),
              }
            : {}),
          filename: expired ? `${name}（已过期）` : name,
          ...(expired ? { expired: true } : {}),
        };
      })
    : [];
}

export function transcript(
  state: Pick<LocalSnapshot, "events" | "draft" | "pending"> & {
    order?: LocalSnapshot["order"];
    confirmedPrompts?: LocalSnapshot["confirmedPrompts"];
  },
): LocalView["rows"] {
  const { events, draft, pending, confirmedPrompts } = state;
  const order = draft?.messages ? [] : (state.order ?? []);
  const rows = new Map<string, LocalView["rows"][number]>();
  const turnState = new Map<unknown, "success" | "failed">();
  const turnEndKind = new Map<unknown, "completed" | "cancelled" | "interrupted" | "failed">();
  const turnStart = new Map<unknown, number>();
  const turnEnd = new Map<unknown, number>();
  const turnDuration = new Map<unknown, number>();
  const queuedTurnIds = new Set<unknown>();
  const startedTurnIds = new Set<unknown>();
  const updatedQueuedPrompts = new Map<unknown, string>();

  for (const frame of events) {
    const { event, payload } = frame;
    const ts = Date.parse(frame.timestamp);
    if (event === "session.turn.queued") {
      const turn = asPlainObject(payload.turn);
      if (typeof turn?.turnId === "string") queuedTurnIds.add(turn.turnId);
    }
    if (event === "session.turn.updated") {
      const turn = asPlainObject(payload.turn);
      if (typeof turn?.turnId === "string" && typeof turn.prompt === "string") {
        updatedQueuedPrompts.set(turn.turnId, turn.prompt);
      }
    }
    if (event === "session.turn.started" && typeof payload.turnId === "string") {
      startedTurnIds.add(payload.turnId);
    }
    if (payload.turnId !== undefined && Number.isFinite(ts) && !turnStart.has(payload.turnId))
      turnStart.set(payload.turnId, ts);
    if (event === "session.turn.completed") {
      turnState.set(payload.turnId, "success");
      turnEndKind.set(payload.turnId, "completed");
      if (Number.isFinite(ts)) turnEnd.set(payload.turnId, ts);
      if (typeof payload.durationMs === "number" && payload.durationMs > 0)
        turnDuration.set(payload.turnId, payload.durationMs);
    }
    if (event === "session.assistant_message") turnState.set(payload.turnId, "success");
    if (
      ["session.turn.cancelled", "session.turn.interrupted", "session.turn.failed"].includes(event)
    ) {
      turnState.set(payload.turnId, "failed");
      turnEndKind.set(
        payload.turnId,
        event === "session.turn.cancelled"
          ? "cancelled"
          : event === "session.turn.interrupted"
            ? "interrupted"
            : "failed",
      );
      if (Number.isFinite(ts)) turnEnd.set(payload.turnId, ts);
    }
  }
  let timestamp: number | undefined;
  function add(
    id: string,
    kind: "step" | "assistant" | "user",
    text: unknown,
    seq?: number,
    status?: LocalView["rows"][number]["status"],
    title?: string,
    durationMs?: number,
    extra?: Partial<LocalView["rows"][number]>,
  ) {
    if (typeof text === "string" && text)
      rows.set(id, {
        id,
        kind,
        text,
        ...(seq ? { seq } : {}),
        ...(status && { status }),
        ...(title && { title }),
        ...(timestamp && Number.isFinite(timestamp) ? { timestamp } : {}),
        ...(durationMs && durationMs > 0 ? { durationMs } : {}),
        ...extra,
      });
  }
  function step(turn: unknown, value: unknown, position?: number) {
    if (!value || typeof value !== "object" || typeof turn !== "string") return;
    const { toolCallId, title, status, kind, rawInput, rawOutput } = value as Record<
      string,
      unknown
    >;
    if (typeof toolCallId !== "string" || typeof title !== "string") return;
    const id = `${turn}:tool:${toolCallId}`;
    const prev = rows.get(id);
    const label = typeof status === "string" ? toolStatuses.get(status) : undefined;
    const validTs = timestamp !== undefined && Number.isFinite(timestamp) ? timestamp : undefined;
    const startedAtMs = prev?.startedAtMs ?? prev?.timestamp ?? validTs;
    const isTerminal = status === "completed" || status === "failed" || status === "cancelled";
    const completedAtMs = isTerminal ? (validTs ?? prev?.completedAtMs) : undefined;
    const page =
      kind === "html_render" && status === "completed" ? snapshotRef(rawOutput) : undefined;
    const toolData = extractToolData(rawInput, rawOutput, prev?.toolData);
    const rawDuration =
      toolData?.durationMs !== undefined
        ? toolData.durationMs
        : startedAtMs !== undefined && completedAtMs !== undefined && completedAtMs >= startedAtMs
          ? completedAtMs - startedAtMs
          : undefined;
    const endKind = turnEndKind.get(turn);
    const cutOffByStop =
      (endKind === "cancelled" || endKind === "interrupted") &&
      (status === "in_progress" || status === "pending");
    const effectiveToolStatus = cutOffByStop
      ? "aborted"
      : toolData?.declined === true
        ? "declined"
        : typeof status === "string"
          ? status
          : undefined;
    const fallbackEnd = cutOffByStop ? turnEnd.get(turn) : undefined;
    const effectiveCompletedAtMs = completedAtMs ?? fallbackEnd;
    rows.set(id, {
      id,
      kind: "step",
      ...(prev?.anchor
        ? { anchor: prev.anchor }
        : position !== undefined
          ? { anchor: { seq: position, chunk: 0 } }
          : {}),
      toolCallId,
      toolTitle: title,
      ...(page && toolCallId === "html:" + page.snapshotId ? { htmlSnapshot: page } : {}),
      ...(typeof kind === "string" ? { toolKind: kind } : {}),
      ...(effectiveToolStatus ? { toolStatus: effectiveToolStatus } : {}),
      ...(toolData ? { toolData } : {}),
      ...(startedAtMs !== undefined ? { startedAtMs, timestamp: startedAtMs } : {}),
      ...(effectiveCompletedAtMs !== undefined ? { completedAtMs: effectiveCompletedAtMs } : {}),
      ...(rawDuration !== undefined && rawDuration > 0 ? { durationMs: rawDuration } : {}),
      text: `${label ?? "状态未知"} · ${title}`,
      status:
        status === "completed"
          ? "success"
          : status === "in_progress"
            ? "running"
            : status === "pending"
              ? "pending"
              : "failed",
      ...(!label && typeof status === "string" ? { rawStatus: status } : {}),
    });
  }
  let pendingRendered = false;
  const deliveredActionIds = new Set<string>();
  for (const frame of orderedSessionFrames(events, draft)) {
    timestamp = Date.parse(frame.timestamp);
    const { turnId, text, toolCall } = frame.payload;
    const anchor = {
      seq: Number(frame.payload.afterSeq ?? frame.seq),
      chunk: Number(frame.payload.firstChunk ?? 0),
    };
    switch (frame.event) {
      case "session.diff.updated": {
        const { files, diffHash, totalAdditions, totalDeletions } = frame.payload;
        if (
          typeof diffHash !== "string" ||
          !Array.isArray(files) ||
          typeof totalAdditions !== "number" ||
          typeof totalDeletions !== "number"
        )
          break;
        const diffFiles = files.flatMap((f) => {
          if (!f || typeof f !== "object" || Array.isArray(f) || typeof f.path !== "string")
            return [];
          return [
            {
              path: f.path,
              status: typeof f.status === "string" ? f.status : "modified",
              additions: typeof f.additions === "number" ? f.additions : 0,
              deletions: typeof f.deletions === "number" ? f.deletions : 0,
            },
          ];
        });
        const changes = diffFiles.map((f) => f.path);
        const id = typeof turnId === "string" ? `${turnId}:diff` : "workspace:diff";
        rows.delete(id);
        if (changes.length)
          rows.set(id, {
            id,
            kind: "step",
            eventKind: "diff",
            text: `${typeof turnId === "string" ? "本轮变更" : "工作区变更"} · ${changes.length} 个文件 · +${totalAdditions} −${totalDeletions}`,
            status: "success",
            changes,
            diffFiles,
            ...(Number.isFinite(timestamp) ? { timestamp } : {}),
            // Harness events hash the raw turn patch. Only Git events carry a
            // workspace summary version that can be reopened through the client.
            ...(typeof turnId !== "string" && { diffHash }),
          });
        break;
      }
      case "session.user_message": {
        if (turnId !== undefined && queuedTurnIds.has(turnId) && !startedTurnIds.has(turnId)) {
          break;
        }
        const rowAttachments = displayMessageFiles(frame.payload.attachments, frame.seq);
        const labels = rowAttachments.map((file) => file.filename);
        const editedPrompt = turnId !== undefined ? updatedQueuedPrompts.get(turnId) : undefined;
        const rawBody = editedPrompt ?? (typeof text === "string" ? text : "");
        add(
          String(frame.seq),
          "user",
          [rawBody, ...labels].filter(Boolean).join("\n"),
          rawBody.trim() ? frame.seq : undefined,
          undefined,
          undefined,
          undefined,
          {
            anchor,
            body: rawBody,
            ...(rowAttachments.length ? { attachments: rowAttachments } : {}),
          },
        );
        const message = rows.get(String(frame.seq));
        // The event can reach the transcript before the send request resolves.
        if (typeof frame.payload.clientActionId === "string") {
          deliveredActionIds.add(frame.payload.clientActionId);
        }
        if (message && pending && frame.payload.clientActionId === pending.clientActionId) {
          pendingRendered = true;
        }
        if (message && frame.payload.steered === true) message.steered = true;
        break;
      }
      case "session.assistant_message": {
        const refs = Array.isArray(frame.payload.imageRefs) ? frame.payload.imageRefs : [];
        const attachments = displayMessageFiles(frame.payload.attachments, frame.seq).map(
          (file) => ({
            ...file,
            offsets: refs.flatMap((ref) =>
              ref &&
              typeof ref === "object" &&
              !Array.isArray(ref) &&
              ref.attachmentId === file.id &&
              typeof ref.offset === "number"
                ? [ref.offset]
                : [],
            ),
          }),
        );
        const started = turnStart.get(turnId);
        const computed =
          turnDuration.get(turnId) ??
          (started !== undefined && timestamp !== undefined && timestamp > started
            ? timestamp - started
            : undefined);
        add(
          frame.payload.itemId ? `${turnId}:reply:${frame.payload.itemId}` : `${turnId}:reply`,
          "assistant",
          text,
          typeof text === "string" && text.trim() ? frame.seq : undefined,
          frame.seq === 0 ? "running" : undefined,
          undefined,
          computed,
          { anchor, ...(attachments.length ? { attachments } : {}) },
        );
        break;
      }
      case "session.plan.updated": {
        // Older offline caches omitted plan payloads.
        const parsed = sessionPlanUpdatedPayloadSchema.safeParse(frame.payload);
        if (!parsed.success) break;
        const plan = parsed.data;
        if (!plan.steps.length && plan.explanation?.trim()) {
          add(
            `${turnId}:plan:${plan.itemId ?? "plan"}`,
            "step",
            plan.explanation,
            undefined,
            "success",
            "计划",
            undefined,
            { toolKind: "plan" },
          );
          break;
        }
        const body = [
          plan.explanation,
          ...plan.steps.map((s) => `${planStatusLabels[s.status]} · ${s.step}`),
        ]
          .filter(Boolean)
          .join("\n");
        const done = completedStepCount(plan.steps);
        const title = plan.steps.length
          ? `更新任务进度 · ${done}/${plan.steps.length}`
          : "清空任务进度";
        add(
          `${turnId}:plan:${frame.seq}`,
          "step",
          body || "任务清单已清空",
          frame.seq,
          "success",
          title,
          undefined,
          { toolKind: "plan" },
        );
        break;
      }
      case "session.context_compaction": {
        const parsed = sessionContextCompactionPayloadSchema.safeParse(frame.payload);
        if (!parsed.success) break;
        const compaction = parsed.data;
        const validTs = Number.isFinite(timestamp) ? timestamp : undefined;
        const id = compaction.itemId;
        const prev = rows.get(id);
        const startedAtMs = prev?.startedAtMs ?? prev?.timestamp ?? validTs;
        const isTerminal = compaction.status !== "running";
        const completedAtMs = isTerminal ? (validTs ?? prev?.completedAtMs) : undefined;
        const endKind = turnEndKind.get(turnId);
        const cutOffByStop =
          compaction.status === "running" && (endKind === "cancelled" || endKind === "interrupted");
        const effectiveStatus = cutOffByStop ? "interrupted" : compaction.status;
        rows.set(id, {
          id,
          kind: "step",
          eventKind: "context_compaction",
          text:
            effectiveStatus === "running"
              ? "正在压缩上下文"
              : effectiveStatus === "failed"
                ? "上下文压缩失败"
                : effectiveStatus === "interrupted"
                  ? "上下文压缩已中断"
                  : compaction.inferred
                    ? "上下文可能已自动压缩"
                    : "已压缩上下文",
          status:
            effectiveStatus === "running"
              ? "running"
              : effectiveStatus === "failed"
                ? "failed"
                : "success",
          ...(startedAtMs !== undefined ? { startedAtMs, timestamp: startedAtMs } : {}),
          ...(completedAtMs !== undefined ? { completedAtMs } : {}),
          compaction: {
            status: effectiveStatus,
            ...(compaction.trigger !== undefined ? { trigger: compaction.trigger } : {}),
            ...(compaction.beforeTokens !== undefined
              ? { beforeTokens: compaction.beforeTokens }
              : {}),
            ...(compaction.afterTokens !== undefined
              ? { afterTokens: compaction.afterTokens }
              : {}),
            ...(compaction.errorMessage !== undefined
              ? { errorMessage: compaction.errorMessage }
              : {}),
          },
        });
        break;
      }
      case "session.thinking": {
        const started = turnStart.get(turnId);
        const validTs = Number.isFinite(timestamp) ? timestamp : undefined;
        const computed =
          started !== undefined && validTs !== undefined && validTs >= started
            ? validTs - started
            : undefined;
        add(
          frame.payload.itemId
            ? `${turnId}:thinking:${frame.payload.itemId}`
            : `${turnId}:thinking`,
          "step",
          text,
          undefined,
          turnState.get(turnId) ?? "running",
          "思考过程",
          computed,
          {
            anchor,
            ...(started !== undefined ? { startedAtMs: started } : {}),
            ...(validTs !== undefined ? { completedAtMs: validTs } : {}),
          },
        );
        break;
      }
      case "session.tool_call":
      case "session.tool_call.updated":
        step(turnId, frame.draftTool ?? toolCall, frame.seq);
        break;
      case "session.runtime_request.resolved": {
        const request = frame.payload.request;
        if (!request || typeof request !== "object" || Array.isArray(request)) break;
        const {
          requestId,
          kind,
          status,
          decision,
          title: reqTitle,
          toolCall: reqTool,
        } = request as Record<string, unknown>;
        const toolCallId =
          reqTool &&
          typeof reqTool === "object" &&
          !Array.isArray(reqTool) &&
          typeof (reqTool as Record<string, unknown>).toolCallId === "string"
            ? ((reqTool as Record<string, unknown>).toolCallId as string)
            : undefined;
        const resolvedKind = kind === "permission" || kind === "elicitation" ? kind : undefined;
        const resolvedStatus = status === "resolved" || status === "cancelled" ? status : undefined;
        const question =
          kind === "elicitation" ? runtimeRequestSchema.safeParse(request).data : undefined;
        const detail = question && questionHistory(question);
        const resolution: LocalView["rows"][number]["requestResolution"] =
          typeof requestId === "string" && resolvedKind && resolvedStatus
            ? {
                requestId,
                kind: resolvedKind,
                ...(detail ? { detail } : {}),
                status: resolvedStatus,
                ...(isDecision(decision) ? { decision } : {}),
                ...(typeof reqTitle === "string" ? { title: requestTitle(reqTitle) } : {}),
                ...(toolCallId ? { toolCallId } : {}),
              }
            : undefined;
        if (status === "cancelled") {
          if (kind === "permission")
            add(
              String(frame.seq),
              "step",
              "权限请求已取消",
              undefined,
              undefined,
              undefined,
              undefined,
              {
                eventKind: "request_resolved",
                ...(resolution ? { requestResolution: resolution } : {}),
              },
            );
          if (kind === "elicitation")
            add(
              String(frame.seq),
              "step",
              "补充提问已取消",
              undefined,
              undefined,
              undefined,
              undefined,
              {
                eventKind: "request_resolved",
                ...(resolution ? { requestResolution: resolution } : {}),
              },
            );
        } else if (status === "resolved" && isDecision(decision)) {
          if (kind === "permission")
            add(
              String(frame.seq),
              "step",
              `权限请求 · ${decisionLabels[decision]}`,
              undefined,
              undefined,
              undefined,
              undefined,
              {
                eventKind: "request_resolved",
                ...(resolution ? { requestResolution: resolution } : {}),
              },
            );
          if (kind === "elicitation")
            add(
              String(frame.seq),
              "step",
              decision === "decline" ? "补充提问已拒绝" : "补充提问已回答",
              undefined,
              undefined,
              undefined,
              undefined,
              {
                eventKind: "request_resolved",
                ...(resolution ? { requestResolution: resolution } : {}),
              },
            );
        }
        break;
      }
      case "session.turn.completed":
        if (frame.payload.fastModeUnavailable === true)
          add(String(frame.seq), "step", "快速模式不可用，已恢复标准速度。");
        break;
      case "session.turn.failed": {
        const errPayload = frame.payload.error;
        const errMsg =
          typeof frame.payload.errorMessage === "string" && frame.payload.errorMessage.trim()
            ? frame.payload.errorMessage
            : typeof errPayload === "string"
              ? errPayload
              : errPayload &&
                  typeof errPayload === "object" &&
                  !Array.isArray(errPayload) &&
                  typeof (errPayload as Record<string, unknown>).message === "string"
                ? ((errPayload as Record<string, unknown>).message as string)
                : typeof frame.payload.message === "string"
                  ? frame.payload.message
                  : undefined;
        add(String(frame.seq), "step", "本次执行失败", undefined, undefined, undefined, undefined, {
          eventKind: "turn_failed",
          ...(errMsg ? { errorMessage: errMsg } : {}),
        });
        break;
      }
      case "session.turn.interrupted": {
        const errMsg =
          typeof frame.payload.errorMessage === "string" && frame.payload.errorMessage.trim()
            ? frame.payload.errorMessage
            : undefined;
        add(
          String(frame.seq),
          "step",
          "本次执行已中断",
          undefined,
          undefined,
          undefined,
          undefined,
          {
            eventKind: "turn_interrupted",
            ...(errMsg ? { errorMessage: errMsg } : {}),
          },
        );
        break;
      }
      case "session.turn.cancelled":
        if (turnId !== undefined && queuedTurnIds.has(turnId) && !startedTurnIds.has(turnId)) {
          break;
        }
        add(
          String(frame.seq),
          "step",
          "本次执行已停止",
          undefined,
          undefined,
          undefined,
          undefined,
          {
            eventKind: "turn_cancelled",
          },
        );
        break;
    }
  }
  timestamp = undefined;
  if (draft && !draft.messages) {
    add(`${draft.turnId}:thinking`, "step", draft.thinking, undefined, "running", "思考过程");
    for (const call of draft.toolCalls) step(draft.turnId, call);
    for (const part of order) add(part.id, "assistant", part.text, undefined, "running");
  }
  function addPendingUserRow(
    id: string,
    item: NonNullable<LocalSnapshot["pending"]> & { steered?: boolean },
    pastePrefix: string,
  ) {
    const itemTimestamp = Date.parse(item.createdAt);
    timestamp = Number.isFinite(itemTimestamp) ? itemTimestamp : undefined;
    const itemAttachments: { id: string; filename: string }[] = [
      ...(item.attachments?.map((file) => ({ id: file.id, filename: file.filename })) ?? []),
      ...(item.pastedTexts?.map((_, index) => ({
        id: `${pastePrefix}-${index + 1}`,
        filename: `粘贴的文本-${index + 1}.txt`,
      })) ?? []),
    ];
    const labels = item.attachments?.map((file) => file.filename) ?? [];
    if (item.pastedTexts?.length) labels.push("粘贴的文本.txt");
    const quotes = item.references?.map((r) => r.text.replace(/^/gm, "> ")) ?? [];
    const itemBody = [...quotes, item.input.prompt].filter(Boolean).join("\n");
    add(
      id,
      "user",
      [...quotes, item.input.prompt, ...labels].filter(Boolean).join("\n") || "附件",
      undefined,
      undefined,
      undefined,
      undefined,
      {
        body: itemBody,
        ...(itemAttachments.length ? { attachments: itemAttachments } : {}),
        ...(item.steered ? { steered: true } : {}),
      },
    );
  }
  if (confirmedPrompts?.length) {
    for (const item of confirmedPrompts) {
      if (deliveredActionIds.has(item.clientActionId)) continue;
      addPendingUserRow(
        `confirmed:${item.clientActionId}`,
        item,
        `confirmed-paste-${item.clientActionId}`,
      );
    }
    timestamp = undefined;
  }
  if (pending && !pendingRendered) {
    addPendingUserRow("pending", pending, "pending-paste");
    timestamp = undefined;
  }
  // Only rearrange slots in the active draft. A formal reply follows the
  // durable event sequence, including after reopening the same session.
  if (!draft || draft.messages) return [...rows.values()];
  const streamed = new Set(order.map(({ id }) => id).filter((id) => rows.has(id)));
  const ids = streamed.values();
  return [...rows.values()].map((row) => {
    if (!streamed.has(row.id)) return row;
    const slot = ids.next();
    return slot.done ? row : (rows.get(slot.value) ?? row);
  });
}

function displayAttachments(files: LocalDraft["attachments"], client?: LocalClient) {
  return files?.map(({ id, filename, sizeBytes }) => {
    const inlineToken = client?.attachmentChip(id);
    return { id, filename, sizeBytes, ...(inlineToken ? { inlineToken } : {}) };
  });
}

function operationLabel(kind: unknown) {
  return kind === "permission" ? "权限请求" : kind === "elicitation" ? "补充提问" : "此操作";
}
function resolvedNotice(kind: unknown, cancelled: boolean) {
  const label = operationLabel(kind);
  return cancelled ? `${label}已取消。` : `${label}已在另一台设备处理。`;
}
function recordedDecision(state: LocalSnapshot, answer: Extract<Intent, { kind: "answer" }>) {
  for (const frame of state.events) {
    if (
      frame.event !== "session.runtime_request.resolved" ||
      frame.channel !== `session:${answer.sessionId}`
    )
      continue;
    const request = frame.payload.request;
    if (
      request &&
      typeof request === "object" &&
      !Array.isArray(request) &&
      request.sessionId === answer.sessionId &&
      request.turnId === answer.turnId &&
      request.requestId === answer.requestId &&
      (request.status === "cancelled" || request.status === "resolved")
    )
      return resolvedNotice(request.kind, request.status === "cancelled");
  }
}

function options(draft?: LocalDraft) {
  return {
    ...(draft?.runtimeMode ? { runtimeMode: draft.runtimeMode } : {}),
    ...(draft?.thinkingLevel ? { thinkingLevel: draft.thinkingLevel } : {}),
    ...(draft?.interactionMode ? { interactionMode: draft.interactionMode } : {}),
  };
}
function creationOptions(draft?: LocalDraft) {
  return {
    ...options(draft),
    ...(draft?.contextWindow ? { contextWindow: draft.contextWindow } : {}),
    ...(draft?.fastMode ? { fastMode: true } : {}),
    ...(draft?.title ? { title: draft.title } : {}),
    ...(draft?.worktreeId ? { worktreeId: draft.worktreeId } : {}),
    ...(draft?.createWorktree ? { createWorktree: draft.createWorktree } : {}),
  };
}
function matches<T>(expected: readonly T[] = [], actual: readonly T[] = []) {
  return expected.length === actual.length && expected.every((value, i) => value === actual[i]);
}
function checkedSelection(
  state: LocalSnapshot,
  input: FirstMessage | Extract<Intent, { kind: "prompt" }>,
) {
  const draft = state.composer;
  if (
    !state.composerTarget ||
    ("sessionId" in input
      ? input.sessionId !== state.composerTarget.sessionId
      : input.projectId !== state.composerTarget.projectId || !!state.composerTarget.sessionId) ||
    !matches(
      input.attachmentIds,
      draft?.attachments?.map((a) => a.id),
    ) ||
    !matches(
      "referenceSeqs" in input ? input.referenceSeqs : undefined,
      draft?.references?.map((r) => r.seq),
    ) ||
    (draft?.pastedTexts?.length && !matches(input.pastedTexts, draft.pastedTexts))
  )
    throw Error("selection_changed");
  return draft;
}

function targetStamp(state: LocalSnapshot) {
  return JSON.stringify([
    state.machineId,
    state.connected,
    state.project?.rootPath,
    state.composerTarget,
    state.session?.sessionId,
  ]);
}

function composerTarget(state: LocalSnapshot, intent: ComposerAction) {
  const target = state.composerTarget;
  if (
    !target ||
    target.projectId !== intent.projectId ||
    target.sessionId !== intent.sessionId ||
    !state.projects.some(
      (p) =>
        p.projectId === target.projectId &&
        p.rootPath === state.project?.rootPath &&
        p.machineId === state.machineId,
    )
  )
    throw Error("wrong_draft");
  return target;
}

type WorkspaceOptionsData = NonNullable<LocalView["workspaceOptions"]>;

export interface LocalDesktopCache {
  catalog?: Catalog | undefined;
  saveCatalog?: (catalog: Catalog) => void;
  workspaceOptions: Map<string, WorkspaceOptionsData>;
}

export class LocalDesktop {
  private generation = 0;
  private revision = 0;
  private readonly cache: LocalDesktopCache;
  private readonly workspaceOptionsMap: Map<string, WorkspaceOptionsData>;
  private readonly workspaceOptionsLoading = new Set<string>();
  private readonly workspaceOptionsErrors = new Set<string>();
  private readonly workspaceOptionsInflight = new Map<string, Promise<void>>();
  private handoffPreview: LocalView["handoffPreview"];
  private catalog: Catalog = [];
  private catalogStatus: "loading" | "ready" | "failed" = "loading";
  private catalogRequest = 0;
  private directConnection: LocalConnection | undefined;
  private busy: Intent | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly unsubscribe: () => void;
  private readonly client: LocalClient;
  private readonly sideHarness: string | undefined;
  private readonly services: Services;
  private readonly publish: (view: View) => void;
  constructor(
    client: LocalClient,
    services: Services,
    publish: (view: View) => void,
    cache?: LocalDesktopCache,
    sideHarness?: string,
  ) {
    this.sideHarness = sideHarness;
    this.client = client;
    this.services = services;
    this.publish = publish;
    this.cache = cache ?? { workspaceOptions: new Map() };
    this.catalog = this.cache.catalog ?? [];
    if (this.cache.catalog) this.catalogStatus = "ready";
    this.workspaceOptionsMap = this.cache.workspaceOptions;
    let lastSeq: number | undefined;
    let target = targetStamp(client.snapshot());
    this.unsubscribe = client.subscribe((snapshot) => {
      if (!snapshot.connected || snapshot.detail !== "ready") this.childReaders.clear();
      const next = targetStamp(snapshot);
      if (next !== target) {
        target = next;
        this.generation++;
      }
      const seq = snapshot.events.at(-1)?.seq;
      if (snapshot.connected && snapshot.detail === "ready" && snapshot.draft && seq === lastSeq) {
        this.timer ??= setTimeout(() => {
          this.timer = undefined;
          this.publish(this.view());
        }, 16);
      } else {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.publish(this.view(snapshot));
      }
      lastSeq = seq;
    });
  }
  private readonly draftThumbnail = new DraftThumbnail();
  close() {
    this.draftThumbnail.clear();
    this.generation++;
    this.directConnection = undefined;
    this.client.invalidateUploads();
    this.unsubscribe();
    clearTimeout(this.timer);
  }
  async side(
    sessionId: string,
    draftId: string,
    storage: Parameters<LocalClient["openSideChat"]>[2],
    publish: (v: View) => void,
  ) {
    if (this.client.snapshot().session?.sessionId !== sessionId) throw Error();
    const harnessId = this.client.snapshot().session?.harnessId;
    const lease = await this.client.openSideChat(sessionId, draftId, storage);
    const desktop = new LocalDesktop(lease.client, this.services, publish, this.cache, harnessId);
    if (!this.cache.catalog) void desktop.loadCatalog().catch(() => {});
    return {
      desktop,
      release: () => {
        desktop.close();
        lease.release();
      },
    };
  }
  ownsSide(sessionId: string) {
    const { session, machineId, sessions } = this.client.snapshot();
    return (
      !!session &&
      sessions.some(
        (s) =>
          s.machineId === machineId &&
          s.sessionId === sessionId &&
          s.sideChat?.parentSessionId === session.sessionId,
      )
    );
  }
  private childReaders = new Map<string, ReturnType<LocalClient["subagents"]>>();
  async subagents(sessionId: string, threadId?: string) {
    const { machineId, session } = this.client.snapshot();
    if (!session) throw Error("wrong_session");
    const key = JSON.stringify([machineId, session.sessionId, sessionId]);
    const reader =
      this.childReaders.get(key) ?? this.client.subagents(session.sessionId, sessionId);
    this.childReaders.delete(key);
    this.childReaders.set(key, reader);
    if (this.childReaders.size > 8)
      this.childReaders.delete(this.childReaders.keys().next().value ?? "");
    try {
      return await (threadId ? reader.detail(threadId) : reader.list());
    } catch (error) {
      if (this.childReaders.get(key) === reader) this.childReaders.delete(key);
      throw error;
    }
  }
  private optionsKey(projectId: string, path: string) {
    return `${projectId}\0${path}`;
  }
  async loadWorkspaceOptions(projectId: string) {
    const state = this.client.snapshot();
    if (!state.connected || state.project?.projectId !== projectId) return;
    const projectPath = state.project.rootPath;
    const key = this.optionsKey(projectId, projectPath);
    const existing = this.workspaceOptionsInflight.get(key);
    if (existing) return existing;
    const task = (async () => {
      this.workspaceOptionsLoading.add(key);
      this.workspaceOptionsErrors.delete(key);
      if (!this.workspaceOptionsMap.has(key)) {
        this.publish(this.view());
      }
      try {
        const [{ branches, worktrees }] = await Promise.all([
          this.client.requestWorkspaceOptions(projectId),
          this.client.requestMachineConfig().catch(() => undefined),
        ]);
        const latest = this.client.snapshot();
        if (!latest.connected) return;
        const nextOptions: WorkspaceOptionsData = {
          projectId,
          path: projectPath,
          git: branches.isGitRepository,
          isLinkedWorktree: branches.isLinkedWorktree,
          currentBranch: branches.currentBranch,
          localBranches: branches.branches.filter((b) => !b.isRemote).map((b) => b.name),
          branches: branches.branches.map(({ name }) => name),
          checkouts: branches.branches.flatMap((b) =>
            b.worktreePath ? [{ branch: b.name, path: b.worktreePath }] : [],
          ),
          worktrees: worktrees.map(({ worktreeId, branch, path }) => ({
            id: worktreeId,
            branch: branches.branches.find((b) => b.worktreePath === path)?.name ?? branch,
            path,
          })),
        };
        this.workspaceOptionsMap.set(key, nextOptions);
        this.workspaceOptionsLoading.delete(key);
        this.workspaceOptionsErrors.delete(key);
        if (latest.project?.projectId === projectId && latest.project.rootPath === projectPath) {
          this.publish(this.view());
        }
      } catch (error) {
        this.workspaceOptionsLoading.delete(key);
        if (!this.workspaceOptionsMap.has(key)) {
          this.workspaceOptionsErrors.add(key);
        }
        const latest = this.client.snapshot();
        if (
          latest.connected &&
          latest.project?.projectId === projectId &&
          latest.project.rootPath === projectPath
        ) {
          this.publish(this.view());
        }
        throw error;
      }
    })().finally(() => {
      if (this.workspaceOptionsInflight.get(key) === task) {
        this.workspaceOptionsInflight.delete(key);
      }
    });
    this.workspaceOptionsInflight.set(key, task);
    return task;
  }
  get terminals(): LocalClient["terminals"] {
    return this.client.terminals;
  }
  workspaceDiff(sessionId: string) {
    return this.client.workspaceDiff(sessionId);
  }
  attachmentImage(sessionId: string, id: string, thumbnail: boolean, save = false) {
    return this.client.attachmentImage(sessionId, id, thumbnail, save);
  }
  devService(parentId: string, sessionId: string, url: string) {
    return this.client.devService(parentId, url, sessionId);
  }
  workspaceFiles(sessionId: string) {
    return this.client.workspaceFiles(sessionId);
  }
  async subscriptionUsage(input: import("./access.ts").UsageRequest) {
    return this.client.subscriptionUsage(input.sessionId, input.force, input.cacheOnly);
  }
  async complete(input: import("./access.ts").CompletionQuery) {
    const tool = this.catalog.find((h) => h.harnessId === input.harnessId && h.enabled);
    if (input.kind !== "file" && !tool) return [];
    return this.client.complete(input, tool?.capabilities.slashCommands);
  }
  async loadCatalog(refresh = false) {
    const request = ++this.catalogRequest;
    if (!this.catalog.length) {
      this.catalogStatus = "loading";
      this.publish(this.view());
    }
    try {
      const catalog = await this.client.requestCatalog(refresh);
      if (request !== this.catalogRequest) return;
      this.catalog = catalog;
      this.cache.catalog = catalog;
      this.cache.saveCatalog?.(catalog);
      this.catalogStatus = "ready";
    } catch (error) {
      if (request === this.catalogRequest) this.catalogStatus = "failed";
      throw error;
    } finally {
      if (request === this.catalogRequest) this.publish(this.view());
    }
  }
  async harnessAuth(input: HarnessAuthSettingsRequest): Promise<SettingsResult> {
    const conn = this.services.connection?.() ?? this.directConnection;
    if (!conn || !conn.connected) throw Error("offline");
    switch (input.action) {
      case "start": {
        const authStart = harnessAuthStartResultSchema.parse(
          await conn.request("harness.auth.start", { harnessId: input.harnessId }),
        );
        if (authStart.status === "completed") {
          await this.loadCatalog(true).catch(() => {});
        }
        return { authStart };
      }
      case "poll": {
        const authPoll = harnessAuthPollResultSchema.parse(
          await conn.request("harness.auth.poll", {
            harnessId: input.harnessId,
            loginId: input.loginId,
          }),
        );
        if (authPoll.status === "completed") {
          await this.loadCatalog(true).catch(() => {});
        }
        return { authPoll };
      }
      case "cancel": {
        const authCancel = harnessAuthCancelResultSchema.parse(
          await conn.request("harness.auth.cancel", {
            harnessId: input.harnessId,
            ...(input.loginId ? { loginId: input.loginId } : {}),
          }),
        );
        return { authCancel };
      }
      case "logout": {
        const authLogout = harnessAuthLogoutResultSchema.parse(
          await conn.request("harness.auth.logout", { harnessId: input.harnessId }),
        );
        await this.loadCatalog(true).catch(() => {});
        return { authLogout };
      }
    }
  }
  view(state = this.client.snapshot()): View {
    const harnesses = tools(this.catalog);
    const handoffBrief = state.session
      ? latestHandoffBrief(state.events, state.session.sessionId)
      : undefined;
    const activeOptionsKey =
      state.connected && state.project
        ? this.optionsKey(state.project.projectId, state.project.rootPath)
        : undefined;
    const activeOptions = activeOptionsKey
      ? this.workspaceOptionsMap.get(activeOptionsKey)
      : undefined;
    const workspaceOptionsStatus: LocalView["workspaceOptionsStatus"] = !activeOptionsKey
      ? undefined
      : activeOptions
        ? "ready"
        : this.workspaceOptionsLoading.has(activeOptionsKey)
          ? "loading"
          : this.workspaceOptionsErrors.has(activeOptionsKey)
            ? "error"
            : undefined;
    return {
      activeDraftId: this.client.activeDraftId,
      draftWorkspace: this.client.draftWorkspace,
      revision: ++this.revision,
      machineId: state.machineId,
      connected: state.connected,
      maxRuntimeMode: state.maxRuntimeMode,
      projects: state.projects.map((p) => ({ id: p.projectId, name: p.name, path: p.rootPath })),
      projectId: state.projects.find(
        (p) => p.projectId === state.project?.projectId && p.rootPath === state.project.rootPath,
      )?.projectId,
      harnesses,
      localHome: homedir(),
      catalogStatus: this.catalogStatus,
      workspaceOptions: activeOptions,
      ...(workspaceOptionsStatus ? { workspaceOptionsStatus } : {}),
      handoffPreview:
        state.connected &&
        this.handoffPreview &&
        this.handoffPreview.sourceSessionId === state.session?.sessionId
          ? this.handoffPreview
          : undefined,
      strategy:
        state.session &&
        (() => {
          const catalogHarness = harnesses.find((h) => h.id === state.session?.harnessId);
          const supportedRuntimeModes =
            state.session.capabilities.supportedRuntimeModes ??
            catalogHarness?.capabilities?.supportedRuntimeModes;
          const canSwitchRuntimeMode =
            state.session.capabilities.canSwitchRuntimeMode ??
            catalogHarness?.capabilities?.canSwitchRuntimeMode;
          return {
            harnessId: state.session.harnessId,
            model: state.session.model,
            contextWindow: state.session.contextWindow,
            fastMode: state.session.fastMode,
            thinkingLevel: state.session.thinkingLevel,
            runtimeMode: state.session.runtimeMode ?? "approval-required",
            levels: strategyLevels(state.session, catalogHarness),
            ...(state.session.sideChat &&
            (["codex", "claude"].includes(state.session.harnessId) ||
              (state.session.harnessId === "antigravity" &&
                state.session.capabilities.availableModes?.includes("plan")))
              ? { interactionMode: state.session.interactionMode ?? "default" }
              : {}),
            settled: state.session.status === "settled",
            capabilities: {
              compactContext:
                state.session.capabilities.compactContext ??
                catalogHarness?.capabilities?.compactContext,
              steerTurn: state.session.capabilities.steerTurn,
              planStream: state.session.capabilities.planStream,
              diffStream: state.session.capabilities.diffStream,
              ...(supportedRuntimeModes ? { supportedRuntimeModes } : {}),
              ...(canSwitchRuntimeMode !== undefined ? { canSwitchRuntimeMode } : {}),
            },
          };
        })(),
      sessionId: state.session?.sessionId,
      turnActive: !!state.session?.activeTurnId,
      queuedTurns: state.queuedTurns.map((turn) => ({
        turnId: turn.turnId,
        prompt: turn.prompt,
        ...(turn.attachments?.length
          ? {
              attachments: turn.attachments.map(({ attachmentId, filename, sizeBytes }) => ({
                id: attachmentId,
                filename,
                sizeBytes,
              })),
            }
          : {}),
        createdAt: turn.createdAt,
      })),
      session: state.session
        ? {
            title: state.session.title,
            cwd: state.session.cwd,
            harnessLoaded: state.session.harnessLoaded,
            ...(state.session.branch ? { branch: state.session.branch } : {}),
            ...(state.session.worktreeId ? { worktreeId: state.session.worktreeId } : {}),
            ...(state.session.handoffFromSessionId
              ? { handoffFromSessionId: state.session.handoffFromSessionId }
              : {}),
            ...(state.session.handoffSource ? { handoffSource: state.session.handoffSource } : {}),
            ...(handoffBrief ? { handoffBrief } : {}),
          }
        : undefined,
      plan: state.plan?.steps,
      generationSpeed: state.generationSpeed,
      tokenUsage: latestUsage(state),
      quotaRevision: state.events.findLast(
        (frame) => frame.event === "session.telemetry.updated" && frame.payload.quota,
      )?.seq,
      sessionEpoch: state.sessionEpoch,
      completedSeq: state.events.findLast((event) => event.event === "session.turn.completed")?.seq,
      rows: transcript(state),
      detail: state.detail,
      pendingCreations: state.pendingCreations,
      pending: !!state.pending,
      pendingId: state.pendingId,
      pendingSending: state.pendingSending,
      unsentId: state.pending?.unsent ? state.pending.clientActionId : undefined,
      ...(state.oldestSeq !== undefined ? { oldestSeq: state.oldestSeq } : {}),
      historyTruncated: state.historyTruncated,
      historyLoading: state.historyLoading,
      ...(state.historyError !== undefined ? { historyError: state.historyError } : {}),
      historyIncomplete: state.historyIncomplete,
      manualReturnId: state.manualReturnId,
      returnableId: state.returnableId,
      attachmentUploads: state.attachmentUploads,
      ...(state.importingAttachments ? { importingAttachments: state.importingAttachments } : {}),
      draftThumbnail: this.draftThumbnail.read(state.composer?.attachments, this.client, () =>
        this.publish(this.view()),
      ),
      composerTarget: state.composerTarget,
      composer: state.composer && {
        ...state.composer,
        attachments: displayAttachments(state.composer.attachments, this.client),
      },
      requests: state.runtimeRequests.map(card),
      stopTarget:
        state.session?.activeTurnId && state.session.capabilities.cancelTurn
          ? { sessionId: state.session.sessionId, turnId: state.session.activeTurnId }
          : undefined,
      failed: state.failed && {
        id: state.failed.clientActionId,
        attachments: displayAttachments(state.failed.attachments),
        references: state.failed.references,
        created: Boolean(state.failed.sessionId),
        unconfirmed: state.failed.unconfirmed,
        errorMessage: describeCodingSendFailure(state.failed.errorCode),
        prompt: state.failed.input.prompt,
        ...(state.failed.input.harnessId ? { harnessId: state.failed.input.harnessId } : {}),
        ...(state.failed.input.model ? { model: state.failed.input.model } : {}),
        pastedTexts: state.failed.pastedTexts,
      },
    };
  }
  private async connect() {
    if (!this.services.connect) throw Error();
    const connection = await this.services.connect();
    try {
      const { catalog, epochId } = harnessCatalogGetResultSchema.parse(
        await connection.request("harness.catalog.get", {}),
      );
      if (epochId !== connection.epochId) throw Error();
      this.catalog = catalog.harnesses;
      this.catalogStatus = "ready";
      this.directConnection = connection;
      connection.onClose(() => {
        if (this.directConnection === connection) this.directConnection = undefined;
      });
      await this.client.connect(connection);
    } catch (error) {
      connection.close();
      throw error;
    }
  }
  private async send(input: FirstMessage) {
    const draft = checkedSelection(this.client.snapshot(), input);
    if (this.sideHarness) {
      if (input.harnessId !== this.sideHarness) throw Error("wrong_session");
      await this.client.createSession(
        {
          prompt: input.prompt,
          ...options(draft),
          model: draft?.model,
          contextWindow: draft?.contextWindow,
          fastMode: draft?.fastMode,
        },
        input.pastedTexts,
      );
      return;
    }
    const tool = this.catalog.find((entry) => entry.harnessId === input.harnessId);
    if (
      !tool?.enabled ||
      tool.status !== "ready" ||
      input.projectId !== this.client.snapshot().project?.projectId ||
      (input.model && !tool.models.some((model) => model.id === input.model))
    )
      throw Error();
    if (draft?.thinkingLevel) {
      const selected = tools([tool])[0];
      const model = selected?.models.find((m) => m.id === (input.model ?? selected.defaultModel));
      if (!model?.levels?.some((level) => level.value === draft.thinkingLevel))
        throw Error("invalid_strategy");
    }
    if (draft?.worktreeId) {
      const options = await this.client.requestWorkspaceOptions(input.projectId);
      if (!options.worktrees.some((w) => w.worktreeId === draft.worktreeId))
        throw Error("invalid_worktree");
      if (this.client.snapshot().composerTarget?.projectId !== input.projectId)
        throw Error("wrong_draft");
    }
    const resolution = resolveRuntimeModeForHarness(
      draft?.runtimeMode,
      this.client.snapshot().maxRuntimeMode,
      {
        harnessId: tool.harnessId,
        supportedRuntimeModes: tool.capabilities.supportedRuntimeModes,
        canSwitchRuntimeMode: tool.capabilities.canSwitchRuntimeMode,
      },
    );
    if (!resolution.mode) {
      throw Error("cursor_ceiling_below_auto");
    }
    if (this.client.connected) {
      const { done } = await this.client.startCreateSession(
        {
          prompt: input.prompt,
          harnessId: tool.harnessId,
          ...creationOptions(draft),
          runtimeMode: resolution.mode,
          ...(input.model ? { model: input.model } : {}),
        },
        input.pastedTexts,
      );
      void done.then(
        () => {
          if (draft?.contextWindow) void this.loadCatalog().catch(() => {});
        },
        () => {},
      );
    } else {
      this.client.queueCreation(
        {
          prompt: input.prompt,
          harnessId: tool.harnessId,
          ...creationOptions(draft),
          runtimeMode: resolution.mode,
          ...(input.model ? { model: input.model } : {}),
        },
        input.pastedTexts,
      );
    }
  }
  private async attach(
    intent: ComposerAction & { kind: "attachFile" | "pasteAttachment" },
    dropped?: readonly string[],
  ): Promise<View> {
    const generation = this.generation;
    const current = () => generation === this.generation;
    try {
      composerTarget(this.client.snapshot(), intent);
      const attachment =
        dropped === undefined
          ? await this.services.attachment?.(intent.kind, current)
          : { paths: dropped };
      if (!attachment || !current()) return this.view();
      const snapshot = this.client.snapshot();
      const target = composerTarget(snapshot, intent);
      if ("paths" in attachment) {
        if (!attachment.paths.length || attachment.paths.some((path) => !path))
          throw Error("invalid_attachment");
        const entries = [...new Set(attachment.paths)].map((path) => {
          if (isDirectoryPath(path)) {
            return { inlineToken: formatLocalPathToken(path, snapshot.project?.rootPath, true) };
          }
          return {
            path,
            inlineToken: this.services.localPaths
              ? formatLocalPathToken(path, snapshot.project?.rootPath, false)
              : undefined,
          };
        });
        await this.client.stageAttachments(target, entries);
      } else {
        this.client.attachBytes(target, attachment);
      }
      return this.view();
    } catch (error) {
      if (!current()) return this.view();
      const fallback =
        intent.kind === "pasteAttachment"
          ? "无法粘贴，请复制图片或文件后重试。"
          : "无法添加附件，请检查文件和访问权限后重试。";
      return { ...this.view(), error: attachmentError(error) ?? fallback };
    }
  }
  async run(intent: Intent, dropped?: readonly string[]): Promise<View> {
    if (intent.kind === "read") return this.view();
    if (intent.kind === "loadOlderHistory") {
      await this.client.loadOlderHistory();
      return this.view();
    }
    if (intent.kind === "workspaceOptions") {
      try {
        await this.loadWorkspaceOptions(intent.projectId);
      } catch {
        // Keep existing branch/worktree options intact on transient refresh failure.
      }
      return this.view();
    }
    if (intent.kind !== "draft" && intent.kind !== "pasteAttachment") this.generation++;
    if (intent.kind === "attachFile" || intent.kind === "pasteAttachment")
      return this.attach(intent, dropped);
    let previous = this.busy;
    if (
      previous &&
      ((intent.kind !== "select" && intent.kind !== "draft") ||
        !this.client.snapshot().pending ||
        (previous.kind === "prompt" &&
          intent.kind === "draft" &&
          intent.sessionId === previous.sessionId))
    )
      return { ...this.view(), error: "操作进行中，请稍后重试" };
    const answering =
      intent.kind === "answer"
        ? this.client
            .snapshot()
            .runtimeRequests.find(
              (r) =>
                r.requestId === intent.requestId &&
                r.turnId === intent.turnId &&
                r.sessionId === intent.sessionId,
            )
        : undefined;
    if (intent.kind === "answer" && !answering) {
      const state = this.client.snapshot();
      return {
        ...this.view(state),
        error: recordedDecision(state, intent) ?? "此操作已失效，请刷新会话。",
      };
    }
    if (answering && card(answering).kind === "unsupported")
      return { ...this.view(), error: "当前版本暂不支持此操作。" };
    // SessionStrategies serializes writes per session. Let subsequent changes
    // and sends reach that queue instead of taking the desktop-wide lock.
    let strategyTitle: string | undefined;
    if (intent.kind !== "strategy") this.busy = intent;
    try {
      switch (intent.kind) {
        case "enable": {
          const result = this.services.enable?.();
          if (result === "cancelled") return this.view();
          if (result === "requiresApproval")
            return { ...this.view(), error: "请在系统设置中允许 Koto 在后台运行，再连接本机" };
          if (result !== "enabled")
            return { ...this.view(), error: "无法启用本机后台服务，请检查安装位置和已有服务状态" };
          await this.connect();
          break;
        }
        case "connect":
          await this.connect();
          break;
        case "pick": {
          if (!this.client.snapshot().connected) throw Error();
          const root = await this.services.pick();
          if (root) {
            const project = await this.client.registerProject(root);
            await this.loadWorkspaceOptions(project.projectId).catch(() => {});
          }
          break;
        }
        case "reviewCreation":
          this.client.reviewCreation(intent.projectId, intent.actionId);
          break;
        case "newSession":
          this.client.startSession(intent.projectId);
          void this.loadWorkspaceOptions(intent.projectId).catch(() => {});
          break;
        case "checkoutBranch":
          if (this.client.snapshot().session?.projectId !== intent.projectId)
            throw Error("wrong_session");
          await this.client.checkoutBranch(intent.sessionId, intent.branch);
          await this.loadWorkspaceOptions(intent.projectId);
          break;
        case "editFailed": {
          const state = this.client.snapshot();
          if (
            state.project?.projectId !== intent.projectId ||
            (intent.sessionId && state.session?.sessionId !== intent.sessionId)
          )
            throw Error("wrong_draft");
          this.client.editFailed(intent.failedId);
          break;
        }
        case "settleSession":
        case "reopenSession": {
          const state = this.client.snapshot();
          const matchesActive =
            state.session?.projectId === intent.projectId &&
            state.session?.sessionId === intent.sessionId;
          const matchesListed = state.sessions.some(
            (s) => s.projectId === intent.projectId && s.sessionId === intent.sessionId,
          );
          if (!matchesActive && !matchesListed) throw Error("wrong_session");
          await this.client[intent.kind](intent.sessionId);
          break;
        }
        case "renameSession":
        case "deleteSession": {
          const state = this.client.snapshot();
          const matchesActive =
            state.session?.projectId === intent.projectId &&
            state.session?.sessionId === intent.sessionId;
          const matchesListed = state.sessions.some(
            (s) => s.projectId === intent.projectId && s.sessionId === intent.sessionId,
          );
          if (!matchesActive && !matchesListed) throw Error("wrong_session");
          if (intent.kind === "renameSession") {
            await this.client.renameSession(intent.sessionId, intent.title);
          } else {
            const result = await this.client.deleteSession(intent.sessionId, {
              confirmed: intent.confirmed,
              ...(intent.confirmedWorktreeId
                ? { confirmedWorktreeId: intent.confirmedWorktreeId }
                : {}),
            });
            if (intent.confirmedWorktreeId && !result.worktreeRemoved)
              return { ...this.view(), notice: "会话已删除，Worktree 已保留。" };
          }
          break;
        }
        case "strategy": {
          const state = this.client.snapshot();
          if (
            !state.session ||
            state.session.projectId !== intent.projectId ||
            state.session.sessionId !== intent.sessionId
          )
            throw Error("wrong_session");
          const tool = tools(this.catalog).find((t) => t.id === state.session?.harnessId);
          if (
            intent.runtimeMode !== undefined &&
            intent.runtimeMode !== state.session.runtimeMode &&
            !canSwitchRuntimeModeForHarness({
              harnessId: state.session.harnessId,
              canSwitchRuntimeMode:
                state.session.capabilities.canSwitchRuntimeMode ??
                tool?.capabilities?.canSwitchRuntimeMode,
            })
          ) {
            throw Error("runtime_mode_locked");
          }
          if (intent.interactionMode && !state.session.sideChat) throw Error("invalid_strategy");
          const needsModelValidation =
            intent.model !== undefined || intent.thinkingLevel !== undefined || !!intent.fastMode;
          const model = tool?.models.find(
            (m) => m.id === (intent.model ?? state.session?.model ?? tool.defaultModel),
          );
          if (
            needsModelValidation &&
            (!tool ||
              tool.unavailable ||
              (intent.fastMode && !model?.supportsFastMode) ||
              (intent.model && !model) ||
              (intent.thinkingLevel &&
                !strategyLevels(state.session, tool, intent.model).some(
                  (level) => level.value === intent.thinkingLevel,
                )))
          )
            throw Error("invalid_strategy");
          const { kind: _, projectId: __, ...patch } = intent;
          strategyTitle = state.session.title;
          await this.client.updateStrategy(patch);
          if (intent.contextWindow) void this.loadCatalog().catch(() => {});
          break;
        }
        case "returnToDraft":
          await this.client.returnToDraft(intent.projectId, intent.pendingId);
          break;
        case "select":
          this.client.selectProject(intent.projectId);
          // A switch detaches any outstanding send for the previous project.
          previous = undefined;
          break;
        case "draft": {
          const { kind: _, ...draft } = intent;
          this.client.saveDraft({
            ...(draft.runtimeMode ? {} : creationOptions(this.client.snapshot().composer)),
            ...draft,
          });
          break;
        }
        case "retryAttachment":
        case "removeAttachment":
          this.client[intent.kind](
            composerTarget(this.client.snapshot(), intent),
            intent.attachmentId,
          );
          break;
        case "quoteMessage":
        case "removeReference":
          this.client[intent.kind](composerTarget(this.client.snapshot(), intent), intent.seq);
          break;
        case "retryFailed":
        case "discardFailed": {
          const state = this.client.snapshot();
          composerTarget(state, intent);
          if (state.failed?.clientActionId !== intent.failedId) throw Error("wrong_failed_target");
          if (intent.kind === "retryFailed") {
            if (!state.session && !state.failed.sessionId) {
              const { done } = await this.client.startRetryFailed(intent.failedId);
              void done.catch(() => {});
            } else {
              await this.client.retryFailed(intent.failedId);
            }
          } else this.client.discardFailed(intent.failedId);
          break;
        }
        case "compact": {
          const { session } = this.client.snapshot();
          if (session?.sessionId !== intent.sessionId || session.projectId !== intent.projectId)
            throw Error("wrong_session");
          await this.client.compactSession(intent.sessionId);
          break;
        }
        case "stop":
          await this.client.stopTurn({ sessionId: intent.sessionId, turnId: intent.turnId });
          break;
        case "answer": {
          const { kind: _, ...answer } = intent;
          await this.client.respondRuntime(answer);
          break;
        }
        case "removeWorktree": {
          await this.client.removeWorktree(intent.projectId, intent.worktreeId, intent.force);
          await this.loadWorkspaceOptions(intent.projectId).catch(() => {});
          return { ...this.view(), notice: "已移除该 Worktree。" };
        }
        case "editQueued": {
          const state = this.client.snapshot();
          if (
            !state.session ||
            state.session.projectId !== intent.projectId ||
            state.session.sessionId !== intent.sessionId
          )
            throw Error("wrong_session");
          await this.client.updateQueuedTurn(intent.sessionId, intent.turnId, intent.prompt);
          break;
        }
        case "cancelQueued": {
          const state = this.client.snapshot();
          if (
            !state.session ||
            state.session.projectId !== intent.projectId ||
            state.session.sessionId !== intent.sessionId
          )
            throw Error("wrong_session");
          const { cancelledTurn } = await this.client.cancelQueuedTurn(
            intent.sessionId,
            intent.turnId,
          );
          if (intent.returnToDraft && cancelledTurn) {
            const existing = this.client.snapshot().composer;
            const mergedPrompt = existing?.prompt?.trim()
              ? `${cancelledTurn.prompt}\n${existing.prompt}`
              : cancelledTurn.prompt;
            this.client.saveDraft({
              projectId: intent.projectId,
              sessionId: intent.sessionId,
              prompt: mergedPrompt,
              ...(existing?.pastedTexts?.length ? { pastedTexts: existing.pastedTexts } : {}),
            });
          }
          break;
        }
        case "previewHandoff": {
          const state = this.client.snapshot();
          if (
            !state.session ||
            state.session.projectId !== intent.projectId ||
            state.session.sessionId !== intent.sessionId
          )
            throw Error("wrong_session");
          const result = await this.client.previewHandoff({
            sourceSessionId: intent.sessionId,
            targetHarnessId: intent.targetHarnessId,
            targetProjectId: intent.projectId,
            ...(intent.worktreeId ? { worktreeId: intent.worktreeId } : {}),
            ...(intent.createWorktree ? { createWorktree: intent.createWorktree } : {}),
            ...(intent.useMainWorkspace !== undefined
              ? { useMainWorkspace: intent.useMainWorkspace }
              : {}),
            ...(intent.note !== undefined ? { note: intent.note } : {}),
          });
          this.handoffPreview = {
            sourceSessionId: intent.sessionId,
            targetHarnessId: intent.targetHarnessId,
            brief: result.brief,
          };
          break;
        }
        case "handoffSession": {
          const state = this.client.snapshot();
          if (
            !state.session ||
            state.session.projectId !== intent.projectId ||
            state.session.sessionId !== intent.sessionId
          )
            throw Error("wrong_session");
          this.handoffPreview = undefined;
          await this.client.handoffSession({
            sourceSessionId: intent.sessionId,
            targetHarnessId: intent.targetHarnessId,
            targetProjectId: intent.projectId,
            ...(intent.model ? { model: intent.model } : {}),
            ...(intent.thinkingLevel ? { thinkingLevel: intent.thinkingLevel } : {}),
            ...(intent.runtimeMode ? { runtimeMode: intent.runtimeMode } : {}),
            ...(intent.worktreeId ? { worktreeId: intent.worktreeId } : {}),
            ...(intent.createWorktree ? { createWorktree: intent.createWorktree } : {}),
            ...(intent.useMainWorkspace !== undefined
              ? { useMainWorkspace: intent.useMainWorkspace }
              : {}),
            ...(intent.note !== undefined ? { note: intent.note } : {}),
            ...(intent.autoStartTurn !== undefined ? { autoStartTurn: intent.autoStartTurn } : {}),
          });
          await this.loadWorkspaceOptions(intent.projectId).catch(() => {});
          break;
        }
        case "prompt": {
          const snapshot = this.client.snapshot();
          const draft = checkedSelection(snapshot, intent);
          const submit = snapshot.connected
            ? this.client.promptSession.bind(this.client)
            : this.client.queueMessage.bind(this.client);
          await submit(
            {
              sessionId: intent.sessionId,
              prompt: intent.prompt,
              ...options(draft),
              ...(draft?.model ? { model: draft.model } : {}),
              ...(intent.deliveryMode ? { deliveryMode: intent.deliveryMode } : {}),
            },
            intent.pastedTexts,
          );
          break;
        }
        case "retryTurn": {
          const snapshot = this.client.snapshot();
          const draft = snapshot.composer;
          await this.client.promptSession({
            sessionId: intent.sessionId,
            prompt: intent.prompt,
            standalone: true,
            ...(intent.attachmentIds?.length ? { attachmentIds: intent.attachmentIds } : {}),
            ...options(draft),
            ...(draft?.model ? { model: draft.model } : {}),
          });
          break;
        }
        case "send":
          await this.send(intent);
          break;
        case "refreshWorkspace": {
          // Keep the workspace busy until both writers have finished, even if one fails early.
          const results = await Promise.allSettled([
            this.client.refreshWorkspace(),
            this.loadCatalog(),
          ]);
          for (const result of results) if (result.status === "rejected") throw result.reason;
          await this.client.requestSessions();
          const id = this.client.snapshot().project?.projectId;
          if (id) await this.loadWorkspaceOptions(id);
          break;
        }
        case "refresh":
          if (intent.pendingId) {
            await this.client.checkReceipt(intent.pendingId);
            break;
          }
          await this.client.refreshSession(false);
          break;
      }
      return this.view();
    } catch (cause) {
      if (intent.kind === "strategy") {
        const session = this.client.snapshot().session;
        if (session?.sessionId !== intent.sessionId || session.projectId !== intent.projectId)
          return {
            ...this.view(),
            error: strategyTitle
              ? `「${strategyTitle}」的会话设置未保存，请重新选择。`
              : "会话已切换，设置未保存。",
          };
      } else if (this.busy !== intent) return this.view();
      if (cause instanceof Error && "code" in cause && cause.code === "protocol_incompatible") {
        this.client.disconnect();
        return { ...this.view(), error: "Koto 与设备上的后台服务版本不兼容，请升级后重新连接" };
      }
      const view = this.view();
      if (intent.kind === "compact")
        return {
          ...view,
          error: view.turnActive
            ? "回复结束后才能压缩上下文。"
            : "暂时无法压缩上下文，请稍后重试。",
        };
      if (intent.kind === "answer") {
        if (cause instanceof Error && "code" in cause && cause.code === "already_resolved") {
          const details = "details" in cause ? cause.details : undefined;
          const cancelled =
            details &&
            typeof details === "object" &&
            "status" in details &&
            details.status === "cancelled";
          return {
            ...view,
            error:
              recordedDecision(this.client.snapshot(), intent) ??
              resolvedNotice(answering?.kind, Boolean(cancelled)),
          };
        }
        if (cause instanceof Error && cause.message === "expired_request")
          return { ...view, error: `${operationLabel(answering?.kind)}已处理或已过期。` };
        return { ...view, error: "暂时无法确认处理结果，请核对会话记录。" };
      }
      if (
        [
          "draft",
          "send",
          "prompt",
          "retryTurn",
          "removeAttachment",
          "removeReference",
          "quoteMessage",
          "retryFailed",
          "discardFailed",
        ].includes(intent.kind)
      ) {
        const problem = attachmentError(cause);
        if (problem) return { ...view, error: problem };
      }
      if (cause instanceof Error && cause.message === "receipt_unavailable")
        return { ...view, error: "暂时无法核对发送结果。消息已保留，请稍后再核对。" };
      if (intent.kind === "removeWorktree") {
        if (cause instanceof Error && "code" in cause && cause.code === "conflict") {
          return {
            ...view,
            error: "该 Worktree 存在未提交更改或仍被活跃会话占用，请确认后再强制移除。",
          };
        }
        return { ...view, error: "移除 Worktree 失败，请检查工作区状态后重试。" };
      }
      if (intent.kind === "previewHandoff") {
        return { ...view, error: "无法生成交接摘要预览，请检查目标智能体和设备连接后重试。" };
      }
      if (intent.kind === "handoffSession") {
        if (cause instanceof Error && "code" in cause && cause.code === "forbidden") {
          return { ...view, error: "所选执行权限超出当前设备或项目的权限上限，请调整后重试。" };
        }
        return { ...view, error: "交接会话失败，请检查目标智能体状态后重试。" };
      }
      if (
        (intent.kind === "editQueued" || intent.kind === "cancelQueued") &&
        cause instanceof Error &&
        cause.message === "expired_turn"
      )
        return { ...view, error: "该排队消息已开始执行或已取消。" };
      if (intent.kind === "stop" && cause instanceof Error && cause.message === "expired_turn")
        return { ...view, error: "本次执行已结束或无法停止。" };
      if (cause instanceof Error) {
        if (cause.message === "cursor_ceiling_below_auto")
          return { ...view, error: GROK_BUILD_CEILING_BLOCK_MESSAGE };
        if (cause.message === "runtime_mode_locked")
          return { ...view, error: GROK_BUILD_MID_SESSION_LOCK_MESSAGE };
        if (cause.message === "invalid_strategy")
          return { ...view, error: "智能体不支持此模型或思考深度，请重新选择。" };
        if (cause.message === "invalid_worktree")
          return { ...view, error: "所选 Worktree 已失效，请刷新后重新选择。" };
        if (cause.message === "draft_in_use")
          return { ...view, error: "已有新草稿，无法覆盖。请先清空输入框后再退回编辑。" };
      }
      if (
        intent.kind === "prompt" &&
        intent.deliveryMode === "steer" &&
        !view.pending &&
        !view.failed
      )
        return { ...view, error: "未能补充消息，请检查输入内容或等本次回复结束后再发送。" };
      if (intent.kind === "strategy") return { ...view, error: "会话设置未保存，请重新选择。" };
      if (intent.kind === "draft") return { ...view, error: "草稿未保存，请检查可用空间后重试。" };
      if (intent.kind === "send" && intent.pastedTexts?.length && !view.pending && !view.failed) {
        return { ...view, error: "未能发送，请检查设备连接和附件后重试。" };
      }
      const error =
        intent.kind === "connect" || intent.kind === "enable"
          ? "无法连接本机，请确认本机后台服务已启动后重试"
          : intent.kind === "send"
            ? "无法发送，请检查项目和智能体后重试"
            : "操作未完成，请检查设备连接后重试";
      return (view.pending || view.failed) &&
        (intent.kind === "send" ||
          intent.kind === "prompt" ||
          intent.kind === "retryTurn" ||
          intent.kind === "retryFailed")
        ? view
        : { ...view, error };
    } finally {
      if (this.busy === intent) this.busy = previous;
    }
  }
}

function describeCodingSendFailure(errorCode?: string): string {
  switch (errorCode) {
    case "forbidden":
      return "权限不足，无法发送此消息";
    case "unauthorized":
      return "身份校验已失效，请重新连接后重试";
    case "not_found":
      return "目标会话或项目不存在，请刷新后重试";
    case "conflict":
      return "当前回复已结束或状态已变更，请重试";
    case "invalid_request":
      return "消息内容或参数无效，请检查后重试";
    case "protocol_error":
      return "消息内容超出限制或格式无效，请调整后重试";
    case "machine_disconnected":
      return "设备连接已断开，消息未发出，请重新连接后重试";
    default:
      return "消息发送失败，请重试";
  }
}

function latestHandoffBrief(
  events: LocalSnapshot["events"],
  sessionId: string,
): import("@koto/protocol").HandoffBrief | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (event?.event !== "session.handoff.received") continue;
    const parsed = sessionHandoffReceivedPayloadSchema.safeParse(event.payload);
    if (parsed.success && parsed.data.sessionId === sessionId) {
      return parsed.data.brief;
    }
  }
  return undefined;
}

// Older Codex events only recorded cumulative totals. Their positive delta
// approximates the last request, never the entire session's context.
export function latestUsage(state: Pick<LocalSnapshot, "session" | "events" | "historyTruncated">) {
  if (!state.session) return;
  let latest: import("@koto/protocol").SessionTokenUsage | undefined;
  let snapshot: import("@koto/protocol").SessionTokenUsage | undefined;
  let snapshotTurn: string | undefined;
  let fallbackWindow: number | undefined;
  let fallbackContextTokens: number | undefined;
  for (let i = state.events.length - 1; i >= 0; i--) {
    const event = state.events[i];
    if (event?.event !== "session.telemetry.updated") continue;
    const payload = sessionTelemetryUpdatedPayloadSchema.safeParse(event.payload).data;
    if (payload?.sessionId !== state.session.sessionId || !payload.tokenUsage) continue;
    if (!latest && payload.tokenUsage.scope === "context") {
      if (!snapshot) {
        snapshot = payload.tokenUsage;
        snapshotTurn = payload.turnId;
      }
      continue;
    }
    if (snapshot && snapshotTurn !== payload.turnId) {
      // A window-only update on resume must not present the previous turn as this turn.
      const sessionTokens = payload.tokenUsage.sessionTokens;
      return sessionTokens === undefined ? snapshot : { ...snapshot, sessionTokens };
    }
    const usage = snapshot
      ? {
          ...payload.tokenUsage,
          ...(snapshot.contextTokens !== undefined
            ? { contextTokens: snapshot.contextTokens }
            : {}),
          ...(snapshot.modelContextWindow !== undefined
            ? { modelContextWindow: snapshot.modelContextWindow }
            : {}),
        }
      : payload.tokenUsage;
    if (
      fallbackWindow === undefined &&
      usage.modelContextWindow !== undefined &&
      usage.modelContextWindow > 0
    ) {
      fallbackWindow = usage.modelContextWindow;
    }
    if (!latest) {
      if (usage.contextTokens !== undefined && usage.modelContextWindow !== undefined) {
        return usage;
      }
      if (state.session.harnessId !== "codex") {
        latest =
          usage.contextTokens !== undefined
            ? usage
            : usage.inputTokens !== undefined
              ? { ...usage, contextTokens: usage.inputTokens }
              : usage;
        if (latest.modelContextWindow !== undefined) return latest;
        continue;
      }
      latest = usage;
    } else if (state.session.harnessId !== "codex") {
      if (
        fallbackContextTokens === undefined &&
        usage.contextTokens !== undefined &&
        usage.contextTokens > 0
      ) {
        fallbackContextTokens = usage.contextTokens;
      }
      if (fallbackWindow !== undefined) {
        return {
          ...latest,
          ...(latest.contextTokens === undefined && fallbackContextTokens !== undefined
            ? { contextTokens: fallbackContextTokens }
            : {}),
          modelContextWindow: fallbackWindow,
        };
      }
    } else if (usage.totalTokens !== latest.totalTokens) {
      const delta = latest.totalTokens - usage.totalTokens;
      const resolved = delta > 0 ? { ...latest, contextTokens: delta } : latest;
      return resolved.modelContextWindow === undefined && fallbackWindow !== undefined
        ? { ...resolved, modelContextWindow: fallbackWindow }
        : resolved;
    }
  }
  if (!latest) return snapshot;
  const resolved =
    latest.contextTokens === undefined &&
    state.session.harnessId === "codex" &&
    !state.historyTruncated
      ? { ...latest, contextTokens: latest.totalTokens }
      : latest;
  return resolved.modelContextWindow === undefined && fallbackWindow !== undefined
    ? { ...resolved, modelContextWindow: fallbackWindow }
    : resolved;
}
