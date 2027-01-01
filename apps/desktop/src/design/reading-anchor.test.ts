// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { captureReadingAnchor, readingTop } from "./reading-anchor.ts";

it("keeps the paragraph being read on the same line when an earlier figure expands in its row", () => {
  vi.stubGlobal("CSS", { escape: (id: string) => id });
  const el = document.createElement("div");
  el.innerHTML =
    '<div data-rail-item="t"><div data-quote-row="r"><p data-md-start="0"><span class="richFigure"></span></p><p data-md-start="25">阅读位置</p></div></div>';
  let growth = 0;
  function box(element: Element, y: number, height: number, shift = false) {
    element.getBoundingClientRect = () => new DOMRect(0, y + (shift ? growth : 0), 200, height);
  }
  box(el, 0, 250);
  box(el.querySelector("[data-rail-item]")!, -155, 660);
  box(el.querySelector("[data-quote-row]")!, -155, 660);
  box(el.querySelector("p")!, -155, 100);
  box(el.querySelector(".richFigure")!, -155, 100);
  box(el.querySelector("p:last-child")!, -40, 120, true);
  el.scrollTop = 155;
  const anchor = captureReadingAnchor(el);
  growth = 160;
  expect(readingTop(el, anchor!)).toBe(315);
  vi.unstubAllGlobals();
});
