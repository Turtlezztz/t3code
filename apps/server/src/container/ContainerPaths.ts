/**
 * Which host paths belong to a Docker project, for the low layers (host Git, worktree placement)
 * that sit below `ProjectContainers` and must not depend on it.
 */
import { ProjectContainerError, type ProjectId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export interface ContainerPathsAnswers {
  /**
   * Whether a container can write `cwd`, so host Git there must not trust repository config.
   * Cheap and cached; true when the answer cannot be found.
   */
  readonly ownsPath: (cwd: string) => Effect.Effect<boolean>;
  /** The Docker project `cwd` belongs to, null for a host path. */
  readonly projectOfPath: (cwd: string) => Effect.Effect<ProjectId | null, ProjectContainerError>;
}

export interface ContainerPathsShape extends ContainerPathsAnswers {
  /** Called once by the live `ProjectContainers`; a no-op where nothing is a Docker project. */
  readonly install: (answers: ContainerPathsAnswers) => Effect.Effect<void>;
}

const noDockerProjects: ContainerPathsShape = {
  ownsPath: () => Effect.succeed(false),
  projectOfPath: () => Effect.succeed(null),
  install: () => Effect.void,
};

/** Defaults to no Docker projects, for tests and tools that never start Docker. */
export class ContainerPaths extends Context.Reference<ContainerPathsShape>(
  "t3/container/ContainerPaths",
  { defaultValue: () => noDockerProjects },
) {}

/**
 * The server's: filled by the live `ProjectContainers` once it is built. Until then every path
 * counts as owned and no worktree can be placed, so nothing early runs unhardened.
 */
export const makeServer = (): ContainerPathsShape => {
  let installed: ContainerPathsAnswers | undefined;
  return {
    ownsPath: (cwd) => (installed === undefined ? Effect.succeed(true) : installed.ownsPath(cwd)),
    projectOfPath: (cwd) =>
      installed === undefined
        ? Effect.fail(
            new ProjectContainerError({
              operation: "project",
              detail: "Docker projects are still starting. Try again in a moment.",
            }),
          )
        : installed.projectOfPath(cwd),
    install: (answers) =>
      Effect.sync(() => {
        installed = answers;
      }),
  };
};

export const layerServer = Layer.sync(ContainerPaths, makeServer);
