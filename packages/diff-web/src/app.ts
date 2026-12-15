import { FileDiff, type FileDiffMetadata, parsePatchFiles } from "@pierre/diffs";
import {
  type DiffWebBridgeOutboundMessage,
  type DiffWebLineSelection,
  type DiffWebRenderPayload,
  type DiffWebTheme,
  type DiffWebViewMode,
  extractLineSelectionFromFileDiff,
} from "./bridge.ts";
import { ContinuousReview } from "./review.ts";
import { showSource, updateSource } from "./source.ts";
import { DIFF_WEB_BUNDLE_VERSION } from "./version.ts";

interface WebKitMessageHandler {
  postMessage(message: unknown): void;
}

declare global {
  interface Window {
    webkit?: {
      messageHandlers?: {
        kotoDiff?: WebKitMessageHandler;
        kotoSource?: WebKitMessageHandler;
      };
    };
    KotoReview?: ContinuousReview;
    KotoDiffBridge?: KotoDiffBridgeController;
    KotoSource?: { showSource: typeof showSource; updateSource: typeof updateSource };
  }
}

interface ActiveInstance {
  readonly fileDiff: FileDiffMetadata;
  readonly instance: FileDiff;
  readonly container: HTMLElement;
}

class KotoDiffBridgeController {
  private listEl: HTMLElement | null = null;
  private emptyEl: HTMLElement | null = null;
  private selectionBarEl: HTMLElement | null = null;
  private selectionLabelEl: HTMLElement | null = null;
  private instances: ActiveInstance[] = [];
  private currentPayload: DiffWebRenderPayload | null = null;
  private currentSelection: DiffWebLineSelection | null = null;

  mount(root: HTMLElement | null): void {
    if (!root) {
      return;
    }
    root.setAttribute("data-mounted", "true");
    root.setAttribute("data-bundle-version", DIFF_WEB_BUNDLE_VERSION);
    root.innerHTML = "";

    this.selectionBarEl = document.createElement("div");
    this.selectionBarEl.className = "koto-selection-bar";
    this.selectionBarEl.hidden = true;

    this.selectionLabelEl = document.createElement("span");
    this.selectionLabelEl.className = "koto-selection-label";

    const quoteBtn = document.createElement("button");
    quoteBtn.type = "button";
    quoteBtn.className = "koto-selection-quote-btn";
    quoteBtn.textContent = "引用追问";
    quoteBtn.addEventListener("click", () => {
      if (this.currentSelection !== null) {
        this.emit({ type: "quote_selection", payload: this.currentSelection });
      }
    });

    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.className = "koto-selection-clear-btn";
    clearBtn.textContent = "清除";
    clearBtn.addEventListener("click", () => {
      this.clearSelection();
    });

    this.selectionBarEl.append(this.selectionLabelEl, quoteBtn, clearBtn);

    this.listEl = document.createElement("div");
    this.listEl.className = "koto-diff-list";

    this.emptyEl = document.createElement("div");
    this.emptyEl.className = "koto-diff-empty";
    this.emptyEl.textContent = "暂无变更补丁";

    root.append(this.selectionBarEl, this.listEl, this.emptyEl);
    window.addEventListener(
      "scroll",
      () => {
        if (this.currentPayload?.patch) {
          this.emit({ type: "scroll", payload: { y: Math.max(0, Math.round(window.scrollY)) } });
        }
      },
      { passive: true },
    );
    this.emit({ type: "ready", payload: { version: DIFF_WEB_BUNDLE_VERSION } });
  }

