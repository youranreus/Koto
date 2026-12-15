import { describe, expect, it } from "vitest";
import {
  hubPtySpawnParamsSchema,
  PTY_CLOSE_REASONS,
  PTY_EVENT_TYPES,
  ptyCloseParamsSchema,
  ptyCloseResultSchema,
  ptyExitedPayloadSchema,
  ptyResizeParamsSchema,
  ptyResizeResultSchema,
  ptySpawnParamsSchema,
  ptySpawnResultSchema,
} from "./pty.ts";

describe("PTY protocol schemas", () => {
  it("parses valid pty.spawn params and result", () => {
    const params = ptySpawnParamsSchema.parse({
      sessionId: "sess-1",
      cols: 120,
      rows: 36,
      term: "xterm-256color",
    });
    expect(params.sessionId).toBe("sess-1");
    expect(params.cols).toBe(120);
    expect(params.rows).toBe(36);

    const result = ptySpawnResultSchema.parse({
      ptyId: "pty-1",
      channel: "pty:pty-1",
      sessionId: "sess-1",
      projectId: "proj-1",
      cwd: "/tmp/repo",
      shell: "/bin/zsh",
      cols: 120,
      rows: 36,
      pid: 4242,
      startedAt: "2026-12-10T18:00:00.000Z",
    });
    expect(result.channel).toBe("pty:pty-1");
    expect(result.pid).toBe(4242);
  });

  it("accepts reserved stream IDs only in the Hub to Machine schema", () => {
    const params = { sessionId: "s", hubPtyId: "pty_0123456789abcdef0123456789abcdef" };
    expect(ptySpawnParamsSchema.parse(params)).toEqual({ sessionId: "s" });
    expect(hubPtySpawnParamsSchema.parse(params)).toEqual(params);
    expect(hubPtySpawnParamsSchema.safeParse({ ...params, hubPtyId: "invalid" }).success).toBe(
      false,
    );
  });

  it("rejects out-of-range terminal dimensions", () => {
    expect(() => ptySpawnParamsSchema.parse({ cols: 1, rows: 24 })).toThrow();
    expect(() => ptySpawnParamsSchema.parse({ cols: 80, rows: 0 })).toThrow();
    expect(() => ptyResizeParamsSchema.parse({ ptyId: "pty-1", cols: 1001, rows: 24 })).toThrow();
    expect(() => ptyResizeParamsSchema.parse({ ptyId: "pty-1", cols: 80, rows: 501 })).toThrow();
  });

  it("parses pty.resize, pty.close, and pty.exited payloads", () => {
    expect(ptyResizeParamsSchema.parse({ ptyId: "pty-1", cols: 100, rows: 30 })).toEqual({
      ptyId: "pty-1",
      cols: 100,
      rows: 30,
    });
    expect(ptyResizeResultSchema.parse({ ptyId: "pty-1", cols: 100, rows: 30 })).toEqual({
      ptyId: "pty-1",
      cols: 100,
      rows: 30,
    });
    expect(ptyCloseParamsSchema.parse({ ptyId: "pty-1", signal: "SIGTERM" })).toEqual({
      ptyId: "pty-1",
      signal: "SIGTERM",
    });
    expect(ptyCloseResultSchema.parse({ ptyId: "pty-1", closed: true })).toEqual({
      ptyId: "pty-1",
      closed: true,
    });

    const exited = ptyExitedPayloadSchema.parse({
      ptyId: "pty-1",
      sessionId: "sess-1",
      exitCode: 0,
      reason: "exited",
      exitedAt: "2026-12-10T18:01:00.000Z",
    });
    expect(exited.exitCode).toBe(0);
    expect(exited.reason).toBe("exited");
    expect(PTY_EVENT_TYPES).toEqual(["pty.exited"]);
    expect(PTY_CLOSE_REASONS).toContain("slow_consumer");
  });
});
