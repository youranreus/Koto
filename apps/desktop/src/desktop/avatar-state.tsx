import type { MindAvatar } from "@koto/protocol";
import { createContext, type ReactNode, useEffect, useRef, useState } from "react";
import type { DesktopBridge, View } from "../access.ts";

export const moods = {
  idle: "空闲",
  think: "思考中",
  speak: "生成中",
  work: "执行中",
  review: "等待查看",
  ask: "等待确认",
  done: "完成",
  error: "异常",
  sleep: "离线",
};
export type Mood = keyof typeof moods;
export const AvatarContext = createContext<{ appearance?: MindAvatar | undefined; mood: Mood }>({
  mood: "idle",
});

export function avatarMood(a: View["assistant"], done: boolean, unread: boolean): Mood {
  if (a?.binding?.status !== "online") return "sleep";
  if (a.questions?.length || a.dispatch.proposals.some((p) => p.status === "pending")) return "ask";
  const last = a.groups.at(-1)?.messages.at(-1);
  if (a.failed || a.unknown || last?.status === "error" || last?.status === "unknown_outcome")
    return "error";
  if (
    a.stream?.text.trim() ||
    (last?.role === "assistant" && last.status === "streaming" && last.text.trim())
  )
    return "speak";
  if (
    (last?.role === "tool" && last.status === "streaming") ||
    (!a.tasks.stale && a.tasks.tasks.some((task) => task.status === "in_progress"))
  )
    return "work";
  if (a.status === "running" || a.pending || a.stream) return "think";
  return done ? "done" : unread ? "review" : "idle";
}

export function AvatarProvider({
  view,
  bridge,
  active,
  children,
}: {
  view: View;
  bridge: DesktopBridge;
  active: boolean;
  children: ReactNode;
}) {
  const a = view.assistant;
  const { bindingId, avatarRevision, lastViewedReply, sessionId } = a?.binding ?? {};
  const targetKey = view.targetKey ?? "";
  const [resource, setResource] = useState<{ revision: string; appearance: MindAvatar }>();
  useEffect(() => {
    if (!bindingId || !avatarRevision || !bridge.settings) return;
    let closed = false,
      timer: number;
    const load = async () => {
      try {
        const r = await bridge.settings?.({ kind: "avatarGet", bindingId, targetKey });
        if (!closed && r && "appearance" in r && r.revision === avatarRevision) setResource(r);
      } catch {
        if (!closed) timer = window.setTimeout(load, 5000);
      }
    };
    void load();
    return () => {
      closed = true;
      clearTimeout(timer);
    };
  }, [bindingId, avatarRevision, targetKey, bridge]);
  const reply =
    a?.sessionId === sessionId
      ? a?.groups
          .findLast((g) => g.finalReplyId)
          ?.messages.findLast(
            (m) => m.role === "assistant" && m.status === "complete" && m.text.trim(),
          )?.messageId
      : undefined;
  const [seen, setSeen] = useState<string>();
  const unread = !!reply && reply !== lastViewedReply && reply !== seen;
  const [done, setDone] = useState(false);
  const working = !!(a?.pending || a?.status === "running" || a?.stream);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1400);
    return () => clearTimeout(timer);
  }, [done]);
  const previous = useRef({ sessionId, reply, working });
  useEffect(() => {
    const old = previous.current;
    previous.current = { sessionId, reply, working };
    if (old.sessionId === sessionId && old.reply === reply) {
      if (working) setDone(false);
      return;
    }
    setDone(
      !!reply && old.sessionId === sessionId && old.reply !== reply && (old.working || !!old.reply),
    );
  }, [reply, sessionId, working]);
  useEffect(() => {
    if (!unread || !active || !reply || !bindingId) return;
    let closed = false,
      pending = false;
    const timer = setInterval(async () => {
      if (
        pending ||
        !document.hasFocus() ||
        document.hidden ||
        document.querySelector('[role="dialog"]')
      )
        return;
      const node = document.querySelector(
        '[data-rail-item="msg:' + CSS.escape(reply) + '"] .assistantBubbleRow',
      );
      if (!node) return;
      const box = node.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.bottom - 4);
      if (!hit || !node.contains(hit)) return;
      pending = true;
      try {
        const r = await bridge.settings?.({
          kind: "avatarRead",
          targetKey,
          bindingId,
          messageId: reply,
        });
        if (!closed && r && "viewed" in r && r.viewed) setSeen(reply);
      } catch {
        /* Retry while visible. */
      } finally {
        pending = false;
      }
    }, 1000);
    return () => {
      closed = true;
      clearInterval(timer);
    };
  }, [active, unread, bindingId, reply, bridge, targetKey]);
  return (
    <AvatarContext.Provider
      value={{
        appearance: resource?.revision === avatarRevision ? resource?.appearance : undefined,
        mood: avatarMood(a, done, unread),
      }}
    >
      {children}
    </AvatarContext.Provider>
  );
}
