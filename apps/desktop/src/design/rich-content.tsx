import { Button, ContextMenu, FileIcon, Icon, Markdown, Popover, Switch } from "@koto/design";
import { serviceURL } from "@koto/protocol/dev-service";
import type { HtmlPreview } from "@koto/protocol/html-preview";
import { createContext, Fragment, useContext, useEffect, useId, useRef, useState } from "react";
import { copyFailure, copyText } from "../clipboard.ts";
import { CopyNotice, useCopyFeedback } from "../use-copy-feedback.ts";
import { AttachmentImage, type BubbleAttachment } from "./attachment-image.tsx";
import { SandboxedHtmlPreview } from "./html-sandbox.tsx";
import {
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
  href?: string;
  path: string;
  line?: number | undefined;
  label: string;
}

export type HtmlPreviewPayload = HtmlPreview;

export type ZoomPayload =
  | { kind: "table"; title: string; table: TableData }
  | { kind: "image"; title: string; caption?: string | undefined; src: string };

export type { HtmlSnapshotRef } from "../snapshot-ref.ts";
export interface RichContentCallbacks {
  htmlTheme?: "light" | "dark";
  renderHTML?:
    | ((
        snapshot: import("../snapshot-ref.ts").HtmlSnapshotRef,
        expand?: RichContentCallbacks["onOpenHtml"],
      ) => React.ReactNode)
    | undefined;
  sessionKind: "assistant" | "coding";
  collapseLongCode?: boolean | undefined;
  collapseToolCalls?: boolean | undefined;
  offline?: boolean | undefined;
  onOpenFile?: ((payload: FileOpenPayload) => void) | undefined;
  onRevealFile?: ((payload: FileOpenPayload) => void) | undefined;
  onOpenHtml?: ((payload: HtmlPreviewPayload) => void) | undefined;
  onOpenLink?: ((url: string, title: string, sourceSessionId?: string) => void) | undefined;
  onQuoteReference?: ((refStr: string, snippet?: string) => void) | undefined;
  renderMedia?: ((src: string, alt: string) => React.ReactNode) | undefined;
  onZoom?: ((payload: ZoomPayload) => void) | undefined;
  onCopyRecord?: ((record: CopyRecord) => void) | undefined;
}

// The offline UIKit reader forwards the record to its own native bridge.
function hasReaderBridge() {
  return Boolean(
    (window as Window & { webkit?: { messageHandlers?: { reader?: unknown } } }).webkit
      ?.messageHandlers?.reader,
  );
}

