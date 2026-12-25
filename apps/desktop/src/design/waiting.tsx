import { type ReactNode, useEffect, useState } from "react";

export function useDelayedVisible(waiting: boolean) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (!waiting) {
      setVisible(false);
      return;
    }
    const id = setTimeout(() => setVisible(true), 200);
    return () => clearTimeout(id);
  }, [waiting]);
  return waiting && visible;
}

export function DelayedStatus({ children }: { children: ReactNode }) {
  return useDelayedVisible(true) ? (
    <div className="composerNotice" role="status">
      {children}
    </div>
  ) : null;
}

export function ConversationSkeleton() {
  return useDelayedVisible(true) ? (
    <div role="status" aria-label="正在加载会话" className="conversationSkeleton">
      <span />
      <span />
      <span />
      <span />
    </div>
  ) : null;
}
