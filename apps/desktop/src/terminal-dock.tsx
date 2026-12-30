import type { TerminalItem } from "@koto/client-core";
import { Button, ContextMenu, Dialog, Icon, Input, Popover, TextArea } from "@koto/design";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { DesktopBridge, View } from "./access.ts";
import { copyText } from "./clipboard.ts";
import { type FileLocation, fileLocation } from "./file-access.ts";
import styles from "./terminal.module.css";
import {
  type RunAction,
  type Script,
  type TerminalIntent,
  terminalGesture,
  validAction,
} from "./terminal-access.ts";
import { emulator } from "./terminal-emulator.ts";
import { useCopyFeedback } from "./use-copy-feedback.ts";

export const TERMINAL_DEFAULT_HEIGHT = 260;
export const TERMINAL_MIN_HEIGHT = 180;
export const TERMINAL_MAX_HEIGHT = 520;

export function terminalTabId(id: string) {
  return `terminal:${id}`;
}

export function isTerminalTabId(id: string) {
  return id === "terminal" || id.startsWith("terminal:");
}

export function terminalIdFromTabId(id: string) {
  return id.startsWith("terminal:") ? id.slice("terminal:".length) : undefined;
}

export type TerminalCommands = {
  report: (message: string) => void;
  openPage: (id: string, location?: FileLocation, pin?: boolean) => void;
};

type Props = {
  bridge: DesktopBridge;
  view: View;
  commands: TerminalCommands;
};

function createTerminalApi({ view, bridge, commands }: Props) {
  const targetKey = view.targetKey,
    sessionId = view.sessionId ?? view.draftWorkspace?.sessionId,
    scope = view.workbench?.scope;
  if (!targetKey || !sessionId || !scope || !bridge.terminal || !view.terminals) return;
  const target = { targetKey, sessionId, scope };
  const call = bridge.terminal;
  function send(action: TerminalIntent) {
    return call({ ...target, ...action }).catch(() => {
      commands.report(
        action.kind === "link"
          ? "无法打开链接。"
          : action.kind === "run"
            ? "运行操作已变更或不可用，请重新选择。"
            : "终端操作失败，请检查设备连接、工作目录和终端权限。",
      );
      return undefined;
    });
  }
  function control(action: TerminalIntent, after?: (scripts: Script[] | undefined) => void) {
    return {
      "data-terminal-action": terminalGesture({ ...target, ...action }),
      onClick: () => {
        void send(action).then(after);
      },
    };
  }
  function link(id: string, href: string) {
    if (/^https?:\/\//i.test(href)) {
      void send({ kind: "link", id, url: href });
      return;
    }
    const location = fileLocation(href, view.session?.cwd ?? "");
    if (location) commands.openPage("files", location, false);
    else commands.report("无法打开这个链接。");
  }
  return { send, control, link, target, panel: view.terminals };
}

type TerminalApi = NonNullable<ReturnType<typeof createTerminalApi>>;

function screenKey(target: { sessionId: string; scope: string }, id: string) {
  return JSON.stringify([target.scope, target.sessionId, id]);
}

type ScreenRecord = {
  host: HTMLDivElement;
  term: ReturnType<typeof emulator>;
  item: TerminalItem;
};

type TerminalRuntimeValue = {
  api: TerminalApi | undefined;
  available: boolean;
  bottomHeight: number;
  setBottomHeight: (height: number) => void;
  getName: (item: TerminalItem, index: number) => string;
  renameTerminal: (id: string, name: string) => void;
  openRename: (id: string) => void;
  clearTerminal: (id: string) => void;
  selectedOutput: (id: string) => string;
  fixSelectedOutput: (id: string) => void;
  fixHint: string | null;
  moveDock: (dock: "bottom" | "right", id?: string) => void;
  stageCommand: (command: string, targetId?: string | "new") => void;
  stagedCommand: (id: string) => string | undefined;
  updateStagedCommand: (id: string, value: string) => void;
  clearStagedCommand: (id: string) => void;
  confirmStagedCommand: (id: string) => void;
  previewScreen: (
    scope: string,
    sessionId: string,
    id: string,
    slot: HTMLDivElement,
  ) => (() => void) | undefined;
  attachScreen: (
    target: { scope: string; sessionId: string },
    item: TerminalItem,
    slot: HTMLDivElement | null,
  ) => void;
  syncScreen: (
    target: { scope: string; sessionId: string },
    item: TerminalItem,
    visible: boolean,
  ) => void;
  unmaximizeWorkbench: () => void;
};

const TerminalRuntimeContext = createContext<TerminalRuntimeValue | null>(null);

