import {
  Button,
  ContextMenu,
  FileIcon,
  Icon,
  kotoReferenceKind,
  Popover,
  Switch,
} from "@koto/design";
import { Fragment, useEffect, useId, useState } from "react";
import { SandboxedHtmlPreview } from "./html-sandbox.tsx";
import {
  computeOrderedListExtraCh,
  getLineNumberDigits,
  serializeTableToHtml,
  serializeTableToMarkdown,
  serializeTableToTsv,
  splitStreamingCode,
  type TableData,
  tokenizeCodeLine,
} from "./rich-content-utils.ts";
import { Modal } from "./shared.tsx";

export interface CopyRecord {
  kind: "text" | "code" | "table-dual" | "table-markdown";
  text: string;
  html?: string | undefined;
  timestampMs: number;
}

export interface FileOpenPayload {
  path: string;
  line?: number | undefined;
  label: string;
}

export interface HtmlPreviewPayload {
  title: string;
  html: string;
}

export type ZoomPayload =
  | { kind: "table"; title: string; table: TableData }
  | { kind: "image"; title: string; caption?: string | undefined; src: string };

export interface RichContentCallbacks {
  sessionKind: "assistant" | "coding";
  collapseLongCode?: boolean | undefined;
  offline?: boolean | undefined;
  onOpenFile?: ((payload: FileOpenPayload) => void) | undefined;
  onOpenHtml?: ((payload: HtmlPreviewPayload) => void) | undefined;
  onOpenLink?: ((url: string, title: string) => void) | undefined;
  onQuoteReference?: ((refStr: string, snippet?: string) => void) | undefined;
  onZoom?: ((payload: ZoomPayload) => void) | undefined;
  onCopyRecord?: ((record: CopyRecord) => void) | undefined;
}

export async function writeClipboardDual(
  tsv: string,
  html: string,
  onRecord?: (record: CopyRecord) => void,
): Promise<void> {
  onRecord?.({ kind: "table-dual", text: tsv, html, timestampMs: Date.now() });
  try {
    if (
      typeof navigator !== "undefined" &&
      navigator.clipboard &&
      "write" in navigator.clipboard &&
      typeof ClipboardItem !== "undefined"
    ) {
      await navigator.clipboard.write([
        new ClipboardItem({
          "text/plain": new Blob([tsv], { type: "text/plain" }),
          "text/html": new Blob([html], { type: "text/html" }),
        }),
      ]);
      return;
    }
  } catch {
    // Fall back to writeText below
  }
  try {
    await navigator.clipboard?.writeText(tsv);
  } catch {
    // Ignore clipboard permission errors in headless environments
  }
}

export async function writeClipboardText(
  text: string,
  kind: CopyRecord["kind"],
  onRecord?: (record: CopyRecord) => void,
): Promise<void> {
  onRecord?.({ kind, text, timestampMs: Date.now() });
  try {
    await navigator.clipboard?.writeText(text);
  } catch {
    // Ignore clipboard permission errors in headless environments
  }
}

export function TimedCopyIconButton({
  label,
  copiedLabel = "已复制",
  onCopy,
  className = "",
  showLabel = false,
}: {
  label: string;
  copiedLabel?: string;
  onCopy: () => void | Promise<void>;
  className?: string;
  showLabel?: boolean;
}) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  return (
    <button
      type="button"
      className={`richIconBtn ${className}`}
      data-copied={copied ? "true" : "false"}
      aria-label={copied ? copiedLabel : label}
      title={copied ? copiedLabel : label}
      onClick={(e) => {
        e.stopPropagation();
        void onCopy();
        setCopied(true);
      }}
    >
      <Icon name={copied ? "check" : "copy"} size="sm" />
      {showLabel && <span>{copied ? copiedLabel : label}</span>}
    </button>
  );
}

// Token-driven inline SVG tide illustration (zero bare hex colors, adapts to light/dark themes)
export function TideCoastGraphic({ title = "东澳湾 16:30 高潮水位实景" }: { title?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 640 360"
      className="tideIllustrationSvg"
      role="img"
      aria-label={title}
    >
      <rect width="640" height="360" className="tideSky" />
      <circle cx="490" cy="92" r="34" className="tideSun" />
      <path
        d="M0 230 Q120 198 240 226 T480 218 T640 232 L640 360 L0 360 Z"
        className="tideWaveFar"
      />
      <path d="M0 262 Q160 238 320 264 T640 256 L640 360 L0 360 Z" className="tideWaveNear" />
      <path d="M40 295 H600" className="tideWaterline" />
      <text x="36" y="48" className="tideIllustTitle">
        {title}
      </text>
      <text x="36" y="74" className="tideIllustSub">
        潮高 2.42 m · 东北风 3 级 · 能见度 14 km
      </text>
    </svg>
  );
}

export const TIDE_COAST_IMAGE = "tide-coast";

