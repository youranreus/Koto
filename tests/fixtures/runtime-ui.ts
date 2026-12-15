import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type {
  HarnessPermissionDecision,
  HarnessPromptCallbacks,
  HarnessPromptInput,
} from "../../apps/machine/src/harness/adapter.ts";
import { buildStandardApprovalOptions } from "../../apps/machine/src/harness/shared.ts";
import type { LocalConnection } from "../../packages/client-core/src/index.ts";
import { sessionSnapshotSchema } from "../../packages/protocol/src/index.ts";

const outcomes = {
  allow: { outcome: "selected", decision: "accept", optionId: "accept" },
  session: { outcome: "selected", decision: "acceptForSession", optionId: "acceptForSession" },
  always: { outcome: "selected", decision: "acceptAlways", optionId: "acceptAlways" },
  decline: { outcome: "selected", decision: "decline", optionId: "decline" },
  peer: { outcome: "selected", decision: "decline", optionId: "decline" },
  stop: { outcome: "cancelled" },
  text: {
    outcome: "elicitation_response",
    action: "accept",
    content: { mode: "review only", text: "review only" },
  },
  multi: {
    outcome: "elicitation_response",
    action: "accept",
    content: { env: ["Test only", "review only"], reason: "confirm" },
  },
  ask: {
    outcome: "elicitation_response",
    action: "accept",
    content: { env: "test", selectedOptionId: "test", text: "review only" },
  },
} as const satisfies Record<string, HarnessPermissionDecision>;
type RuntimeMode = keyof typeof outcomes;

export function runtimeMode(args: string[]) {
  if (args[0] !== "--runtime") return;
  const mode = args[1];
  assert.ok(mode && args.length === 2 && Object.hasOwn(outcomes, mode), "Unknown runtime case");
  return mode as RuntimeMode;
}

export function runtimeScenario(
  mode: RuntimeMode,
  repo: string,
  gate: (name: string) => Promise<void>,
) {
  const file = join(repo, "result.txt");
  const prompts: string[] = [];
  const decisions: HarnessPermissionDecision[] = [];
  const approved = mode === "allow" || mode === "session" || mode === "always";
  let cancels = 0;
  let sessionId: string;
  let peer: LocalConnection;

  return {
    connect(connection: LocalConnection) {
      peer = connection;
    },
    cancel() {
      cancels++;
    },
    async prompt(input: HarnessPromptInput, callbacks: HarnessPromptCallbacks) {
      sessionId = input.sessionId;
      prompts.push(input.prompt);
      assert.ok(callbacks.onPermissionRequest);
      const common = {
        harnessSessionId: input.harnessSessionId,
        title:
          mode === "text"
            ? "Input Required"
            : mode === "decline"
              ? "Run command: Run shell command"
              : "Run command: git status",
      };
      const answer = callbacks.onPermissionRequest(
        mode === "multi"
          ? {
              ...common,
              kind: "elicitation",
              options: [{ optionId: "Test only", kind: "choice", name: "Test only" }],
              requestedSchema: {
                type: "object",
                questions: [
                  { id: "env", question: "选择环境", options: [{ label: "Test only" }] },
                  { id: "reason", question: "说明原因", options: null },
                ],
              },
            }
          : mode === "text"
            ? {
                ...common,
                kind: "elicitation",
                options: [],
                requestedSchema: {
                  type: "object",
                  questions: [{ id: "mode", question: "choose mode" }],
                },
              }
            : mode === "ask"
              ? {
                  ...common,
                  kind: "elicitation",
                  options: [{ optionId: "test", kind: "choice", name: "Test only" }],
                  requestedSchema: {
                    type: "object",
                    properties: { env: { type: "string", enum: ["test", "production"] } },
                    required: ["env"],
                  },
                }
              : { ...common, kind: "permission", options: buildStandardApprovalOptions() },
      );
      if (mode === "peer") {
        await gate("visible");
        const snapshot = sessionSnapshotSchema.parse(
          await peer.request("session.snapshot", { sessionId }),
        );
        assert.equal(snapshot.pendingRuntimeRequests.length, 1);
        const request = snapshot.pendingRuntimeRequests[0];
        assert.ok(request);
        await peer.request(
          "session.runtime_request.respond",
          { sessionId, requestId: request.requestId, decision: "decline" },
          randomUUID(),
        );
      }
      const result = await answer;
      decisions.push(result);
      if (result.outcome === "selected" && result.decision !== "decline")
        writeFileSync(file, input.prompt, { flag: "wx" });
      return { stopReason: "end_turn" };
    },
    async verify() {
      assert.deepEqual(prompts, ["edit this project"]);
      assert.equal(cancels, mode === "stop" ? 1 : 0);
      assert.equal(existsSync(file), approved);
      if (approved) assert.equal(readFileSync(file, "utf8"), "edit this project");

      assert.deepEqual(decisions, [outcomes[mode]]);
      const snapshot = sessionSnapshotSchema.parse(
        await peer.request("session.snapshot", { sessionId }),
      );
      assert.equal(snapshot.pendingRuntimeRequests.length, 0);
      assert.equal(snapshot.session.activeTurnId, undefined);
      assert.equal(
        snapshot.recentEvents.filter((frame) => frame.event === "session.user_message").length,
        1,
      );
      assert.equal(
        snapshot.recentEvents.filter((frame) => frame.event === "session.runtime_request.resolved")
          .length,
        1,
      );
      console.log("Runtime UI passed", mode, {
        prompts: prompts.length,
        decisions: decisions.length,
        cancels,
        written: existsSync(file),
      });
    },
  };
}
