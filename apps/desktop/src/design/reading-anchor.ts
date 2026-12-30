// Scope anchors to the current scroller. Different conversations can reuse row IDs.
export interface ReadingAnchor {
  turn: string;
  row?: string | undefined;
  offset: number;
  image?: { index: number; fraction: number };
}

function line(el: HTMLElement) {
  return (
    el.getBoundingClientRect().top + (Number.parseFloat(getComputedStyle(el).scrollPaddingTop) || 0)
  );
}

function firstVisible(container: HTMLElement, selector: string, y: number) {
  const rows = container.querySelectorAll<HTMLElement>(selector);
  let lo = 0;
  let hi = rows.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (rows.item(mid).getBoundingClientRect().bottom <= y) lo = mid + 1;
    else hi = mid;
  }
  return rows[lo];
}

export function captureReadingAnchor(el: HTMLElement): ReadingAnchor | undefined {
  const y = line(el);
  const turn = firstVisible(el, "[data-rail-item]", y);
  if (!turn?.dataset.railItem) return;
  const row = firstVisible(turn, "[data-quote-row]", y);
  const target = row ?? turn;
  const anchor: ReadingAnchor = {
    turn: turn.dataset.railItem,
    row: row?.dataset.quoteRow,
    offset: target.getBoundingClientRect().top - y,
  };
  const images = target.querySelectorAll(".richFigure");
  for (let index = 0; index < images.length; index++) {
    const rect = images.item(index).getBoundingClientRect();
    if (rect.top <= y && rect.bottom > y) {
      anchor.image = { index, fraction: (y - rect.top) / rect.height };
      break;
    }
  }
  return anchor;
}

export function readingTop(el: HTMLElement, anchor: ReadingAnchor) {
  const turn = el.querySelector(`[data-rail-item="${CSS.escape(anchor.turn)}"]`);
  const row = anchor.row
    ? turn?.querySelector(`[data-quote-row="${CSS.escape(anchor.row)}"]`)
    : turn;
  if (!row) return;
  const origin = el.scrollTop - line(el);
  const image = anchor.image;
  if (image) {
    const rect = row.querySelectorAll(".richFigure")[image.index]?.getBoundingClientRect();
    if (rect) return origin + rect.top + rect.height * image.fraction;
  }
  return origin + row.getBoundingClientRect().top - anchor.offset;
}
