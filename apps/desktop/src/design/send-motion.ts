import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { captureReadingAnchor, type ReadingAnchor, readingTop } from "./reading-anchor.ts";
import type { Workspace } from "./scenes.ts";
import { isNearBottom, shouldFollowReply } from "./scroll-follow.ts";
import { useDelayedVisible } from "./waiting.tsx";

type Send = {
  key: string;
  localKey: string;
  previous: string | undefined;
  follow: boolean;
  anchor: ReadingAnchor | undefined;
  top: number;
  edge: number | undefined;
  entered: boolean;
  covered?: HTMLElement;
  preview?: HTMLElement;
  revealAfterFlight?: boolean;
  thumbnail: string | undefined;
};

function distance(el: HTMLElement) {
  return Math.max(0, Math.round(el.scrollHeight - el.scrollTop - el.clientHeight));
}

// Keep the physical reading position separate from intent to follow a future reply.
export function useSendMotion(
  key: string,
  coding: boolean,
  starting: boolean,
  w: Workspace,
  scroll: RefObject<HTMLDivElement | null>,
  caughtUp: RefObject<boolean>,
  reduced: boolean,
  thumbnail: string | undefined,
) {
  const send = useRef<Send | null>(null);
  const serial = useRef(0);
  const identities = useRef(new Map<string, string>());
  useLayoutEffect(() => {
    void key;
    const map = identities.current;
    return () => map.clear();
  }, [key]);
  const [away, setAway] = useState(false);
  const turn = w.codingTurns.at(-1);
  const user = coding ? turn?.id : w.assistantMessages.findLast((m) => m.role === "user")?.id;
  const running = coding
    ? w.codingTurns.some((t) => t.isGenerating)
    : w.assistantWaiting !== "none";
  const begin = () => {
    const el = scroll.current;
    if (send.current) uncover(send.current);
    const follow =
      !el ||
      (send.current?.follow ??
        shouldFollowReply({ caughtUp: caughtUp.current, distanceFromBottom: distance(el) }));
    if (el) {
      // Interrupt any smooth follow still running from the previous answer.
      el.scrollTo?.({ top: el.scrollTop, behavior: "instant" });
      const lane = el.querySelector<HTMLElement>(".lane");
      if (lane) lane.style.minHeight = `${el.scrollTop + el.clientHeight - lane.offsetTop}px`;
    }
    send.current = {
      key,
      localKey: `send:${++serial.current}`,
      previous: user,
      follow,
      top: el?.scrollTop ?? 0,
      anchor: el ? captureReadingAnchor(el) : undefined,
      edge: el?.closest(".chat")?.querySelector(".composer")?.getBoundingClientRect().top,
      thumbnail,
      entered: false,
    };
    caughtUp.current = follow;
  };
  const last = w.assistantMessages.at(-1);
  const body = coding
    ? turn?.items.some((i) => i.kind === "markdown" && i.text.trim())
    : last?.role === "assistant" &&
      !last.systemNote &&
      !last.approval &&
      !!(last.text.trim() || last.attachments?.length);
  const current = send.current;
  const matches = !!current && current.key === key;
  const localKey = matches && user !== current.previous ? current.localKey : undefined;
  function messageKey(id: string) {
    if (id === user && localKey) return localKey;
    return identities.current.get(id) ?? id;
  }
  useLayoutEffect(() => {
    if (user && localKey) identities.current.set(user, localKey);
  }, [user, localKey]);
  const received = matches && user !== current.previous && body;
  const waiting = Boolean(matches && !received && running);
  const visible = useDelayedVisible(waiting);

  useLayoutEffect(() => {
    const el = scroll.current;
    const lane = el?.querySelector<HTMLElement>(".lane");
    const pending = current;
    if (!pending) return;
    if (lane && matches && user !== pending.previous && !pending.entered) {
      pending.entered = true;
      enterUser(lane, pending, reduced);
    }
    if (lane && received && !coding) {
      const reply = Array.from(lane.querySelectorAll<HTMLElement>("[data-assistant-bubble]")).at(
        -1,
      );
      if (reply) rise(reply, reduced);
    }
    if (!matches || received || (!running && !starting)) {
      if (received && pending.preview) pending.revealAfterFlight = true;
      else uncover(pending);
      if (lane) lane.style.minHeight = "";
      if (matches) caughtUp.current = Boolean(received && pending.follow);
      send.current = null;
      setAway(false);
      return;
    }
    if (!el || !lane) return;
    pending.key = key;
    const sync = () => {
      if (send.current !== pending) return;
      if (pending.anchor && Math.abs(el.scrollTop - pending.top) < 1) {
        const adjusted = readingTop(el, pending.anchor);
        if (adjusted !== undefined && Math.abs(adjusted - el.scrollTop) >= 1) {
          el.scrollTop = adjusted;
          pending.top = el.scrollTop;
        }
      }
      const near = isNearBottom(distance(el));
      if (near && pending.preview) pending.revealAfterFlight = true;
      else if (near) uncover(pending);
      setAway(!near);
    };
    sync();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(sync);
    observer.observe(lane);
    observer.observe(el);
    return () => observer.disconnect();
  }, [key, current, matches, received, running, starting, scroll, caughtUp, coding, user, reduced]);
  function onScroll(el: HTMLElement, manual: boolean) {
    const pending = send.current;
    if (!pending) return;
    const near = isNearBottom(distance(el));
    setAway(!near);
    if (near || manual) uncover(pending);
    if (manual) {
      pending.follow = near;
      pending.anchor = captureReadingAnchor(el);
      pending.top = el.scrollTop;
    }
    return pending.follow;
  }
  function follow(value: boolean) {
    if (send.current) {
      if (value) uncover(send.current);
      send.current.follow = value;
    }
  }
  return { messageKey, send, begin, onScroll, follow, waiting, received, away, visible };
}

