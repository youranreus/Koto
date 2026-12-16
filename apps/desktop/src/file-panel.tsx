import { Button, FileIcon, Icon, Input, type PaneState, SplitPane } from "@koto/design";
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { DesktopBridge } from "./access.ts";
import type {
  FileAction,
  FileDocument,
  FileLocation,
  FileResult,
  FileTarget,
} from "./file-access.ts";
import { decodeSource } from "./file-access.ts";
import styles from "./file-panel.module.css";
import { FileReaderPane } from "./file-reader.tsx";
import { expandDirectory, type FileTab, treePaneSizes } from "./layout.ts";
import { type Editor, editors } from "./settings-access.ts";
import type { SystemIntent } from "./system-types.ts";

export type BrowserState = {
  query: string;
  mode: "name" | "text";
  expanded: string[];
  focus?: string | undefined;
  visit?: number;
};
export const newBrowser: BrowserState = { query: "", mode: "name", expanded: [] };

export interface FilePanelProps {
  editor: Editor;
  target: FileTarget;
  bridge: DesktopBridge;
  remote: boolean;
  pane: PaneState;
  setPane: (pane: PaneState) => void;
  browser: BrowserState;
  setBrowser: (state: BrowserState) => void;
  tab?: FileTab;
  save: (tab: FileTab, throttle?: boolean) => void;
  open: (location: FileLocation, pin: boolean) => void;
  append: (text: string) => void;
  report: (message: string) => void;
  closeAll: () => void;
}
type Request = (action: FileAction, signal?: AbortSignal) => Promise<FileResult>;
const failure = "无法读取，请检查设备连接和工作目录。";

function reveal(element: HTMLElement | null) {
  element?.scrollIntoView({ block: "nearest" });
}

function Directory({
  path,
  props,
  request,
}: {
  path: string;
  props: FilePanelProps;
  request: Request;
}) {
  const [result, set] = useState<FileResult>();
  const query = useEffectEvent(request);
  useEffect(() => {
    let valid = true;
    query({ kind: "list", path }).then((r) => {
      if (valid) set(r);
    });
    return () => {
      valid = false;
    };
  }, [path]);
  if (!result) return <small>正在读取目录…</small>;
  const focus = props.browser.focus;
  const onRoute = focus && (path === "." || focus === path || focus.startsWith(`${path}/`));
  if (result.kind !== "list")
    return (
      <span ref={onRoute ? reveal : undefined} role="alert">
        {result.kind === "error" ? result.message : failure}
      </span>
    );
  const next =
    path === "."
      ? focus?.split("/")[0]
      : focus?.startsWith(`${path}/`)
        ? focus.slice(path.length + 1).split("/")[0]
        : undefined;
  const missing = next && !result.entries.some((entry) => entry.directory && entry.name === next);
  if (!result.entries.length && !missing) return <small>空目录</small>;
  return (
    <ul>
      {missing && (
        <li>
          <span ref={reveal} role="alert">
            目录不存在或已移除。
          </span>
        </li>
      )}
      {result.entries.map((entry) => {
        const child = path === "." ? entry.name : `${path}/${entry.name}`;
        const expanded = entry.directory && props.browser.expanded.includes(child);
        return (
          <li key={child}>
            <FileRow path={child} label={entry.name} directory={entry.directory} props={props} />
            {expanded && <Directory path={child} props={props} request={request} />}
          </li>
        );
      })}
    </ul>
  );
}

