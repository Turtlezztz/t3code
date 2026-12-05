/**
 * The Docker container of each Docker project (a project whose `container` is set).
 * Every folder shared with the container is mounted at the same absolute path, so no caller
 * translates a path. Agents and terminals run inside; the server reads the files on the host.
 */
import {
  ProjectContainerError as ProjectContainerErrorClass,
  type ProjectContainerActionResult,
  type ProjectContainerAddRepositoryInput,
  type ProjectContainerAddRepositoryResult,
  type ProjectContainerDockerStatus,
  type ProjectContainerError,
  type ProjectContainerGitHubSignInStartResult,
  type ProjectContainerGitHubSignInWaitResult,
  type ProjectContainerListEvent,
  type ProjectContainerListRepositoriesInput,
  type ProjectContainerListRepositoriesResult,
  type ProjectId,
} from "@t3tools/contracts";
import type { ContainerExecTarget } from "@t3tools/provider-core/server/ContainerExec";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

export class ProjectContainers extends Context.Service<
  ProjectContainers,
  {
    /**
     * Where to exec, None for a host project. Turns call it inside the orchestrator's lock, so it
     * never waits for an image: it starts or creates the container from an image already there
     * (seconds, no pull), else starts `start`'s build in the background and fails at once.
     */
    readonly ensureForProject: (
      projectId: ProjectId,
    ) => Effect.Effect<Option.Option<ContainerExecTarget>, ProjectContainerError>;
    /**
     * The same for a path: a Docker project's folder or tracked folder, a folder inside one, a
     * task folder or thread worktree of it, or any linked worktree of one of its repositories.
     * None when no Docker project owns the path.
     */
    readonly ensureForPath: (
      cwd: string,
    ) => Effect.Effect<Option.Option<ContainerExecTarget>, ProjectContainerError>;
    /**
     * Whether `cwd` belongs to a Docker project, decided from the records alone (no Docker).
     * Cached briefly; true when that cannot be found out. Host Git reads it through `ContainerPaths`.
     */
    readonly ownsPath: (cwd: string) => Effect.Effect<boolean>;

    readonly dockerStatus: Effect.Effect<ProjectContainerDockerStatus>;
    /** The current list first, then the whole list again on every change. */
    readonly changes: Stream.Stream<ProjectContainerListEvent>;

    /** Builds the image and creates the container when missing. Returns once it runs, a build included. */
    readonly start: (
      projectId: ProjectId,
    ) => Effect.Effect<ProjectContainerActionResult, ProjectContainerError>;
    readonly stop: (
      projectId: ProjectId,
    ) => Effect.Effect<ProjectContainerActionResult, ProjectContainerError>;
    /** Removes the container, rebuilds the image from scratch and starts again. Files are kept. */
    readonly rebuild: (
      projectId: ProjectId,
    ) => Effect.Effect<ProjectContainerActionResult, ProjectContainerError>;
    /**
     * Removes the project's container. For a deleted project its container home (GitHub
     * sign-in) goes too; the project folder on the host is always kept.
     */
    readonly remove: (
      projectId: ProjectId,
    ) => Effect.Effect<ProjectContainerActionResult, ProjectContainerError>;

    /** Starts GitHub's device sign-in inside the container, replacing one already waiting. */
    readonly gitHubSignInStart: (
      projectId: ProjectId,
    ) => Effect.Effect<ProjectContainerGitHubSignInStartResult, ProjectContainerError>;
    /** Resolves when the person finished, the code expired or the sign-in was cancelled. */
    readonly gitHubSignInWait: (
      projectId: ProjectId,
    ) => Effect.Effect<ProjectContainerGitHubSignInWaitResult, ProjectContainerError>;
    readonly gitHubSignInCancel: (
      projectId: ProjectId,
    ) => Effect.Effect<ProjectContainerActionResult, ProjectContainerError>;
    readonly gitHubSignOut: (
      projectId: ProjectId,
    ) => Effect.Effect<ProjectContainerActionResult, ProjectContainerError>;

    readonly listRepositories: (
      input: ProjectContainerListRepositoriesInput,
    ) => Effect.Effect<ProjectContainerListRepositoriesResult, ProjectContainerError>;
    /** Clones inside the container, into the project folder, with the container's sign-in. */
    readonly addRepository: (
      input: ProjectContainerAddRepositoryInput,
    ) => Effect.Effect<ProjectContainerAddRepositoryResult, ProjectContainerError>;
  }
>()("t3/container/ProjectContainers") {}

const hostOnly = (operation: ProjectContainerError["operation"]) =>
  Effect.fail(
    new ProjectContainerErrorClass({
      operation,
      detail: "Docker projects are not available on this server.",
    }),
  );

/** No project runs in a container. For tests and tools that never start Docker. */
export const layerHostOnly = (defaultProjectsDirectory = "/"): Layer.Layer<ProjectContainers> =>
  Layer.succeed(
    ProjectContainers,
    ProjectContainers.of({
      ensureForProject: Effect.fn("ProjectContainers.ensureForProject")(() => Effect.succeedNone),
      ensureForPath: Effect.fn("ProjectContainers.ensureForPath")(() => Effect.succeedNone),
      ownsPath: Effect.fn("ProjectContainers.ownsPath")(() => Effect.succeed(false)),
      dockerStatus: Effect.succeed({
        available: false,
        version: null,
        architecture: null,
        reason: "Docker projects are not available on this server.",
        defaultProjectsDirectory,
      }),
      changes: Stream.make([]),
      start: Effect.fn("ProjectContainers.start")(() => hostOnly("start")),
      stop: Effect.fn("ProjectContainers.stop")(() => hostOnly("stop")),
      rebuild: Effect.fn("ProjectContainers.rebuild")(() => hostOnly("build")),
      remove: Effect.fn("ProjectContainers.remove")(() => Effect.succeed({ applied: false })),
      gitHubSignInStart: Effect.fn("ProjectContainers.gitHubSignInStart")(() => hostOnly("github")),
      gitHubSignInWait: Effect.fn("ProjectContainers.gitHubSignInWait")(() => hostOnly("github")),
      gitHubSignInCancel: Effect.fn("ProjectContainers.gitHubSignInCancel")(() =>
        Effect.succeed({ applied: false }),
      ),
      gitHubSignOut: Effect.fn("ProjectContainers.gitHubSignOut")(() => hostOnly("github")),
      listRepositories: Effect.fn("ProjectContainers.listRepositories")(() => hostOnly("github")),
      addRepository: Effect.fn("ProjectContainers.addRepository")(() => hostOnly("repository")),
    }),
  );
