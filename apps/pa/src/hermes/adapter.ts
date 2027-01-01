import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import {
  type MindCapability,
  type MindConnectorFrame,
  type MindHubFrame,
  mindQuestionGroupSchema,
} from "@koto/protocol";
import { display, HermesApprovals } from "./approvals.ts";
import { watchBoard } from "./board.ts";
import { CommandError, checkedCommand, query, skills } from "./commands.ts";
import { serveContext } from "./context.ts";
import type { HermesResolvedEndpoint } from "./control-socket.ts";
import { HermesControlSocketClient } from "./control-socket.ts";
import { HermesGatewayClient } from "./gateway-client.ts";
import { scratchChunk } from "./media.ts";

const capabilities: MindCapability[] = [
  "streaming",
  "approvals",
  "segments",
  "steer",
  "commands",
  "skills",
  "questions",
  "interrupt",
  "kanban",
  "context",
  "dispatch",
];
export const adapterInfo = { id: "hermes", displayName: "Hermes", capabilities };

export async function discover(
  adapter: string | undefined,
  profile: string,
  home: string | undefined,
) {
  if (adapter && adapter !== adapterInfo.id) throw new Error("暂时仅支持 --adapter hermes");
  const choices: Array<{
    instance: string;
    base: string;
    profile: string;
    home: string;
    control: HermesControlSocketClient;
    endpoint: HermesResolvedEndpoint;
  }> = [];
  const homes = home ? [home] : [process.env.HERMES_HOME, join(homedir(), ".hermes")];
  for (const base of new Set(homes.filter((v): v is string => !!v).map((v) => resolve(v)))) {
    try {
      const control = new HermesControlSocketClient({ hermesHome: base });
      const info = statSync(control.resolveSocketPath());
      if (!info.isSocket() || info.uid !== process.getuid?.()) continue;
      const gateway = await control.identify();
      if (choices.some((item) => item.instance === gateway.instanceId)) continue;
      const selected =
        gateway.servedProfiles.find(
          (entry) =>
            entry.profileId === profile ||
            entry.home === join(gateway.hermesHome, "profiles", profile),
        ) ?? (gateway.profile === profile ? { home: gateway.hermesHome } : undefined);
      if (!selected) continue;
      const endpoint = await control.resolveProfile(selected.home);
      choices.push({
        instance: gateway.instanceId,
        base,
        profile,
        home: selected.home,
        control,
        endpoint,
      });
    } catch {
      /* Ignore unavailable candidates. */
    }
  }
  if (!choices.length)
    throw new Error(
      "未找到可用的 Hermes，请用同一用户运行 hermes gateway run，或用 --home 指定目录、--profile 指定配置。",
    );
  if (choices.length === 1 && choices[0]) return choices[0];
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    for (const [i, c] of choices.entries()) console.log(i + 1, c.base);
    if (process.stdin.isTTY) {
      const selected = choices[Number(await prompt.question("选择 Hermes 序号 ")) - 1];
      if (selected) return selected;
    }
    throw new Error("请用 --home 指定一个目录");
  } finally {
    prompt.close();
  }
}