function link(path: string, line?: number, last?: number, directory = false) {
  const name = (path.split("/").at(-1) ?? path).replace(/[\\[\]]/g, "\\$&");
  const suffix = line ? `#L${line}${last && last !== line ? `-L${last}` : ""}` : "";
  const encoded = path
    .split("/")
    .map((p) => encodeURIComponent(p).replaceAll("(", "%28").replaceAll(")", "%29"))
    .join("/");
  return `[${name}${suffix}](${encoded}${directory ? "/" : suffix})`;
}
function FileRow({
  path,
  label,
  directory = false,
  line,
  lineByteOffset,
  props,
}: {
  path: string;
  label: string;
  directory?: boolean;
  line?: number | undefined;
  lineByteOffset?: number | undefined;
  props: FilePanelProps;
}) {
  const { browser } = props;
  const expanded = browser.expanded.includes(path);
  return (
    <div className={styles.row} ref={directory && browser.focus === path ? reveal : undefined}>
      <Button
        variant="quiet"
        size="sm"
        className={styles.label}
        title={path}
        aria-label={`打开 ${path}`}
        {...(directory
          ? { "aria-expanded": expanded, "aria-current": browser.focus === path }
          : {})}
        onClick={(event) => {
          if (directory)
            props.setBrowser({
              ...browser,
              focus: undefined,
              expanded: expanded
                ? browser.expanded.filter((i) => i !== path)
                : expandDirectory(browser.expanded, path),
            });
          else
            props.open(
              { path, line: line ?? 1, ...(lineByteOffset && { lineByteOffset }) },
              event.metaKey,
            );
        }}
      >
        {directory ? (
          <Icon name={expanded ? "folder-open" : "folder"} size="sm" />
        ) : (
          <FileIcon path={path} />
        )}
        <span>{label}</span>
      </Button>
      <Button
        variant="quiet"
        size="sm"
        aria-label={`引用 ${path}`}
        title="加入草稿"
        onClick={() => props.append(link(path, line, undefined, directory))}
      >
        引用
      </Button>
    </div>
  );
}
function Explorer({ props, request }: { props: FilePanelProps; request: Request }) {
  const { query, mode } = props.browser;
  const [search, set] = useState<{ query: string; mode: string; result: FileResult }>();
  const load = useEffectEvent(request);
  const [refresh, bump] = useState(0);
  useEffect(() => {
    if (!query.trim()) return;
    let valid = true;
    const timer = setTimeout(() => {
      load({ kind: "search", query, mode }).then((result) => {
        if (valid) set({ query, mode, result });
      });
    }, 160);
    return () => {
      valid = false;
      clearTimeout(timer);
    };
  }, [query, mode]);
  const result = search?.query === query && search.mode === mode ? search.result : undefined;
  return (
    <>
      <div className={styles.bar}>
        <Input
          aria-label="搜索文件"
          placeholder={mode === "name" ? "文件名或路径" : "搜索内容（区分大小写）"}
          value={query}
          maxLength={512}
          onChange={(e) =>
            props.setBrowser({ ...props.browser, focus: undefined, query: e.target.value })
          }
        />
        <Button
          size="sm"
          variant="quiet"
          aria-pressed={mode === "text"}
          onClick={() =>
            props.setBrowser({ ...props.browser, mode: mode === "text" ? "name" : "text" })
          }
        >
          {mode === "name" ? "按路径" : "按内容"}
        </Button>
        <Button
          size="sm"
          variant="quiet"
          onClick={() => {
            if (query) props.setBrowser({ ...props.browser, query: "" });
            else bump(refresh + 1);
          }}
        >
          {query ? "清除" : "刷新"}
        </Button>
      </div>
      <div className={styles.tree}>
        {!query.trim() ? (
          <Directory
            path="."
            props={props}
            request={request}
            key={JSON.stringify([refresh, props.browser.visit])}
          />
        ) : !result ? (
          <p role="status">正在搜索…</p>
        ) : result.kind !== "search" ? (
          <p role="alert">{result.kind === "error" ? result.message : failure}</p>
        ) : (
          <>
            {!result.matches.length && <p role="status">没有匹配的文件</p>}
            {result.truncated && <p role="status">仅显示部分结果，请缩小搜索范围。</p>}
            {result.matches.map((m) => (
              <div key={JSON.stringify([m.path, m.line, m.lineByteOffset])}>
                <FileRow
                  props={props}
                  path={m.path}
                  label={m.path}
                  line={m.line}
                  lineByteOffset={m.lineByteOffset}
                />
                {m.line && (
                  <span className={styles.match}>
                    {m.line} · {m.text}
                    {m.partial && "…"}
                  </span>
                )}
              </div>
            ))}
          </>
        )}
      </div>
    </>
  );
}

