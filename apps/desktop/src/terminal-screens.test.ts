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