  render(payload: DiffWebRenderPayload): void {
    this.currentPayload = payload;
    this.applyThemeAttribute(payload.theme);
    this.clearSelection(false);
    this.cleanupInstances();

    if (!this.listEl || !this.emptyEl) {
      return;
    }

    const patchText = payload.patch ?? "";
    if (patchText.trim().length === 0) {
      this.listEl.innerHTML = "";
      this.emptyEl.hidden = false;
      this.emptyEl.textContent = payload.path ? `${payload.path} 无文本差异` : "当前工作区无变更";
      return;
    }

    try {
      const parsedPatches = parsePatchFiles(patchText);
      const files: FileDiffMetadata[] = [];
      for (const parsed of parsedPatches) {
        for (const file of parsed.files) {
          files.push(file);
        }
      }

      if (files.length === 0) {
        this.listEl.innerHTML = "";
        this.emptyEl.hidden = false;
        this.emptyEl.textContent = "无可渲染的补丁内容";
        return;
      }

      this.emptyEl.hidden = true;
      this.listEl.innerHTML = "";

      for (const fileDiff of files) {
        const wrapper = document.createElement("section");
        wrapper.className = "koto-diff-file-card";
        wrapper.dataset.filePath = fileDiff.name;

        const host = document.createElement("div");
        host.className = "koto-diff-file-host";
        wrapper.appendChild(host);
        this.listEl.appendChild(wrapper);

        const diffInstance = new FileDiff({
          diffStyle: payload.viewMode,
          themeType: payload.theme,
          enableLineSelection: payload.readOnly !== true,
          disableFileHeader: false,
          onLineSelectionEnd: (range) => {
            if (this.currentPayload !== payload) return;
            if (!range) {
              this.setSelection(null);
              return;
            }
            // Clear selection in sibling files so only one range is active at a time
            for (const other of this.instances) {
              if (other.instance !== diffInstance) {
                other.instance.setSelectedLines(null);
              }
            }
            const selection = extractLineSelectionFromFileDiff(fileDiff, range, payload.diffHash);
            this.setSelection(selection);
            if (!selection) {
              diffInstance.setSelectedLines(null);
              this.emit({
                type: "render_error",
                payload: { message: "请在同一侧选择连续显示的代码行" },
              });
            }
          },
        });

        diffInstance.render({
          fileDiff,
          containerWrapper: host,
        });

        this.instances.push({
          fileDiff,
          instance: diffInstance,
          container: wrapper,
        });
      }
      requestAnimationFrame(() => {
        if (this.currentPayload === payload) {
          window.scrollTo(0, payload.scrollY ?? 0);
        }
      });
    } catch {
      const message = "无法显示变更，请刷新后重试";
      this.listEl.innerHTML = "";
      this.emptyEl.hidden = false;
      this.emptyEl.textContent = message;
      this.emit({ type: "render_error", payload: { message } });
    }
  }

  setViewMode(mode: DiffWebViewMode): void {
    if (!this.currentPayload) {
      return;
    }
    if (this.currentPayload.viewMode === mode) {
      return;
    }
    this.render({ ...this.currentPayload, viewMode: mode });
  }

  setTheme(theme: DiffWebTheme): void {
    this.applyThemeAttribute(theme);
    if (!this.currentPayload) {
      return;
    }
    if (this.currentPayload.theme === theme) {
      return;
    }
    this.render({ ...this.currentPayload, theme });
  }

  clearSelection(notify = true): void {
    for (const active of this.instances) {
      active.instance.setSelectedLines(null);
    }
    this.setSelection(null, notify);
  }

  getState(): {
    readonly version: string;
    readonly diffHash: string | null;
    readonly viewMode: DiffWebViewMode;
    readonly theme: DiffWebTheme;
    readonly fileCount: number;
  } {
    return {
      version: DIFF_WEB_BUNDLE_VERSION,
      diffHash: this.currentPayload?.diffHash ?? null,
      viewMode: this.currentPayload?.viewMode ?? "split",
      theme: this.currentPayload?.theme ?? "light",
      fileCount: this.instances.length,
    };
  }

  private applyThemeAttribute(theme: DiffWebTheme): void {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  }

  private isNativeHost(): boolean {
    return typeof window !== "undefined" && Boolean(window.webkit?.messageHandlers?.kotoDiff);
  }

  private setSelection(selection: DiffWebLineSelection | null, notify = true): void {
    this.currentSelection = selection;
    if (this.selectionBarEl && this.selectionLabelEl) {
      if (selection === null || this.isNativeHost()) {
        this.selectionBarEl.hidden = true;
        this.selectionLabelEl.textContent = "";
      } else {
        const rangeText =
          selection.startLine === selection.endLine
            ? `L${selection.startLine}`
            : `L${selection.startLine}-L${selection.endLine}`;
        this.selectionLabelEl.textContent = `${selection.path}:${rangeText}`;
        this.selectionBarEl.hidden = false;
      }
    }
    if (notify) {
      this.emit({ type: "line_selection", payload: selection });
    }
  }

  private cleanupInstances(): void {
    for (const active of this.instances) {
      active.instance.cleanUp();
    }
    this.instances = [];
  }

  private emit(message: DiffWebBridgeOutboundMessage): void {
    try {
      window.webkit?.messageHandlers?.kotoDiff?.postMessage(message);
    } catch {
      // Ignore host bridge errors in standalone browser previews
    }
    if (typeof window !== "undefined" && typeof CustomEvent !== "undefined") {
      window.dispatchEvent(new CustomEvent("koto:diff:message", { detail: message }));
    }
  }
}

const controller = new KotoDiffBridgeController();
if (typeof window !== "undefined") {
  window.KotoReview = new ContinuousReview();
  window.KotoDiffBridge = controller;
  window.KotoSource = { showSource, updateSource };
}
if (typeof document !== "undefined") {
  const mountNow = () => {
    controller.mount(document.getElementById("koto-diff-root"));
  };
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountNow, { once: true });
  } else {
    mountNow();
  }
}
