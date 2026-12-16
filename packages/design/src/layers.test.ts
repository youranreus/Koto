// @vitest-environment jsdom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { ControlsExample, ControlsShowcase } from "./examples.tsx";
import { DesignProvider } from "./layers.tsx";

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
});
