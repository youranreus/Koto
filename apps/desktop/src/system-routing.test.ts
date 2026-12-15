import { expect, test, vi } from "vitest";
import { SystemRouter } from "./system-routing.ts";
import type { MenuState, SystemEvent } from "./system-types.ts";

const ready: MenuState = {
  kind: "menu",
  enabled: ["info", "refresh"],
  modal: false,
  activeSession: true,
};

test("cold and warm links focus one window and never pass enrollment credentials to the page", async () => {
  const events: SystemEvent[] = [];
  const focus = vi.fn();
  const pair = vi.fn(async (_link: string) => {});
  const routes = new SystemRouter(focus, (event) => events.push(event), pair);
  routes.open("koto://machine/m/project/p/session/s");
  expect(events).toEqual([]);
  routes.sync(ready);
  expect(events).toEqual([{ kind: "session", machineId: "m", projectId: "p", sessionId: "s" }]);
  routes.open("koto://kanban/t");
  expect(events.at(-1)).toEqual({ kind: "kanban", taskId: "t" });
  const link = "koto://enroll?hub=https%3A%2F%2Fhub.example&role=client&code=secret";
  routes.open(link);
  expect(pair).toHaveBeenCalledWith(link);
  expect(JSON.stringify(events)).not.toContain("secret");
  expect(focus).toHaveBeenCalledTimes(3);
  await Promise.resolve();
  for (const bad of [
    "koto://machine",
    "koto://machine/m/project/%2f",
    "koto://kanban/t?x=1",
    "koto://unknown",
    `${link}&code=bad`,
    link.replace("client", "machine"),
    link.replace("https", "http"),
  ]) {
    routes.open(bad);
    expect(events.at(-1)).toMatchObject({ kind: "message" });
  }
  expect(pair).toHaveBeenCalledOnce();
});

test("session commands require a mounted feature, active session and unobstructed input", () => {
  const emit = vi.fn();
  const routes = new SystemRouter(vi.fn(), emit, async () => {});
  routes.command("refresh");
  routes.sync({ ...ready, activeSession: false });
  routes.command("info");
  routes.sync({ ...ready, modal: true });
  routes.command("refresh");
  routes.sync(ready);
  routes.command("terminal");
  routes.block(true);
  routes.command("refresh");
  routes.block(false);
  expect(emit).not.toHaveBeenCalled();
  routes.command("info");
  routes.command("refresh");
  expect(emit.mock.calls).toEqual([
    [{ kind: "command", command: "info" }],
    [{ kind: "command", command: "refresh" }],
  ]);
  routes.reset();
  routes.command("info");
  expect(emit).toHaveBeenCalledTimes(2);
});

test("moves offscreen restored windows onto the primary display after unplugging a monitor", async () => {
  const { visibleBounds } = await import("./system-window.ts");
  const primary = { x: 0, y: 25, width: 1440, height: 875 };
  const original = { x: 1650, y: 50, width: 900, height: 620 };
  expect(visibleBounds(original, [primary, { ...primary, x: 1440 }])).toEqual(original);
  expect(visibleBounds(original, [primary])).toEqual({ x: 540, y: 50, width: 900, height: 620 });
});

test.each(["cold", "warm"])(
  "%s launch routes enrollment, board and machine once after readiness",
  (mode) => {
    const emit = vi.fn();
    const pair = vi.fn(async (_link: string) => {});
    const routes = new SystemRouter(vi.fn(), emit, pair);
    const link = "koto://enroll?hub=https%3A%2F%2Fhub.example&role=client&code=secret";
    if (mode === "warm") routes.sync(ready);
    for (const url of [link, "koto://kanban/task", "koto://machine/mac", `${link}&code=other`])
      routes.open(url);
    if (mode === "cold") {
      expect(emit).not.toHaveBeenCalled();
      expect(pair).not.toHaveBeenCalled();
    }
    routes.sync(ready);
    routes.sync(ready);
    expect(pair.mock.calls).toEqual([[link]]);
    expect(emit.mock.calls).toEqual([
      [{ kind: "kanban", taskId: "task" }],
      [{ kind: "machine", machineId: "mac" }],
      [expect.objectContaining({ kind: "message" })],
    ]);
    expect(JSON.stringify(emit.mock.calls)).not.toContain("secret");
  },
);
