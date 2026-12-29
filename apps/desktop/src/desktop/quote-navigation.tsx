import type { MessageQuote, QuotePoint } from "@koto/protocol/message-quote";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import type { HistoryPagingControls } from "./use-history-auto-load.tsx";

type Navigation = {
  jump: (quote: MessageQuote) => void;
  target?: MessageQuote | undefined;
  finish: (found: boolean) => void;
};
export const QuoteNavigation = createContext<Navigation | null>(null);

export function QuoteProvider({
  source,
  openSide,
  showMain,
  unavailable,
  children,
}: {
  source: string;
  showMain: () => void;
  openSide: (source: string) => boolean;
  unavailable: () => void;
  children: ReactNode;
}) {
  const [pending, setPending] = useState<{ owner: string; quote: MessageQuote }>();
  const target = pending?.owner === source ? pending.quote : undefined;
  useEffect(() => {
    if (pending && pending.owner !== source) setPending(undefined);
  }, [source, pending]);
  function finish(found: boolean) {
    setPending(undefined);
    if (!found) unavailable();
  }
  const expire = useEffectEvent(() => finish(false));
  useEffect(() => {
    if (!target) return;
    const timer = window.setTimeout(() => expire(), 10000);
    return () => window.clearTimeout(timer);
  }, [target]);
  return (
    <QuoteNavigation.Provider
      value={{
        target,
        finish,
        jump(quote) {
          if (!quote.anchor || (quote.source !== source && !openSide(quote.source)))
            return finish(false);
          if (quote.source === source) showMain();
          setPending({ owner: source, quote });
        },
      }}
    >
      {children}
    </QuoteNavigation.Provider>
  );
}

function endpoint(
  region: Element,
  node: Node,
  offset: number,
  end: boolean,
): QuotePoint | undefined {
  const parent = node instanceof Element ? node : node.parentElement;
  const row = parent?.closest<HTMLElement>("[data-quote-row]");
  if (row && region.contains(row)) {
    const prefix = document.createRange();
    prefix.selectNodeContents(row);
    prefix.setEnd(node, offset);
    return { row: row.dataset.quoteRow!, offset: prefix.toString().length };
  }
  // Selecting an entire paragraph can leave the boundary on its parent.
  const boundary = node.childNodes[offset - (end ? 1 : 0)];
  if (!(boundary instanceof Element)) return;
  if (boundary instanceof HTMLElement && boundary.dataset.quoteRow)
    return { row: boundary.dataset.quoteRow, offset: end ? boundary.textContent.length : 0 };
  const candidates = Array.from(boundary.querySelectorAll<HTMLElement>("[data-quote-row]"));
  const edge = candidates.at(end ? -1 : 0);
  if (edge) return { row: edge.dataset.quoteRow!, offset: end ? edge.textContent.length : 0 };
}

export function selectionAnchor(region: Element, range: Range) {
  const start = endpoint(region, range.startContainer, range.startOffset, false);
  const end = endpoint(region, range.endContainer, range.endOffset, true);
  if (start && end) return { start, end };
}

function resolvePoint(row: Element, offset: number) {
  const walk = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const size = node.textContent?.length ?? 0;
    if (offset <= size) return { node, offset };
    offset -= size;
  }
}

function reveal(region: Element, quote: MessageQuote) {
  const anchor = quote.anchor;
  if (!anchor) return false;
  const rows = Array.from(region.querySelectorAll<HTMLElement>("[data-quote-row]"));
  const find = (id: string) => rows.find((row) => row.dataset.quoteRow === id);
  const range = new Range();
  if ("message" in anchor) {
    const row = find(anchor.message);
    if (!row) return false;
    range.selectNodeContents(row);
  } else {
    const first = find(anchor.start.row);
    const last = find(anchor.end.row);
    if (!first || !last) return false;
    const start = resolvePoint(first, anchor.start.offset);
    const end = resolvePoint(last, anchor.end.offset);
    if (!start || !end) return false;
    range.setStart(start.node, start.offset);
    range.setEnd(end.node, end.offset);
    if (
      range.collapsed ||
      (first === last && range.toString().replace(/\s/gu, "") !== quote.text.replace(/\s/gu, ""))
    )
      return false;
  }
  const element =
    range.startContainer instanceof Element
      ? range.startContainer
      : range.startContainer.parentElement;
  if (!element) return false;
  element
    .closest(".userBubble[data-collapsed=true]")
    ?.querySelector<HTMLButtonElement>(".showMoreBtn")
    ?.click();
  // A quoted passage may start far below the top of a long paragraph.
  const scroll = region.closest<HTMLElement>(".sideScroll, .scroll");
  const firstRect = range.getClientRects()[0];
  if (scroll && firstRect) {
    scroll.scrollTop +=
      firstRect.top - scroll.getBoundingClientRect().top - scroll.clientHeight / 3;
  } else {
    element.scrollIntoView({ block: "start", behavior: "instant" });
  }
  const highlight = new Highlight(range);
  CSS.highlights.set("message-quote", highlight);
  window.setTimeout(() => {
    if (CSS.highlights.get("message-quote") === highlight) CSS.highlights.delete("message-quote");
  }, 3000);
  return true;
}

export function useQuoteTarget(source: string, side: boolean, paging?: HistoryPagingControls) {
  const nav = useContext(QuoteNavigation);
  const requested = useRef<number | null | undefined>(undefined);
  useEffect(() => {
    const quote = nav?.target;
    if (!nav || !quote || quote.source !== source) {
      requested.current = undefined;
      return;
    }
    const region = document.querySelector(
      side
        ? "[data-side-chat] .codingTranscript"
        : '.codingTranscript[data-transcript-kind="coding"]',
    );
    if (region && reveal(region, quote)) return nav.finish(true);
    if (paging?.loading) return;
    if (paging?.hasMore && !paging.error && requested.current !== (paging.oldestSeq ?? null)) {
      requested.current = paging.oldestSeq ?? null;
      paging.onLoadOlder();
    } else if (!paging?.hasMore || paging.error) nav.finish(false);
  }, [nav, source, side, paging]);
}