// Bound the animated tail. The stable prefix stays selectable and never replays
// when a new token arrives. No timers, no extra characters in copied Markdown.
function StreamingRun({ text }: { text: string }) {
  const [run, setRun] = useState(() => ({ text, starts: [0] }));
  if (text !== run.text) {
    const starts =
      text.startsWith(run.text) && run.text ? [...run.starts.slice(-15), run.text.length] : [0];
    setRun({ text, starts });
  }
  return (
    <>
      {text.slice(0, run.starts[0])}
      {run.starts.map((start, i) => (
        <span className="streamDelta" key={start}>
          {text.slice(start, run.starts[i + 1])}
        </span>
      ))}
    </>
  );
}

function InlineRichText({
  text,
  callbacks,
  streaming,
}: {
  text: string;
  callbacks: RichContentCallbacks;
  streaming?: boolean;
}) {
  // Parse inline tokens: bold (**...**), inline code (`...`), inline math ($...$),
  // markdown links ([label](href)), and file:line tokens (`src/chart.ts:18`)
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\$[^$\n]+\$|\[[^\]]+\]\([^)]+\))/g;
  const parts = text.split(pattern);
  let offset = 0;

  return (
    <>
      {parts.map((part, idx) => {
        const start = offset;
        offset += part.length;
        const key = `${idx}-${part.slice(0, 12)}`;
        if (part.startsWith("**") && part.endsWith("**")) {
          return <strong key={key}>{part.slice(2, -2)}</strong>;
        }
        if (part.startsWith("`") && part.endsWith("`")) {
          const inner = part.slice(1, -1);
          const fileMatch = /^([\w./-]+\.[a-z0-9]+)(?::(\d+)(?:-\d+)?)?$/i.exec(inner);
          if (fileMatch && callbacks.sessionKind === "coding" && callbacks.onOpenFile) {
            const path = fileMatch[1] ?? inner;
            const line = fileMatch[2] ? Number(fileMatch[2]) : undefined;
            return (
              <button
                key={key}
                type="button"
                className="fileLinkInline"
                onClick={() => callbacks.onOpenFile?.({ path, line, label: inner })}
              >
                <FileIcon path={path} />
                <span>{inner}</span>
              </button>
            );
          }
          return (
            <code key={key} className="inlineCode">
              {inner}
            </code>
          );
        }
        if (part.startsWith("$") && part.endsWith("$") && part.length > 2) {
          return (
            <span key={key} className="mathInline" role="math" aria-label={part.slice(1, -1)}>
              {formatMathUnicode(part.slice(1, -1))}
            </span>
          );
        }
        const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
        if (linkMatch) {
          const label = linkMatch[1] ?? "";
          const href = linkMatch[2] ?? "";
          const kotoKind = kotoReferenceKind(href);
          if (kotoKind) {
            return (
              <button
                key={key}
                type="button"
                className="inlineMentionTag"
                data-mention-kind={kotoKind}
                disabled={!callbacks.onOpenLink}
                onClick={() => callbacks.onOpenLink?.(href, label)}
              >
                <Icon
                  name={
                    kotoKind === "machine"
                      ? "laptop"
                      : kotoKind === "project"
                        ? "folder"
                        : kotoKind === "session"
                          ? "messages"
                          : "columns-2"
                  }
                  size="sm"
                />
                <span>{label}</span>
              </button>
            );
          }
          const fileRef = /^file:(?:\/\/)?([\w./-]+?)(?::(\d+))?$/.exec(href);
          if (fileRef && callbacks.onOpenFile) {
            const path = fileRef[1] ?? label;
            const line = fileRef[2] ? Number(fileRef[2]) : undefined;
            return (
              <button
                key={key}
                type="button"
                className="fileLinkInline"
                onClick={() => callbacks.onOpenFile?.({ path, line, label })}
              >
                <FileIcon path={path} />
                <span>{label}</span>
              </button>
            );
          }
          return (
            <button
              key={key}
              type="button"
              className="inlineLink"
              disabled={!callbacks.onOpenLink}
              onClick={() => callbacks.onOpenLink?.(href, label)}
            >
              <span>{label}</span>
              <Icon name="arrow-up-right" size="xs" />
            </button>
          );
        }
        return streaming && part ? (
          <StreamingRun key={`text-${start}`} text={part} />
        ) : (
          <Fragment key={key}>{part}</Fragment>
        );
      })}
    </>
  );
}

function formatMathUnicode(expr: string): string {
  const subs: Record<string, string> = {
    "0": "₀",
    "1": "₁",
    "2": "₂",
    "3": "₃",
    "4": "₄",
    "5": "₅",
    "6": "₆",
    "7": "₇",
    "8": "₈",
    "9": "₉",
    i: "ᵢ",
  };
  const sups: Record<string, string> = {
    "0": "⁰",
    "1": "¹",
    "2": "²",
    "3": "³",
    "4": "⁴",
    "5": "⁵",
    "6": "⁶",
    "7": "⁷",
    "8": "⁸",
    "9": "⁹",
  };
  return expr
    .replaceAll(/\\text\{([^}]+)\}/g, "$1")
    .replaceAll("\\cos", "cos")
    .replaceAll("\\sin", "sin")
    .replaceAll("\\tan", "tan")
    .replaceAll("\\pi", "π")
    .replaceAll("\\omega", "ω")
    .replaceAll("\\phi", "φ")
    .replaceAll("\\Delta", "Δ")
    .replaceAll("\\sum", "∑")
    .replaceAll("\\int", "∫")
    .replaceAll("\\cdot", "·")
    .replaceAll("\\times", "×")
    .replaceAll("\\le", "≤")
    .replaceAll("\\ge", "≥")
    .replaceAll("\\approx", "≈")
    .replaceAll(/\^\{?([0-9])\}?/g, (_, d: string) => sups[d] ?? d)
    .replaceAll(/_\{?([0-9i])\}?/g, (_, d: string) => subs[d] ?? d);
}

