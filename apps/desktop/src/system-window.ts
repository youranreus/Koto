import { PrivateJsonFile } from "@koto/client-core";

type Bounds = Electron.Rectangle;
export function visibleBounds(bounds: Bounds, displays: readonly Bounds[]) {
  const screen =
    displays.find(
      (area) =>
        bounds.x >= area.x &&
        bounds.x < area.x + area.width &&
        bounds.y >= area.y &&
        bounds.y < area.y + area.height,
    ) ?? displays[0];
  if (!screen) throw Error();
  const width = Math.min(screen.width, Math.max(440, bounds.width));
  const height = Math.min(screen.height, Math.max(400, bounds.height));
  const x = Math.max(screen.x, Math.min(bounds.x, screen.x + screen.width - width));
  const y = Math.max(screen.y, Math.min(bounds.y, screen.y + screen.height - height));
  return { x, y, width, height };
}

export function windowState(directory: string) {
  const file = new PrivateJsonFile<Bounds>(directory, "bounds.json", (value) => {
    const { x, y, width, height } = value as Bounds;
    if (![x, y, width, height].every(Number.isSafeInteger)) throw Error();
    return { x, y, width, height };
  });
  return {
    restore(displays: Bounds[]) {
      try {
        const bounds = file.load();
        if (bounds) return visibleBounds(bounds, displays);
      } catch {
        /* Damaged settings must not prevent startup. */
      }
      return { width: 1080, height: 720 };
    },
    track(window: Electron.BrowserWindow) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      function save() {
        clearTimeout(timer);
        if (!window.isDestroyed() && !window.isFullScreen()) {
          try {
            file.save(window.getNormalBounds());
          } catch {
            console.warn("未能保存窗口位置");
          }
        }
      }
      function schedule() {
        clearTimeout(timer);
        timer = setTimeout(save, 350);
      }
      window.on("move", schedule);
      window.on("resize", schedule);
      window.once("close", save);
    },
  };
}
