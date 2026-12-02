import type {
  ThreadStructure,
  ThreadStructureTurnItem,
} from "@t3tools/client-runtime/state/models";
import { threadRuntimeIsActive } from "@t3tools/client-runtime/state/models";
import {
  projectedSubagentsToRuntime,
  type RuntimeSubagent,
} from "@t3tools/client-runtime/state/subagentRuntime";
import { deriveThreadStructureRuntime } from "@t3tools/client-runtime/state/thread-execution";
import {
  isOrchestrationV2WorkActive,
  type OrchestrationV2PlanArtifact,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

type CommandItem = Extract<ThreadStructureTurnItem, { readonly type: "command_execution" }>;

export type ActivityCommandPhase = "waiting" | "running" | "done" | "failed" | "stopped";

export interface CommandEstimate {
  readonly ms: number;
  readonly samples: number;
  /** `exact`: this command line ran before. `family`: other runs of the same program did. */
  readonly basis: "exact" | "family";
}

export interface CommandSample {
  readonly command: string;
  readonly durationMs: number;
}

/** A sample that names the run it came from, so the same run is never counted twice. */
export type RecordedCommandSample = CommandSample & { readonly id: string };

export interface ActivityCommand {
  readonly id: CommandItem["id"];
  readonly threadId: CommandItem["threadId"];
  readonly runId: RunId | null;
  readonly command: string;
  /** The program and subcommand, such as `pnpm test`; the whole line when it has neither. */
  readonly label: string;
  readonly phase: ActivityCommandPhase;
  readonly startedAtMs: number | null;
  readonly durationMs: number | null;
  readonly exitCode: number | null;
  readonly output: string | null;
  readonly monitor: boolean;
  readonly estimate: CommandEstimate | null;
}

const SHELL_SEPARATOR = /\s*(?:&&|\|\||;|\|)\s*/u;
const ENV_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=\S*$/u;
/** Programs whose first argument only says how to run the next one. */
const WRAPPERS = new Set([
  "sudo",
  "time",
  "env",
  "nohup",
  "command",
  "exec",
  "npx",
  "bunx",
  "pnpx",
]);
/** Subcommands that take the real task as their next word, as in `pnpm run build`. */
const RUNNER_VERBS = new Set(["run", "exec", "dlx", "x", "run-script"]);
/** Programs that are named by a subcommand, as in `git status`. */
const SUBCOMMAND_PROGRAMS = new Set([
  "git",
  "gh",
  "npm",
  "pnpm",
  "yarn",
  "bun",
  "vp",
  "vpr",
  "cargo",
  "go",
  "docker",
  "kubectl",
  "make",
  "just",
  "uv",
  "pip",
  "poetry",
  "dotnet",
  "swift",
  "gradle",
  "mvn",
  "terraform",
  "nx",
  "turbo",
  "deno",
  "brew",
]);

export function normalizeCommand(command: string): string {
  return command.replace(/\s+/gu, " ").trim();
}

/**
 * The program a command line runs, with the subcommand that names its task: `cd app && pnpm run
 * test --watch` is `pnpm run test`. Setup that precedes the work (`cd`, `export`, assignments)
 * is skipped, so the same task reads the same from any directory.
 */
export function commandFamily(command: string): string {
  const segments = normalizeCommand(command).split(SHELL_SEPARATOR);
  const segment =
    segments.find((candidate) => {
      const first = candidate.split(" ").find((word) => !ENV_ASSIGNMENT.test(word));
      return first !== undefined && first !== "cd" && first !== "export" && first !== "source";
    }) ?? segments[0];
  const words = (segment ?? "").split(" ").filter((word) => !ENV_ASSIGNMENT.test(word));
  const baseName = (word: string) => word.slice(word.lastIndexOf("/") + 1);
  while (words.length > 1 && WRAPPERS.has(baseName(words[0]!))) words.shift();
  const program = words[0];
  if (program === undefined || program === "") return normalizeCommand(command);
  const name = baseName(program);
  if (!SUBCOMMAND_PROGRAMS.has(name)) return name;
  const verb = words[1];
  if (verb === undefined || verb.startsWith("-")) return name;
  const task = words[2];
  return RUNNER_VERBS.has(verb) && task !== undefined && !task.startsWith("-")
    ? `${name} ${verb} ${task}`
    : `${name} ${verb}`;
}

function median(values: ReadonlyArray<number>): number {
  const sorted = values.toSorted((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

/**
 * How long `command` is likely to take, from earlier successful runs. A repeat of the same line
 * is trusted from one run; another line of the same program needs two, since `pnpm test a` says
 * less about `pnpm test b`. Null when nothing comparable has run.
 */
export function estimateCommandDuration(
  command: string,
  history: ReadonlyArray<CommandSample>,
): CommandEstimate | null {
  const exactKey = normalizeCommand(command);
  const exact = history.filter((sample) => normalizeCommand(sample.command) === exactKey);
  if (exact.length > 0) {
    return {
      ms: median(exact.map((sample) => sample.durationMs)),
      samples: exact.length,
      basis: "exact",
    };
  }
  const family = commandFamily(command);
  const related = history.filter((sample) => commandFamily(sample.command) === family);
  if (related.length < 2) return null;
  return {
    ms: median(related.map((sample) => sample.durationMs)),
    samples: related.length,
    basis: "family",
  };
}

function commandPhase(item: CommandItem): ActivityCommandPhase {
  switch (item.status) {
    case "idle":
    case "pending":
    case "waiting":
      return "waiting";
    case "running":
      return "running";
    case "cancelled":
    case "interrupted":
      return "stopped";
    case "failed":
      return "failed";
    case "completed":
      return (item.exitCode !== undefined && item.exitCode !== 0) ||
        item.outputIndicatesFailure === true
        ? "failed"
        : "done";
  }
}

function commandDurationMs(item: CommandItem): number | null {
  if (item.startedAt === null || item.completedAt === null) return null;
  return Math.max(
    0,
    DateTime.toEpochMillis(item.completedAt) - DateTime.toEpochMillis(item.startedAt),
  );
}

/** The successful runs in `projection`, as estimate history. */
export function commandSamples(
  projection: Pick<ThreadStructure, "turnItems">,
): ReadonlyArray<RecordedCommandSample> {
  return projection.turnItems.flatMap((item) => {
    if (item.type !== "command_execution" || commandPhase(item) !== "done") return [];
    const durationMs = commandDurationMs(item);
    return durationMs === null ? [] : [{ id: item.id, command: item.input, durationMs }];
  });
}

/**
 * The thread's commands, oldest first. Each estimate comes from `history` and from the commands
 * that finished before it in this thread, never from its own run. `history` may already hold
 * this thread's runs; those are left to the thread so none counts twice.
 */
export function deriveActivityCommands(
  projection: Pick<ThreadStructure, "turnItems">,
  history: ReadonlyArray<RecordedCommandSample>,
): ReadonlyArray<ActivityCommand> {
  const seen = new Set<string>();
  const commands: ActivityCommand[] = [];
  const items = projection.turnItems
    .filter((item): item is CommandItem => item.type === "command_execution")
    .toSorted((left, right) => left.ordinal - right.ordinal);
  const threadItemIds = new Set<string>(items.map((item) => item.id));
  const earlier: CommandSample[] = history.filter((sample) => !threadItemIds.has(sample.id));
  for (const item of items) {
    if (seen.has(item.id)) continue;
    seen.add(item.id);
    const phase = commandPhase(item);
    const durationMs = commandDurationMs(item);
    commands.push({
      id: item.id,
      threadId: item.threadId,
      runId: item.runId,
      command: item.input,
      label: commandFamily(item.input),
      phase,
      startedAtMs: item.startedAt === null ? null : DateTime.toEpochMillis(item.startedAt),
      durationMs,
      exitCode: item.exitCode ?? null,
      output: item.output ?? null,
      monitor: item.monitor === true,
      estimate: estimateCommandDuration(item.input, earlier),
    });
    if (phase === "done" && durationMs !== null) {
      earlier.push({ command: item.input, durationMs });
    }
  }
  return commands;
}

export type ActivityNowKind =
  | "idle"
  | "working"
  | "command"
  | "editing"
  | "searching"
  | "web"
  | "thinking"
  | "writing"
  | "tool"
  | "subagent"
  | "approval"
  | "question";

export interface ActivityNow {
  readonly kind: ActivityNowKind;
  /** What the step acts on: a command, a file, a tool name. */
  readonly detail: string | null;
  readonly startedAtMs: number | null;
}

const IDLE: ActivityNow = { kind: "idle", detail: null, startedAtMs: null };

function nowOf(item: ThreadStructureTurnItem): Pick<ActivityNow, "kind" | "detail"> | null {
  switch (item.type) {
    case "command_execution":
      return { kind: "command", detail: normalizeCommand(item.input) };
    case "file_change":
      return { kind: "editing", detail: item.fileName };
    case "file_search":
      return { kind: "searching", detail: item.pattern ?? null };
    case "web_search":
      return { kind: "web", detail: item.patterns?.[0] ?? null };
    case "reasoning":
      return { kind: "thinking", detail: null };
    case "assistant_message":
      return { kind: "writing", detail: null };
    case "dynamic_tool":
      return { kind: "tool", detail: item.toolName ?? item.title };
    case "subagent":
      return { kind: "subagent", detail: item.title };
    case "approval_request":
      return { kind: "approval", detail: item.prompt ?? item.title };
    case "user_input_request":
      return { kind: "question", detail: item.title };
    default:
      return null;
  }
}

/** The step the thread is on right now: its newest unfinished item, or idle when nothing runs. */
export function deriveActivityNow(projection: ThreadStructure): ActivityNow {
  const runtime = deriveThreadStructureRuntime(projection);
  if (!threadRuntimeIsActive(runtime)) return IDLE;
  const startedAtMs =
    runtime?.activityStartedAt == null ? null : Date.parse(runtime.activityStartedAt);
  let latest: { now: Pick<ActivityNow, "kind" | "detail">; item: ThreadStructureTurnItem } | null =
    null;
  for (const item of projection.turnItems) {
    if (!isOrchestrationV2WorkActive(item.status)) continue;
    if (runtime?.activeRunId != null && item.runId !== runtime.activeRunId) continue;
    const now = nowOf(item);
    if (now === null) continue;
    if (latest === null || item.ordinal >= latest.item.ordinal) latest = { now, item };
  }
  if (latest === null) {
    return {
      kind: "working",
      detail: null,
      startedAtMs: Number.isFinite(startedAtMs) ? startedAtMs : null,
    };
  }
  return {
    ...latest.now,
    startedAtMs:
      latest.item.startedAt === null
        ? Number.isFinite(startedAtMs)
          ? startedAtMs
          : null
        : DateTime.toEpochMillis(latest.item.startedAt),
  };
}

export type TaskListPlan = Extract<OrchestrationV2PlanArtifact, { readonly kind: "todo_list" }>;

/** The newest task list that was not replaced. Plans load out of run order, so the run decides. */
export function findLatestTaskList(
  projection: Pick<ThreadStructure, "runs" | "plans"> | null,
): TaskListPlan | null {
  if (projection === null) return null;
  const runOrdinals = new Map<RunId | null, number>(
    projection.runs.map((run) => [run.id, run.ordinal]),
  );
  let latest: TaskListPlan | null = null;
  for (const plan of projection.plans) {
    if (plan.kind !== "todo_list" || plan.status === "superseded") continue;
    if (
      latest === null ||
      (runOrdinals.get(plan.runId) ?? -1) >= (runOrdinals.get(latest.runId) ?? -1)
    ) {
      latest = plan;
    }
  }
  return latest === null || latest.steps.length === 0 ? null : latest;
}

type ProjectedSubagent = ThreadStructure["subagents"][number];

/** A subagent that ran more than once has a record per run; a running one wins, then the newest. */
function latestSubagentsByChildThread(
  subagents: ReadonlyArray<ProjectedSubagent>,
): Map<ThreadId, ProjectedSubagent> {
  const isRunning = (subagent: ProjectedSubagent) =>
    subagent.status !== "pending" && isOrchestrationV2WorkActive(subagent.status);
  const orderMs = (subagent: ProjectedSubagent) =>
    DateTime.toEpochMillis(subagent.startedAt ?? subagent.updatedAt);
  const latest = new Map<ThreadId, ProjectedSubagent>();
  for (const subagent of subagents) {
    if (subagent.childThreadId === null) continue;
    const previous = latest.get(subagent.childThreadId);
    if (
      previous === undefined ||
      (!isRunning(previous) && isRunning(subagent)) ||
      (isRunning(previous) === isRunning(subagent) && orderMs(subagent) >= orderMs(previous))
    ) {
      latest.set(subagent.childThreadId, subagent);
    }
  }
  return latest;
}

export interface CrewNode {
  readonly agent: RuntimeSubagent;
  readonly children: ReadonlyArray<CrewNode>;
}

/**
 * The thread's subagents as a tree under it. A subagent that ran more than once keeps its latest
 * run, and a workflow's agents sit under their coordinator.
 */
export function deriveCrew(
  projection: Pick<ThreadStructure, "subagents">,
): ReadonlyArray<CrewNode> {
  const latestByChild = latestSubagentsByChildThread(projection.subagents);
  const current = projection.subagents.filter(
    (subagent) =>
      subagent.childThreadId === null || latestByChild.get(subagent.childThreadId) === subagent,
  );
  const agents = projectedSubagentsToRuntime(current);
  const childrenOf = (parentId: string | null): ReadonlyArray<CrewNode> =>
    agents
      .filter((agent) => agent.parentAgentId === parentId)
      .map((agent) => ({ agent, children: childrenOf(agent.id) }));
  return childrenOf(null);
}

export function countCrew(nodes: ReadonlyArray<CrewNode>): { total: number; active: number } {
  let total = 0;
  let active = 0;
  const visit = (node: CrewNode) => {
    total += 1;
    if (isOrchestrationV2WorkActive(node.agent.status)) active += 1;
    node.children.forEach(visit);
  };
  nodes.forEach(visit);
  return { total, active };
}