export function decodeFileLinkHref(href: string): FileOpenPayload | undefined {
  if (/^(https?:|koto:)/i.test(href)) return undefined;
  const line = /(?:#|:)L?(\d+)(?:-L?\d+)?$/.exec(href);
  const raw = (line ? href.slice(0, line.index) : href).replace(
    /^(?:file:\/\/|koto-session-file:\/)/,
    "",
  );
  let path: string;
  try {
    path = decodeURIComponent(raw);
  } catch {
    return undefined;
  }
  return {
    href,
    path,
    line: line ? Number(line[1]) : undefined,
    label: href,
  };
}

export const BrowserActions = createContext<
  { list: () => Promise<string[]>; open: (url: string, browserId: string) => void } | undefined
>(undefined);

function BrowserMenu({ href, children }: { href: string; children: React.ReactElement }) {
  const actions = useContext(BrowserActions);
  const [installed, setInstalled] = useState<string[]>([]);
  const notify = useContext(CopyNotice);
  const url = URL.parse(href);
  if (
    !actions ||
    !url ||
    url.username ||
    url.password ||
    /(?:^|\.)localhost\.*$|^(?:127\.|0\.0\.0\.0$|\[::(?:1|ffff:.*)?\]$)/i.test(url.hostname)
  )
    return children;
  return (
    <ContextMenu.Root
      onOpenChange={(open) => {
        if (open) void actions.list().then(setInstalled, () => setInstalled([]));
      }}
    >
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Content aria-label="链接菜单">
        <ContextMenu.Item onSelect={() => actions.open(href, "")}>
          用系统默认浏览器打开
        </ContextMenu.Item>
        {installed.map((id) => (
          <ContextMenu.Item key={id} onSelect={() => actions.open(href, id)}>
            用 {id.split(".").at(-1)} 打开
          </ContextMenu.Item>
        ))}
        <ContextMenu.Item
          onSelect={() =>
            void copyText(href).then(
              () => notify("链接已复制"),
              () => notify(copyFailure),
            )
          }
        >
          复制链接
        </ContextMenu.Item>
      </ContextMenu.Content>
    </ContextMenu.Root>
  );
}

export function FileLinkContextMenu({
  payload,
  callbacks,
  children,
}: {
  payload: FileOpenPayload;
  callbacks: RichContentCallbacks;
  children: React.ReactElement;
}) {
  const notify = useContext(CopyNotice);
  const addingToChat = useRef(false);
  const isDirectory = payload.path.endsWith("/");
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>{children}</ContextMenu.Trigger>
      <ContextMenu.Content
        aria-label="文件菜单"
        onCloseAutoFocus={(event) => {
          if (addingToChat.current) event.preventDefault();
          addingToChat.current = false;
        }}
      >
        <ContextMenu.Item
          disabled={!callbacks.onRevealFile}
          onSelect={() => {
            callbacks.onRevealFile?.(payload);
          }}
        >
          <Icon name="folder-open" size="sm" />
          <span>用 Finder 打开</span>
        </ContextMenu.Item>
        {callbacks.onOpenFile && !isDirectory && (
          <ContextMenu.Item onSelect={() => callbacks.onOpenFile?.(payload)}>
            <Icon name="file-text" size="sm" />
            <span>打开文件</span>
          </ContextMenu.Item>
        )}
        <ContextMenu.Separator />
        {callbacks.onQuoteReference && (
          <ContextMenu.Item
            onSelect={() => {
              addingToChat.current = true;
              const name = payload.path.replace(/\/+$/, "").split("/").pop() || payload.path;
              const ref = payload.line ? `${payload.path}:${payload.line}` : payload.path;
              callbacks.onQuoteReference?.(
                `[${name.replaceAll("]", "\\]")}](${ref.replaceAll(" ", "%20")})`,
              );
            }}
          >
            <Icon name="text-quote" size="sm" />
            <span>添加到对话</span>
          </ContextMenu.Item>
        )}
        <ContextMenu.Item
          onSelect={() => {
            const target = payload.line ? `${payload.path}:${payload.line}` : payload.path;
            void writeClipboardText(target, "text", callbacks.onCopyRecord)
              .then(() => notify(`已复制路径：${target}`))
              .catch(() => notify(copyFailure));
          }}
        >
          <Icon name="copy" size="sm" />
          <span>复制路径</span>
        </ContextMenu.Item>
      </ContextMenu.Content>
    </ContextMenu.Root>
  );
}

export async function writeClipboardDual(
  tsv: string,
  html: string,
  onRecord?: (record: CopyRecord) => void,
): Promise<void> {
  if (!(onRecord && hasReaderBridge())) await copyText(tsv, html);
  onRecord?.({ kind: "table-dual", text: tsv, html, timestampMs: Date.now() });
}

export async function writeClipboardText(
  text: string,
  kind: CopyRecord["kind"],
  onRecord?: (record: CopyRecord) => void,
): Promise<void> {
  if (!(onRecord && hasReaderBridge())) await copyText(text);
  onRecord?.({ kind, text, timestampMs: Date.now() });
}