export async function openHermes(
  candidate: Awaited<ReturnType<typeof discover>>,
  onDisconnect: () => void,
) {
  let stopBoard: (() => void) | undefined;
  let context: ReturnType<typeof serveContext> | undefined;
  let storedId: string | undefined;
  let persist: ((id: string) => void) | undefined;
  let live: string | undefined;
  type Event = Extract<MindConnectorFrame, { eventId: string }>;
  let send: ((frame: MindConnectorFrame) => void) | undefined;
  // One main conversation, one in-flight turn. Keep the final events until
  // the next prompt acknowledges completion, even across Hub reconnects.
  let turn: { sessionId: string; turnId: string } | undefined;
  let events: Event[] = [];
  const steers = new Map<string, Promise<void>>();
  let admitted = Promise.withResolvers<boolean>();
  async function steer(frame: Extract<MindHubFrame, { type: "steer" }>) {
    const { sessionId, turnId, inputId, text } = frame;
    let accepted = false;
    try {
      if (
        (await admitted.promise) &&
        pending &&
        !interrupted &&
        !text.trimStart().startsWith("/")
      ) {
        const reply = await gateway.call("session.steer", { session_id: live, text });
        accepted = reply.status === "queued";
      }
    } catch {
      /* An ambiguous receipt must never trigger a second injection. */
    }
    emit({ sessionId, turnId, inputId, type: "steered", accepted, eventId: randomUUID() });
  }
  function emit(event: Event) {
    events.push(event);
    send?.(event);
  }
  const requests = new Map<string, (answer: Record<string, unknown>) => void>();
  const cancelled = { outcome: "cancelled", answers: null };
  let approvals: HermesApprovals | undefined;
  let isolated: boolean | undefined;
  const earlyApprovals = new Map<string | number, unknown>();
  let partial = "";
  let published = 0;
  let skill: { skill: string; args: string } | undefined;
  let opener = "";
  let lastSegment = "";
  function segment(text: string) {
    text = text.split(/(?:^|\n)<koto-question>/)[0]?.trim() ?? "";
    if (turn && text) {
      emit({ ...turn, type: "segment", eventId: randomUUID(), text });
      lastSegment = text;
    }
    partial = "";
    published = 0;
  }
  function beforeTool() {
    if (!lastSegment && !published && opener) segment(opener);
  }
  let interrupted = false;
  let resetCommitted = false;
  let generation = 0;
  let nativeTurn: unknown;
  let nativeSegment = 0;
  const delivered = new Set<string>();
  let alreadyDelivered = false;
  let started: Promise<Record<string, unknown>> | undefined;
  let pending: ReturnType<typeof Promise.withResolvers<string>> | undefined;
  const gateway = new HermesGatewayClient({
    controlSocket: candidate.control,
    endpoint: candidate.endpoint,
    onDisconnect: () => {
      pending?.reject(new Error("Hermes 连接中断"));
      context?.close();
      stopBoard?.();
      onDisconnect();
    },
    onServerRequest: (request) => {
      const { method, params } = request;
      if (method === "approval") {
        if (
          !pending ||
          params.session_id !== live ||
          (params.gateway_session_id &&
            params.gateway_session_id !== live &&
            params.gateway_session_id !== storedId) ||
          params.subagent_id ||
          params.parent_tool_use_id ||
          params.parent_thread_id ||
          (nativeTurn && params.turn_id && nativeTurn !== params.turn_id)
        )
          return;
        const route = () => {
          if (nativeTurn && params.turn_id && nativeTurn !== params.turn_id) return;
          if (isolated) {
            // A compute-host worker only accepts a JSON-RPC reply and provides no
            // receipt. An error withdraws this request without recording a choice.
            const reason = "Hermes 正在隔离运行，无法审批这条命令。";
            if (partial) segment(partial);
            segment(reason);
            throw new Error(reason);
          }
          beforeTool();
          return approvals?.receive(request);
        };
        if (isolated !== undefined) return route();
        if (earlyApprovals.has(request.id)) return;
        const current = approvals;
        earlyApprovals.set(request.id, params.request_id);
        return admitted.promise.then((ok) => {
          if (ok && current === approvals && earlyApprovals.delete(request.id)) return route();
        });
      }
      const group = nativeQuestions(params.questions);
      if (
        method !== "clarify" ||
        !group ||
        !turn ||
        !pending ||
        params.session_id !== live ||
        params.parent_tool_use_id ||
        params.subagent_id ||
        params.parent_thread_id
      )
        return cancelled;
      const requestId = randomUUID();
      const { promise, resolve } = Promise.withResolvers<Record<string, unknown>>();
      requests.set(requestId, resolve);
      emit({ ...turn, type: "question", mode: "sync", group, requestId, eventId: randomUUID() });
      return promise;
    },
    onEvent: ({ sessionId, type, payload, executionGeneration }) => {
      if (!live || sessionId !== live) return;
      if (
        !turn ||
        typeof payload.subagent_id === "string" ||
        typeof payload.parent_tool_use_id === "string" ||
        typeof payload.parent_thread_id === "string"
      )
        return;
      // Automatic compression announces the replacement key after message.complete.
      if (type === "session.info") {
        const key = payload.stored_session_id;
        if (typeof key === "string" && key.trim() && key !== storedId && persist) {
          persist(key);
          storedId = key;
        }
        return;
      }
      if (!pending) return;
      if (nativeTurn && payload.turn_id && nativeTurn !== payload.turn_id) return;
      if (type === "message.start" && typeof payload.turn_id === "string")
        nativeTurn ??= payload.turn_id;
      const indexInTurn =
        nativeTurn &&
        payload.turn_id === nativeTurn &&
        typeof payload.segment === "number" &&
        Number.isSafeInteger(payload.segment)
          ? payload.segment
          : undefined;
      if (indexInTurn !== undefined && indexInTurn < nativeSegment) return;
      if (type === "request.cancel" || type === "approval.cancelled") {
        for (const [id, nativeId] of earlyApprovals) {
          if (
            (type === "request.cancel" && payload.method === "approval" && payload.id === id) ||
            (type === "approval.cancelled" &&
              Array.isArray(payload.request_ids) &&
              payload.request_ids.includes(nativeId))
          )
            earlyApprovals.delete(id);
        }
        approvals?.cancel(type, payload);
      }
      if (executionGeneration !== undefined) generation = executionGeneration;
      if (payload.status === "interrupted") interrupted = true;
      if (type === "tool.start") beforeTool();
      if (type === "message.interim" && typeof payload.text === "string") {
        if (indexInTurn !== undefined) nativeSegment = indexInTurn + 1;
        else if (!partial && payload.already_streamed && payload.text.trim() === lastSegment)
          return;
        if (payload.text || partial) delivered.add((payload.text || partial).trim());
        segment(payload.text || partial);
      }
      if (type === "message.delta" && typeof payload.text === "string" && payload.text) {
        // Hermes counts offsets in UTF-16 code units, including replayed prefixes.
        const offset =
          indexInTurn !== undefined && typeof payload.offset === "number"
            ? payload.offset
            : partial.length;
        if (offset > partial.length || offset + payload.text.length <= partial.length) return;
        partial += payload.text.slice(partial.length - offset);
        const marker = "<koto-question>";
        const start = partial.lastIndexOf("\n") + 1;
        const index = partial.search(/(?:^|\n)<koto-question>/);
        const end =
          index >= 0 ? index : marker.startsWith(partial.slice(start)) ? start : partial.length;
        if (end > published)
          emit({
            ...turn,
            eventId: randomUUID(),
            type: "delta",
            text: partial.slice(published, end),
          });
        published = Math.max(end, published);
      }
      if (type === "message.complete" && payload.status === "error")
        return pending.reject(new CommandError("Hermes 回复失败"));
      if (type === "message.complete" && typeof payload.text === "string") {
        alreadyDelivered =
          !partial &&
          !payload.response_transformed &&
          (payload.response_previewed === true || payload.response_reused === true) &&
          delivered.has(payload.text.trim());
        pending.resolve(payload.text);
      }
      if (type === "error") pending.reject(new Error("Hermes 回复失败"));
    },
  });
  await gateway.connect();
  return {
    attach(write: (frame: MindConnectorFrame) => void) {
      send = write;
      context = serveContext(
        candidate.home,
        write,
        (session) =>
          pending && turn && session && (session === storedId || session === live)
            ? { kind: "koto", ...turn }
            : undefined,
        beforeTool,
        () => skill,
      );
      stopBoard = watchBoard(candidate, (board) => write({ type: "board", board }));
    },
    toolResult(frame: Extract<MindHubFrame, { type: "toolResult" }>) {
      context?.receive(frame);
    },
    detach() {
      send = undefined;
      context?.close();
      stopBoard?.();
    },
    handle(
      frame: Exclude<MindHubFrame, { type: "prepared" | "ready" | "toolResult" }>,
      stored: string | undefined,
      save: (id: string) => void,
    ) {
      if (frame.type === "mediaChunk") {
        const write = send;
        void scratchChunk(candidate.home, frame)
          .catch(() => undefined)
          .then((chunk) => {
            if (write === send) write?.({ type: "mediaResult", requestId: frame.requestId, chunk });
          });
        return;
      }
      if (frame.type === "skills") {
        const write = send;
        void skills(gateway, candidate.profile, live)
          .catch(() => [])
          .then((list) => {
            if (write === send) write?.({ ...frame, skills: list });
          });
        return;
      }
      const { sessionId, turnId } = frame;
      if (turn?.turnId === turnId && turn.sessionId !== sessionId) return;
      if (frame.type === "steer") {
        if (turn?.turnId !== turnId || events.at(-1)?.type === "result") return;
        if (!steers.has(frame.inputId)) steers.set(frame.inputId, steer(frame));
        else {
          const ack = events.find(
            (event) => event.type === "steered" && event.inputId === frame.inputId,
          );
          if (ack) send?.(ack);
        }
        return;
      }
      if (frame.type === "approvalDecision") {
        if (turn?.turnId === turnId) approvals?.decide(frame.requestId, frame.decision);
        return;
      }
      if (turn?.turnId === turnId) {
        if (frame.type === "interrupt" && events.at(-1)?.type !== "result") {
          interrupted = true;
          void started
            ?.then(() =>
              gateway.call("session.interrupt", {
                session_id: live,
                execution_generation: generation,
              }),
            )
            .then(
              (result) => {
                if (result.interrupted === false) interrupted = false;
              },
              () => {
                interrupted = false;
                pending?.reject(new Error("中断失败"));
              },
            );
        }
        if (frame.type === "answer") {
          const response = frame.questionResponse;
          const settle = requests.get(response.requestId);
          if (settle) {
            requests.delete(response.requestId);
            const answers = Object.fromEntries(
              Object.entries(response.responsePayload).map(([key, value]) => [
                key,
                Array.isArray(value) ? JSON.stringify(value) : value,
              ]),
            );
            settle(response.decision === "accept" ? { outcome: "submitted", answers } : cancelled);
          }
        }
        if (frame.type === "recover" || frame.type === "prompt")
          for (const event of events) send?.(event);
        if (frame.type === "recover" && !approvals && events.at(-1)?.type !== "result") {
          send?.({ type: "approvals", sessionId, turnId, eventId: randomUUID(), requestIds: [] });
        }
        if (frame.type === "recover" && approvals) {
          const active = approvals;
          void active.reconcile().then(
            (requestIds) => {
              if (active === approvals)
                send?.({ type: "approvals", sessionId, turnId, eventId: randomUUID(), requestIds });
            },
            () => {
              if (active === approvals) {
                this.close();
                onDisconnect();
              }
            },
          );
        }
        return;
      }
      if (frame.type !== "prompt" || (turn && events.at(-1)?.type !== "result")) {
        send?.({
          type: "result",
          sessionId,
          turnId,
          eventId: randomUUID(),
          status: "unknown",
          text: "",
        });
        return;
      }
      persist = save;
      turn = { sessionId, turnId };
      skill = undefined;
      lastSegment = "";
      const subject =
        display(frame.text.slice(0, 200))
          .split(/[\n。！？]/)[0]
          ?.trim() ?? "";
      opener =
        subject && !/[<>`]/.test(subject)
          ? `我先处理「${subject.length > 52 ? `${subject.slice(0, 50)}…` : subject}」。`
          : "我先核对相关信息，有新发现会告诉你。";
      interrupted = false;
      resetCommitted = false;
      isolated = undefined;
      earlyApprovals.clear();
      nativeTurn = undefined;
      nativeSegment = 0;
      delivered.clear();
      alreadyDelivered = false;
      started = undefined;
      events = [];
      steers.clear();
      admitted = Promise.withResolvers<boolean>();
      partial = "";
      published = 0;
      const result = { ...turn, eventId: randomUUID(), type: "result" } as const;
      void this.submit(frame, stored, save)
        .finally(async () => {
          admitted.resolve(false);
          await Promise.all(steers.values());
        })
        .then(
          (text) => {
            const match = /(?:^|\n)<koto-question>([\s\S]+)<\/koto-question>\s*$/.exec(text);
            if (match?.[1]) {
              try {
                const group = mindQuestionGroupSchema.parse(JSON.parse(match[1]));
                emit({
                  sessionId,
                  turnId,
                  eventId: randomUUID(),
                  type: "question",
                  requestId: randomUUID(),
                  mode: "async",
                  group,
                });
                text = text.slice(0, match.index).trimEnd();
              } catch {
                alreadyDelivered = false; // Keep malformed replies visible as text.
              }
            }
            emit({
              ...result,
              status: interrupted && !resetCommitted ? "interrupted" : "complete",
              text: alreadyDelivered ? "" : text,
            });
          },
          (error: unknown) =>
            emit(
              error instanceof CommandError
                ? { ...result, status: "error", text: error.message }
                : { ...result, status: "unknown", text: "" },
            ),
        );
    },
    close() {
      pending?.reject(new Error("连接已关闭"));
      context?.close();
      stopBoard?.();
      gateway.close();
    },
    async submit(
      frame: Extract<MindHubFrame, { type: "prompt" }>,
      stored: string | undefined,
      save: (id: string) => void,
    ) {
      const command = checkedCommand(frame);
      const read =
        command?.name === "status" || command?.name === "usage" || command?.name === "context"
          ? command.name
          : undefined;
      if (read && !live && !stored) return "当前会话还没有消息。";
      if (!live || command?.name === "new") {
        const created =
          stored && command?.name !== "new"
            ? await gateway.call("session.resume", { session_id: stored })
            : await gateway.call("session.create", { source: "gui", follow_profile_config: true });
        if (typeof created.session_id !== "string" || !created.session_id)
          throw new Error("无法打开 Hermes 会话");
        const key = String(
          created.stored_session_id ??
            (command?.name === "new" ? undefined : stored) ??
            created.session_id,
        );
        if (command?.name === "new" && interrupted) return "";
        if (!read) save(key);
        live = created.session_id;
        storedId = key;
        resetCommitted = command?.name === "new";
        if (command?.name === "new") return "已开始新话题，之前的消息仍可查看。";
      }
      // An interrupt can arrive while creating the native session. In that
      // case there is no admission to interrupt and we must not submit it.
      if (interrupted) return "";
      if (read) return query(gateway, live, read);
      if (command?.name === "compress") {
        const result = await gateway.call("session.compress", { session_id: live }, 300_000);
        if (result.status !== "compressed" && result.compressed !== true)
          throw new CommandError(
            result.status === "aborted" ? "会话内容较少，暂时无需压缩。" : "本次未能确认压缩结果。",
          );
        const info = result.info as Record<string, unknown> | undefined;
        const key = info?.stored_session_id ?? result.stored_session_id;
        if (typeof key === "string" && key) {
          save(key);
          storedId = key;
        }
        return "已压缩上下文，可以继续当前话题。";
      }
      if (command?.name === "skill") {
        const available = await skills(gateway, candidate.profile, live);
        if (!available.some((item) => item.name === command.skill))
          throw new CommandError("这个技能当前不可用。");
        if (interrupted) return "";
        skill = { skill: command.skill, args: command.args };
        opener = `我先用「${command.skill}」处理这项任务。`;
      }
      const submissionId = frame.turnId;
      const directory = frame.attachments?.length
        ? mkdtempSync(join(tmpdir(), "koto-"))
        : undefined;
      pending = Promise.withResolvers<string>();
      approvals = new HermesApprovals(
        gateway,
        live,
        { sessionId: frame.sessionId, turnId: frame.turnId },
        emit,
      );
      const timer = setTimeout(() => pending?.reject(new Error("Hermes 回复超时")), 30 * 60 * 1000);
      try {
        let text = skill ? `[Koto skill] ${frame.text}` : frame.text;
        if (frame.linkedTaskId) text += `\n[Koto task] ${frame.linkedTaskId}`;
        if (directory)
          for (const [index, file] of (frame.attachments ?? []).entries()) {
            const path = join(
              directory,
              `${index}-${basename(file.fileName).replace(/\p{Cc}/gu, "_")}`,
            );
            writeFileSync(path, file.base64, { encoding: "base64", mode: 0o600, flag: "wx" });
            text += `\n[Koto attachment] ${JSON.stringify({ path, mimeType: file.mimeType })}`;
          }
        started = gateway
          .call("prompt.submit", {
            session_id: live,
            text,
            clarify_batch: true,
            submission_id: submissionId,
          })
          .then((raw) => {
            nativeTurn ??= raw.turn_id;
            isolated = raw.turn_isolation === true;
            admitted.resolve(true);
            if (typeof raw.execution_generation === "number") generation = raw.execution_generation;
            return raw;
          });
        const [, reply] = await Promise.all([started, pending.promise]);
        return reply;
      } finally {
        clearTimeout(timer);
        await approvals.finish();
        approvals = undefined;
        for (const settle of requests.values()) settle(cancelled);
        requests.clear();
        pending = undefined;
        if (directory) rmSync(directory, { force: true, recursive: true });
      }
    },
  };
}

function nativeQuestions(raw: unknown) {
  const questions = Array.isArray(raw)
    ? raw.map((q) => ({
        id: q?.qid,
        question: q?.question,
        multiSelect: q?.multi_select === true,
        options: Array.isArray(q?.choices) ? q.choices.map((label: unknown) => ({ label })) : [],
      }))
    : [];
  const group = mindQuestionGroupSchema.safeParse({ questions, dismissible: true });
  return group.success ? group.data : undefined;
}
