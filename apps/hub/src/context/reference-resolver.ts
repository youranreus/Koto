import {
  extractInlineKotoReferenceUris,
  formatKotoUri,
  type KanbanTask,
  MIND_MAX_PINS_PER_SESSION,
  MIND_MAX_REFERENCES_PER_MESSAGE,
  type MindContextReferenceInput,
  type MindContextReferenceKind,
  type MindPinnedFocusItem,
  type MindReferenceSource,
  type MindResolvedReference,
  mindResolvedReferenceSchema,
  type ParsedMindContextReferenceUri,
  parseMindContextReferenceUri,
} from "@koto/protocol";
import { createKotoError, KotoTransportError } from "@koto/transport";
import type { HubStore } from "../store.ts";

const MAX_INJECTED_CONTEXT_CHARS = 12_000;
const MAX_TRANSCRIPT_SNIPPET_CHARS = 240;
const MAX_KANBAN_DESCRIPTION_CHARS = 500;
const KANBAN_LOOKUP_TIMEOUT_MS = 1_500;

export interface CanonicalizedPinTarget {
  readonly uri: string;
  readonly kind: MindContextReferenceKind;
  readonly label?: string;
  readonly machineId?: string;
  readonly projectId?: string;
  readonly sessionId?: string;
  readonly taskId?: string;
}

export interface ResolvedContextBundle {
  readonly references: readonly MindResolvedReference[];
  readonly contextBlock?: string;
}

function truncateText(text: string, maxChars: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxChars) {
    return normalized;
  }
  return `${normalized.slice(0, Math.max(0, maxChars - 3))}...`;
}

function parseReferenceOrThrow(rawUri: string): ParsedMindContextReferenceUri {
  try {
    return parseMindContextReferenceUri(rawUri);
  } catch (err) {
    throw new KotoTransportError(
      createKotoError(
        "invalid_request",
        err instanceof Error ? err.message : `Invalid Koto reference URI "${rawUri}"`,
        false,
        { uri: rawUri },
      ),
    );
  }
}

/**
 * Validate and canonicalize a `@koto://...` URI for session-level pin persistence.
 * Resolves shorthand URIs (`koto://project/<id>`, `koto://session/<id>`) to their
 * canonical `koto://machine/<m>/...` URIs when indexed in HubStore so deduplication
 * across shorthand & canonical forms is deterministic.
 */
export function canonicalizeMindPinInput(
  store: HubStore,
  input: MindContextReferenceInput,
): CanonicalizedPinTarget {
  const parsed = parseReferenceOrThrow(input.uri);
  const explicitLabel = input.label?.trim();

  switch (parsed.kind) {
    case "machine": {
      const machine = store.getMachine(parsed.machineId);
      const label = explicitLabel || machine?.name;
      return {
        uri: formatKotoUri({ kind: "machine", machineId: parsed.machineId }),
        kind: "machine",
        ...(label !== undefined && label.length > 0 ? { label } : {}),
        machineId: parsed.machineId,
      };
    }

    case "project": {
      const project = store.getProject(parsed.projectId);
      const resolvedMachineId = parsed.machineId ?? project?.machineId;
      const canonicalUri =
        resolvedMachineId !== undefined
          ? formatKotoUri({
              kind: "project",
              machineId: resolvedMachineId,
              projectId: parsed.projectId,
            })
          : parsed.uri;
      const label = explicitLabel || project?.name;
      return {
        uri: canonicalUri,
        kind: "project",
        ...(label !== undefined && label.length > 0 ? { label } : {}),
        ...(resolvedMachineId !== undefined ? { machineId: resolvedMachineId } : {}),
        projectId: parsed.projectId,
      };
    }

    case "session": {
      const session = store.getSession(parsed.sessionId);
      const resolvedMachineId = parsed.machineId ?? session?.machineId;
      const resolvedProjectId = parsed.projectId ?? session?.projectId;
      const canonicalUri =
        resolvedMachineId !== undefined && resolvedProjectId !== undefined
          ? formatKotoUri({
              kind: "session",
              machineId: resolvedMachineId,
              projectId: resolvedProjectId,
              sessionId: parsed.sessionId,
            })
          : parsed.uri;
      const label = explicitLabel || session?.title;
      return {
        uri: canonicalUri,
        kind: "session",
        ...(label !== undefined && label.length > 0 ? { label } : {}),
        ...(resolvedMachineId !== undefined ? { machineId: resolvedMachineId } : {}),
        ...(resolvedProjectId !== undefined ? { projectId: resolvedProjectId } : {}),
        sessionId: parsed.sessionId,
      };
    }

    case "kanban": {
      return {
        uri: formatKotoUri({ kind: "kanban", taskId: parsed.taskId }),
        kind: "kanban",
        ...(explicitLabel !== undefined && explicitLabel.length > 0
          ? { label: explicitLabel }
          : {}),
        taskId: parsed.taskId,
      };
    }
  }
}

