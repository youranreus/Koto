import {
  Button,
  ContextMenu,
  DropdownMenu,
  FileIcon,
  Icon,
  Input,
  type PaneState,
  SplitPane,
} from "@koto/design";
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
import {
  FileReaderPane,
  type FileViewMode,
  isPreviewablePath,
  resolveInitialMode,
} from "./file-reader.tsx";
import { expandDirectory, type FileTab, treePaneSizes } from "./layout.ts";
import { type Editor, editors } from "./settings-access.ts";
import type { SystemIntent } from "./system-types.ts";

export const WIDE_TREE_BREAKPOINT = 480;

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
  const openLocation = (pin: boolean) => {
    if (directory)
      props.setBrowser({
        ...browser,
        focus: undefined,
        expanded: expanded
          ? browser.expanded.filter((i) => i !== path)
          : expandDirectory(browser.expanded, path),
      });
    else props.open({ path, line: line ?? 1, ...(lineByteOffset && { lineByteOffset }) }, pin);
  };
  return (
    <ContextMenu.Root>
      <ContextMenu.Trigger asChild>
        <div
          className={styles.row}
          data-tree-row=""
          ref={directory && browser.focus === path ? reveal : undefined}
        >
          <Button
            variant="quiet"
            size="sm"
            className={styles.label}
            title={path}
            aria-label={`打开 ${path}`}
            {...(directory
              ? { "aria-expanded": expanded, "aria-current": browser.focus === path }
              : {})}
            onClick={(event) => openLocation(event.metaKey)}
            onDoubleClick={() => {
              if (!directory) openLocation(true);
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
            className={styles.rowQuote}
            aria-label={`引用 ${path}`}
            title={directory ? "引用目录" : "引用文件"}
            onClick={() => props.append(link(path, line, undefined, directory))}
          >
            <Icon name="text-quote" size="xs" />
          </Button>
        </div>
      </ContextMenu.Trigger>
      <ContextMenu.Content aria-label="目录项菜单">
        <ContextMenu.Item onSelect={() => props.append(link(path, line, undefined, directory))}>
          <Icon name="text-quote" size="sm" />
          <span>{directory ? "引用目录" : "引用文件"}</span>
        </ContextMenu.Item>
        <ContextMenu.Item
          onSelect={() => {
            void navigator.clipboard?.writeText(path).catch(() => {
              props.report("无法复制路径。");
            });
          }}
        >
          <Icon name="copy" size="sm" />
          <span>复制路径</span>
        </ContextMenu.Item>
        {!directory && (
          <ContextMenu.Item onSelect={() => openLocation(true)}>
            <Icon name="pin" size="sm" />
            <span>在新页签打开</span>
          </ContextMenu.Item>
        )}
      </ContextMenu.Content>
    </ContextMenu.Root>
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
      <div className={styles.searchBar}>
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
  mode,
  onModeChange,
  findOpen,
  onFindOpenChange,
  ready,
  request,
}: {
  props: FilePanelProps;
  tab: FileTab;
  location: FileLocation;
  mode: FileViewMode;
  onModeChange: (mode: FileViewMode) => void;
  findOpen: boolean;
  onFindOpenChange: (open: boolean) => void;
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
              ...(location.mode !== undefined && { mode: location.mode }),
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
  if (!state)
    return (
      <p role="status" style={{ padding: "var(--koto-spacing-md)" }}>
        正在打开文件…
      </p>
    );
  if (typeof state === "string")
    return (
      <p role="alert" style={{ padding: "var(--koto-spacing-md)" }}>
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
      embedded
      mode={mode}
      onModeChange={onModeChange}
      findOpen={findOpen}
      onFindOpenChange={onFindOpenChange}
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
  const [findState, setFindState] = useState<{ key: string; open: boolean }>({
    key,
    open: false,
  });
  const findOpen = findState.key === key && findState.open;
  const setFindOpen = (open: boolean) => setFindState({ key, open });
  const panel = useRef<HTMLDivElement>(null);
  const [wide, setWide] = useState(false);

  useLayoutEffect(() => {
    const node = panel.current;
    if (!node) return;
    const resize = () => setWide(node.clientWidth >= WIDE_TREE_BREAKPOINT);
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  // Dismiss narrow overlay on Escape without interrupting document reading
  useEffect(() => {
    if (wide || !browse) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setBrowse(false);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [wide, browse]);

  const visible = wide ? props.pane.mode === "split" : browse;
  const readable = loaded === key;
  const previewable = Boolean(location && isPreviewablePath(location.path));
  const currentMode: FileViewMode = location
    ? resolveInitialMode(
        location.path,
        location.line,
        location.lineByteOffset,
        location.previewTop,
        location.mode,
      )
    : "source";

  function updateMode(next: FileViewMode) {
    if (!tab || !location) return;
    const updated: FileLocation = { ...location, mode: next };
    if (next === "preview" && updated.previewTop === undefined) updated.previewTop = 0;
    if (next === "source") {
      delete updated.previewTop;
      delete updated.previewOffset;
    }
    const history = tab.history.map((item, i) => (i === tab.index ? updated : item));
    props.save({ ...tab, history });
  }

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

  const fileName = location ? (location.path.split("/").at(-1) ?? location.path) : "";

  return (
    <div className={styles.panel} ref={panel} data-file-panel="">
      {tab && location && (
        <div className={styles.toolbar} data-file-toolbar="">
          <Button
            variant="quiet"
            size="sm"
            className={styles.toolbarButton}
            aria-label="后退"
            title="后退"
            disabled={!tab.index}
            onClick={() => {
              setBrowse(false);
              props.save({ ...tab, index: tab.index - 1 });
            }}
          >
            <Icon name="chevron-left" size="sm" />
          </Button>
          <Button
            variant="quiet"
            size="sm"
            className={styles.toolbarButton}
            aria-label="前进"
            title="前进"
            disabled={tab.index === tab.history.length - 1}
            onClick={() => {
              setBrowse(false);
              props.save({ ...tab, index: tab.index + 1 });
            }}
          >
            <Icon name="chevron-right" size="sm" />
          </Button>
          <span className={styles.path} title={location.path}>
            {fileName}
          </span>
          {wide && previewable && (
            <div className={styles.modeToggle} data-mode-toggle="">
              <Button
                variant="quiet"
                size="sm"
                className={styles.modeButton}
                aria-pressed={currentMode === "preview"}
                onClick={() => updateMode("preview")}
              >
                预览
              </Button>
              <Button
                variant="quiet"
                size="sm"
                className={styles.modeButton}
                aria-pressed={currentMode === "source"}
                onClick={() => updateMode("source")}
              >
                源码
              </Button>
            </div>
          )}
          <DropdownMenu.Root>
            <DropdownMenu.Trigger asChild>
              <Button
                variant="quiet"
                size="sm"
                className={styles.toolbarButton}
                aria-label="更多操作"
                title="更多操作"
              >
                <Icon name="more-horizontal" size="sm" />
              </Button>
            </DropdownMenu.Trigger>
            <DropdownMenu.Content aria-label="文件操作菜单">
              {!wide && previewable && (
                <>
                  <DropdownMenu.Item
                    onSelect={() => updateMode(currentMode === "preview" ? "source" : "preview")}
                  >
                    <Icon name={currentMode === "preview" ? "code" : "file-text"} size="sm" />
                    <span>{currentMode === "preview" ? "切换到源码" : "切换到预览"}</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Separator />
                </>
              )}
              <DropdownMenu.Item onSelect={() => props.append(link(location.path))}>
                <Icon name="text-quote" size="sm" />
                <span>引用路径</span>
              </DropdownMenu.Item>
              <DropdownMenu.Item
                onSelect={() => {
                  void navigator.clipboard?.writeText(location.path).catch(() => {
                    props.report("无法复制路径。");
                  });
                }}
              >
                <Icon name="copy" size="sm" />
                <span>复制路径</span>
              </DropdownMenu.Item>
              {!props.remote && (
                <>
                  <DropdownMenu.Separator />
                  <DropdownMenu.Item disabled={!readable} onSelect={() => external("finder")}>
                    <Icon name="folder-open" size="sm" />
                    <span>在 Finder 中显示</span>
                  </DropdownMenu.Item>
                  <DropdownMenu.Item disabled={!readable} onSelect={() => external(props.editor)}>
                    <Icon name="square-arrow-up-right" size="sm" />
                    <span>
                      {props.editor === "system"
                        ? "用系统默认编辑器打开"
                        : `用 ${editors[props.editor]} 打开`}
                    </span>
                  </DropdownMenu.Item>
                </>
              )}
              <DropdownMenu.Separator />
              <DropdownMenu.Item onSelect={props.closeAll}>
                <Icon name="x" size="sm" />
                <span>关闭全部文件</span>
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Root>
          <Button
            variant="quiet"
            size="sm"
            className={styles.toolbarButton}
            aria-label="查找"
            title="在文件中查找（⌘F）"
            aria-pressed={findOpen}
            onClick={() => {
              const next = !findOpen;
              if (next && currentMode === "preview") updateMode("source");
              setFindOpen(next);
            }}
          >
            <Icon name="search" size="sm" />
          </Button>
          <Button
            variant="quiet"
            size="sm"
            className={styles.toolbarButton}
            aria-label={visible ? "收起目录" : "显示目录"}
            title={visible ? "收起目录" : "显示目录"}
            aria-pressed={visible}
            onClick={() =>
              wide
                ? props.setPane({ ...props.pane, mode: visible ? "collapsed" : "split" })
                : setBrowse(!browse)
            }
          >
            <Icon name="panel-right" size="sm" />
          </Button>
        </div>
      )}
      {tab && location ? (
        <div className={styles.body}>
          <SplitPane
            label="文件树"
            side="right"
            value={wide ? props.pane : { ...props.pane, mode: "collapsed" }}
            onChange={props.setPane}
            minMain={treePaneSizes.minMain}
            minSize={treePaneSizes.minSize}
            panel={wide && props.pane.mode === "split" ? explorer : null}
          >
            <div className={styles.reader}>
              <DocumentView
                key={key}
                ready={(ok) => setLoaded(ok ? key : undefined)}
                props={props}
                tab={tab}
                location={location}
                mode={currentMode}
                onModeChange={updateMode}
                findOpen={findOpen}
                onFindOpenChange={setFindOpen}
                request={request}
              />
            </div>
          </SplitPane>
          {!wide && browse && (
            <>
              <button
                type="button"
                className={styles.overlayBackdrop}
                aria-label="收起目录浮层"
                data-tree-backdrop=""
                onClick={() => setBrowse(false)}
              />
              <aside className={styles.overlayDrawer} data-tree-overlay="" aria-label="目录浮层">
                {explorer}
              </aside>
            </>
          )}
        </div>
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