function MathBlock({ expr }: { expr: string }) {
  // Handle simple \frac{a}{b} nicely
  const fracMatch = /^(.*?)\\frac\{([^}]+)\}\{([^}]+)\}(.*)$/.exec(expr.trim());
  return (
    <div className="mathBlock" role="math" aria-label={expr.trim()}>
      {fracMatch ? (
        <span className="mathExpr">
          <span>{formatMathUnicode(fracMatch[1] ?? "")}</span>
          <span className="mathFrac">
            <span className="mathNum">{formatMathUnicode(fracMatch[2] ?? "")}</span>
            <span className="mathDen">{formatMathUnicode(fracMatch[3] ?? "")}</span>
          </span>
          <span>{formatMathUnicode(fracMatch[4] ?? "")}</span>
        </span>
      ) : (
        <span className="mathExpr">{formatMathUnicode(expr.trim())}</span>
      )}
    </div>
  );
}

function TideChartBlock({ title }: { title: string }) {
  const points = [
    { label: "04:00", h: 0.7 },
    { label: "08:00", h: 1.8 },
    { label: "12:00", h: 1.1 },
    { label: "16:30", h: 2.4 },
    { label: "20:00", h: 1.5 },
    { label: "23:30", h: 0.9 },
  ];
  const width = 460;
  const height = 160;
  const padX = 36;
  const padY = 22;
  const stepX = (width - padX * 2) / (points.length - 1);
  const coords = points.map((pt, i) => ({
    ...pt,
    x: padX + i * stepX,
    y: height - padY - (pt.h / 2.8) * (height - padY * 2),
  }));
  const linePath = coords
    .map((c, i) => `${i === 0 ? "M" : "L"}${c.x.toFixed(1)},${c.y.toFixed(1)}`)
    .join(" ");
  const areaPath = `${linePath} L${coords[coords.length - 1]?.x ?? width},${height - padY} L${padX},${height - padY} Z`;

  return (
    <figure className="chartBlock" aria-label={title}>
      <figcaption>{title}</figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} className="chartSvg" role="img" aria-label={title}>
        <line
          x1={padX}
          y1={height - padY}
          x2={width - padX}
          y2={height - padY}
          className="chartAxis"
        />
        <line x1={padX} y1={padY} x2={width - padX} y2={padY} className="chartGrid" />
        <path d={areaPath} className="chartArea" />
        <path d={linePath} className="chartLine" />
        {coords.map((c) => (
          <g key={c.label}>
            <circle cx={c.x} cy={c.y} r={3.5} className="chartDot" />
            <text x={c.x} y={c.y - 8} textAnchor="middle" className="chartVal">
              {c.h.toFixed(1)}m
            </text>
            <text x={c.x} y={height - 5} textAnchor="middle" className="chartTick">
              {c.label}
            </text>
          </g>
        ))}
      </svg>
    </figure>
  );
}

function FlowchartBlock({ title }: { title: string }) {
  const nodes = ["读取刻度配置", "校验潮位采样", "生成预览图表"];
  return (
    <figure className="chartBlock" aria-label={title}>
      <figcaption>{title}</figcaption>
      <svg viewBox="0 0 460 76" className="chartSvg" role="img" aria-label={title}>
        {nodes.map((label, i) => {
          const x = 14 + i * 154;
          return (
            <g key={label}>
              <rect x={x} y={18} width={124} height={40} rx={8} className="flowNode" />
              <text x={x + 62} y={43} textAnchor="middle" className="flowLabel">
                {label}
              </text>
              {i < nodes.length - 1 && (
                <path d={`M${x + 124} 38 H${x + 152}`} className="flowEdge" />
              )}
            </g>
          );
        })}
      </svg>
    </figure>
  );
}

export function SyntaxHighlightedLine({ text, lang }: { text: string; lang: string }) {
  if (!text) return <> </>;
  const tokens = tokenizeCodeLine(text, lang);
  let offset = 0;
  const keyed = tokens.map((tok) => {
    const start = offset;
    offset += tok.text.length;
    return { ...tok, key: `${start}:${tok.kind}` };
  });
  return (
    <>
      {keyed.map((tok) =>
        tok.kind === "plain" ? (
          <Fragment key={tok.key}>{tok.text}</Fragment>
        ) : (
          <span key={tok.key} className={`tok-${tok.kind}`}>
            {tok.text}
          </span>
        ),
      )}
    </>
  );
}

