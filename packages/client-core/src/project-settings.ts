import { randomUUID } from "node:crypto";
import {
  authorizationLevelSchema,
  type MachineState,
  machineConfigUpdateResultSchema,
  machinePolicyUpdateResultSchema,
  machineStatusResultSchema,
  minAuthorizationLevel,
  minRuntimeMode,
  type Project,
  projectListResultSchema,
  projectRemoveResultSchema,
  projectUpdateResultSchema,
  runtimeModeSchema,
} from "@koto/protocol";
import { z } from "zod";
import type { LocalConnection } from "./types.ts";

const id = z.string().min(1).max(8192);
const target = { targetKey: id, machineId: id };
const write = { ...target, epochId: id };
const project = { ...write, projectId: id, rootPath: id, updatedAt: id };
const grant = {
  authorizationLevel: authorizationLevelSchema,
  mindMaxRuntimeMode: runtimeModeSchema,
};
const request = z.discriminatedUnion("kind", [
  z.strictObject({ ...target, kind: z.literal("read") }),
  z.strictObject({
    ...target,
    kind: z.literal("renameMachine"),
    name: z.string().trim().min(1).max(256),
  }),
  z.strictObject({ ...write, kind: z.literal("grant"), ...grant }),
  z.strictObject({
    ...write,
    kind: z.literal("ceiling"),
    localCeiling: authorizationLevelSchema,
    maxRuntimeMode: runtimeModeSchema,
    mindMaxRuntimeMode: runtimeModeSchema,
    allowRemoteTerminal: z.boolean(),
    saveTerminalHistory: z.boolean().optional(),
    clearTerminalHistory: z.literal(true).optional(),
  }),
  z.strictObject({ ...project, kind: z.literal("remove") }),
  z.strictObject({ ...project, kind: z.literal("instructions"), projectInstructions: z.string() }),
  z.strictObject({
    ...project,
    kind: z.literal("edit"),
    projectInstructions: z.string().optional(),
    worktreeSetupCommand: z
      .string()
      .max(65536)
      .refine((s) => !s.includes("\0")),
    allowMainWorkspaceDispatch: z.boolean(),
  }),
  z.strictObject({
    ...project,
    kind: z.literal("policy"),
    ...grant,
    maxRuntimeMode: runtimeModeSchema,
  }),
]);
export type ProjectRequest = z.infer<typeof request>;
export function parseProjectRequest(raw: unknown) {
  return request.parse(raw);
}
export interface ProjectSettingsData {
  machine: Pick<
    MachineState,
    | "machineId"
    | "epochId"
    | "localCeiling"
    | "maxRuntimeMode"
    | "mindMaxRuntimeMode"
    | "effectiveAuthorizationLevel"
    | "effectiveMindMaxRuntimeMode"
    | "allowRemoteTerminal"
    | "saveTerminalHistory"
  >;
  projects: Pick<
    Project,
    | "projectId"
    | "name"
    | "rootPath"
    | "updatedAt"
    | "maxRuntimeMode"
    | "authorizationLevel"
    | "mindMaxRuntimeMode"
    | "allowMainWorkspaceDispatch"
    | "projectInstructions"
    | "worktreeSetupCommand"
  >[];
}
function check(ok: unknown): asserts ok {
  if (!ok) throw Error("project_settings_denied");
}