function uncover(send: Send) {
  send.preview?.remove();
  delete send.preview;
  if (!send.covered) return;
  send.covered.style.opacity = "";
  delete send.covered;
}

function rise(node: HTMLElement, reduced: boolean) {
  node.animate?.(
    reduced
      ? [{ opacity: 0 }, { opacity: 1 }]
      : [
          { transform: "translateY(22px) scale(.96)", opacity: 0 },
          { opacity: 1, offset: 0.44 },
          { transform: "none", opacity: 1 },
        ],
    { duration: reduced ? 150 : 175, easing: "cubic-bezier(.22,1,.36,1)" },
  );
}

function enterUser(lane: HTMLElement, pending: Send, reduced: boolean) {
  const row = Array.from(lane.querySelectorAll<HTMLElement>("[data-user-message]")).at(-1);
  const bubble = row?.querySelector<HTMLElement>(".userBubble");
  const box = lane.closest(".chat")?.querySelector<HTMLElement>(".composerAnchor > .composer");
  if (!row || !bubble || !box || !bubble.animate) return;
  const edge = pending.edge ?? box.getBoundingClientRect().top;
  if (pending.follow && bubble.getBoundingClientRect().bottom + 68 <= edge) {
    rise(bubble, reduced);
    return;
  }
  const ghost = document.createElement("div");
  ghost.className = "userBubble sendPreview";
  ghost.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.textContent =
    bubble.querySelector(".userBubbleBody")?.textContent?.trim().slice(0, 240) ?? "";
  const image = bubble.querySelector<HTMLImageElement>("img:not([alt=''])");
  const src = pending.thumbnail ?? image?.src;
  if (src) {
    const thumb = document.createElement("img");
    thumb.src = src;
    thumb.alt = "";
    ghost.append(thumb);
  }
  ghost.append(label);
  // The capsule is a later painted sibling. It occludes the preview along its actual rounded edge.
  box.before(ghost);
  ghost.style.bottom = `${(box.parentElement?.offsetHeight ?? 0) - box.offsetTop - 14}px`;
  const flight = ghost.animate(
    reduced
      ? [{ opacity: 0 }, { opacity: 1, offset: 0.5 }, { opacity: 0 }]
      : [
          {
            transform: "translate(0,0) scale(.9)",
            opacity: 0,
            easing: "cubic-bezier(.2,.78,.3,1)",
          },
          {
            transform: "translate(-17px,-40px) scale(1)",
            opacity: 1,
            offset: 0.44,
            easing: "ease-in-out",
          },
          {
            transform: "translate(-11px,-38px) scale(.98)",
            opacity: 1,
            offset: 0.54,
            easing: "ease-in",
          },
          {
            transform: "translate(0,-8px) scale(.74)",
            opacity: 1,
            offset: 0.76,
            easing: "cubic-bezier(.32,.44,.72,1)",
          },
          { transform: "translate(6px,35px) scale(.25)", opacity: 1 },
        ],
    { duration: reduced ? 180 : 360, easing: "linear", fill: "both" },
  );
  // If only a fragment fits, keep it out of view until the user scrolls or
  // output resumes. This retains the real row and its full layout height.
  row.style.opacity = "0";
  pending.covered = row;
  pending.preview = ghost;
  const remove = () => {
    ghost.remove();
    delete pending.preview;
    if (pending.revealAfterFlight) uncover(pending);
  };
  flight.onfinish = remove;
  flight.oncancel = remove;
}

// Keep the same mounted reader when a creation receipt supplies its permanent
// session ID. Unrelated selections, including other pending creations, reset it.
export function useReadingScope(scope: string, creation: string | undefined) {
  const previous = useRef({ scope, creation, key: scope });
  const prior = previous.current;
  const key =
    (prior.scope === scope && (!creation || !prior.creation || creation === prior.creation)) ||
    (creation && prior.creation === creation)
      ? prior.key
      : creation
        ? `creation:${creation}`
        : scope;
  useLayoutEffect(() => {
    previous.current = { scope, creation, key };
  }, [scope, creation, key]);
  return key;
}