export function CodeBlockView({
  code,
  lang,
  streaming = false,
  startLine = 1,
  chunkPosition,
  fullCode,
  fileHeader,
  callbacks,
}: {
  code: string;
  lang: string;
  streaming?: boolean | undefined;
  startLine?: number | undefined;
  chunkPosition?: "first" | "middle" | "end" | undefined;
  fullCode?: string | undefined;
  fileHeader?: string | undefined;
  callbacks: RichContentCallbacks;
}) {
  const split = splitStreamingCode(code, streaming);
  const digits = getLineNumberDigits(startLine, split.lines);
  const shouldAutoCollapse =
    !streaming && (callbacks.collapseLongCode ?? true) && split.lines > 14 && lang !== "html";

  const [collapsed, setCollapsed] = useState(shouldAutoCollapse);
  const [wrap, setWrap] = useState(false);
  const [showLines, setShowLines] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const wrapSwitchId = useId();
  const linesSwitchId = useId();

  useEffect(() => {
    setCollapsed(shouldAutoCollapse);
  }, [shouldAutoCollapse]);

  const prefixLines = split.prefix
    ? (split.prefix.endsWith("\n") ? split.prefix.slice(0, -1) : split.prefix).split("\n")
    : [];
  const allDisplayLines: { lineNumber: number; text: string; isTail: boolean }[] = [
    ...prefixLines.map((line, i) => ({ lineNumber: startLine + i, text: line, isTail: false })),
    ...(split.tail
      ? [{ lineNumber: startLine + prefixLines.length, text: split.tail, isTail: true }]
      : []),
  ];
  if (allDisplayLines.length === 0) {
    allDisplayLines.push({ lineNumber: startLine, text: "", isTail: false });
  }

  const visibleLines = collapsed ? allDisplayLines.slice(0, 10) : allDisplayLines;
  const endLine = startLine + Math.max(1, visibleLines.length) - 1;
  const copySource = fullCode ?? code;
  const showCopy = chunkPosition !== "middle" && chunkPosition !== "end";
  const isHtml = lang === "html";
  const hasHeader = Boolean(fileHeader) || streaming;
  const quoteLabel = fileHeader ? `${fileHeader}:${startLine}-${endLine}` : undefined;

  return (
    <div
      className={`codeBlock ${settingsOpen ? "settingsOpen" : ""}`}
      data-lang={lang || "text"}
      data-streaming={streaming ? "true" : "false"}
      data-wrap={wrap ? "true" : "false"}
      data-line-numbers={showLines ? "true" : "false"}
      data-collapsed={collapsed ? "true" : "false"}
      data-chunk-position={chunkPosition ?? "single"}
    >
      {/* Floating top-right elevated action pill (Grok Build 3.35.4: [preview?] [quote] [copy] [settings]) */}
      <div className="codeFloatingPill" role="toolbar" aria-label="代码块操作">
        {isHtml && !streaming && callbacks.onOpenHtml && (
          <button
            type="button"
            className="codePillPreviewBtn"
            onClick={() => {
              const titleMatch = /<title>([^<]+)<\/title>/i.exec(copySource)?.[1]?.trim();
              callbacks.onOpenHtml?.({
                title: callbacks.onCopyRecord
                  ? "潮汐预报"
                  : fileHeader || titleMatch || "HTML 预览",
                html: copySource,
              });
            }}
          >
            <Icon name="layout-template" size="xs" />
            <span>预览 HTML</span>
          </button>
        )}
        {callbacks.onQuoteReference && (quoteLabel || copySource.trim()) && (
          <button
            type="button"
            className="richIconBtn codePillIconBtn"
            aria-label="引用此代码块"
            title="引用到对话"
            onClick={() =>
              callbacks.onQuoteReference?.(
                quoteLabel || (lang ? `${lang} 代码片段` : "代码片段"),
                copySource,
              )
            }
          >
            <Icon name="undo-2" size="sm" />
          </button>
        )}
        {showCopy && (
          <TimedCopyIconButton
            label="复制代码"
            className="codePillIconBtn"
            onCopy={() => writeClipboardText(copySource, "code", callbacks.onCopyRecord)}
          />
        )}
        <Popover.Root open={settingsOpen} onOpenChange={setSettingsOpen}>
          <Popover.Trigger asChild>
            <button
              type="button"
              className="richIconBtn codePillIconBtn"
              aria-label="代码块设置"
              title="代码块设置"
              aria-expanded={settingsOpen}
              data-code-settings-trigger="true"
            >
              <Icon name="sliders" size="sm" />
            </button>
          </Popover.Trigger>
          <Popover.Content
            align="end"
            side="bottom"
            sideOffset={6}
            className="codeSettingsPopoverContent"
          >
            <div className="codeSettingsPopover" data-code-settings-popover="true">
              <div className="codeSettingRow">
                <label htmlFor={wrapSwitchId}>自动换行</label>
                <Switch
                  id={wrapSwitchId}
                  className="codeSettingSwitch"
                  aria-label="自动换行"
                  checked={wrap}
                  onCheckedChange={setWrap}
                />
              </div>
              <div className="codeSettingRow">
                <label htmlFor={linesSwitchId}>显示行号</label>
                <Switch
                  id={linesSwitchId}
                  className="codeSettingSwitch"
                  aria-label="显示行号"
                  checked={showLines}
                  onCheckedChange={setShowLines}
                />
              </div>
            </div>
          </Popover.Content>
        </Popover.Root>
      </div>

      {hasHeader && (
        <div className="codeBlockHeader">
          <div className="codeBlockMeta">
            {fileHeader && (
              <>
                <button
                  type="button"
                  className="codeFileLink"
                  disabled={!callbacks.onOpenFile}
                  onClick={() =>
                    callbacks.onOpenFile?.({
                      path: fileHeader,
                      line: startLine,
                      label: fileHeader,
                    })
                  }
                >
                  <FileIcon path={fileHeader} />
                  <span>{fileHeader}</span>
                </button>
                <span className="codeLineRange">
                  第 {startLine}–{endLine} 行
                </span>
              </>
            )}
            {streaming && <span className="codeStreamTag">生成中</span>}
          </div>
        </div>
      )}

      <div className="codeScroll koto-scroll-area" data-code-scroll="true">
        <pre className="codePre">
          <code className="codeLines" style={{ ["--line-digits" as string]: digits }}>
            {visibleLines.map((line) => (
              <span
                key={`${line.lineNumber}-${line.isTail ? "tail" : "done"}`}
                className={line.isTail ? "codeLine streamingTail" : "codeLine"}
                data-streaming-tail={line.isTail ? "true" : undefined}
              >
                {showLines && (
                  <span className="codeLineNo" aria-hidden="true">
                    {String(line.lineNumber).padStart(digits, " ")}
                  </span>
                )}
                <span className="codeLineText">
                  <SyntaxHighlightedLine text={line.text} lang={lang} />
                  {line.isTail && <span className="streamCursor" aria-hidden="true" />}
                </span>
              </span>
            ))}
          </code>
        </pre>
      </div>
      {split.lines > 14 && !streaming && (
        <button
          type="button"
          className="codeCollapseToggle"
          aria-expanded={!collapsed}
          onClick={() => setCollapsed((v) => !v)}
        >
          <span>{collapsed ? `展开其余 ${split.lines - 10} 行代码` : "收起长代码"}</span>
          <Icon name={collapsed ? "chevron-down" : "chevron-up"} size="xs" />
        </button>
      )}
    </div>
  );
}