function verifyProject(
  saved: ProjectSettingsData["projects"][number],
  action: Extract<ProjectRequest, { kind: "edit" | "policy" | "instructions" }>,
) {
  if (action.kind === "instructions")
    check((saved.projectInstructions ?? "") === action.projectInstructions);
  else if (action.kind === "policy")
    check(
      saved.authorizationLevel === action.authorizationLevel &&
        saved.maxRuntimeMode === action.maxRuntimeMode &&
        saved.mindMaxRuntimeMode === action.mindMaxRuntimeMode,
    );
  else
    check(
      (action.projectInstructions === undefined ||
        (saved.projectInstructions ?? "") === action.projectInstructions) &&
        (saved.worktreeSetupCommand ?? "") === action.worktreeSetupCommand.trim() &&
        !!saved.allowMainWorkspaceDispatch === action.allowMainWorkspaceDispatch,
    );
}
export async function configureProjects(
  c: LocalConnection,
  action: ProjectRequest,
  current: () => boolean,
): Promise<ProjectSettingsData> {
  const { machineId, epochId } = c;
  check(
    current() &&
      action.machineId === machineId &&
      (action.kind === "read" || action.kind === "renameMachine" || action.epochId === epochId),
  );
  const { machine: m } = machineStatusResultSchema.parse(await c.request("machine.status", {}));
  check(current() && m.machineId === machineId && m.epochId === epochId);
  const directory = projectListResultSchema.parse(await c.request("project.list", {}));
  check(
    current() &&
      directory.epochId === epochId &&
      directory.projects.every((p) => p.machineId === machineId),
  );
  const {
    localCeiling,
    maxRuntimeMode,
    mindMaxRuntimeMode,
    effectiveAuthorizationLevel,
    effectiveMindMaxRuntimeMode,
    allowRemoteTerminal,
  } = m;
  const write = async (method: string, params: Record<string, unknown>) => {
    check(current());
    const reply = await c.request(method, params, randomUUID());
    check(current());
    return reply;
  };
  if (action.kind === "read") {
    return {
      machine: {
        machineId,
        epochId,
        localCeiling,
        maxRuntimeMode,
        mindMaxRuntimeMode,
        effectiveAuthorizationLevel,
        effectiveMindMaxRuntimeMode,
        allowRemoteTerminal,
        ...(m.saveTerminalHistory === undefined
          ? {}
          : { saveTerminalHistory: m.saveTerminalHistory }),
      },
      projects: directory.projects.map(
        ({
          projectId,
          name,
          rootPath,
          updatedAt,
          maxRuntimeMode,
          authorizationLevel,
          mindMaxRuntimeMode,
          allowMainWorkspaceDispatch,
          projectInstructions,
          worktreeSetupCommand,
        }) => ({
          projectId,
          name,
          rootPath,
          updatedAt,
          maxRuntimeMode,
          authorizationLevel,
          mindMaxRuntimeMode,
          allowMainWorkspaceDispatch,
          projectInstructions,
          worktreeSetupCommand,
        }),
      ),
    };
  }
  if (action.kind === "renameMachine") {
    const { config } = machineConfigUpdateResultSchema.parse(
      await write("machine.config.update", { name: action.name }),
    );
    check(config.name === action.name);
  } else if (action.kind === "ceiling") {
    const { localCeiling, maxRuntimeMode, mindMaxRuntimeMode, allowRemoteTerminal } = action;
    const { config } = machineConfigUpdateResultSchema.parse(
      await write("machine.config.update", {
        localCeiling,
        maxRuntimeMode,
        mindMaxRuntimeMode,
        allowRemoteTerminal,
        ...(action.saveTerminalHistory === undefined
          ? {}
          : { saveTerminalHistory: action.saveTerminalHistory }),
        ...(action.clearTerminalHistory ? { clearTerminalHistory: true } : {}),
      }),
    );
    check(
      config.localCeiling === localCeiling &&
        config.maxRuntimeMode === maxRuntimeMode &&
        config.mindMaxRuntimeMode === mindMaxRuntimeMode &&
        config.allowRemoteTerminal === allowRemoteTerminal &&
        (action.saveTerminalHistory === undefined ||
          config.saveTerminalHistory === action.saveTerminalHistory),
    );
  } else if (action.kind === "grant") {
    const { authorizationLevel, mindMaxRuntimeMode: mode } = action;
    check(
      minAuthorizationLevel(
        authorizationLevel,
        localCeiling,
        m.panicLocked ? "read-only" : undefined,
      ) === authorizationLevel && minRuntimeMode(mode, maxRuntimeMode, mindMaxRuntimeMode) === mode,
    );
    const result = machinePolicyUpdateResultSchema.parse(
      await write("machine.policy.update", { authorizationLevel, mindMaxRuntimeMode: mode }),
    );
    check(
      result.machineId === machineId &&
        result.epochId === epochId &&
        result.effectiveAuthorizationLevel === authorizationLevel &&
        result.effectiveMindMaxRuntimeMode === mode,
    );
  } else {
    const { projectId, rootPath, updatedAt } = action;
    const p = directory.projects.find((p) => p.projectId === projectId);
    check(p && p.rootPath === rootPath && p.updatedAt === updatedAt);
    if (action.kind === "remove") {
      const result = projectRemoveResultSchema.parse(await write("project.remove", { projectId }));
      check(result.removed && result.epochId === epochId && result.projectId === projectId);
    } else {
      if (action.kind === "policy") {
        check(
          minAuthorizationLevel(
            action.authorizationLevel,
            localCeiling,
            effectiveAuthorizationLevel ?? "context-only",
          ) === action.authorizationLevel,
        );
        check(minRuntimeMode(action.maxRuntimeMode, maxRuntimeMode) === action.maxRuntimeMode);
        check(
          minRuntimeMode(
            action.mindMaxRuntimeMode,
            mindMaxRuntimeMode,
            action.maxRuntimeMode,
            effectiveMindMaxRuntimeMode ?? "approval-required",
          ) === action.mindMaxRuntimeMode,
        );
      }
      const patch =
        action.kind === "instructions"
          ? { projectInstructions: action.projectInstructions }
          : action.kind === "policy"
            ? {
                authorizationLevel: action.authorizationLevel,
                maxRuntimeMode: action.maxRuntimeMode,
                mindMaxRuntimeMode: action.mindMaxRuntimeMode,
              }
            : {
                ...(action.projectInstructions !== undefined
                  ? { projectInstructions: action.projectInstructions }
                  : {}),
                worktreeSetupCommand: action.worktreeSetupCommand.trim(),
                allowMainWorkspaceDispatch: action.allowMainWorkspaceDispatch,
              };
      const result = projectUpdateResultSchema.parse(
        await write("project.update", { projectId, ...patch }),
      );
      const saved = result.project;
      check(
        result.epochId === epochId &&
          saved.machineId === machineId &&
          saved.projectId === projectId &&
          saved.rootPath === rootPath,
      );
      verifyProject(saved, action);
    }
  }
  const fresh = await configureProjects(
    c,
    { kind: "read", machineId, targetKey: action.targetKey },
    current,
  );
  const actual = fresh.machine;
  if (action.kind === "renameMachine") {
    check(actual.machineId === machineId);
  } else if (action.kind === "grant")
    check(
      actual.effectiveAuthorizationLevel === action.authorizationLevel &&
        actual.effectiveMindMaxRuntimeMode === action.mindMaxRuntimeMode,
    );
  else if (action.kind === "ceiling")
    check(
      actual.localCeiling === action.localCeiling &&
        actual.maxRuntimeMode === action.maxRuntimeMode &&
        actual.mindMaxRuntimeMode === action.mindMaxRuntimeMode &&
        actual.allowRemoteTerminal === action.allowRemoteTerminal,
    );
  else {
    const saved = fresh.projects.find((p) => p.projectId === action.projectId);
    if (action.kind === "remove") check(!saved);
    else {
      check(saved && saved.rootPath === action.rootPath);
      verifyProject(saved, action);
    }
  }
  return fresh;
}
