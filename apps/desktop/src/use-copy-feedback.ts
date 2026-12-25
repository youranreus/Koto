import { createContext, useContext, useRef } from "react";
import { copyFailure } from "./clipboard.ts";

export const CopyNotice = createContext<(message: string) => void>(() => {});

export function useCopyFeedback() {
  const notify = useContext(CopyNotice);
  const latest = useRef(0);
  return async (write: () => unknown) => {
    const id = ++latest.current;
    try {
      await write();
      if (id !== latest.current) return false;
      notify("已复制");
      return true;
    } catch {
      if (id === latest.current) notify(copyFailure);
      return false;
    }
  };
}
