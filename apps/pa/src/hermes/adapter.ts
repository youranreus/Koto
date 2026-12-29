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
import { watchBoard } from "./board.ts";
import { serveContext } from "./context.ts";
import type { HermesResolvedEndpoint } from "./control-socket.ts";
import { HermesControlSocketClient } from "./control-socket.ts";
import { HermesGatewayClient } from "./gateway-client.ts";

const capabilities: MindCapability[] = [
  "streaming",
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
  let live: string | undefined;
  type Event = Extract<MindConnectorFrame, { eventId: string }>;
  let send: ((frame: MindConnectorFrame) => void) | undefined;
  // One main conversation, one in-flight turn. Keep the final events until
  // the next prompt acknowledges completion, even across Hub reconnects.
  let turn: { sessionId: string; turnId: string } | undefined;
  let events: Event[] = [];
  function emit(event: Event) {
    events.push(event);
    send?.(event);
  }
  const requests = new Map<string, (answer: Record<string, unknown>) => void>();
  const cancelled = { outcome: "cancelled", answers: null };
  let partial = "";
  let published = 0;
  let interrupted = false;
  let generation = 0;
  let nativeTurn: unknown;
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
    onServerRequest: ({ method, params }) => {
      if (method === "approval") return { choice: "deny" };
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
      if (!live || sessionId !== live || !pending) return;
      if (
        !turn ||
        typeof payload.subagent_id === "string" ||
        typeof payload.parent_tool_use_id === "string" ||
        typeof payload.parent_thread_id === "string"
      )
        return;
      if (nativeTurn && payload.turn_id && nativeTurn !== payload.turn_id) return;
      if (executionGeneration !== undefined) generation = executionGeneration;
      if (payload.status === "interrupted") interrupted = true;
      if (type === "message.delta" && typeof payload.text === "string" && payload.text) {
        partial += payload.text;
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
      if (type === "message.complete" && typeof payload.text === "string")
        pending.resolve(payload.text);
      if (type === "error") pending.reject(new Error("Hermes 回复失败"));
    },
  });
  await gateway.connect();
  return {
    attach(write: (frame: MindConnectorFrame) => void) {
      send = write;
      context = serveContext(candidate.home, write, (session) =>
        pending && turn && session && (session === storedId || session === live)
          ? { kind: "koto", ...turn }
          : undefined,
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
      const { sessionId, turnId } = frame;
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
      turn = { sessionId, turnId };
      interrupted = false;
      nativeTurn = undefined;
      started = undefined;
      events = [];
      partial = "";
      published = 0;
      const result = { ...turn, eventId: randomUUID(), type: "result" } as const;
      void this.submit(frame, stored, save).then(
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
              /* Keep malformed replies visible as text. */
            }
          }
          emit({ ...result, status: interrupted ? "interrupted" : "complete", text });
        },
        () => emit({ ...result, status: "unknown", text: "" }),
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
      if (!live) {
        const created = stored
          ? await gateway.call("session.resume", { session_id: stored })
          : await gateway.call("session.create", { source: "gui", follow_profile_config: true });
        if (typeof created.session_id !== "string" || !created.session_id)
          throw new Error("无法打开 Hermes 会话");
        live = created.session_id;
        storedId = String(created.stored_session_id ?? stored ?? live);
        save(storedId);
      }
      // An interrupt can arrive while creating the native session. In that
      // case there is no admission to interrupt and we must not submit it.
      if (interrupted) return "";
      const submissionId = frame.turnId;
      const directory = frame.attachments?.length
        ? mkdtempSync(join(tmpdir(), "koto-"))
        : undefined;
      pending = Promise.withResolvers<string>();
      const timer = setTimeout(() => pending?.reject(new Error("Hermes 回复超时")), 30 * 60 * 1000);
      try {
        let text = frame.text;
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
            nativeTurn = raw.turn_id;
            if (typeof raw.execution_generation === "number") generation = raw.execution_generation;
            return raw;
          });
        const [, reply] = await Promise.all([started, pending.promise]);
        return reply;
      } finally {
        clearTimeout(timer);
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
