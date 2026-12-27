import { type RefObject, useLayoutEffect, useRef } from "react";
import type { ComposerPanelProps } from "./composer-panel.tsx";

export function useComposerDock() {
  const dockRef = useRef<HTMLDivElement>(null);

  // Sync floating dock height into parent .chat CSS variable so .lane bottom padding matches dynamically
  useLayoutEffect(() => {
    const dock = dockRef.current;
    if (!dock) return;
    const syncDock = () => {
      const chatEl = dock.closest<HTMLElement>(".chat, .sideChat");
      if (chatEl) {
        const h = Math.ceil(dock.getBoundingClientRect().height);
        chatEl.style.setProperty("--composer-dock-height", `${h}px`);
      }
    };
    syncDock();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(syncDock);
    ro.observe(dock);
    return () => ro.disconnect();
  }, []);
  return dockRef;
}

export function ComposerInput({
  draftRef,
  isCompact,
  sessionKind,
  assistantName,
  draft,
  composingRef,
  restoringSelectionRef,
  onChangeDraft,
  onChangeSelection,
  handleKeyDown,
  readOnly,
}: Pick<ComposerPanelProps, "draftRef" | "sessionKind" | "draft" | "onChangeDraft"> & {
  isCompact: boolean;
  assistantName?: string;
  composingRef: RefObject<boolean>;
  restoringSelectionRef?: RefObject<boolean>;
  onChangeSelection?: ComposerPanelProps["onChangeSelection"];
  handleKeyDown: React.KeyboardEventHandler<HTMLTextAreaElement>;
  readOnly?: boolean;
}) {
  return (
    <textarea
      ref={draftRef}
      readOnly={readOnly}
      rows={isCompact ? 1 : 2}
      className={isCompact ? "composerInput" : "composerInput expanded"}
      aria-label="消息"
      placeholder={sessionKind === "coding" ? "描述要修改的内容" : `给${assistantName}发消息`}
      value={draft}
      onCompositionStart={() => {
        composingRef.current = true;
      }}
      onCompositionEnd={(e) => {
        composingRef.current = false;
        const el = e.currentTarget;
        onChangeDraft(el.value, el.selectionStart, el.selectionEnd);
      }}
      onChange={(e) => {
        const el = e.currentTarget;
        onChangeDraft(el.value, el.selectionStart, el.selectionEnd);
      }}
      onSelect={(e) => {
        if (restoringSelectionRef?.current) return;
        const el = e.currentTarget;
        onChangeSelection?.(el.selectionStart, el.selectionEnd);
      }}
      onKeyDown={handleKeyDown}
    />
  );
}