function TableMarkup({ table, className }: { table: TableData; className: string }) {
  return (
    <table className={className}>
      <thead>
        <tr>
          {table.headers.map((header) => (
            <th key={header}>{header}</th>
          ))}
        </tr>
      </thead>
      <tbody>
        {table.rows.map((row) => {
          const rowKey = row.join("\u001f");
          return (
            <tr key={rowKey}>
              {row.map((cell, cellIdx) => (
                <td key={`${rowKey}:${table.headers[cellIdx] ?? cell}`}>{cell}</td>
              ))}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

export function RichTableView({
  table,
  title = "数据表",
  callbacks,
}: {
  table: TableData;
  title?: string;
  callbacks: RichContentCallbacks;
}) {
  const tsv = serializeTableToTsv(table);
  const html = serializeTableToHtml(table);
  const markdown = serializeTableToMarkdown(table);

  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div className="tableCard" data-rich-table="true">
          <div className="tableToolbar" role="toolbar" aria-label="表格操作">
            <TimedCopyIconButton
              label="复制表格"
              onCopy={() => writeClipboardDual(tsv, html, callbacks.onCopyRecord)}
            />
            {callbacks.onZoom && (
              <button
                type="button"
                className="richIconBtn"
                aria-label="放大表格"
                title="放大表格"
                onClick={() => callbacks.onZoom?.({ kind: "table", title, table })}
              >
                <Icon name="maximize" size="sm" />
              </button>
            )}
          </div>
          <div className="tableScroll koto-scroll-area" data-table-scroll="true">
            <TableMarkup table={table} className="richTable" />
          </div>
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Content>
        <ContextMenu.Item
          onSelect={() => void writeClipboardDual(tsv, html, callbacks.onCopyRecord)}
        >
          <Icon name="copy" size="sm" />
          复制为表格
        </ContextMenu.Item>
        <ContextMenu.Item
          onSelect={() =>
            void writeClipboardText(markdown, "table-markdown", callbacks.onCopyRecord)
          }
        >
          <Icon name="code" size="sm" />
          复制 Markdown 原文
        </ContextMenu.Item>
        {callbacks.onZoom && (
          <>
            <ContextMenu.Separator />
            <ContextMenu.Item onSelect={() => callbacks.onZoom?.({ kind: "table", title, table })}>
              <Icon name="maximize" size="sm" />
              放大查看
            </ContextMenu.Item>
          </>
        )}
      </ContextMenu.Content>
    </ContextMenu.Root>
  );
}

export function RichImageView({
  src,
  alt,
  caption,
  broken = false,
  mediaOnly = false,
  callbacks,
}: {
  src: string;
  alt: string;
  caption?: string | undefined;
  broken?: boolean | undefined;
  mediaOnly?: boolean | undefined;
  callbacks: RichContentCallbacks;
}) {
  if (broken || callbacks.offline) {
    return (
      <div className="imageFallback" role="img" aria-label={`${alt}（离线无法加载）`}>
        <Icon name="image" size="lg" />
        <span>{alt}</span>
        <small>{callbacks.offline ? "当前离线，暂无法加载图片" : "图片加载失败"}</small>
      </div>
    );
  }
  return (
    <figure className={mediaOnly ? "richFigure mediaOnlyFigure" : "richFigure"}>
      <button
        type="button"
        className="imageTrigger"
        disabled={!callbacks.onZoom}
        aria-label={`放大图片：${alt}`}
        onClick={() => callbacks.onZoom?.({ kind: "image", title: alt, caption, src })}
      >
        {src === TIDE_COAST_IMAGE ? <TideCoastGraphic title={alt} /> : <img src={src} alt={alt} />}
        <span className="imageZoomHint">
          <Icon name="maximize" size="xs" />
        </span>
      </button>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  );
}

interface ParsedBlock {
  type:
    | "heading"
    | "paragraph"
    | "code"
    | "table"
    | "ul"
    | "ol"
    | "quote"
    | "math"
    | "chart"
    | "flowchart"
    | "image"
    | "linkCard";
  level?: number;
  text?: string;
  lang?: string;
  fileHeader?: string | undefined;
  streaming?: boolean | undefined;
  startLine?: number | undefined;
  chunkPosition?: "first" | "middle" | "end" | undefined;
  fullCode?: string | undefined;
  table?: TableData;
  items?: string[];
  start?: number;
  url?: string;
  title?: string | undefined;
  desc?: string;
  src?: string;
  alt?: string;
}

function parseMarkdownBlocks(
  text: string,
  sessionKind: "assistant" | "coding",
  streaming = false,
): ParsedBlock[] {
  const lines = text.split("\n");
  const blocks: ParsedBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code / chart / mermaid block
    const fence = /^```([\w+-]*)(?:\s+(.*))?$/.exec(trimmed);
    if (fence) {
      const lang = (fence[1] ?? "").toLowerCase();
      const meta = (fence[2] ?? "").trim();
      const codeLines: string[] = [];
      i++;
      let closed = false;
      while (i < lines.length) {
        if ((lines[i] ?? "").trim() === "```") {
          closed = true;
          i++;
          break;
        }
        codeLines.push(lines[i] ?? "");
        i++;
      }
      const code = codeLines.join("\n");
      if (lang === "chart" && closed) {
        blocks.push({ type: "chart", title: meta || code.trim() || "东澳湾潮位曲线" });
      } else if (lang === "mermaid" && closed) {
        blocks.push({ type: "flowchart", title: meta || "执行流程示意图" });
      } else {
        const fileMatch = /\bfile=([^\s]+)/.exec(meta);
        const chunkMatch = /\bchunk=(first|middle|end)(?::([^\s]+))?/.exec(meta);
        const startMatch = /\bstart=(\d+)/.exec(meta);
        blocks.push({
          type: "code",
          lang,
          text: code,
          fileHeader: fileMatch?.[1],
          chunkPosition: chunkMatch?.[1] as "first" | "middle" | "end" | undefined,
          startLine: startMatch ? Number(startMatch[1]) : undefined,
          title: chunkMatch?.[2],
          streaming: streaming && !closed,
        });
      }
      continue;
    }

    // Display math block $$ ... $$
    if (trimmed.startsWith("$$")) {
      const rest = trimmed.slice(2);
      if (rest.endsWith("$$") && rest.length > 2) {
        blocks.push({ type: "math", text: rest.slice(0, -2) });
        i++;
        continue;
      }
      const mathLines: string[] = [];
      if (rest) mathLines.push(rest);
      i++;
      while (i < lines.length) {
        const cur = (lines[i] ?? "").trim();
        if (cur.endsWith("$$")) {
          if (cur.length > 2) mathLines.push(cur.slice(0, -2));
          i++;
          break;
        }
        mathLines.push(cur);
        i++;
      }
      blocks.push({ type: "math", text: mathLines.join(" ") });
      continue;
    }

    // Markdown image standalone ![alt](src)
    const imgMatch = /^!\[([^\]]*)\]\(([^)]+)\)$/.exec(trimmed);
    if (imgMatch) {
      const alt = imgMatch[1] || "图片";
      const rawSrc = imgMatch[2] ?? "";
      const src = rawSrc === "tide-coast" ? TIDE_COAST_IMAGE : rawSrc;
      blocks.push({ type: "image", alt, src });
      i++;
      continue;
    }

    // Standalone link paragraph -> independent link card in assistant sessions (Appendix B §2)
    const soloLink = /^\[([^\]]+)\]\((https?:\/\/[^)]+)\)(?:\s*—\s*(.+))?$/.exec(trimmed);
    if (soloLink && sessionKind === "assistant") {
      blocks.push({
        type: "linkCard",
        title: soloLink[1] ?? "",
        url: soloLink[2] ?? "",
        desc: soloLink[3]?.trim() || "点击查看参考说明",
      });
      i++;
      continue;
    }

    // Heading H1..H5
    const heading = /^(#{1,5})\s+(.+)$/.exec(trimmed);
    if (heading) {
      blocks.push({
        type: "heading",
        level: heading[1]?.length ?? 2,
        text: heading[2] ?? "",
      });
      i++;
      continue;
    }

    // Markdown GFM Table (suppress incomplete 1-2 line pipe candidate while streaming per Appendix B §2)
    if (trimmed.startsWith("|") && trimmed.includes("|")) {
      const nextTrimmed = (lines[i + 1] ?? "").trim();
      const isSep = /^\|?[\s:-]+\|[\s|:-]+$/.test(nextTrimmed);
      if (isSep) {
        const parseRow = (r: string) =>
          r
            .trim()
            .replace(/^\|/, "")
            .replace(/\|$/, "")
            .split("|")
            .map((c) => c.trim());
        const headers = parseRow(trimmed);
        i += 2;
        const rows: string[][] = [];
        while (i < lines.length) {
          const rowLine = (lines[i] ?? "").trim();
          if (!rowLine.startsWith("|")) break;
          rows.push(parseRow(rowLine));
          i++;
        }
        blocks.push({ type: "table", table: { headers, rows } });
        continue;
      }
      if (streaming && lines.length - i <= 2) {
        // Hold candidate pipe table lines until separator arrives
        break;
      }
    }

    // Blockquote
    if (trimmed.startsWith(">")) {
      const qLines: string[] = [];
      while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
        qLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
        i++;
      }
      blocks.push({ type: "quote", text: qLines.join("\n") });
      continue;
    }

    // Unordered list
    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test((lines[i] ?? "").trim())) {
        items.push((lines[i] ?? "").trim().replace(/^[-*]\s+/, ""));
        i++;
      }
      blocks.push({ type: "ul", items });
      continue;
    }

    // Ordered list
    const olStart = /^(\d+)\.\s+/.exec(trimmed);
    if (olStart) {
      const start = Number(olStart[1] ?? 1);
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? "").trim())) {
        items.push((lines[i] ?? "").trim().replace(/^\d+\.\s+/, ""));
        i++;
      }
      blocks.push({ type: "ol", start, items });
      continue;
    }

    // Paragraph (collect until blank line or block starter)
    const paraLines: string[] = [line];
    i++;
    while (i < lines.length) {
      const next = (lines[i] ?? "").trim();
      if (
        !next ||
        next.startsWith("```") ||
        next.startsWith("$$") ||
        next.startsWith("#") ||
        next.startsWith(">") ||
        next.startsWith("|") ||
        /^[-*]\s+/.test(next) ||
        /^\d+\.\s+/.test(next) ||
        /^!\[/.test(next)
      ) {
        break;
      }
      paraLines.push(lines[i] ?? "");
      i++;
    }
    blocks.push({ type: "paragraph", text: paraLines.join("\n") });
  }

  // Link cross-chunk code blocks sharing a chunk group id so the first chunk carries fullCode
  const chunkGroups = new Map<string, ParsedBlock[]>();
  for (const b of blocks) {
    if (b.type === "code" && b.chunkPosition && b.title) {
      const list = chunkGroups.get(b.title) ?? [];
      list.push(b);
      chunkGroups.set(b.title, list);
    }
  }
  for (const group of chunkGroups.values()) {
    const combined = group.map((b) => b.text ?? "").join("\n");
    const first = group.find((b) => b.chunkPosition === "first") ?? group[0];
    if (first) first.fullCode = combined;
  }

  return blocks;
}