function DocumentView({
  props,
  tab,
  location,
  ready,
  request,
}: {
  props: FilePanelProps;
  tab: FileTab;
  location: FileLocation;
  ready: (state: boolean) => void;
  request: Request;
}) {
  const { path } = location;
  const [state, set] = useState<FileDocument | string>();
  const [retry, setRetry] = useState(0);
  function savePosition(next: FileLocation, throttle = false) {
    const history = tab.history.map((item, i) => (i === tab.index ? next : item));
    props.save({ ...tab, history }, throttle);
  }
  const loaded = useEffectEvent((revision: string) => {
    ready(true);
    if (location.revision !== revision)
      savePosition(
        location.revision
          ? {
              path,
              line: 1,
              revision,
              ...(location.visit !== undefined && { visit: location.visit }),
            }
          : { ...location, revision },
      );
  });
  const unloading = useEffectEvent(() => ready(false));
  const load = useEffectEvent(request);
  const original = useState(location.revision)[0];
  useEffect(() => {
    const controller = new AbortController();
    load(
      {
        kind: "read",
        readId: crypto.randomUUID(),
        path,
        ...(!retry && original ? { revision: original } : {}),
      },
      controller.signal,
    ).then((result) => {
      if (controller.signal.aborted) return;
      if (result.kind !== "read" || result.document.path !== path)
        set(result.kind === "error" ? result.message : failure);
      else if (result.document.kind === "utf8") set(failure);
      else {
        set(result.document);
        loaded(result.document.revision);
      }
    });
    return () => {
      controller.abort();
      unloading();
    };
  }, [original, path, retry]);
  if (!state) return <p role="status">正在打开文件…</p>;
  if (typeof state === "string")
    return (
      <p role="alert">
        {state}
        <Button
          size="sm"
          onClick={() => {
            set(undefined);
            setRetry(retry + 1);
          }}
        >
          重新打开
        </Button>
      </p>
    );
  return (
    <FileReaderPane
      document={state}
      line={location.line}
      lineByteOffset={location.lineByteOffset}
      previewTop={location.previewTop}
      previewOffset={location.previewOffset}
      onPreview={(top, offset) => {
        const next = { ...location };
        if (top === undefined) delete next.previewTop;
        else next.previewTop = Math.max(0, top);
        if (offset === undefined) delete next.previewOffset;
        else next.previewOffset = offset;
        if (
          next.previewTop !== location.previewTop ||
          next.previewOffset !== location.previewOffset
        )
          savePosition(next, top !== undefined && location.previewTop !== undefined);
      }}
      onLine={(line) => {
        if (!Number.isSafeInteger(line) || line < 1 || line === location.line) return;
        const next = { ...location, line };
        delete next.lineByteOffset;
        savePosition(next, state.kind === "text");
      }}
      onQuote={(first, last, text) => {
        if (!text || first < 1 || last < first) return;
        props.append(codeQuote(path, first, last, text));
      }}
    />
  );
}

