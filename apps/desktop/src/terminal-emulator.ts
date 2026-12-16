import "@xterm/xterm/css/xterm.css";
import type { TerminalItem } from "@koto/client-core";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { type IMarker, Terminal } from "@xterm/xterm";
import type { TerminalIntent } from "./terminal-access.ts";

// Only xterm's own generated styles receive the current document's nonce.
function terminalDocument() {
  const nonce = document.querySelector<HTMLScriptElement>("script[nonce]")?.nonce;
  return new Proxy(document, {
    get(target, key) {
      if (key === "createElement")
        return (tag: string) => {
          const element = target.createElement(tag);
          // The scrollbar stylesheet is created by the host document. The three
          // internal sheets are attached to the xterm screen, never the page head.
          if (tag === "div" && nonce)
            element.appendChild = <T extends Node>(child: T): T => {
              if (child instanceof HTMLStyleElement && element.classList.contains("xterm-screen"))
                child.nonce = nonce;
              return Node.prototype.appendChild.call(element, child) as T;
            };
          return element;
        };
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
function theme(node: HTMLElement) {
  const css = getComputedStyle(node);
  const color = (key: string) => css.getPropertyValue(`--koto-${key}`).trim();
  return {
    background: color("bg-workbench") || color("bg-pane"),
    foreground: color("text-primary"),
    cursor: color("text-primary"),
    selectionBackground: color("fill-hover"),
  };
}

export type DiagnosticLink = {
  start: number;
  end: number;
  text: string;
  href: string;
};

const diagnosticPattern =
  /(?:^|[\s(['"`])((?:\.?\/|[A-Za-z0-9_.-]+\/)[A-Za-z0-9_./-]*\.[A-Za-z0-9_-]+(?::(\d+)(?::\d+)?|\((\d+)(?:,\d+)?\)))/g;

export function findDiagnosticLinks(line: string): DiagnosticLink[] {
  const results: DiagnosticLink[] = [];
  for (const match of line.matchAll(diagnosticPattern)) {
    const raw = match[1];
    const lineNum = match[2] ?? match[3];
    if (!raw || !lineNum) continue;
    const matchIndex = (match.index ?? 0) + match[0].length - raw.length;
    const prefix = line.slice(Math.max(0, matchIndex - 12), matchIndex);
    if (/(?:https?|file):\/\/\S*$/i.test(prefix)) continue;
    const filePath = raw.replace(/(?::\d+(?::\d+)?|\(\d+(?:,\d+)?\))$/, "");
    results.push({
      start: matchIndex + 1,
      end: matchIndex + raw.length,
      text: raw,
      href: `${filePath}:${lineNum}`,
    });
  }
  return results;
}
export function emulator(
  node: HTMLElement,
  item: TerminalItem,
  send: (action: TerminalIntent) => void,
  link: (href: string) => void,
) {
  const { id } = item;
  function activate(event: MouseEvent, href: string) {
    if (event.isTrusted && event.button === 0) link(href);
  }
  const term = new Terminal({
    cols: item.cols,
    rows: item.rows,
    theme: theme(node),
    fontSize: 13,
    fontFamily: getComputedStyle(node).getPropertyValue("--koto-font-mono"),
    documentOverride: terminalDocument(),
    linkHandler: { activate },
    disableStdin: true,
    scrollback: 5000,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon(activate));
  term.registerLinkProvider({
    provideLinks(bufferLineNumber, callback) {
      const line = term.buffer.active.getLine(bufferLineNumber - 1)?.translateToString(true) ?? "";
      const found = findDiagnosticLinks(line);
      callback(
        found.length
          ? found.map((entry) => ({
              range: {
                start: { x: entry.start, y: bufferLineNumber },
                end: { x: entry.end, y: bufferLineNumber },
              },
              text: entry.text,
              activate: (event) => {
                if (event.button === 0) link(entry.href);
              },
            }))
          : undefined,
      );
    },
  });
  term.open(node);
  term.textarea?.setAttribute("aria-label", "终端输入");
  const markers: IMarker[] = [];
  function mark() {
    const marker = term.registerMarker();
    if (!marker) return;
    markers.push(marker);
    if (markers.length > 500) markers.shift()?.dispose();
  }
  // xterm also emits automatic reports on onData. Suppress unsupported
  // queries at the parser so they never masquerade as a failed user action.
  term.parser.registerDcsHandler({ intermediates: "$", final: "q" }, () => true);
  term.parser.registerCsiHandler({ intermediates: "$", final: "p" }, () => true);
  term.parser.registerCsiHandler({ prefix: "?", intermediates: "$", final: "p" }, () => true);
  term.parser.registerOscHandler(4, (text) => text.includes("?"));
  for (const id of [10, 11, 12])
    term.parser.registerOscHandler(id, (text) => text !== "?" && text.includes("?"));
  term.onData((data) => {
    // Focus reports can be emitted on programmatic focus without a query.
    if (data === "\x1b[I" || data === "\x1b[O") return;
    if (data === "\r") mark();
    send({ kind: "input", id, data });
  });
  term.onBinary((data) => send({ kind: "input", id, data, binary: true }));
  let current = item;
  let shown = false;
  let timer: number | undefined;
  function measure() {
    if (!shown || !node.clientHeight || !node.clientWidth || current.status !== "live") return;
    const size = fit.proposeDimensions();
    if (!size) return;
    const cols = Math.min(1000, size.cols),
      rows = Math.min(500, size.rows);
    if (!Number.isFinite(cols) || !Number.isFinite(rows)) return;
    if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows);
    if (cols !== current.cols || rows !== current.rows) send({ kind: "resize", id, cols, rows });
  }
  const resize = new ResizeObserver(() => {
    clearTimeout(timer);
    timer = window.setTimeout(measure, 60);
  });
  resize.observe(node);
  const appearance = new MutationObserver(() => {
    term.options.theme = theme(node);
  });
  appearance.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme"],
  });
  const pending = new Set<() => void>();
  return {
    write(data: Uint8Array) {
      return new Promise<void>((done) => {
        pending.add(done);
        term.write(data, () => {
          pending.delete(done);
          done();
        });
      });
    },
    update(next: TerminalItem, visible: boolean) {
      const focus = visible && next.status === "live" && (!shown || current.status !== "live");
      shown = visible;
      current = next;
      // Keep parsing hidden output, but xterm must not answer queries as
      // interactive input while Main considers this instance inactive.
      term.options.disableStdin = !visible || next.status !== "live";
      if (visible) {
        measure();
        if (focus) term.focus();
      }
    },
    jump(direction: number) {
      const top = term.buffer.active.viewportY;
      const live = markers.filter((marker) => !marker.isDisposed);
      const target =
        direction < 0
          ? live.findLast((marker) => marker.line < top)
          : live.find((marker) => marker.line > top);
      if (target) term.scrollToLine(target.line);
      else if (direction > 0) term.scrollToBottom();
      else term.scrollToTop();
    },
    clear() {
      term.clear();
    },
    getSelection() {
      return term.getSelection();
    },
    dispose() {
      clearTimeout(timer);
      resize.disconnect();
      appearance.disconnect();
      for (const done of pending) done();
      pending.clear();
      term.dispose();
    },
  };
}