export function RichMarkdown({
  text,
  streaming = false,
  callbacks,
}: {
  text: string;
  streaming?: boolean | undefined;
  callbacks: RichContentCallbacks;
}) {
  const blocks = parseMarkdownBlocks(text, callbacks.sessionKind, streaming);
  return (
    <div
      className={`richMarkdown ${callbacks.sessionKind === "assistant" ? "richAssistant" : "richCoding"}`}
    >
      {blocks.map((block, idx) => {
        const key = `${block.type}-${idx}`;
        switch (block.type) {
          case "heading": {
            const level = block.level ?? 2;
            const content = (
              <InlineRichText text={block.text ?? ""} callbacks={callbacks} streaming={streaming} />
            );
            if (level === 1) return <h1 key={key}>{content}</h1>;
            if (level === 2) return <h2 key={key}>{content}</h2>;
            if (level === 3) return <h3 key={key}>{content}</h3>;
            if (level === 4) return <h4 key={key}>{content}</h4>;
            return <h5 key={key}>{content}</h5>;
          }
          case "paragraph":
            return (
              <p key={key}>
                <InlineRichText
                  text={block.text ?? ""}
                  callbacks={callbacks}
                  streaming={streaming}
                />
              </p>
            );
          case "quote":
            return (
              <blockquote key={key}>
                <InlineRichText
                  text={block.text ?? ""}
                  callbacks={callbacks}
                  streaming={streaming}
                />
              </blockquote>
            );
          case "ul":
            return (
              <ul key={key}>
                {(block.items ?? []).map((item) => (
                  <li key={item}>
                    <InlineRichText text={item} callbacks={callbacks} streaming={streaming} />
                  </li>
                ))}
              </ul>
            );
          case "ol": {
            const start = block.start ?? 1;
            const extraCh = computeOrderedListExtraCh(start, block.items?.length ?? 0);
            return (
              <ol
                key={key}
                start={start}
                style={{ paddingInlineStart: `calc(24px + ${extraCh}ch)` }}
              >
                {(block.items ?? []).map((item) => (
                  <li key={item}>
                    <InlineRichText text={item} callbacks={callbacks} streaming={streaming} />
                  </li>
                ))}
              </ol>
            );
          }
          case "code":
            return (
              <CodeBlockView
                key={key}
                code={block.text ?? ""}
                lang={block.lang ?? ""}
                fileHeader={block.fileHeader}
                startLine={block.startLine}
                chunkPosition={block.chunkPosition}
                fullCode={block.fullCode}
                streaming={block.streaming}
                callbacks={callbacks}
              />
            );
          case "table":
            return block.table ? (
              <RichTableView key={key} table={block.table} callbacks={callbacks} />
            ) : null;
          case "math":
            return <MathBlock key={key} expr={block.text ?? ""} />;
          case "chart":
            return <TideChartBlock key={key} title={block.title ?? "潮位曲线"} />;
          case "flowchart":
            return <FlowchartBlock key={key} title={block.title ?? "流程示意图"} />;
          case "image":
            return (
              <RichImageView
                key={key}
                src={block.src ?? TIDE_COAST_IMAGE}
                alt={block.alt ?? "图片"}
                callbacks={callbacks}
              />
            );
          case "linkCard": {
            let domain = block.url ?? "";
            try {
              domain = new URL(block.url ?? "").hostname;
            } catch {
              // keep raw
            }
            return (
              <button
                key={key}
                type="button"
                className="assistantLinkCard"
                disabled={!callbacks.onOpenLink}
                onClick={() => callbacks.onOpenLink?.(block.url ?? "", block.title ?? "")}
              >
                <span className="linkCardIcon">
                  <Icon name="link" size="base" />
                </span>
                <span className="linkCardBody">
                  <strong>{block.title}</strong>
                  <small>{block.desc}</small>
                  <span className="linkCardDomain">{domain}</span>
                </span>
                <Icon name="arrow-up-right" size="sm" />
              </button>
            );
          }
          default:
            return null;
        }
      })}
    </div>
  );
}