export function FilePanel(props: FilePanelProps) {
  const { tab, target, bridge } = props;
  const location = tab?.history[tab.index];
  const key = JSON.stringify([
    target.scope,
    target.targetKey,
    target.sessionId,
    tab?.id,
    tab?.index,
    location?.path,
    location?.visit,
  ]);
  const [loaded, setLoaded] = useState<string>();
  const [browse, setBrowse] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);
  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    const resize = () => setWide(node.clientWidth >= 560);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  const visible = wide ? props.pane.mode === "split" : browse;
  const readable = loaded === key && (wide || !browse);
  const request: Request = async (action, signal) => {
    try {
      if (bridge.files) {
        if (action.kind === "read") {
          signal?.addEventListener(
            "abort",
            () => {
              void bridge
                .files?.({ ...target, kind: "cancelRead", readId: action.readId })
                .catch(() => {});
            },
            { once: true },
          );
        }
        const result = await bridge.files({ ...target, ...action });
        signal?.throwIfAborted();
        if (result.kind === "read" && result.document.kind === "utf8") {
          const handle = result.document;
          const response = await fetch(handle.url, {
            redirect: "error",
            credentials: "omit",
            ...(signal && { signal }),
          });
          return { kind: "read", document: await decodeSource(handle, response, signal) };
        }
        return result;
      }
    } catch {}
    return { kind: "error", message: failure };
  };
  function external(editor: Extract<SystemIntent, { kind: "file" }>["editor"]) {
    if (!readable || !location || !bridge.system) return;
    void bridge
      .system({
        kind: "file",
        scope: target.scope,
        targetKey: target.targetKey,
        sessionId: target.sessionId,
        path: location.path,
        editor,
      })
      .then((r) => {
        if (r.message) props.report(r.message);
      })
      .catch(() => props.report("无法打开文件，请检查权限。"));
  }
  const explorer = (
    <div className={styles.panel}>
      <Explorer
        props={{
          ...props,
          open: (next, pin) => {
            setBrowse(false);
            props.open(next, pin);
          },
        }}
        request={request}
      />
    </div>
  );
  return (
    <div className={styles.panel} ref={panel}>
      {tab && location && (
        <div className={styles.bar}>
          <Button
            variant="quiet"
            size="sm"
            onClick={() =>
              wide
                ? props.setPane({ ...props.pane, mode: visible ? "collapsed" : "split" })
                : setBrowse(!browse)
            }
          >
            {visible ? (wide ? "收起文件树" : "返回文件") : "浏览文件"}
          </Button>
          <Button
            variant="quiet"
            size="sm"
            disabled={!tab.index}
            onClick={() => {
              setBrowse(false);
              props.save({ ...tab, index: tab.index - 1 });
            }}
          >
            后退
          </Button>
          <Button
            variant="quiet"
            size="sm"
            disabled={tab.index === tab.history.length - 1}
            onClick={() => {
              setBrowse(false);
              props.save({ ...tab, index: tab.index + 1 });
            }}
          >
            前进
          </Button>
          <span className={styles.path} title={location.path}>
            {location.path}
          </span>
          <Button variant="quiet" size="sm" onClick={() => props.append(link(location.path))}>
            引用路径
          </Button>
          {!props.remote && (
            <>
              <Button
                variant="quiet"
                size="sm"
                disabled={!readable}
                onClick={() => external("finder")}
              >
                Finder
              </Button>
              <Button
                variant="quiet"
                size="sm"
                disabled={!readable}
                onClick={() => external(props.editor)}
              >
                {props.editor === "system"
                  ? "用系统默认编辑器打开"
                  : `用 ${editors[props.editor]} 打开`}
              </Button>
            </>
          )}
          <Button variant="quiet" size="sm" onClick={props.closeAll} aria-label="关闭全部文件">
            关闭全部文件
          </Button>
        </div>
      )}
      {tab && location && (wide || !browse) ? (
        <SplitPane
          label="文件树"
          side="right"
          value={wide ? props.pane : { ...props.pane, mode: "collapsed" }}
          onChange={props.setPane}
          minMain={treePaneSizes.minMain}
          minSize={treePaneSizes.minSize}
          panel={visible ? explorer : null}
        >
          <div className={styles.reader}>
            <DocumentView
              key={key}
              ready={(ok) => setLoaded(ok ? key : undefined)}
              props={props}
              tab={tab}
              location={location}
              request={request}
            />
          </div>
        </SplitPane>
      ) : (
        explorer
      )}
    </div>
  );
}

export function codeQuote(
  path: string,
  first: number,
  last: number,
  text: string,
  side?: "additions" | "deletions",
) {
  let fence = "```";
  for (const run of text.matchAll(/`{3,}/g))
    if (run[0].length >= fence.length) fence = `${run[0]}\``;
  const tag = side === "deletions" ? " (old)" : "";
  return `${link(path, first, last)}${tag}\n${fence}\n${text}\n${fence}`;
}
