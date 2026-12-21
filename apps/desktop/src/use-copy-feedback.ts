import { createContext, useContext, useEffect, useRef, useState } from "react";
import { copyFailure } from "./clipboard.ts";

export const CopyNotice = createContext<(message: string) => void>(() => {});

export function useCopyFeedback() {
  const notify = useContext(CopyNotice);
  const [copied, setCopied] = useState<string>();
  const latest = useRef(0);
  useEffect(() => {
    if (copied === undefined) return;
    const timer = setTimeout(() => setCopied(undefined), 2000);
    return () => clearTimeout(timer);
  }, [copied]);

  async function confirm(key: string, write: () => unknown) {
    const id = ++latest.current;
    setCopied(undefined);
    try {
      await write();
      if (id !== latest.current) return false;
      setCopied(key);
      return true;
    } catch {
      if (id === latest.current) notify(copyFailure);
      return false;
    }
  }
  return [copied, confirm] as const;
}