export function CopyTerminalSelection({ id }: { id: string }) {
  const runtime = useTerminalRuntime();
  const confirmCopy = useCopyFeedback();
  if (!runtime) return null;
  const label = "复制选中输出";
  return (
    <Button
      size="sm"
      shape="square"
      variant="quiet"
      aria-label={label}
      title={label}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => {
        const text = runtime.selectedOutput(id);
        if (text) void confirmCopy(() => copyText(text));
      }}
    >
      <Icon name="copy" size="sm" />
    </Button>
  );
}

export function useTerminalRuntime() {
  return useContext(TerminalRuntimeContext);
}

export function TerminalProvider({
  view,
  bridge,
  commands,
  appendReference,
  unmaximizeWorkbench,
  openRightTerminal,
  alwaysRightDock = false,
  children,
}: Props & {
  appendReference: (text: string) => void;
  unmaximizeWorkbench: () => void;
  openRightTerminal: (id: string) => void;
  alwaysRightDock?: boolean;
  children?: ReactNode;
}) {
  const api = createTerminalApi({ view, bridge, commands });
  const available = Boolean(api && view.connected);
  const [bottomHeight, setBottomHeightState] = useState(TERMINAL_DEFAULT_HEIGHT);
  const [names, setNames] = useState<Record<string, string>>({});
  const [staged, setStaged] = useState<Record<string, string>>({});
  const [pendingStage, setPendingStage] = useState<{
    scope: string;
    command: string;
    previousIds: string[];
  } | null>(null);
  const [fixHint, setFixHint] = useState<string | null>(null);
  const fixHintTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const showFixHint = useCallback((text: string) => {
    setFixHint(text);
    clearTimeout(fixHintTimer.current);
    fixHintTimer.current = setTimeout(() => setFixHint(null), 3000);
  }, []);
  useEffect(() => () => clearTimeout(fixHintTimer.current), []);
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const parkRef = useRef<HTMLDivElement>(null);
  const screensRef = useRef<Map<string, ScreenRecord>>(new Map());
  const apiRef = useRef(api);
  apiRef.current = api;

  const setBottomHeight = useCallback((height: number) => {
    setBottomHeightState(
      Math.round(Math.min(TERMINAL_MAX_HEIGHT, Math.max(TERMINAL_MIN_HEIGHT, height))),
    );
  }, []);

  // Maintain persistent xterm DOM hosts for all current and background terminals so dock
  // migration between bottom drawer and right workbench tab never disposes xterm or drops output.
  const groups = useMemo(() => {
    const list = [...(view.backgroundTerminals ?? [])];
    if (api) list.push({ ...api.target, items: api.panel.items });
    return list;
  }, [view.backgroundTerminals, api]);

  const ensureScreen = useCallback(
    (
      group: { scope: string; sessionId: string },
      item: TerminalItem,
      mountInto?: HTMLDivElement | null,
    ) => {
      const key = screenKey(group, item.id);
      let record = screensRef.current.get(key);
      if (!record) {
        const host = document.createElement("div");
        host.className = styles.screen ?? "";
        host.dataset.terminalHost = item.id;
        const container = mountInto ?? parkRef.current;
        if (container) container.appendChild(host);
        const itemId = item.id;
        const { sessionId, scope } = group;
        const activeApi = () => {
          const api = apiRef.current;
          if (api?.target.scope === scope && api.target.sessionId === sessionId) return api;
        };
        const term = emulator(
          host,
          item,
          (action) => {
            void activeApi()?.send(action);
          },
          (href) => {
            activeApi()?.link(itemId, href);
          },
        );
        record = { host, term, item };
        screensRef.current.set(key, record);
      } else {
        record.item = item;
        if (mountInto && record.host.parentElement !== mountInto) {
          mountInto.appendChild(record.host);
        }
      }
      const current =
        apiRef.current &&
        group.scope === apiRef.current.target.scope &&
        group.sessionId === apiRef.current.target.sessionId
          ? apiRef.current
          : undefined;
      if (current) {
        record.host.dataset.terminalInput = terminalGesture({
          ...current.target,
          kind: "input",
          id: item.id,
          data: "",
        });
      } else {
        delete record.host.dataset.terminalInput;
      }
      return record;
    },
    [],
  );

  useLayoutEffect(() => {
    const activeKeys = new Set<string>();
    for (const group of groups) {
      for (const item of group.items) {
        activeKeys.add(screenKey(group, item.id));
        ensureScreen(group, item);
      }
    }
    for (const [key, record] of screensRef.current) {
      if (!activeKeys.has(key)) {
        record.term.dispose();
        record.host.remove();
        screensRef.current.delete(key);
      }
    }
  }, [groups, ensureScreen]);

  useEffect(() => {
    return () => {
      for (const record of screensRef.current.values()) {
        record.term.dispose();
        record.host.remove();
      }
      screensRef.current.clear();
    };
  }, []);

  useLayoutEffect(
    () =>
      bridge.onTerminal?.((frame) => {
        if (frame.targetKey === view.targetKey)
          return screensRef.current
            .get(screenKey(frame, frame.id))
            ?.term.write(frame.data, frame.replay);
      }),
    [bridge, view.targetKey],
  );

  // When a command was staged to a brand-new terminal, attach it once the new terminal appears.
  useEffect(() => {
    if (!pendingStage || !api || api.target.scope !== pendingStage.scope) return;
    const created = api.panel.items.find((item) => !pendingStage.previousIds.includes(item.id));
    if (!created) return;
    setStaged((prev) => ({ ...prev, [created.id]: pendingStage.command }));
    setPendingStage(null);
    if (alwaysRightDock || api.panel.dock === "right") {
      openRightTerminal(created.id);
    } else {
      unmaximizeWorkbench();
    }
  }, [pendingStage, api, alwaysRightDock, openRightTerminal, unmaximizeWorkbench]);

  const getName = useCallback(
    (item: TerminalItem, index: number) => names[item.id]?.trim() || `终端 ${index + 1}`,
    [names],
  );

  const renameTerminal = useCallback((id: string, name: string) => {
    const trimmed = name.trim();
    if (!trimmed) return;
    setNames((prev) => ({ ...prev, [id]: trimmed }));
  }, []);

  const openRename = useCallback(
    (id: string) => {
      const items = apiRef.current?.panel.items ?? [];
      const index = items.findIndex((item) => item.id === id);
      const item = index >= 0 ? items[index] : undefined;
      const currentName = item ? getName(item, index) : "终端";
      setRenameDraft(currentName);
      setRenamingId(id);
    },
    [getName],
  );

  const clearTerminal = useCallback((id: string) => {
    const current = apiRef.current;
    if (!current) return;
    screensRef.current.get(screenKey(current.target, id))?.term.clear();
  }, []);

  const selectedOutput = useCallback(
    (id: string) => {
      const current = apiRef.current;
      if (!current) return "";
      const record = screensRef.current.get(screenKey(current.target, id));
      let selected = record?.term.getSelection() ?? "";
      if (!selected && record) {
        const domSel = window.getSelection();
        if (domSel?.anchorNode && record.host.contains(domSel.anchorNode)) {
          selected = domSel.toString();
        }
      }
      if (!selected) {
        showFixHint("请先选中终端输出");
        commands.report("请先选中终端输出");
        return "";
      }
      setFixHint(null);
      return selected;
    },
    [commands, showFixHint],
  );

  const fixSelectedOutput = useCallback(
    (id: string) => {
      const selected = selectedOutput(id).trim();
      if (!selected) return;
      unmaximizeWorkbench();
      const snippet = `请根据以下终端输出定位并修复问题。\n\n\`\`\`\n${selected}\n\`\`\``;
      appendReference(snippet);
      commands.report("已将选中输出和修复请求加入草稿");
    },
    [appendReference, commands, selectedOutput, unmaximizeWorkbench],
  );

  const moveDock = useCallback(
    (dock: "bottom" | "right", id?: string) => {
      const current = apiRef.current;
      if (!current) return;
      const targetId = id ?? current.panel.activeId ?? current.panel.items[0]?.id;
      void current.send({ kind: "dock", dock });
      if (dock === "right" && targetId) {
        openRightTerminal(targetId);
      } else if (dock === "bottom") {
        unmaximizeWorkbench();
      }
    },
    [openRightTerminal, unmaximizeWorkbench],
  );

  const stageCommand = useCallback(
    (command: string, targetId?: string | "new") => {
      const trimmed = command.trim();
      if (!trimmed) return;
      const current = apiRef.current;
      if (!current || !view.connected) {
        commands.report("当前会话无法使用终端");
        return;
      }
      if (targetId === "new" || !current.panel.items.length) {
        setPendingStage({
          scope: current.target.scope,
          command: trimmed,
          previousIds: current.panel.items.map((item) => item.id),
        });
        if (!alwaysRightDock && current.panel.dock === "bottom") unmaximizeWorkbench();
        void current.send({ kind: "open" });
        return;
      }
      const chosenId =
        targetId ??
        current.panel.items.find((entry) => entry.id === current.panel.activeId)?.id ??
        current.panel.items[0]?.id;
      if (!chosenId) return;
      setStaged((prev) => ({ ...prev, [chosenId]: trimmed }));
      if (current.panel.collapsed || current.panel.activeId !== chosenId) {
        void current.send({ kind: "select", id: chosenId });
      }
      if (alwaysRightDock || current.panel.dock === "right") {
        openRightTerminal(chosenId);
      } else {
        unmaximizeWorkbench();
      }
    },
    [alwaysRightDock, commands, openRightTerminal, unmaximizeWorkbench, view.connected],
  );

  const stagedCommand = useCallback((id: string) => staged[id], [staged]);

  const updateStagedCommand = useCallback((id: string, value: string) => {
    setStaged((prev) => ({ ...prev, [id]: value }));
  }, []);

  const clearStagedCommand = useCallback((id: string) => {
    setStaged((prev) => {
      if (!(id in prev)) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const confirmStagedCommand = useCallback(
    (id: string) => {
      const current = apiRef.current;
      if (!current) return;
      const value = staged[id]?.trim();
      const item = current.panel.items.find((entry) => entry.id === id);
      if (!value || item?.status !== "live") return;
      clearStagedCommand(id);
      void current.send({ kind: "input", id, data: `${value}\r` });
    },
    [clearStagedCommand, staged],
  );

  // Borrow only a parked screen. Never create, focus, resize or enable it
  // until the interactive workbench has its own verified terminal target.
  const previewScreen = useCallback(
    (scope: string, sessionId: string, id: string, slot: HTMLDivElement) => {
      const record = screensRef.current.get(screenKey({ scope, sessionId }, id));
      const park = parkRef.current;
      if (!park || !record || record.host.parentElement !== park) return;
      const { host } = record;
      delete host.dataset.terminalInput;
      slot.appendChild(host);
      host.hidden = false;
      return () => {
        if (host.parentElement !== slot) return;
        host.hidden = true;
        park.appendChild(host);
      };
    },
    [],
  );

  const attachScreen = useCallback(
    (
      target: { scope: string; sessionId: string },
      item: TerminalItem,
      slot: HTMLDivElement | null,
    ) => {
      if (slot) {
        ensureScreen(target, item, slot);
      } else {
        const record = screensRef.current.get(screenKey(target, item.id));
        if (!record) return;
        if (parkRef.current && record.host.parentElement !== parkRef.current) {
          parkRef.current.appendChild(record.host);
        }
        record.host.hidden = true;
        record.term.update(record.item, false);
      }
    },
    [ensureScreen],
  );

  const syncScreen = useCallback(
    (target: { scope: string; sessionId: string }, item: TerminalItem, visible: boolean) => {
      const record = ensureScreen(target, item);
      record.host.hidden = !visible;
      record.term.update(item, visible);
    },
    [ensureScreen],
  );

  const value = useMemo<TerminalRuntimeValue>(
    () => ({
      api,
      available,
      bottomHeight,
      setBottomHeight,
      getName,
      renameTerminal,
      openRename,
      clearTerminal,
      selectedOutput,
      fixSelectedOutput,
      fixHint,
      moveDock,
      stageCommand,
      stagedCommand,
      updateStagedCommand,
      clearStagedCommand,
      confirmStagedCommand,
      previewScreen,
      attachScreen,
      syncScreen,
      unmaximizeWorkbench,
    }),
    [
      api,
      available,
      bottomHeight,
      setBottomHeight,
      getName,
      renameTerminal,
      openRename,
      clearTerminal,
      selectedOutput,
      fixSelectedOutput,
      fixHint,
      moveDock,
      stageCommand,
      stagedCommand,
      updateStagedCommand,
      clearStagedCommand,
      confirmStagedCommand,
      previewScreen,
      attachScreen,
      syncScreen,
      unmaximizeWorkbench,
    ],
  );

  return (
    <TerminalRuntimeContext.Provider value={value}>
      {children}
      <div ref={parkRef} hidden aria-hidden="true" data-terminal-park="" />
      <Dialog.Root
        open={renamingId !== null}
        onOpenChange={(open) => {
          if (!open) setRenamingId(null);
        }}
      >
        <Dialog.Content title="重命名终端">
          <form
            className={styles.renameForm}
            onSubmit={(e) => {
              e.preventDefault();
              if (renamingId && renameDraft.trim()) {
                renameTerminal(renamingId, renameDraft);
                setRenamingId(null);
              }
            }}
          >
            <Input
              aria-label="终端名称"
              placeholder="终端名称"
              value={renameDraft}
              onChange={(e) => setRenameDraft(e.target.value)}
              autoFocus
            />
            <div className={styles.renameActions}>
              <Button type="button" variant="quiet" onClick={() => setRenamingId(null)}>
                取消
              </Button>
              <Button type="submit" variant="primary" disabled={!renameDraft.trim()}>
                保存
              </Button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Root>
    </TerminalRuntimeContext.Provider>
  );
}

function formatRunCommand(action: RunAction) {
  const dir = action.directory.trim().replace(/^\.\//, "");
  if (!dir || dir === ".") return action.command.trim();
  const escaped = dir.replaceAll("'", "'\\''");
  return `cd '${escaped}' && ${action.command.trim()}`;
}

export function TerminalRunActionsPopover(props: Props) {
  const runtime = useTerminalRuntime();
  const [open, setOpen] = useState(false);
  const [scripts, setScripts] = useState<Script[]>();
  const [action, edit] = useState<RunAction>({ name: "", command: "", directory: "" });
  const api = runtime?.api ?? createTerminalApi(props);
  if (!api || !props.view.connected) return null;
  const { send, control, panel } = api;
  const stageTargetId =
    panel.items.find((entry) => entry.id === panel.activeId)?.id ?? panel.items[0]?.id;
  const stageGesture = terminalGesture(
    stageTargetId
      ? { ...api.target, kind: "select", id: stageTargetId }
      : { ...api.target, kind: "open" },
  );
  const finish = () => setOpen(false);
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) {
          setScripts(undefined);
          void send({ kind: "scripts" }).then((result) => setScripts(result ?? []));
        }
      }}
    >
      <Popover.Trigger asChild>
        <Button size="sm" variant="quiet" title="运行操作" aria-label="运行操作">
          <Icon name="zap" size="sm" />
        </Button>
      </Popover.Trigger>
      <Popover.Content align="end" className={styles.run} aria-label="运行操作">
        <strong>运行操作</strong>
        {!scripts ? (
          "正在查找项目脚本…"
        ) : !scripts.length ? (
          "未找到项目脚本，可填写自定义命令"
        ) : (
          <div className={styles.list}>
            {scripts.map((item) => (
              <div className={styles.row} key={item.id}>
                <Button
                  variant="quiet"
                  title={item.command}
                  data-terminal-action={stageGesture}
                  onClick={() => {
                    runtime?.stageCommand(formatRunCommand(item), stageTargetId ?? "new");
                    finish();
                  }}
                >
                  运行 {item.name}
                </Button>
                {item.custom && (
                  <Button
                    variant="quiet"
                    aria-label="移除运行操作"
                    {...control({ kind: "remove", id: item.id }, setScripts)}
                  >
                    <Icon name="x" size="sm" />
                  </Button>
                )}
                <code>{item.command}</code>
                {item.directory && <small>{item.directory}</small>}
              </div>
            ))}
          </div>
        )}
        <strong>自定义命令</strong>
        <Input
          aria-label="名称"
          placeholder="名称"
          value={action.name}
          onChange={(e) => edit({ ...action, name: e.target.value })}
        />
        <TextArea
          aria-label="命令"
          placeholder="命令"
          maxLength={32768}
          value={action.command}
          onChange={(e) => edit({ ...action, command: e.target.value })}
        />
        <Input
          aria-label="相对工作目录"
          placeholder="相对工作目录（默认使用会话目录）"
          value={action.directory}
          onChange={(e) => edit({ ...action, directory: e.target.value })}
        />
        <div className={styles.row}>
          <Button
            disabled={!validAction(action)}
            {...control({ kind: "save", action }, setScripts)}
          >
            保存操作
          </Button>
          <Button
            variant="primary"
            disabled={!validAction(action)}
            data-terminal-action={stageGesture}
            onClick={() => {
              runtime?.stageCommand(formatRunCommand(action), stageTargetId ?? "new");
              finish();
            }}
          >
            填入终端
          </Button>
        </div>
      </Popover.Content>
    </Popover.Root>
  );
}

export function TerminalTools(props: Props) {
  const runtime = useTerminalRuntime();
  const api = runtime?.api ?? createTerminalApi(props);
  if (!api || !props.view.connected) return null;
  const { send, panel } = api;
  const toggle = panel.collapsed ? "打开终端" : "收起终端";
  return (
    <>
      <TerminalRunActionsPopover {...props} />
      <Button
        size="sm"
        variant="quiet"
        title={`${toggle}（⌘J）`}
        aria-label={toggle}
        data-terminal-action={terminalGesture({ ...api.target, kind: "toggle" })}
        onClick={() => {
          if (panel.collapsed && panel.dock === "bottom") {
            runtime?.unmaximizeWorkbench();
          }
          void send({ kind: "toggle" });
        }}
      >
        <Icon name="terminal" size="sm" />
      </Button>
    </>
  );
}

export function SuggestedCommandAction({ command }: { command: string }) {
  const runtime = useTerminalRuntime();
  const [open, setOpen] = useState(false);
  const api = runtime?.available ? runtime.api : undefined;
  if (!runtime || !api) return null;
  const items = api.panel.items;
  const openGesture = terminalGesture({ ...api.target, kind: "open" });
  if (!items.length) {
    return (
      <button
        type="button"
        className={styles.suggestPill}
        data-terminal-action={openGesture}
        data-suggest-command=""
        onClick={() => runtime.stageCommand(command, "new")}
      >
        <Icon name="terminal" size="xs" />
        <span>填入终端</span>
      </button>
    );
  }
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className={styles.suggestPill} data-suggest-command="">
          <Icon name="terminal" size="xs" />
          <span>填入终端</span>
        </button>
      </Popover.Trigger>
      <Popover.Content align="start" aria-label="选择终端">
        <div className={styles.suggestMenu}>
          {items.map((item, index) => (
            <button
              key={item.id}
              type="button"
              className={styles.suggestOption}
              data-terminal-action={terminalGesture({
                ...api.target,
                kind: "select",
                id: item.id,
              })}
              onClick={() => {
                setOpen(false);
                runtime.stageCommand(command, item.id);
              }}
            >
              <Icon name="terminal" size="xs" />
              <span>{runtime.getName(item, index)}</span>
            </button>
          ))}
          <button
            type="button"
            className={styles.suggestOption}
            data-terminal-action={openGesture}
            onClick={() => {
              setOpen(false);
              runtime.stageCommand(command, "new");
            }}
          >
            <Icon name="plus" size="xs" />
            <span>新建终端</span>
          </button>
        </div>
      </Popover.Content>
    </Popover.Root>
  );
}

