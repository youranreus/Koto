import type { TerminalItem } from "@koto/client-core";
import { Button, Icon, Input } from "@koto/design";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { DesktopBridge, View } from "../access.ts";
import { terminalGesture } from "../terminal-access.ts";
import {
  CopyTerminalSelection,
  type TerminalCommands,
  TerminalRunActionsPopover,
  useTerminalRuntime,
} from "../terminal-dock.tsx";

export interface LiveWorkbenchTerminalProps {
  bridge: DesktopBridge;
  view: View;
  item: TerminalItem;
  index: number;
  directory: string;
  commands: TerminalCommands;
}

function mapStatus(status: TerminalItem["status"]): "connected" | "disconnected" | "exited" {
  if (status === "live" || status === "connecting") return "connected";
  if (status === "expired") return "exited";
  return "disconnected";
}

export function TerminalPreview({ view }: { view: View }) {
  const previewScreen = useTerminalRuntime()?.previewScreen;
  const slot = useRef<HTMLDivElement>(null);
  const { scope, terminalId } = view.layoutPreview ?? {};
  const { sessionId } = view;
  const retained = view.backgroundTerminals?.some(
    (group) =>
      group.sessionId === sessionId &&
      group.scope === scope &&
      group.items.some((item) => item.id === terminalId && item.status === "live"),
  );
  useLayoutEffect(() => {
    if (retained && scope && sessionId && terminalId && slot.current)
      return previewScreen?.(scope, sessionId, terminalId, slot.current);
  }, [retained, scope, sessionId, terminalId, previewScreen]);
  if (!retained) return null;
  return (
    <div className="wbShell" inert aria-hidden="true" data-terminal-preview="">
      <div className="wbTabBar" />
      <div className="wbContent">
        <div className="wbTerminalRoot">
          <div className="wbToolbar wbTerminalToolbar" />
          <div ref={slot} className="wbLiveXtermViewport" />
        </div>
      </div>
    </div>
  );
}

