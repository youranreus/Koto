// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ControlsExample, ControlsShowcase } from "./examples.tsx";
import { ICON_NAMES } from "./index.tsx";
import { DesignProvider, resolveTypographyVars } from "./layers.tsx";

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

function mockMatchMedia(dark: boolean) {
  const listeners = new Set<() => void>();
  let matches = dark;
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: () => ({
      get matches() {
        return matches;
      },
      addEventListener: (_: string, listener: () => void) => listeners.add(listener),
      removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
    }),
  });
  return {
    setDark(next: boolean) {
      matches = next;
      for (const listener of listeners) listener();
    },
  };
}

describe("DesignProvider theme control", () => {
  afterEach(() => {
    document.documentElement.removeAttribute("data-theme");
  });

  it("applies explicit light/dark theme and keeps nested providers aligned", async () => {
    mockMatchMedia(false);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        createElement(
          DesignProvider,
          { theme: "dark" },
          createElement(DesignProvider, null, createElement("span", null, "nested")),
        ),
      );
    });
    expect(document.documentElement.dataset.theme).toBe("dark");

    await act(async () => {
      root.render(
        createElement(
          DesignProvider,
          { theme: "light" },
          createElement(DesignProvider, null, createElement("span", null, "nested")),
        ),
      );
    });
    expect(document.documentElement.dataset.theme).toBe("light");

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it("follows system preference when theme is system", async () => {
    const media = mockMatchMedia(false);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(createElement(DesignProvider, { theme: "system" }, "content"));
    });
    expect(document.documentElement.dataset.theme).toBe("light");

    await act(async () => {
      media.setDark(true);
    });
    expect(document.documentElement.dataset.theme).toBe("dark");

    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it("exports shared basic control examples for Storybook and review page", () => {
    expect(typeof ControlsShowcase).toBe("function");
    expect(typeof ControlsExample).toBe("function");
  });

  it("exports all manifest Kubai Line icon names", () => {
    expect(ICON_NAMES.length).toBe(132);
    expect(ICON_NAMES).toContain("copy");
    expect(ICON_NAMES).toContain("check");
    expect(ICON_NAMES).toContain("search");
  });

  it("applies reducedMotion, scrollbarMode, and dynamic typography vars on root and cleans up on unmount", async () => {
    mockMatchMedia(false);
    const host = document.createElement("div");
    document.body.appendChild(host);
    const root = createRoot(host);

    await act(async () => {
      root.render(
        createElement(
          DesignProvider,
          {
            theme: "dark",
            reducedMotion: "always",
            scrollbarMode: "always",
            typography: {
              uiSize: 15,
              messageSize: 18,
              lineHeightMode: "auto",
              codeSize: 14,
            },
          },
          "content",
        ),
      );
    });

    const html = document.documentElement;
    expect(html.dataset.reducedMotion).toBe("reduce");
    expect(html.dataset.scrollbar).toBe("always");
    expect(html.style.getPropertyValue("--koto-ui-font-size")).toBe("15px");
    expect(html.style.getPropertyValue("--koto-ui-line-height")).toBe("21px");
    expect(html.style.getPropertyValue("--koto-msg-font-size")).toBe("18px");
    expect(html.style.getPropertyValue("--koto-assistant-line-height")).toBe("26px");
    expect(html.style.getPropertyValue("--koto-coding-line-height")).toBe("29px");
    expect(html.style.getPropertyValue("--koto-heading1-font-size")).toBe("26px");
    expect(html.style.getPropertyValue("--koto-heading1-line-height")).toBe("34px");
    expect(html.style.getPropertyValue("--koto-heading2-font-size")).toBe("23px");
    expect(html.style.getPropertyValue("--koto-heading2-line-height")).toBe("31px");
    expect(html.style.getPropertyValue("--koto-heading3-font-size")).toBe("20px");
    expect(html.style.getPropertyValue("--koto-heading3-line-height")).toBe("29px");
    expect(html.style.getPropertyValue("--koto-code-font-size")).toBe("14px");

    // Switching to unified manual line height aligns assistant and coding line heights
    await act(async () => {
      root.render(
        createElement(
          DesignProvider,
          {
            theme: "light",
            reducedMotion: "never",
            scrollbarMode: "overlay",
            typography: {
              uiSize: 13,
              messageSize: 15,
              lineHeightMode: "unified",
              unifiedLineHeight: 26,
            },
          },
          "content",
        ),
      );
    });
    expect(html.dataset.reducedMotion).toBe("no-preference");
    expect(html.dataset.scrollbar).toBe("overlay");
    expect(html.style.getPropertyValue("--koto-assistant-line-height")).toBe("26px");
    expect(html.style.getPropertyValue("--koto-coding-line-height")).toBe("26px");

    await act(async () => {
      root.unmount();
    });
    expect(html.getAttribute("data-reduced-motion")).toBeNull();
    expect(html.getAttribute("data-scrollbar")).toBeNull();
    expect(html.style.getPropertyValue("--koto-ui-font-size")).toBe("");
    host.remove();
  });

  it("computes Appendix B Markdown heading scales for 15/16/18/22px message sizes", () => {
    expect(resolveTypographyVars({ messageSize: 15 })).toMatchObject({
      "--koto-heading1-font-size": "22px",
      "--koto-heading1-line-height": "28px",
      "--koto-heading2-font-size": "19px",
      "--koto-heading2-line-height": "26px",
      "--koto-heading3-font-size": "17px",
      "--koto-heading3-line-height": "24px",
      "--koto-assistant-line-height": "22px",
      "--koto-coding-line-height": "24px",
    });
    expect(resolveTypographyVars({ messageSize: 16 })).toMatchObject({
      "--koto-heading1-font-size": "23px",
      "--koto-heading1-line-height": "30px",
      "--koto-heading2-font-size": "20px",
      "--koto-heading2-line-height": "28px",
      "--koto-heading3-font-size": "18px",
      "--koto-heading3-line-height": "26px",
    });
    expect(resolveTypographyVars({ messageSize: 22 })).toMatchObject({
      "--koto-heading1-font-size": "32px",
      "--koto-heading1-line-height": "41px",
      "--koto-heading2-font-size": "28px",
      "--koto-heading2-line-height": "38px",
      "--koto-heading3-font-size": "25px",
      "--koto-heading3-line-height": "35px",
    });
  });
});