export function ZoomOverlay({
  payload,
  close,
  onCopyRecord,
}: {
  payload: ZoomPayload;
  close: () => void;
  onCopyRecord?: ((record: CopyRecord) => void) | undefined;
}) {
  const [scale, setScale] = useState(1);

  return (
    <Modal title={payload.title} close={close} wide>
      <div className="zoomOverlayBody" data-zoom-overlay={payload.kind}>
        {payload.kind === "table" ? (
          <>
            <div className="zoomOverlayBar">
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  void writeClipboardDual(
                    serializeTableToTsv(payload.table),
                    serializeTableToHtml(payload.table),
                    onCopyRecord,
                  )
                }
              >
                <Icon name="copy" size="sm" />
                复制为表格
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() =>
                  void writeClipboardText(
                    serializeTableToMarkdown(payload.table),
                    "table-markdown",
                    onCopyRecord,
                  )
                }
              >
                <Icon name="code" size="sm" />
                复制 Markdown 原文
              </Button>
            </div>
            <section className="zoomTableSheet koto-scroll-area" aria-label="放大的表格">
              <TableMarkup table={payload.table} className="richTable zoomTable" />
            </section>
          </>
        ) : (
          <>
            <div className="zoomOverlayBar">
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setScale((s) => Math.max(0.5, s - 0.25))}
              >
                缩小
              </Button>
              <span className="zoomPercent">{Math.round(scale * 100)}%</span>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setScale((s) => Math.min(2, s + 0.25))}
              >
                放大
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setScale(1)}>
                原始大小
              </Button>
            </div>
            <div className="zoomImageCanvas koto-scroll-area">
              <div style={{ transform: `scale(${scale})` }} className="zoomImageInner">
                {payload.src === TIDE_COAST_IMAGE ? (
                  <TideCoastGraphic title={payload.title} />
                ) : (
                  <img src={payload.src} alt={payload.title} />
                )}
              </div>
              {payload.caption && <p>{payload.caption}</p>}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

export function AssistantHtmlOverlay({
  title,
  html,
  sessionName,
  device,
  theme = "light",
  close,
}: {
  title: string;
  html: string;
  sessionName: string;
  device: string;
  theme?: "light" | "dark" | undefined;
  close: () => void;
}) {
  const [showSource, setShowSource] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [runId, setRunId] = useState(1);

  return (
    <Modal title={`HTML 预览 · ${title}`} close={close} wide>
      <div className="htmlOverlay" data-html-overlay="assistant">
        <SandboxedHtmlPreview
          title={title}
          html={html}
          theme={theme}
          showSource={showSource}
          stopped={stopped}
          runId={runId}
          surface="assistant-overlay"
          metaLabel={`独立浮层 · ${sessionName} · ${device}`}
          onRefresh={() => {
            setStopped(false);
            setShowSource(false);
            setRunId((n) => n + 1);
          }}
          onStop={() => setStopped(true)}
          onToggleSource={() => setShowSource((v) => !v)}
          onEscapeFromFrame={close}
        />
      </div>
    </Modal>
  );
}