export function LiveWorkbenchTerminal({
  bridge,
  view,
  item,
  index,
  directory,
  commands,
}: LiveWorkbenchTerminalProps) {
  const runtime = useTerminalRuntime();
  const title = runtime?.getName(item, index) ?? `终端 ${index + 1}`;
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(title);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const commandInputRef = useRef<HTMLInputElement>(null);
  const slotRef = useRef<HTMLDivElement>(null);

  const attachScreen = runtime?.attachScreen;
  const syncScreen = runtime?.syncScreen;
  const scope = runtime?.api?.target.scope;
  const sessionId = runtime?.api?.target.sessionId;
  const itemRef = useRef(item);
  itemRef.current = item;

  useEffect(() => {
    setRenameDraft(title);
  }, [title]);

  useEffect(() => {
    if (renaming) {
      requestAnimationFrame(() => renameInputRef.current?.focus());
    }
  }, [renaming]);

  const staged = runtime?.stagedCommand(item.id);
  const hasStaged = staged !== undefined;
  useEffect(() => {
    if (hasStaged) {
      commandInputRef.current?.focus();
    }
  }, [hasStaged]);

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
    syncScreen?.({ scope, sessionId }, item, true);
  }, [syncScreen, scope, sessionId, item]);

  if (!runtime?.api || !runtime.available) {
    return (
      <div className="wbTerminalUnavailable" data-terminal-unavailable="true">
        <Icon name="terminal" size="xl" />
        <strong>当前会话无法使用终端</strong>
        <p>设备当前离线或未开启终端访问，恢复连接后可继续使用。</p>
      </div>
    );
  }

  const { api } = runtime;
  const uiStatus = mapStatus(item.status);
  const isAbnormal = item.status !== "live";
  const commandText = staged ?? "";
  const commandTrimmed = commandText.trim();
  const inputGesture = terminalGesture({ ...api.target, kind: "input", id: item.id, data: "" });

  function commitRename() {
    const trimmed = renameDraft.trim();
    if (trimmed) {
      runtime?.renameTerminal(item.id, trimmed);
    } else {
      setRenameDraft(title);
    }
    setRenaming(false);
  }

  return (
    <div
      className="wbTerminalRoot"
      data-wb-terminal-root="true"
      data-terminal-id={item.id}
      data-terminal-status={uiStatus}
      data-terminal-cwd={directory}
    >
      {/* 44px Grok Build / #134 Clean Right-Side Terminal Toolbar */}
      <div className="wbToolbar wbTerminalToolbar" role="toolbar" aria-label="终端工具栏">
        {renaming && (
          <div className="wbToolbarGroup">
            <form
              className="wbTerminalRenameForm"
              onSubmit={(e) => {
                e.preventDefault();
                commitRename();
              }}
            >
              <Input
                ref={renameInputRef}
                aria-label="终端名称"
                className="wbTerminalRenameInput"
                value={renameDraft}
                onChange={(e) => setRenameDraft(e.target.value)}
                onBlur={commitRename}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    e.stopPropagation();
                    setRenameDraft(title);
                    setRenaming(false);
                  }
                }}
              />
            </form>
          </div>
        )}

        <div className="wbToolbarSpacer" />

        <div className="wbToolbarGroup">
          <CopyTerminalSelection id={item.id} />
          <Button
            variant="ghost"
            size="sm"
            shape="square"
            aria-label="重命名终端"
            title="重命名终端"
            onClick={() => setRenaming(true)}
          >
            <Icon name="pencil" size="sm" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            shape="square"
            aria-label="清屏"
            title="清空输出"
            onClick={() => runtime.clearTerminal(item.id)}
          >
            <Icon name="eraser" size="sm" />
          </Button>
          <TerminalRunActionsPopover bridge={bridge} view={view} commands={commands} />
          {isAbnormal && item.status !== "connecting" && (
            <Button variant="primary" size="sm" {...api.control({ kind: "restart", id: item.id })}>
              <Icon name="rotate-cw" size="xs" />
              <span>{item.status === "expired" ? "重启终端" : "重新连接"}</span>
            </Button>
          )}
        </div>
      </div>

      {!isAbnormal && runtime.fixHint && (
        <div className="wbTerminalHint" role="status">
          <Icon name="info" size="xs" />
          <span>{runtime.fixHint}</span>
        </div>
      )}

      {isAbnormal && (
        <div className="wbTerminalAlert" role="alert">
          <Icon name="circle-alert" size="sm" />
          <span>
            {item.status === "expired"
              ? "终端进程已退出，可重启继续输入。"
              : item.status === "connecting"
                ? "正在连接终端…"
                : "终端连接已断开，历史输出仍保留。"}
          </span>
          {item.status !== "connecting" && (
            <Button
              size="sm"
              variant="secondary"
              {...api.control({ kind: "restart", id: item.id })}
            >
              {item.status === "expired" ? "重启终端" : "重新连接"}
            </Button>
          )}
        </div>
      )}

      <div
        ref={slotRef}
        className="wbLiveXtermViewport"
        title="点击报错路径定位代码，选中输出后可请求修复"
        data-terminal-viewport={item.id}
      />

      {hasStaged && (
        <div className="wbTerminalStagedBar" data-terminal-command-bar="">
          <Input
            ref={commandInputRef}
            className="wbFindInput"
            aria-label="待执行命令"
            placeholder="待执行命令"
            value={commandText}
            data-terminal-command-input={inputGesture}
            onChange={(e) => runtime.updateStagedCommand(item.id, e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return;
              if (e.key === "Escape") {
                e.stopPropagation();
                runtime.clearStagedCommand(item.id);
              } else if (e.key === "Enter" && commandTrimmed && item.status === "live") {
                e.preventDefault();
                runtime.confirmStagedCommand(item.id);
              }
            }}
          />
          <Button
            size="sm"
            variant="ghost"
            shape="square"
            aria-label="取消填入"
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