function TerminalViewportSlot({ item, visible }: { item: TerminalItem; visible: boolean }) {
  const runtime = useTerminalRuntime();
  const attachScreen = runtime?.attachScreen;
  const syncScreen = runtime?.syncScreen;
  const scope = runtime?.api?.target.scope;
  const sessionId = runtime?.api?.target.sessionId;
  const slotRef = useRef<HTMLDivElement>(null);
  const itemRef = useRef(item);
  itemRef.current = item;
  useLayoutEffect(() => {
    const slot = slotRef.current;
    if (!attachScreen || !slot || !scope || !sessionId) return;
    const target = { scope, sessionId };
    attachScreen(target, itemRef.current, slot);
    return () => {
      attachScreen(target, itemRef.current, null);
    };
  }, [attachScreen, scope, sessionId]);
  useLayoutEffect(() => {
    if (!scope || !sessionId) return;
    syncScreen?.({ scope, sessionId }, item, visible);
  }, [syncScreen, scope, sessionId, item, visible]);
  return (
    <div
      ref={slotRef}
      className={styles.viewport}
      title="点击报错路径定位代码，选中输出后可请求修复"
      data-terminal-viewport={item.id}
    />
  );
}

function alertMessage(status: TerminalItem["status"]) {
  switch (status) {
    case "expired":
      return "终端进程已退出，可点击「重启」重新打开。";
    case "offline":
      return "连接已断开，正在等待设备重新连接。";
    case "unavailable":
      return "无法连接原终端，请检查设备连接和终端权限后重试。";
    case "connecting":
      return "正在连接终端…";
    default:
      return "";
  }
}

