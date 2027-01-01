import { randomUUID } from "node:crypto";
import { serviceURL } from "@koto/protocol/dev-service";
import { type BrowserWindow, shell, WebContentsView } from "electron";
import type { ServiceAction, ServiceState } from "./dev-access.ts";
import { openDevProxy } from "./dev-proxy.ts";
import type { DesktopWorkspace } from "./workspace.ts";

export class ServiceBrowser {
  private current?:
    | { id: string; dispose: () => void; handle: (action: ServiceAction) => Promise<ServiceState> }
    | undefined;
  private opening?: string | undefined;

  clear() {
    this.opening = undefined;
    this.current?.dispose();
    this.current = undefined;
  }

  async act(owner: BrowserWindow, workspace: DesktopWorkspace, action: ServiceAction) {
    if (!action?.id || typeof action.id !== "string") throw Error();
    if (action.kind === "close") {
      if (action.id === this.opening || action.id === this.current?.id) this.clear();
      return;
    }
    if (action.kind !== "open") {
      if (this.current?.id !== action.id) throw Error();
      return this.current.handle(action);
    }
    const url = serviceURL(action.url);
    if (!url) throw Error();
    const { current, send } = workspace.devService(action.target, url.href);
    this.clear();
    this.opening = action.id;
    let failed = false;
    const proxy = await openDevProxy(url, send, () => {
      failed = true;
    });
    try {
      current();
      if (this.opening !== action.id || owner.isDestroyed()) throw Error();
      const view = new WebContentsView({
        webPreferences: {
          partition: "dev-" + randomUUID(),
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          webviewTag: false,
          webSecurity: true,
          devTools: false,
          disableDialogs: true,
        },
      });
      const web = view.webContents;
      const session = web.session;
      session.setPermissionRequestHandler((_contents, _permission, respond) => respond(false));
      session.setPermissionCheckHandler(() => false);
      session.on("will-download", (e) => e.preventDefault());
      const origin = proxy.origin;
      const wsOrigin = origin.replace(/^http:/, "ws:");
      session.webRequest.onBeforeRequest(({ url }, respond) => {
        const parsed = URL.parse(url);
        respond({ cancel: !parsed || !(parsed.origin === origin || parsed.origin === wsOrigin) });
      });
      web.setWindowOpenHandler(() => ({ action: "deny" }));
      web.on("will-frame-navigate", (event) => {
        if (URL.parse(event.url)?.origin !== origin) event.preventDefault();
      });
      const start = url.pathname + url.search + url.hash;
      let path = start;
      let committed = false;
      const connect = () => {
        void web.loadURL(proxy.launch(start)).catch((error) => {
          // A replacement navigation cancels the previous loadURL promise.
          if (error.code !== "ERR_ABORTED" && error.errno !== -3) failed = true;
        });
      };
      const update = (_event: unknown, location: string) => {
        const page = URL.parse(location);
        if (page?.origin === origin) path = page.pathname + page.search + page.hash;
      };
      web.on("did-navigate", (event, location, code) => {
        committed = true;
        update(event, location);
        if (code === 403) failed = true;
      });
      web.on("did-navigate-in-page", (event, url, main) => {
        if (main) update(event, url);
      });
      web.on("did-fail-load", (_event, code, _description, _url, main) => {
        if (main && code !== -3) failed = true;
      });
      web.on("render-process-gone", () => {
        failed = true;
      });
      view.setVisible(false);
      owner.contentView.addChildView(view);
      const history = web.navigationHistory;
      const state = () => ({
        back: history.canGoBack(),
        forward: history.canGoForward(),
        failed,
        loading: web.isLoading(),
        path,
      });
      const dispose = () => {
        proxy.close();
        if (!owner.isDestroyed()) owner.contentView.removeChildView(view);
        if (!web.isDestroyed()) web.close();
      };
      const handle = async (input: ServiceAction) => {
        current();
        switch (input.kind) {
          case "bounds": {
            const { x, y, width, height } = input.rect;
            const bounds = owner.getContentBounds();
            if (
              ![x, y, width, height].every((n) => Number.isInteger(n) && n >= 0) ||
              x + width > bounds.width + 1 ||
              y + height > bounds.height + 1
            ) {
              view.setVisible(false);
              break;
            }
            view.setBounds(input.rect);
            view.setVisible(input.visible && !failed);
            break;
          }
          case "back":
            if (history.canGoBack()) history.goBack();
            break;
          case "forward":
            if (history.canGoForward()) history.goForward();
            break;
          case "reload":
            // Until the first commit Chromium would reload the consumed ticket.
            if (committed) web.reloadIgnoringCache();
            else connect();
            break;
          case "external":
            await shell.openExternal(proxy.launch(path));
            break;
        }
        return state();
      };
      this.current = { id: action.id, handle, dispose };
      this.opening = undefined;
      connect();
      return state();
    } catch (error) {
      proxy.close();
      throw error;
    }
  }
}