async function fetchKanbanTaskBounded(
  getKanbanTask: ((taskId: string) => Promise<KanbanTask | undefined>) | undefined,
  taskId: string,
): Promise<KanbanTask | undefined> {
  if (getKanbanTask === undefined) {
    return undefined;
  }
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      getKanbanTask(taskId),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), KANBAN_LOOKUP_TIMEOUT_MS);
        timer.unref();
      }),
    ]);
  } catch {
    return undefined;
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

interface CandidateRef {
  readonly rawUri: string;
  readonly parsed: ParsedMindContextReferenceUri;
  readonly source: MindReferenceSource;
  readonly label?: string;
}

async function resolveSingleReference(
  store: HubStore,
  candidate: CandidateRef,
  getKanbanTask?: (taskId: string) => Promise<KanbanTask | undefined>,
): Promise<{ readonly meta: MindResolvedReference; readonly renderedLines: readonly string[] }> {
  const { parsed, source, rawUri } = candidate;
  const sourceTag =
    source === "session_pin"
      ? "pinned"
      : source === "message_explicit"
        ? "referenced"
        : "mentioned";

  switch (parsed.kind) {
    case "machine": {
      const canonicalUri = formatKotoUri({ kind: "machine", machineId: parsed.machineId });
      const machine = store.getMachine(parsed.machineId);
      if (machine === undefined) {
        const meta = mindResolvedReferenceSchema.parse({
          uri: rawUri,
          canonicalUri,
          kind: "machine",
          resolved: false,
          source,
          summary: `Machine "${parsed.machineId}" not found in Hub index`,
        });
        return {
          meta,
          renderedLines: [
            `- [machine | ${sourceTag} | unresolved] ${canonicalUri} — Machine "${parsed.machineId}" not found in Hub index.`,
          ],
        };
      }

      const { projects } = store.listProjects({ machineId: machine.machineId });
      const { sessions } = store.listSessions({ machineId: machine.machineId, limit: 50 });
      const activeCount = sessions.filter(
        (s) => s.status !== "settled" && s.status !== "archived",
      ).length;
      const topProjects = projects
        .slice(0, 5)
        .map((p) => (p.repoIdentity ? `${p.name} (${p.repoIdentity})` : p.name));
      const summary = `${machine.status}, ${machine.platform}/${machine.arch}, ${projects.length} project(s), ${activeCount} active session(s)`;

      const lines = [
        `- [machine | ${sourceTag}] ${machine.name} (${canonicalUri})`,
        `  Status: ${machine.status} | Platform: ${machine.platform}/${machine.arch} | Ceiling: ${machine.localCeiling} | Projects: ${projects.length} | Active Sessions: ${activeCount}`,
      ];
      if (topProjects.length > 0) {
        lines.push(`  Projects: ${topProjects.join(", ")}`);
      }
      return {
        meta: mindResolvedReferenceSchema.parse({
          uri: rawUri,
          canonicalUri,
          kind: "machine",
          resolved: true,
          source,
          title: machine.name,
          status: machine.status,
          summary,
        }),
        renderedLines: lines,
      };
    }

    case "project": {
      const project = store.getProject(parsed.projectId);
      const validMatch =
        project !== undefined &&
        (parsed.machineId === undefined || project.machineId === parsed.machineId);
      const canonicalUri = validMatch
        ? formatKotoUri({
            kind: "project",
            machineId: project.machineId,
            projectId: project.projectId,
          })
        : parsed.uri;

      if (!validMatch) {
        const meta = mindResolvedReferenceSchema.parse({
          uri: rawUri,
          canonicalUri,
          kind: "project",
          resolved: false,
          source,
          summary: `Project "${parsed.projectId}" not found in Hub index`,
        });
        return {
          meta,
          renderedLines: [
            `- [project | ${sourceTag} | unresolved] ${canonicalUri} — Project "${parsed.projectId}" not found in Hub index.`,
          ],
        };
      }

      const machine = store.getMachine(project.machineId);
      const { sessions } = store.listSessions({
        machineId: project.machineId,
        projectId: project.projectId,
        limit: 5,
      });
      const machineStatus = machine?.status ?? "offline";
      const summaryParts = [
        `machine:${machine?.name ?? project.machineId} (${machineStatus})`,
        `root:${project.rootPath}`,
      ];
      if (project.repoIdentity !== undefined) {
        summaryParts.push(`repo:${project.repoIdentity}`);
      }
      if (project.defaultBranch !== undefined) {
        summaryParts.push(`branch:${project.defaultBranch}`);
      }

      const lines = [
        `- [project | ${sourceTag}] ${project.name} (${canonicalUri})`,
        `  ${summaryParts.join(" | ")}`,
      ];
      if (sessions.length > 0) {
        const recentText = sessions
          .slice(0, 3)
          .map((s) => `"${truncateText(s.title, 48)}" [${s.status}]`)
          .join("; ");
        lines.push(`  Recent Coding Sessions: ${recentText}`);
      }

      return {
        meta: mindResolvedReferenceSchema.parse({
          uri: rawUri,
          canonicalUri,
          kind: "project",
          resolved: true,
          source,
          title: project.name,
          status: machineStatus,
          summary: summaryParts.join(" | "),
        }),
        renderedLines: lines,
      };
    }

    case "session": {
      const session = store.getSession(parsed.sessionId);
      const validMatch =
        session !== undefined &&
        (parsed.machineId === undefined || session.machineId === parsed.machineId) &&
        (parsed.projectId === undefined || session.projectId === parsed.projectId);
      const canonicalUri = validMatch
        ? formatKotoUri({
            kind: "session",
            machineId: session.machineId,
            projectId: session.projectId,
            sessionId: session.sessionId,
          })
        : parsed.uri;

      if (!validMatch) {
        const meta = mindResolvedReferenceSchema.parse({
          uri: rawUri,
          canonicalUri,
          kind: "session",
          resolved: false,
          source,
          summary: `Coding Session "${parsed.sessionId}" not found in Hub index`,
        });
        return {
          meta,
          renderedLines: [
            `- [session | ${sourceTag} | unresolved] ${canonicalUri} — Coding Session "${parsed.sessionId}" not found in Hub index.`,
          ],
        };
      }

      const machine = store.getMachine(session.machineId);
      const project = store.getProject(session.projectId);
      const diffResult = store.getSessionDiffSummary({
        sessionId: session.sessionId,
        machineId: session.machineId,
      });

      // Fetch tail of normalized transcript (last 3 textual entries)
      let tailSnippets: string[] = [];
      try {
        const initialTranscript = store.getSessionTranscript({
          sessionId: session.sessionId,
          machineId: session.machineId,
          limit: 1,
          offset: 0,
        });
        const total = initialTranscript.totalCount;
        const tailOffset = Math.max(0, total - 8);
        const tailTranscript =
          total > 0
            ? store.getSessionTranscript({
                sessionId: session.sessionId,
                machineId: session.machineId,
                limit: 8,
                offset: tailOffset,
              })
            : initialTranscript;
        tailSnippets = tailTranscript.entries
          .filter(
            (e) =>
              (e.role === "user" || e.role === "assistant") &&
              e.text !== undefined &&
              e.text.trim().length > 0,
          )
          .slice(-3)
          .map((e) => `${e.role}: ${truncateText(e.text ?? "", MAX_TRANSCRIPT_SNIPPET_CHARS)}`);
      } catch {
        // Non-fatal if transcript is empty
      }

      const metaParts = [
        `Status: ${session.status}`,
        `Harness: ${session.harnessId}`,
        `Machine: ${machine?.name ?? session.machineId} (${machine?.status ?? "offline"})`,
        `Project: ${project?.name ?? session.projectId}`,
      ];
      if (session.branch !== undefined) {
        metaParts.push(`Branch: ${session.branch}`);
      }

      const diffSummary = diffResult.summary;
      const diffLine =
        diffSummary !== undefined
          ? `Diff (${diffSummary.diffHash}${diffResult.stale ? ", cached/offline" : ""}): ${diffSummary.files.length} file(s), +${diffSummary.totalAdditions}/-${diffSummary.totalDeletions}${
              diffSummary.files.length > 0
                ? ` [${diffSummary.files
                    .slice(0, 5)
                    .map((f) => f.path)
                    .join(", ")}]`
                : ""
            }`
          : undefined;

      const lines = [
        `- [session | ${sourceTag}] "${session.title}" (${canonicalUri})`,
        `  ${metaParts.join(" | ")}`,
      ];
      if (diffLine !== undefined) {
        lines.push(`  ${diffLine}`);
      }
      if (tailSnippets.length > 0) {
        lines.push("  Latest transcript:");
        for (const snippet of tailSnippets) {
          lines.push(`    ${snippet}`);
        }
      }

      const summary = diffLine ?? metaParts.join(" | ");
      return {
        meta: mindResolvedReferenceSchema.parse({
          uri: rawUri,
          canonicalUri,
          kind: "session",
          resolved: true,
          source,
          title: session.title,
          status: session.status,
          summary,
        }),
        renderedLines: lines,
      };
    }

    case "kanban": {
      const canonicalUri = formatKotoUri({ kind: "kanban", taskId: parsed.taskId });
      const task = await fetchKanbanTaskBounded(getKanbanTask, parsed.taskId);
      if (task === undefined) {
        const meta = mindResolvedReferenceSchema.parse({
          uri: rawUri,
          canonicalUri,
          kind: "kanban",
          resolved: false,
          source,
          summary: `Kanban Task "${parsed.taskId}" not found or unavailable`,
        });
        return {
          meta,
          renderedLines: [
            `- [kanban | ${sourceTag} | unresolved] ${canonicalUri} — Kanban Task "${parsed.taskId}" not found or unavailable.`,
          ],
        };
      }

      const summaryParts = [`Status: ${task.status}`, `Priority: ${task.priority}`];
      if (task.scheduledUntil !== undefined) {
        summaryParts.push(`Scheduled: ${task.scheduledUntil}`);
      }
      if (task.labels.length > 0) {
        summaryParts.push(`Labels: ${task.labels.join(", ")}`);
      }

      const lines = [
        `- [kanban | ${sourceTag}] "${task.title}" (${canonicalUri})`,
        `  ${summaryParts.join(" | ")}`,
      ];
      if (task.description.trim().length > 0) {
        lines.push(
          `  Description: ${truncateText(task.description, MAX_KANBAN_DESCRIPTION_CHARS)}`,
        );
      }
      if (task.comments.length > 0) {
        const recentComments = task.comments
          .slice(-3)
          .map((c) => `[${c.author}] ${truncateText(c.body, 160)}`);
        lines.push(`  Recent comments: ${recentComments.join(" | ")}`);
      }

      return {
        meta: mindResolvedReferenceSchema.parse({
          uri: rawUri,
          canonicalUri,
          kind: "kanban",
          resolved: true,
          source,
          title: task.title,
          status: task.status,
          summary:
            task.description.trim().length > 0
              ? truncateText(task.description, 200)
              : summaryParts.join(" | "),
        }),
        renderedLines: lines,
      };
    }
  }
}

function computePreResolutionDedupKey(
  store: HubStore,
  parsed: ParsedMindContextReferenceUri,
): string {
  switch (parsed.kind) {
    case "machine":
      return formatKotoUri({ kind: "machine", machineId: parsed.machineId });

    case "kanban":
      return formatKotoUri({ kind: "kanban", taskId: parsed.taskId });

    case "project": {
      const project = store.getProject(parsed.projectId);
      const validMatch =
        project !== undefined &&
        (parsed.machineId === undefined || project.machineId === parsed.machineId);
      return validMatch
        ? formatKotoUri({
            kind: "project",
            machineId: project.machineId,
            projectId: project.projectId,
          })
        : parsed.uri;
    }

    case "session": {
      const session = store.getSession(parsed.sessionId);
      const validMatch =
        session !== undefined &&
        (parsed.machineId === undefined || session.machineId === parsed.machineId) &&
        (parsed.projectId === undefined || session.projectId === parsed.projectId);
      return validMatch
        ? formatKotoUri({
            kind: "session",
            machineId: session.machineId,
            projectId: session.projectId,
            sessionId: session.sessionId,
          })
        : parsed.uri;
    }
  }
}

export async function resolveMindContextReferences(options: {
  readonly store: HubStore;
  readonly text: string;
  readonly explicitReferences?: readonly MindContextReferenceInput[];
  readonly pinnedFocus?: readonly MindPinnedFocusItem[];
  readonly getKanbanTask?: (taskId: string) => Promise<KanbanTask | undefined>;
}): Promise<ResolvedContextBundle> {
  const candidates: CandidateRef[] = [];
  const seenPreResolutionKeys = new Set<string>();
  let messageRefCount = 0;

  const tryPushMessageCandidate = (candidate: CandidateRef): boolean => {
    const key = computePreResolutionDedupKey(options.store, candidate.parsed);
    if (seenPreResolutionKeys.has(key)) {
      return false;
    }
    if (messageRefCount >= MIND_MAX_REFERENCES_PER_MESSAGE) {
      return false;
    }
    seenPreResolutionKeys.add(key);
    messageRefCount += 1;
    candidates.push(candidate);
    return true;
  };

  for (const explicit of options.explicitReferences ?? []) {
    const parsed = parseReferenceOrThrow(explicit.uri);
    tryPushMessageCandidate({
      rawUri: explicit.uri,
      parsed,
      source: "message_explicit",
      ...(explicit.label !== undefined ? { label: explicit.label } : {}),
    });
  }

  for (const inlineUri of extractInlineKotoReferenceUris(options.text)) {
    if (messageRefCount >= MIND_MAX_REFERENCES_PER_MESSAGE) {
      break;
    }
    const parsed = parseReferenceOrThrow(inlineUri);
    tryPushMessageCandidate({
      rawUri: inlineUri,
      parsed,
      source: "message_inline",
    });
  }

  let pinCount = 0;
  for (const pin of options.pinnedFocus ?? []) {
    if (pinCount >= MIND_MAX_PINS_PER_SESSION) {
      break;
    }
    try {
      const parsed = parseMindContextReferenceUri(pin.uri);
      const key = computePreResolutionDedupKey(options.store, parsed);
      if (seenPreResolutionKeys.has(key)) {
        continue;
      }
      seenPreResolutionKeys.add(key);
      pinCount += 1;
      candidates.push({
        rawUri: pin.uri,
        parsed,
        source: "session_pin",
        ...(pin.label !== undefined ? { label: pin.label } : {}),
      });
    } catch {
      // Skip malformed legacy pin safely
    }
  }

  if (candidates.length === 0) {
    return { references: [] };
  }

  const seenCanonical = new Set<string>();
  const resolvedMetas: MindResolvedReference[] = [];
  const blockLines: string[] = [
    "[Koto Focused Context References]",
    "The user attached or pinned the following cross-machine Koto objects for this turn:",
  ];

  for (const candidate of candidates) {
    const { meta, renderedLines } = await resolveSingleReference(
      options.store,
      candidate,
      options.getKanbanTask,
    );
    if (seenCanonical.has(meta.canonicalUri)) {
      continue;
    }
    seenCanonical.add(meta.canonicalUri);
    resolvedMetas.push(meta);
    blockLines.push(...renderedLines);
  }

  if (resolvedMetas.length === 0) {
    return { references: [] };
  }

  let contextBlock = blockLines.join("\n");
  if (contextBlock.length > MAX_INJECTED_CONTEXT_CHARS) {
    contextBlock = `${contextBlock.slice(0, MAX_INJECTED_CONTEXT_CHARS - 3)}...`;
  }

  return {
    references: resolvedMetas,
    contextBlock,
  };
}
