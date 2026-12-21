import assert from "node:assert/strict";
import { join } from "node:path";
import { MachineStore } from "../apps/machine/src/store.ts";
import { FileLocalStorage, type LocalRecord } from "../packages/client-core/src/index.ts";

// A closed, disposable SQLite store. Never connect to a daemon or start a harness.
export function seedUpdateData(root: string) {
  const open = () =>
    new MachineStore({ dbPath: join(root, "machine.db"), machineId: "fixture-machine" });
  const desktop = () => new FileLocalStorage(join(root, "desktop"));
  const store = open();
  try {
    const { project } = store.registerProject({
      rootPath: root,
      name: "Fixture",
      clientActionId: "register",
    });
    const policy = { runtimeMode: "approval-required", interactionMode: "default" } as const;
    const {
      session: { sessionId },
    } = store.createSession({
      projectId: project.projectId,
      cwd: root,
      harnessId: "codex",
      title: "Rehearsal",
      ...policy,
      origin: "user",
      capabilities: {
        resumeSession: true,
        loadSession: true,
        listSessions: true,
        cancelTurn: true,
        steerTurn: false,
        requestPermission: true,
        thinkingStream: true,
        planStream: true,
        diffStream: true,
        imageInput: true,
        embeddedContext: true,
        rewindCheckpoint: false,
      },
    });
    const { turn, session } = store.enqueueSessionTurn({
      sessionId,
      prompt: "preserve this turn",
      queued: true,
      ...policy,
      clientActionId: "turn",
    });
    const local: LocalRecord = {
      version: 1,
      epochId: store.getEpochId(),
      project,
      session,
      drafts: [
        {
          rootPath: root,
          value: { projectId: project.projectId, sessionId, prompt: "unsent draft", ...policy },
        },
      ],
      pending: {
        sessionId,
        clientActionId: "pending",
        createdAt: new Date().toISOString(),
        input: { prompt: "unknown outcome", harnessId: "codex", ...policy },
        unconfirmed: true,
      },
    };
    desktop().save(local);
    const seq = store.getLatestSeq();
    return () => {
      const reopened = open();
      try {
        assert.equal(reopened.getEpochId(), local.epochId);
        assert.equal(reopened.getLatestSeq(), seq);
        assert.deepEqual(reopened.listProjects(), [project]);
        assert.deepEqual(reopened.listSessions(), [session]);
        assert.deepEqual(reopened.listQueuedTurns(sessionId), [turn]);
        assert.deepEqual(desktop().load(), { ...local, timelineVersion: 2 });
      } finally {
        reopened.close();
      }
    };
  } finally {
    store.close();
  }
}
