import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createKotoError, KotoTransportError } from "@koto/transport";
import { expect, test } from "vitest";
import type { HubServices } from "./hub-services.ts";
import { MindClient } from "./mind.ts";

const now = "2026-12-23T08:00:00.000Z";
const mindSession = {
  sessionId: "mind-1",
  title: "助理",
  status: "idle" as const,
  messageCount: 0,
  linkedTaskIds: [] as string[],
  createdAt: now,
  updatedAt: now,
  pinnedFocus: [],
};

function makeHub(
  handler: (method: string, params: Record<string, unknown>, id?: string) => Promise<unknown>,
): HubServices {
  return {
    hubId: "hub-1",
    deviceId: "dev-1",
    epochId: "epoch-1",
    connected: true,
    request: (method, params, id) => handler(method, params as Record<string, unknown>, id),
    onEvent: () => () => {},
    onClose: () => () => {},
    subscribeMind: async () => () => {},
    uploadAttachment: async () => ({}),
  };
}

test("MindClient records errorCode on explicit send failure without auto-refilling draft and restores via editFailed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "koto-mind-edit-failed-"));
  try {
    const client = new MindClient(dir, "hub-1", "dev-1");
    await client.connect(
      makeHub(async (method) => {
        if (method === "mind.session.list")
          return { epochId: "epoch-1", hubSeq: 1, sessions: [mindSession] };
        if (method === "mind.session.get")
          return { epochId: "epoch-1", hubSeq: 1, session: mindSession, messages: [] };
        if (method === "mind.session.send") {
          throw new KotoTransportError(createKotoError("forbidden", "denied", false));
        }
        throw Error(`unexpected:${method}`);
      }),
    );

    client.saveDraft("请帮我整理周报");
    await expect(client.send()).rejects.toThrow("denied");

    const failedState = client.snapshot();
    expect(failedState.draft.text).toBe("");
    expect(failedState.pending).toBeUndefined();
    const failed = failedState.failed;
    if (!failed) throw Error("expected failed state");
    expect(failed).toMatchObject({
      errorCode: "forbidden",
      input: { text: "请帮我整理周报" },
    });

    client.editFailed(failed.clientActionId);
    const restored = client.snapshot();
    expect(restored.failed).toBeUndefined();
    expect(restored.draft.text).toBe("请帮我整理周报");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("MindClient keeps pending on timeout (unknown outcome) and only allows editFailed after reconcile", async () => {
  const dir = mkdtempSync(join(tmpdir(), "koto-mind-unknown-"));
  try {
    const client = new MindClient(dir, "hub-1", "dev-1");
    await client.connect(
      makeHub(async (method) => {
        if (method === "mind.session.list")
          return { epochId: "epoch-1", hubSeq: 1, sessions: [mindSession] };
        if (method === "mind.session.get")
          return { epochId: "epoch-1", hubSeq: 1, session: mindSession, messages: [] };
        if (method === "mind.session.send") {
          throw new KotoTransportError(createKotoError("timeout", "timed out", true));
        }
        if (method === "mind.session.receipt") {
          return {
            sessionId: "mind-1",
            clientActionId: client.snapshot().pending?.clientActionId,
            confirmed: false,
          };
        }
        throw Error(`unexpected:${method}`);
      }),
    );

    client.saveDraft("核对发布清单");
    await expect(client.send()).rejects.toThrow();

    const pendingId = client.snapshot().pending?.clientActionId;
    if (!pendingId) throw Error("expected pending clientActionId");
    expect(client.snapshot().failed).toBeUndefined();
    expect(client.snapshot().draft.text).toBe("");

    // Cannot edit unconfirmed pending send without explicit confirmation or reconcile
    expect(() => client.editFailed(pendingId)).toThrow("unresolved_message");

    await client.reconcile();
    expect(client.snapshot().checked).toBe(true);

    client.editFailed(pendingId);
    expect(client.snapshot().pending).toBeUndefined();
    expect(client.snapshot().draft.text).toBe("核对发布清单");

    // Re-send and timeout again: explicit confirmUnknown=true allows returning to draft before reconcile
    await expect(client.send()).rejects.toThrow();
    const secondPendingId = client.snapshot().pending?.clientActionId;
    if (!secondPendingId) throw Error("expected second pending clientActionId");
    expect(client.snapshot().checked).toBe(false);
    expect(() => client.editFailed(secondPendingId)).toThrow("unresolved_message");
    client.editFailed(secondPendingId, true);
    expect(client.snapshot().pending).toBeUndefined();
    expect(client.snapshot().draft.text).toBe("核对发布清单");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
