import { expect, it } from "vitest";
import { TerminalScreens } from "./terminal-screens.ts";

it("retains only recent live screens on this device and drops revoked output", () => {
  const screens = new TerminalScreens();
  const panel = (sessionId: string) => ({
    collapsed: false,
    dock: "bottom" as const,
    items: [{ id: sessionId, status: "live" as const, cols: 80, rows: 24 }],
  });
  for (let i = 0; i <= 6; i++) screens.visit(String(i), "scope", panel);
  expect(screens.scope("0", "0")).toBeUndefined();
  expect(screens.scope("5", "5")).toBe("scope");
  expect(screens.scope("5", "6")).toBeUndefined();
  const background = screens.visit("6", "scope", (sid) =>
    sid === "5" ? { ...panel(sid), items: [] } : panel(sid),
  );
  expect(background.length).toBeLessThanOrEqual(4);
  expect(screens.scope("5", "5")).toBeUndefined();
  screens.clear();
  expect(screens.scope("6", "6")).toBeUndefined();
});

it("keeps live screens routed while loading the same verified scope, without promoting them", () => {
  const screens = new TerminalScreens();
  const item = { id: "term", status: "live" as const, cols: 80, rows: 24 };
  const panel = (id: string) => ({
    dock: "right" as const,
    collapsed: false,
    items: id === "a" ? [item] : [],
  });
  screens.visit("a", "original", panel);
  screens.visit("b", "other", panel);
  for (let i = 0; i < 2; i++) {
    expect(screens.visit("a", undefined, panel, "original")).toEqual([
      { sessionId: "a", scope: "original", items: [item] },
    ]);
    expect(screens.scope("a", "term")).toBe("original");
  }
  expect(screens.visit("a", "original", panel)).toEqual([]);
  expect(screens.scope("a", "term")).toBe("original");
  expect(screens.visit("a", undefined, panel, "changed")).toEqual([]);
  expect(screens.scope("a", "term")).toBeUndefined();

  screens.visit("a", "original", panel);
  expect(screens.visit("a", undefined, panel)).toEqual([]);
  expect(screens.scope("a", "term")).toBeUndefined();
});

it("prioritizes the returning screen over a full group of newly parked terminals", () => {
  const screens = new TerminalScreens();
  const panel = (id: string) => ({
    dock: "right" as const,
    collapsed: false,
    items: Array.from({ length: id === "a" ? 1 : 5 }, (_, i) => ({
      id: String(i),
      cols: 80,
      rows: 24,
      status: "live" as const,
    })),
  });
  screens.visit("a", "original", panel);
  screens.visit("b", "other", panel);
  const background = screens.visit("a", undefined, panel, "original");
  expect(background.flatMap((group) => group.items)).toHaveLength(4);
  expect(screens.scope("a", "0")).toBe("original");
});
