import {
  type EnvironmentId,
  OrchestratorMcpFailure,
  type ProjectId,
  type ScheduledTaskId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import type * as McpInvocationContext from "./McpInvocationContext.ts";

/**
 * An agent in a Docker project's container reaches T3's MCP server on the host, which acts with
 * the server's powers. Every tool says what such a caller may do with it, as the `ContainerCallers`
 * annotation beside its definition; `McpToolAccess` applies it to every call.
 */

/** What a call names. An id left `undefined` is the caller's own thread, project or environment. */
export interface Reach {
  readonly threads?: ReadonlyArray<ThreadId | undefined>;
  readonly projects?: ReadonlyArray<ProjectId | undefined>;
  readonly scheduledTasks?: ReadonlyArray<ScheduledTaskId | undefined>;
  readonly environments?: ReadonlyArray<EnvironmentId | undefined>;
  /** Set when these parameters leave the project whatever they name; completes "cannot …". */
  readonly refused?: string | undefined;
}

/** Executes or controls something on the host, or uses its sign-ins. */
interface HostRule {
  readonly _tag: "Host";
  readonly what: string;
}

/** Drives threads, projects or scheduled work, which must stay in the caller's own project. */
interface InProjectRule {
  readonly _tag: "InProject";
  readonly what: string;
  readonly reach: (params: never) => Reach;
}

/** `Allowed` reads T3's state or acts only as the calling thread. */
export type Rule = { readonly _tag: "Allowed" } | HostRule | InProjectRule;

export const allowed: Rule = { _tag: "Allowed" };

/** `what` completes "This thread … cannot …". */
export const host = (what: string): HostRule => ({ _tag: "Host", what });

export const inProject = <P>(what: string, reach: (params: P) => Reach): InProjectRule => ({
  _tag: "InProject",
  what,
  reach: reach as (params: never) => Reach,
});

/** The shape most thread tools take: an optional `threadId` and `environmentId`. */
export const threadParams = (params: {
  readonly threadId?: ThreadId | undefined;
  readonly environmentId?: EnvironmentId | undefined;
}): Reach => ({ threads: [params.threadId], environments: [params.environmentId] });

export class ContainerCallers extends Context.Service<ContainerCallers, Rule>()(
  "t3/mcp/ContainerCallerFence/ContainerCallers",
) {}

export class ContainerFenceLookupError extends Schema.TaggedError<ContainerFenceLookupError>()(
  "ContainerFenceLookupError",
  { cause: Schema.Defect() },
) {}

export interface Lookup {
  /** `undefined` when the thread does not exist; the tool then reports that itself. */
  readonly threadProject: (
    threadId: ThreadId,
  ) => Effect.Effect<ProjectId | undefined, ContainerFenceLookupError>;
  /** Fails when the project cannot be read. */
  readonly projectInContainer: (
    projectId: ProjectId,
  ) => Effect.Effect<boolean, ContainerFenceLookupError>;
  readonly scheduledTaskProject: (
    taskId: ScheduledTaskId,
  ) => Effect.Effect<ProjectId | undefined, ContainerFenceLookupError>;
}

const PREFIX = "This thread runs inside a Docker project's container";

const denied = (message: string) =>
  new OrchestratorMcpFailure({ code: "capability_denied", message });

const hostDenied = (what: string) =>
  denied(
    `${PREFIX} and cannot ${what}: that would act on the host computer, outside the container. Ask the user to do it in T3 Code.`,
  );

const outsideProjectDenied = (what: string) =>
  denied(
    `${PREFIX} and cannot ${what} outside its own project: that work would run outside the container. Threads, tasks and settings of this project are fine.`,
  );

const unknownHomeDenied = (what: string) =>
  denied(
    `${PREFIX} or T3 Code could not read its project, so it cannot ${what} now. Try again later or ask the user to do it in T3 Code.`,
  );

/** Where the caller runs: on the host, in a known project's container, or in an unknown place. */
type Home =
  | { readonly _tag: "Host" }
  | { readonly _tag: "Container"; readonly projectId: ProjectId }
  | { readonly _tag: "Unknown" };

const attempt = <A>(effect: Effect.Effect<A, ContainerFenceLookupError>) =>
  Effect.map(Effect.exit(effect), (exit) =>
    Exit.isSuccess(exit) ? Option.some(exit.value) : Option.none<A>(),
  );

export class ContainerCallerFence extends Context.Service<
  ContainerCallerFence,
  {
    readonly check: (
      scope: McpInvocationContext.McpInvocationScope,
      rule: Rule | undefined,
      params: unknown,
    ) => Effect.Effect<void, OrchestratorMcpFailure>;
  }
>()("t3/mcp/ContainerCallerFence") {}

export const make = (lookup: Lookup) => {
  // Read at every call: a project turned into a Docker project, or back, applies at once.
  const homeOf = Effect.fn("ContainerCallerFence.homeOf")(function* (threadId: ThreadId) {
    const projectId = yield* attempt(lookup.threadProject(threadId));
    if (Option.isNone(projectId) || projectId.value === undefined)
      return { _tag: "Unknown" } satisfies Home;
    const inContainer = yield* attempt(lookup.projectInContainer(projectId.value));
    if (Option.isNone(inContainer)) return { _tag: "Unknown" } satisfies Home;
    return inContainer.value
      ? ({ _tag: "Container", projectId: projectId.value } satisfies Home)
      : ({ _tag: "Host" } satisfies Home);
  });

  const staysInProject = Effect.fn("ContainerCallerFence.staysInProject")(function* (
    scope: McpInvocationContext.McpInvocationScope,
    callerThreadId: ThreadId,
    projectId: ProjectId,
    reach: Reach,
  ) {
    for (const environmentId of reach.environments ?? []) {
      if (environmentId !== undefined && environmentId !== scope.environmentId) return false;
    }
    for (const target of reach.projects ?? []) {
      if (target !== undefined && target !== projectId) return false;
    }
    for (const threadId of reach.threads ?? []) {
      if (threadId === undefined || threadId === callerThreadId) continue;
      const target = yield* attempt(lookup.threadProject(threadId));
      if (Option.isNone(target)) return false;
      if (target.value !== undefined && target.value !== projectId) return false;
    }
    for (const taskId of reach.scheduledTasks ?? []) {
      if (taskId === undefined) continue;
      const target = yield* attempt(lookup.scheduledTaskProject(taskId));
      if (Option.isNone(target)) return false;
      if (target.value !== undefined && target.value !== projectId) return false;
    }
    return true;
  });

  return ContainerCallerFence.of({
    check: Effect.fn("ContainerCallerFence.check")(function* (scope, rule, params) {
      const caller = scope.thread;
      if (caller === undefined || rule?._tag === "Allowed") return;
      const home = yield* homeOf(caller.threadId);
      if (home._tag === "Host") return;
      // An unclassified tool is refused, and a test keeps every tool classified.
      const effective = rule ?? host("use this tool");
      if (home._tag === "Unknown") return yield* unknownHomeDenied(effective.what);
      if (effective._tag === "Host") return yield* hostDenied(effective.what);
      const reach = effective.reach(params as never);
      if (reach.refused !== undefined) return yield* hostDenied(reach.refused);
      if (!(yield* staysInProject(scope, caller.threadId, home.projectId, reach)))
        return yield* outsideProjectDenied(effective.what);
    }),
  });
};

export const layer = Layer.effect(
  ContainerCallerFence,
  Effect.gen(function* () {
    const threads = yield* ThreadManagement.ThreadManagementService;
    const projects = yield* ProjectService.ProjectService;
    const scheduled = yield* Effect.serviceOption(ScheduledTaskService.ScheduledTaskService);
    const lookupFailed = (cause: unknown) => new ContainerFenceLookupError({ cause });
    return make({
      threadProject: (threadId) =>
        threads.getThreadShell(threadId).pipe(
          Effect.map((shell) =>
            shell === null || shell.deletedAt !== null ? undefined : shell.projectId,
          ),
          Effect.mapError(lookupFailed),
        ),
      projectInContainer: (projectId) =>
        projects.getShell(projectId).pipe(
          Effect.mapError(lookupFailed),
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail(lookupFailed("project not found")),
              onSome: (project) => Effect.succeed(project.container != null),
            }),
          ),
        ),
      scheduledTaskProject: (taskId) =>
        Option.isNone(scheduled)
          ? Effect.fail(lookupFailed("scheduled tasks unavailable"))
          : scheduled.value.list().pipe(
              Effect.map((result) => result.tasks.find((task) => task.id === taskId)?.projectId),
              Effect.mapError(lookupFailed),
            ),
    });
  }),
);