export function TerminalUnavailable() {
  return (
    <div className={styles.unavailable} role="status" data-terminal-unavailable="">
      当前会话无法使用终端
    </div>
  );
}

export function TerminalPane({
  item,
  mode,
  visible,
  cwd,
  runActions,
}: {
  item: TerminalItem;
  mode: "bottom" | "right";
  visible: boolean;
  cwd?: string;
  runActions?: ReactNode;
}) {
  const runtime = useTerminalRuntime();
  const inputRef = useRef<HTMLInputElement>(null);
  const staged = runtime?.stagedCommand(item.id);
  const hasStaged = staged !== undefined;
  useEffect(() => {
    if (hasStaged && visible) {
      inputRef.current?.focus();
    }
  }, [hasStaged, visible]);
  if (!runtime?.api || !runtime.available) {
    return <TerminalUnavailable />;
  }
  const { api } = runtime;
  const isAbnormal = item.status !== "live";
  const restartLabel = item.status === "expired" ? "重启" : "重连";
  const commandText = staged ?? "";
  const commandTrimmed = commandText.trim();
  const inputGesture = terminalGesture({ ...api.target, kind: "input", id: item.id, data: "" });

  return (
    <div className={styles.pane} data-terminal-pane={mode} data-terminal-id={item.id}>
      <div className={styles.toolbar} data-terminal-toolbar="">
        {cwd && (
          <span className="wbTerminalCwd" title={cwd} data-terminal-cwd={cwd}>
            {cwd}
          </span>
        )}
        {isAbnormal && item.status !== "connecting" && (
          <button
            type="button"
            className={styles.restartButton}
            {...api.control({ kind: "restart", id: item.id })}
          >
            <Icon name="rotate-cw" size="xs" />
            <span>{restartLabel}</span>
          </button>
        )}
        {runActions}
        <CopyTerminalSelection id={item.id} />
        <Button
          size="sm"
          variant="quiet"
          className={styles.toolbarButton}
          aria-label="请求修复选中输出"
          title="请求修复选中输出"
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => runtime.fixSelectedOutput(item.id)}
        >
          <Icon name="message-circle-question" size="sm" />
        </Button>
        <Button
          size="sm"
          variant="quiet"
          className={styles.toolbarButton}
          aria-label="重命名终端"
          title="重命名终端"
          onClick={() => runtime.openRename(item.id)}
        >
          <Icon name="pencil" size="sm" />
        </Button>
        {mode === "bottom" && (
          <>
            <Button
              size="sm"
              variant="quiet"
              className={styles.toolbarButton}
              aria-label="新建终端"
              title="新建终端"
              {...api.control({ kind: "open" })}
            >
              <Icon name="plus" size="sm" />
            </Button>
            <Button
              size="sm"
              variant="quiet"
              className={styles.toolbarButton}
              aria-label="移到右侧"
              title="移到右侧"
              data-terminal-action={terminalGesture({ ...api.target, kind: "dock", dock: "right" })}
              onClick={() => runtime.moveDock("right", item.id)}
            >
              <Icon name="panel-right" size="sm" />
            </Button>
            <Button
              size="sm"
              variant="quiet"
              className={styles.toolbarButton}
              aria-label="收起终端抽屉"
              title="收起终端抽屉"
              {...api.control({ kind: "toggle" })}
            >
              <Icon name="chevron-down" size="sm" />
            </Button>
          </>
        )}
      </div>
      {isAbnormal && (
        <div className={styles.alertBar} role="status" data-terminal-alert="">
          <span className={styles.alertIcon} aria-hidden="true">
            <Icon name="triangle-alert" size="xs" />
          </span>
          <span>{alertMessage(item.status)}</span>
        </div>
      )}
      {!isAbnormal && runtime.fixHint && (
        <div className={styles.alertBar} role="status" data-terminal-hint="">
          <span className={styles.alertIcon} aria-hidden="true">
            <Icon name="info" size="xs" />
          </span>
          <span>{runtime.fixHint}</span>
        </div>
      )}
      <TerminalViewportSlot key={item.id} item={item} visible={visible} />
      {hasStaged && (
        <div className={styles.commandBar} data-terminal-command-bar="">
          <Input
            ref={inputRef}
            className={styles.commandInput}
            aria-label="待执行命令"
            placeholder="待执行命令"
            value={commandText}
            data-terminal-command-input={inputGesture}
            onChange={(e) => runtime.updateStagedCommand(item.id, e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") {
                e.preventDefault();
                runtime.clearStagedCommand(item.id);
              } else if (e.key === "Enter" && commandTrimmed && item.status === "live") {
                e.preventDefault();
                runtime.confirmStagedCommand(item.id);
              }
            }}
          />
          <Button
            size="sm"
            variant="quiet"
            aria-label="取消填入"
            title="取消填入"
            onClick={() => runtime.clearStagedCommand(item.id)}
          >
            <Icon name="x" size="xs" />
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={item.status !== "live" || !commandTrimmed}
            data-terminal-action={inputGesture}
            data-terminal-command={`${commandTrimmed}\r`}
            onClick={() => runtime.confirmStagedCommand(item.id)}
          >
            执行
          </Button>
        </div>
      )}
    </div>
  );
}

