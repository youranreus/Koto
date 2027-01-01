import { Button } from "@koto/design";
import { useLayoutEffect, useRef, useState } from "react";
import type { ServiceBridge, ServiceState } from "./dev-access.ts";
import styles from "./dev-panel.module.css";
import type { FileTarget } from "./file-access.ts";

export function ServicePanel({
  bridge,
  target,
  url,
}: {
  bridge: ServiceBridge | undefined;
  target: FileTarget;
  url: string;
}) {
  const [attempt, retry] = useState(0);
  const [state, update] = useState<ServiceState>();
  const [error, fail] = useState(false);
  const surface = useRef<HTMLDivElement>(null);
  const owner = useRef("");
  const { scope, targetKey, sessionId } = target;
  useLayoutEffect(() => {
    const element = surface.current;
    if (!bridge || !element) {
      fail(true);
      return;
    }
    const id = `${attempt}-${crypto.randomUUID()}`;
    owner.current = id;
    let interval: number | undefined;
    let previous = "";
    const resize = () => {
      const box = element.getBoundingClientRect();
      const visible =
        box.width > 1 &&
        box.height > 1 &&
        document.visibilityState === "visible" &&
        [
          [0.5, 0.5],
          [0.05, 0.05],
          [0.95, 0.05],
          [0.05, 0.95],
          [0.95, 0.95],
        ].every(
          ([x = 0, y = 0]) =>
            document.elementFromPoint(box.left + box.width * x, box.top + box.height * y) ===
            element,
        );
      const rect = {
        x: Math.round(box.left),
        y: Math.round(box.top),
        width: Math.round(box.width),
        height: Math.round(box.height),
      };
      const key = JSON.stringify([rect, visible]);
      if (key === previous) return;
      previous = key;
      void bridge({ kind: "bounds", rect, id, visible }).catch(disconnected);
    };
    const observer = new ResizeObserver(resize);
    const disconnected = () => {
      if (owner.current !== id) return;
      window.clearInterval(interval);
      observer.disconnect();
      fail(true);
      void bridge({ kind: "close", id }).catch(() => {});
    };
    const status = (value: ServiceState | undefined) => {
      if (owner.current !== id) return;
      if (!value || value.failed) {
        disconnected();
        return;
      }
      update(value);
      resize();
    };
    fail(false);
    update(undefined);
    void bridge({ kind: "open", id, target: { scope, targetKey, sessionId }, url }).then(
      (value) => {
        if (owner.current !== id) return;
        observer.observe(element);
        interval = window.setInterval(
          () => void bridge({ kind: "status", id }).then(status, disconnected),
          650,
        );
        status(value);
      },
      disconnected,
    );
    return () => {
      owner.current = "";
      observer.disconnect();
      window.clearInterval(interval);
      void bridge({ kind: "close", id }).catch(() => {});
    };
  }, [bridge, scope, targetKey, sessionId, url, attempt]);
  function action(kind: "back" | "forward" | "external" | "reload") {
    void bridge?.({ kind, id: owner.current }).catch(() => fail(true));
  }
  return (
    <div className={styles.browser}>
      <div className={styles.toolbar}>
        <Button
          variant="ghost"
          size="sm"
          disabled={!state?.back || error}
          onClick={() => action("back")}
        >
          后退
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={!state?.forward || error}
          onClick={() => action("forward")}
        >
          前进
        </Button>
        <Button
          variant="ghost"
          size="sm"
          disabled={!state || error}
          onClick={() => action("reload")}
        >
          刷新
        </Button>
        <span title={url}>
          {state?.loading ? "正在连接…" : new URL(url).host + (state?.path ?? "")}
        </span>
        <Button
          variant="ghost"
          size="sm"
          disabled={!state || error}
          onClick={() => action("external")}
        >
          在浏览器中打开
        </Button>
      </div>
      <div ref={surface} className={styles.page}>
        {error && (
          <div role="status">
            无法连接开发服务，请检查设备连接和服务状态。
            <Button size="sm" onClick={() => retry((x) => x + 1)}>
              重试
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
