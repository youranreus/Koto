import { Button, Icon, Input } from "@koto/design";
import { useEffect, useRef, useState } from "react";
import { runMockTerminalCommand, type TerminalWorkbenchTab } from "./workbench-state.ts";

export interface WorkbenchTerminalProps {
  tab: TerminalWorkbenchTab;
  directory: string;
  device: string;
  offline: boolean;
  fontSize: number;
  fontFamily: string;
  onUpdateTab: (next: TerminalWorkbenchTab) => void;
  onOpenFileLine: (path: string, line: number) => void;
  onQuoteOutputToDraft: (text: string) => void;
}

export function WorkbenchTerminal({
  tab,
  directory,
  device,
  offline,
  fontSize,
  fontFamily,
  onUpdateTab,
  onOpenFileLine,
  onQuoteOutputToDraft,
}: WorkbenchTerminalProps) {
  const [command, setCommand] = useState("");
  const [renaming, setRenaming] = useState(false);
  const [renameDraft, setRenameDraft] = useState(tab.title);
  const outputRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setRenameDraft(tab.title);
  }, [tab.title]);

  useEffect(() => {
    if (renaming) {
      requestAnimationFrame(() => renameInputRef.current?.focus());
    }
  }, [renaming]);

  useEffect(() => {
    void tab.lines.length;
    const el = outputRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [tab.lines.length]);

  if (offline) {
    return (
      <div className="wbTerminalUnavailable" data-terminal-unavailable="true">
        <Icon name="terminal" size="xl" />
        <strong>当前会话无法使用终端</strong>
        <p>设备「{device}」当前离线或未开启终端访问，恢复连接后可继续使用。</p>
      </div>
    );
  }

  function submitCommand() {
    if (tab.status !== "connected") return;
    const trimmed = command.trim();
    if (!trimmed) return;
    const updated = runMockTerminalCommand(tab, trimmed, directory);
    onUpdateTab(updated);
    setCommand("");
  }

  function reconnectOrRestart() {
    const actionLabel = tab.status === "exited" ? "重启" : "重新连接";
    onUpdateTab({
      ...tab,
      status: "connected",
      lines: [
        ...tab.lines,
        {
          id: `reconn-${Date.now()}`,
          kind: "system",
          text: `已${actionLabel}至 ${directory}（原有输出缓冲已保留）`,
        },
      ],
    });
    requestAnimationFrame(() => inputRef.current?.focus());
  }

  function commitRename() {
    const nextTitle = renameDraft.trim();
    if (nextTitle) {
      onUpdateTab({ ...tab, title: nextTitle });
    } else {
      setRenameDraft(tab.title);
    }
    setRenaming(false);
  }

  void onQuoteOutputToDraft;

  return (
    <div
      className="wbTerminalRoot"
      data-terminal-id={tab.terminalId}
      data-terminal-status={tab.status}
    >
      {/* 44px Right-Side Terminal Toolbar (NO bottom drawer / NO move-to-bottom controls) */}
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
                    setRenameDraft(tab.title);
                    setRenaming(false);
                  }
                }}
              />
            </form>
          </div>
        )}

        <div className="wbToolbarSpacer" />

        <div className="wbToolbarGroup">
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
            onClick={() => onUpdateTab({ ...tab, lines: [], selectedOutput: "" })}
          >
            <Icon name="eraser" size="sm" />
          </Button>
          {tab.status === "connected" ? (
            <Button
              key="disconnect"
              variant="ghost"
              size="sm"
              aria-label="模拟断开"
              title="模拟终端断开连接"
              onClick={() =>
                onUpdateTab({
                  ...tab,
                  status: "disconnected",
                  lines: [
                    ...tab.lines,
                    {
                      id: `disc-${Date.now()}`,
                      kind: "error",
                      text: "连接已中断：点击「重新连接」恢复此终端实例。",
                    },
                  ],
                })
              }
            >
              <Icon name="wifi-off" size="xs" />
              <span>模拟断开</span>
            </Button>
          ) : (
            <Button key="reconnect" variant="primary" size="sm" onClick={reconnectOrRestart}>
              <Icon name="rotate-cw" size="xs" />
              <span>{tab.status === "exited" ? "重启终端" : "重新连接"}</span>
            </Button>
          )}
        </div>
      </div>

      {tab.status !== "connected" && (
        <div className="wbTerminalAlert" role="alert">
          <Icon name="circle-alert" size="sm" />
          <span>
            {tab.status === "disconnected"
              ? "终端连接已断开，历史输出仍保留。"
              : "终端进程已退出，可重启继续输入。"}
          </span>
          <Button size="sm" variant="secondary" onClick={reconnectOrRestart}>
            {tab.status === "exited" ? "重启终端" : "重新连接"}
          </Button>
        </div>
      )}

      <div
        ref={outputRef}
        className="wbTerminalBody koto-scroll-area"
        style={{ fontSize: `${fontSize}px`, fontFamily }}
        data-terminal-output="true"
      >
        {tab.lines.map((line) => {
          const isSelected = tab.selectedOutput === line.text;
          return (
            <div
              key={line.id}
              className={`wbTerminalLine is-${line.kind} ${isSelected ? "isSelected" : ""}`}
            >
              <button
                type="button"
                className="wbTerminalLineBtn"
                onClick={() => onUpdateTab({ ...tab, selectedOutput: line.text })}
              >
                {line.text}
              </button>
              {line.fileLink && (
                <button
                  type="button"
                  className="wbTerminalFileLink"
                  onClick={() => {
                    if (line.fileLink) onOpenFileLine(line.fileLink.path, line.fileLink.line);
                  }}
                >
                  定位 {line.fileLink.path}:{line.fileLink.line}
                </button>
              )}
            </div>
          );
        })}

        <form
          className="wbTerminalPromptForm"
          onSubmit={(e) => {
            e.preventDefault();
            submitCommand();
          }}
        >
          <span className="wbTerminalPromptPrefix">{directory} ❯</span>
          <input
            ref={inputRef}
            className="wbTerminalInput"
            aria-label={`终端输入 · ${tab.title}`}
            placeholder={
              tab.status === "connected"
                ? "输入模拟命令（如 pwd / ls / pnpm test / disconnect）"
                : "重连后可继续输入"
            }
            disabled={tab.status !== "connected"}
            value={command}
            onChange={(e) => setCommand(e.target.value)}
          />
        </form>
      </div>
    </div>
  );
}