export function TerminalBottomDrawer({ hidden }: { hidden?: boolean }) {
  const runtime = useTerminalRuntime();
  const dragRef = useRef<{ id: number; startY: number; startHeight: number } | null>(null);
  if (!runtime?.api || !runtime.available || hidden) return null;
  const { api, bottomHeight, setBottomHeight } = runtime;
  const { panel } = api;
  if (panel.collapsed || panel.dock !== "bottom" || !panel.items.length) return null;
  const active = panel.items.find((item) => item.id === panel.activeId) ?? panel.items[0];
  if (!active) return null;

  return (
    <section
      className={styles.drawer}
      aria-label="会话终端"
      data-terminal-drawer="bottom"
      style={{ height: bottomHeight }}
    >
      {/* biome-ignore lint/a11y/useSemanticElements: Adjustable drag separator for bottom terminal drawer height. */}
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="调整终端高度"
        aria-valuemin={TERMINAL_MIN_HEIGHT}
        aria-valuemax={TERMINAL_MAX_HEIGHT}
        aria-valuenow={bottomHeight}
        tabIndex={0}
        title="拖动调节终端高度"
        className={styles.resizeHandle}
        data-terminal-resize-handle=""
        onPointerDown={(e) => {
          if (e.button !== 0 || !e.isPrimary) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          dragRef.current = { id: e.pointerId, startY: e.clientY, startHeight: bottomHeight };
        }}
        onLostPointerCapture={() => {
          dragRef.current = null;
        }}
        onPointerMove={(e) => {
          const drag = dragRef.current;
          if (!drag || drag.id !== e.pointerId || !e.currentTarget.hasPointerCapture(e.pointerId))
            return;
          setBottomHeight(drag.startHeight - (e.clientY - drag.startY));
        }}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.altKey || e.metaKey || e.ctrlKey) return;
          if (e.key === "ArrowUp") setBottomHeight(bottomHeight + 10);
          else if (e.key === "ArrowDown") setBottomHeight(bottomHeight - 10);
          else if (e.key === "Home") setBottomHeight(TERMINAL_MIN_HEIGHT);
          else if (e.key === "End") setBottomHeight(TERMINAL_MAX_HEIGHT);
          else return;
          e.preventDefault();
        }}
      />
      <div className={styles.tabBar} role="tablist" aria-label="终端页签" data-terminal-tab-bar="">
        {panel.items.map((item, index) => {
          const isSelected = item.id === active.id;
          const label = runtime.getName(item, index);
          const canClose = item.status === "live" || item.status === "expired";
          return (
            <ContextMenu.Root key={item.id}>
              <ContextMenu.Trigger asChild>
                <div
                  role="tab"
                  tabIndex={isSelected ? 0 : -1}
                  aria-selected={isSelected}
                  data-active={isSelected}
                  data-terminal-tab={item.id}
                  className={styles.tab}
                  data-terminal-action={terminalGesture({
                    ...api.target,
                    kind: "select",
                    id: item.id,
                  })}
                  data-terminal-aux-action={
                    canClose
                      ? terminalGesture({
                          ...api.target,
                          kind: "close",
                          id: item.id,
                        })
                      : undefined
                  }
                  onClick={() => {
                    void api.send({ kind: "select", id: item.id });
                  }}
                  onAuxClick={(e) => {
                    if (e.button === 1 && canClose) {
                      e.preventDefault();
                      void api.send({ kind: "close", id: item.id });
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      void api.send({ kind: "select", id: item.id });
                    }
                  }}
                >
                  <Icon name="terminal" size="sm" />
                  <span className={styles.tabLabel}>{label}</span>
                  {canClose && (
                    <button
                      type="button"
                      className={styles.tabClose}
                      aria-label={`关闭${label}`}
                      title="关闭终端"
                      data-terminal-action={terminalGesture({
                        ...api.target,
                        kind: "close",
                        id: item.id,
                      })}
                      onClick={(e) => {
                        e.stopPropagation();
                        void api.send({ kind: "close", id: item.id });
                      }}
                    >
                      <Icon name="x" size="xs" />
                    </button>
                  )}
                </div>
              </ContextMenu.Trigger>
              <ContextMenu.Content>
                <ContextMenu.Item onSelect={() => runtime.clearTerminal(item.id)}>
                  <Icon name="eraser" size="xs" /> 清屏
                </ContextMenu.Item>
                <ContextMenu.Item onSelect={() => runtime.openRename(item.id)}>
                  <Icon name="pencil" size="xs" /> 重命名终端
                </ContextMenu.Item>
                <ContextMenu.Item
                  data-terminal-action={terminalGesture({
                    ...api.target,
                    kind: "dock",
                    dock: "right",
                  })}
                  onSelect={() => runtime.moveDock("right", item.id)}
                >
                  <Icon name="panel-right" size="xs" /> 移到右侧
                </ContextMenu.Item>
                {canClose && (
                  <ContextMenu.Item
                    data-terminal-action={terminalGesture({
                      ...api.target,
                      kind: "close",
                      id: item.id,
                    })}
                    onSelect={() => void api.send({ kind: "close", id: item.id })}
                  >
                    <Icon name="x" size="xs" /> 关闭终端
                  </ContextMenu.Item>
                )}
              </ContextMenu.Content>
            </ContextMenu.Root>
          );
        })}
      </div>
      <TerminalPane item={active} mode="bottom" visible />
    </section>
  );
}
