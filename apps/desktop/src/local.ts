import {
  harnessCatalogGetResultSchema,
  type LocalClient,
  type LocalConnection,
  type LocalSnapshot,
  permissionDecisions,
  type RuntimeRequest,
  runtimeQuestions,
} from "@koto/client-core";
import type { Intent, View } from "./access.ts";
import {
  decisionLabels,
  type FirstMessage,
  isDecision,
  type LocalView,
  type RequestCard,
} from "./onboarding-types.ts";

interface Services {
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

function tools(catalog: Catalog) {
  return catalog.map((entry) => ({
    id: entry.harnessId,
    name: entry.displayName,
    unavailable: entry.enabled ? unavailable[entry.status] : "未启用",
    models: entry.models.map(({ id, name }) => ({ id, name })),
  }));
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
  return title
    .replace(/^Run command: /, "运行命令：")
    .replace(/^Modify files in /, "修改以下目录中的文件：");
}

function card(request: RuntimeRequest): RequestCard {
  const { sessionId, turnId, requestId, title, message, kind } = request;
  const header = { sessionId, turnId, requestId, title: requestTitle(title), message };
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
  return { ...header, kind, choices, questions: runtimeQuestions(request) };
}

const toolStatuses = new Map([
  ["completed", "已完成"],
  ["failed", "失败"],
  ["cancelled", "已取消"],
  ["pending", "等待执行"],
  ["in_progress", "执行中"],
]);

export function transcript({
  events,
  draft,
  pending,
  order = [],
}: Pick<LocalSnapshot, "events" | "draft" | "pending"> & {
  order?: LocalSnapshot["order"];
}): LocalView["rows"] {
  const rows = new Map<string, LocalView["rows"][number]>();
  function add(id: string, kind: "step" | "assistant" | "user", text: unknown) {
    if (typeof text === "string" && text) rows.set(id, { id, kind, text });
  }
  function step(turn: unknown, value: unknown) {
    if (!value || typeof value !== "object" || typeof turn !== "string") return;
    const { toolCallId, title, status } = value as Record<string, unknown>;
    if (typeof toolCallId !== "string" || typeof title !== "string") return;
    const id = `${turn}:tool:${toolCallId}`;
    const label = typeof status === "string" ? toolStatuses.get(status) : undefined;
    rows.set(id, {
      id,
      kind: "step",
      text: `${label ?? "状态未知"} · ${title}`,
      ...(!label && typeof status === "string" ? { rawStatus: status } : {}),
    });
  }
  for (const frame of events) {
    const { turnId, text, toolCall } = frame.payload;
    switch (frame.event) {
      case "session.user_message":
        add(
          String(frame.seq),
          "user",
          text ||
            (Array.isArray(frame.payload.attachments) && frame.payload.attachments.length
              ? "粘贴的文本.txt"
              : ""),
        );
        break;
      case "session.assistant_message":
        add(`${turnId}:reply`, "assistant", text);
        break;
      case "session.thinking":
        add(`${turnId}:thinking`, "step", text);
        break;
      case "session.tool_call":
      case "session.tool_call.updated":
        step(turnId, toolCall);
        break;
      case "session.runtime_request.resolved": {
        const request = frame.payload.request;
        if (!request || typeof request !== "object" || Array.isArray(request)) break;
        const { kind, status, decision } = request;
        if (status === "cancelled") {
          if (kind === "permission") add(String(frame.seq), "step", "权限请求已取消");
          if (kind === "elicitation") add(String(frame.seq), "step", "补充提问已取消");
        } else if (status === "resolved" && isDecision(decision)) {
          if (kind === "permission")
            add(String(frame.seq), "step", `权限请求 · ${decisionLabels[decision]}`);
          if (kind === "elicitation")
            add(
              String(frame.seq),
              "step",
              decision === "decline" ? "补充提问已拒绝" : "补充提问已回答",
            );
        }
        break;
      }
      case "session.turn.failed":
        add(String(frame.seq), "step", "本次执行失败");
        break;
      case "session.turn.interrupted":
        add(String(frame.seq), "step", "本次执行已中断");
        break;
      case "session.turn.cancelled":
        add(String(frame.seq), "step", "本次执行已停止");
        break;
    }
  }
  if (draft) {
    add(`${draft.turnId}:thinking`, "step", draft.thinking);
    for (const call of draft.toolCalls) step(draft.turnId, call);
    for (const part of order) add(part.id, "assistant", part.text);
  }
  if (pending) add("pending", "user", pending.input.prompt || "粘贴的文本.txt");
  // Only rearrange slots in the active draft. A formal reply follows the
  // durable event sequence, including after reopening the same session.
  if (!draft) return [...rows.values()];
  const streamed = new Set(order.map(({ id }) => id).filter((id) => rows.has(id)));
  const ids = streamed.values();
  return [...rows.values()].map((row) => {
    if (!streamed.has(row.id)) return row;
    const slot = ids.next();
    return slot.done ? row : (rows.get(slot.value) ?? row);
  });
}

export class LocalDesktop {
  private revision = 0;
  private catalog: Catalog = [];
  private busy: Intent | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly unsubscribe: () => void;
  private readonly client: LocalClient;
  private readonly services: Services;
  private readonly publish: (view: View) => void;
  constructor(client: LocalClient, services: Services, publish: (view: View) => void) {
    this.client = client;
    this.services = services;
    this.publish = publish;
    let lastSeq: number | undefined;
    this.unsubscribe = client.subscribe((snapshot) => {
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
  close() {
    this.client.invalidateUploads();
    this.unsubscribe();
    clearTimeout(this.timer);
  }
  async loadCatalog() {
    this.catalog = await this.client.requestCatalog();
    this.publish(this.view());
  }
  view(state = this.client.snapshot()): View {
    return {
      revision: ++this.revision,
      machineId: state.machineId,
      connected: state.connected,
      projects: state.projects.map((p) => ({ id: p.projectId, name: p.name, path: p.rootPath })),
      projectId: state.projects.find(
        (p) => p.projectId === state.project?.projectId && p.rootPath === state.project.rootPath,
      )?.projectId,
      harnesses: tools(this.catalog),
      sessionId: state.session?.sessionId,
      turnActive: !!state.session?.activeTurnId,
      session: state.session ? { title: state.session.title, cwd: state.session.cwd } : undefined,
      rows: transcript(state),
      detail: state.detail,
      pending: !!state.pending,
      historyTruncated: state.historyTruncated,
      manualReturnId: state.manualReturnId,
      returnableId: state.returnableId,
      composer: state.composer,
      requests: state.runtimeRequests.map(card),
      stopTarget:
        state.session?.activeTurnId && state.session.capabilities.cancelTurn
          ? { sessionId: state.session.sessionId, turnId: state.session.activeTurnId }
          : undefined,
      failed: state.failed && {
        created: Boolean(state.failed.sessionId),
        unconfirmed: state.failed.unconfirmed,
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
      await this.client.connect(connection);
    } catch (error) {
      connection.close();
      throw error;
    }
  }
  private async send(input: FirstMessage) {
    const tool = this.catalog.find((entry) => entry.harnessId === input.harnessId);
    if (
      !tool?.enabled ||
      tool.status !== "ready" ||
      input.projectId !== this.client.snapshot().project?.projectId ||
      (input.model && !tool.models.some((model) => model.id === input.model))
    )
      throw Error();
    await this.client.createSession(
      {
        prompt: input.prompt,
        harnessId: tool.harnessId,
        runtimeMode: "approval-required",
        ...(input.model ? { model: input.model } : {}),
      },
      input.pastedTexts,
    );
  }
  async run(intent: Intent): Promise<View> {
    if (intent.kind === "read") return this.view();
    let previous = this.busy;
    if (
      previous &&
      ((intent.kind !== "select" && intent.kind !== "draft") || !this.client.snapshot().pending)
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
    if (answering && card(answering).kind === "unsupported")
      return { ...this.view(), error: "当前版本暂不支持这项请求。" };
    this.busy = intent;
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
          if (root) await this.client.registerProject(root);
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
          this.client.saveDraft(draft);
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
        case "prompt":
          await this.client.promptSession(
            { sessionId: intent.sessionId, prompt: intent.prompt },
            intent.pastedTexts,
          );
          break;
        case "send":
          await this.send(intent);
          break;
        case "refresh":
          await this.client.refreshSession(this.client.snapshot().historyTruncated);
          break;
      }
      return this.view();
    } catch (cause) {
      if (this.busy !== intent) return this.view();
      if (cause instanceof Error && "code" in cause && cause.code === "protocol_incompatible") {
        this.client.disconnect();
        return { ...this.view(), error: "Koto 与设备上的后台服务版本不兼容，请升级后重新连接" };
      }
      const view = this.view();
      if (
        intent.kind === "answer" &&
        cause instanceof Error &&
        (("code" in cause && cause.code === "already_resolved") ||
          cause.message === "expired_request")
      )
        return {
          ...view,
          error:
            answering?.kind === "permission"
              ? "权限请求已处理或已过期。"
              : answering?.kind === "elicitation"
                ? "补充提问已处理或已过期。"
                : "已处理或已过期，请刷新会话。",
        };
      if (cause instanceof Error && cause.message === "receipt_unavailable")
        return { ...view, error: "暂时无法核对发送结果。消息已保留，请稍后再核对。" };
      if (intent.kind === "stop" && cause instanceof Error && cause.message === "expired_turn")
        return { ...view, error: "本次执行已结束或无法停止。" };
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
      return view.pending && intent.kind === "send" ? view : { ...view, error };
    } finally {
      if (this.busy === intent) this.busy = previous;
    }
  }
}