export function TimedCopyIconButton({
  label,
  onCopy,
  className = "",
  showLabel = false,
}: {
  label: string;
  onCopy: () => void | Promise<void>;
  className?: string;
  showLabel?: boolean;
}) {
  const confirmCopy = useCopyFeedback();

  return (
    <button
      type="button"
      className={`richIconBtn ${className}`}
      aria-label={label}
      title={label}
      onClick={(e) => {
        e.stopPropagation();
        void confirmCopy(onCopy);
      }}
    >
      <Icon name="copy" size="sm" />
      {showLabel && <span>{label}</span>}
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
  highlighted,
  lang,
  streaming = false,
  startLine = 1,
  chunkPosition,
  fullCode,
  fileHeader,
  callbacks,
}: {
  code: string;
  highlighted?: import("react").ReactNode;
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
  const [showLines, setShowLines] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const wrapSwitchId = useId();
  const linesSwitchId = useId();

  // Completing a stream must not hide lines the reader is already looking at.
  const preference = useRef(callbacks.collapseLongCode);
  useEffect(() => {
    if (preference.current === callbacks.collapseLongCode) return;
    preference.current = callbacks.collapseLongCode;
    setCollapsed(shouldAutoCollapse);
  }, [shouldAutoCollapse, callbacks.collapseLongCode]);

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
  const hasHeader = Boolean(fileHeader);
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
        {!hasHeader && lang && <span className="codePillLanguage">{lang}</span>}
        {isHtml && !streaming && callbacks.onOpenHtml && (
          <button
            type="button"
            className="codePillPreviewBtn"
            onClick={() => {
              const titleMatch = /<title>([^<]+)<\/title>/i.exec(copySource)?.[1]?.trim();
              callbacks.onOpenHtml?.({
                title:
                  callbacks.onCopyRecord && !hasReaderBridge()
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
            <span>{lang}</span>
            {fileHeader && (
              <>
                <FileLinkContextMenu
                  payload={{
                    path: fileHeader,
                    line: startLine,
                    label: fileHeader,
                  }}
                  callbacks={callbacks}
                >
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
                </FileLinkContextMenu>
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
        <pre className="codePre" title={lang || undefined}>
          {highlighted && !showLines && !collapsed ? (
            highlighted
          ) : (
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
          )}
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
  children,
  callbacks,
}: {
  table: TableData;
  children?: import("react").ReactNode;
  title?: string;
  callbacks: RichContentCallbacks;
}) {
  const notify = useContext(CopyNotice);
  function copyFromMenu(write: Promise<void>) {
    void write.then(
      () => notify("已复制"),
      () => notify(copyFailure),
    );
  }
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
            {children ?? <TableMarkup table={table} className="richTable" />}
          </div>
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Content>
        <ContextMenu.Item
          onSelect={() => copyFromMenu(writeClipboardDual(tsv, html, callbacks.onCopyRecord))}
        >
          <Icon name="copy" size="sm" />
          复制为表格
        </ContextMenu.Item>
        <ContextMenu.Item
          onSelect={() =>
            copyFromMenu(writeClipboardText(markdown, "table-markdown", callbacks.onCopyRecord))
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
  const [failed, setFailed] = useState<string>();
  if (
    broken ||
    failed === src ||
    (callbacks.offline && !src.startsWith("data:") && src !== TIDE_COAST_IMAGE)
  ) {
    return (
      <span className="imageFallback" role="img" aria-label={alt}>
        <Icon name="image" size="lg" />
        <span>{alt}</span>
        <small>{callbacks.offline ? "当前离线，暂无法加载图片" : "图片加载失败"}</small>
      </span>
    );
  }
  return (
    <span className={mediaOnly ? "richFigure mediaOnlyFigure" : "richFigure"}>
      <button
        type="button"
        className="imageTrigger"
        disabled={!callbacks.onZoom}
        aria-label={`放大图片：${alt}`}
        onClick={() => callbacks.onZoom?.({ kind: "image", title: alt, caption, src })}
      >
        {src === TIDE_COAST_IMAGE ? (
          <TideCoastGraphic title={alt} />
        ) : (
          <img src={src} alt={alt} onError={() => setFailed(src)} />
        )}
        <span className="imageZoomHint">
          <Icon name="maximize" size="xs" />
        </span>
      </button>
      {caption && <span className="imageCaption">{caption}</span>}
    </span>
  );
}

export function playerKind(src: string) {
  if (serviceURL(src)) return;
  const path = src.split(/[?#]/, 1)[0] ?? "";
  if (/\.(mp4|mov|m4v|webm)$/i.test(path)) return "video";
  if (/\.(mp3|m4a|wav|aac|flac|ogg|opus|aiff|caf)$/i.test(path)) return "audio";
}

export function RichMarkdown({
  proseClassName,
  images,
  text,
  callbacks,
  streaming,
  preview,
  decorate,
  skillNames,
  attachmentNames,
}: {
  skillNames?: readonly string[] | undefined;
  proseClassName?: string | undefined;
  images?: BubbleAttachment[] | undefined;
  attachmentNames?: readonly string[] | undefined;
  decorate?: React.ComponentProps<typeof Markdown>["decorate"];
  preview?: boolean;
  text: string;
  streaming?: boolean | undefined;
  callbacks: RichContentCallbacks;
}) {
  return (
    <Markdown
      proseClassName={proseClassName}
      decorate={decorate}
      skillNames={skillNames}
      attachmentNames={attachmentNames}
      renderImage={(src, alt, offset) => {
        const file =
          offset === undefined ? undefined : images?.find((item) => item.offsets?.includes(offset));
        if (file?.renderPreview) return file.renderPreview(alt);
        if (file?.image && images)
          return <AttachmentImage attachment={file} gallery={images} alt={alt} />;
        if (src && !src.startsWith("data:") && src !== TIDE_COAST_IMAGE) {
          return (
            callbacks.renderMedia?.(src, alt) ?? (
              <span className="imageFallback">{alt}（图片暂不可用）</span>
            )
          );
        }
        if (!src && streaming) return <span className="imageFallback">{alt}</span>;
        return <RichImageView src={src} alt={alt} broken={!src} callbacks={callbacks} />;
      }}
      text={text}
      streaming={preview ? undefined : Boolean(streaming)}
      {...(preview
        ? {}
        : {
            renderCode: (
              code: string,
              lang: string,
              source: string,
              highlighted: import("react").ReactNode,
            ) => {
              const file = /^(?:`{3,}|~{3,})[\w+-]+\s+([^\s]+\.\w+)(?::(\d+))?$/.exec(
                source.split("\n")[0] ?? "",
              );
              const fence = /^\s*(`{3,}|~{3,})/.exec(source)?.[1];
              const end = source.trimEnd().split("\n").at(-1)?.trim() ?? "";
              const complete =
                fence && end.startsWith(fence) && [...end].every((c) => c === fence[0]);
              return (
                <CodeBlockView
                  code={code}
                  lang={lang}
                  highlighted={highlighted}
                  streaming={streaming}
                  callbacks={
                    lang === "html" && !complete
                      ? { ...callbacks, onOpenHtml: undefined }
                      : callbacks
                  }
                  fileHeader={file?.[1]}
                  startLine={Number(file?.[2] ?? 1)}
                />
              );
            },
            renderTable: ([headers, ...rows]: string[][], table: import("react").ReactNode) => (
              <RichTableView callbacks={callbacks} table={{ headers: headers ?? [], rows }}>
                {table}
              </RichTableView>
            ),
          })}
      onCopy={async (value) => {
        await writeClipboardText(value, "code", callbacks.onCopyRecord);
      }}
      renderWebLink={(href, element) => <BrowserMenu href={href}>{element}</BrowserMenu>}
      renderFileLink={({ href, element }) => {
        const payload = decodeFileLinkHref(href);
        if (!payload) return element;
        return (
          <FileLinkContextMenu payload={payload} callbacks={callbacks}>
            {element}
          </FileLinkContextMenu>
        );
      }}
      onLink={(href) => {
        if (/^(https?:|koto:)/i.test(href)) return callbacks.onOpenLink?.(href, href);
        const payload = decodeFileLinkHref(href);
        if (!payload) return;
        callbacks.onOpenFile?.(payload);
      }}
    />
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
  const confirmCopy = useCopyFeedback();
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
                  void confirmCopy(() =>
                    writeClipboardDual(
                      serializeTableToTsv(payload.table),
                      serializeTableToHtml(payload.table),
                      onCopyRecord,
                    ),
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
                  void confirmCopy(() =>
                    writeClipboardText(
                      serializeTableToMarkdown(payload.table),
                      "table-markdown",
                      onCopyRecord,
                    ),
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

export function AssistantHtmlPanel({
  payload,
  theme,
  close,
}: {
  payload: HtmlPreview;
  theme: "light" | "dark";
  close: () => void;
}) {
  const [showSource, setSource] = useState(false);
  const [stopped, stop] = useState(false);
  const [runId, reload] = useState(1);
  return (
    <div className="wbShell" data-workbench-shell="true">
      <div className="wbTabBar">
        <div className="wbTabStripArea">{payload.title}</div>
        <Button aria-label="关闭 HTML 预览" size="sm" variant="ghost" onClick={close}>
          <Icon name="x" size="sm" />
        </Button>
      </div>
      <SandboxedHtmlPreview
        {...payload}
        theme={theme}
        showSource={showSource}
        stopped={stopped}
        runId={runId}
        surface="workbench-tab"
        onRefresh={() => {
          stop(false);
          setSource(false);
          reload((n) => n + 1);
        }}
        onStop={() => stop(true)}
        onToggleSource={() => setSource((v) => !v)}
        onEscapeFromFrame={close}
      />
    </div>
  );
}
