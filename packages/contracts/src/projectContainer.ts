import * as Schema from "effect/Schema";

import { IsoDateTime, NonNegativeInt, ProjectId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * A Docker project keeps its repositories in the project folder on the host and mounts that
 * folder into one container at the same absolute path. Agents and terminals run inside the
 * container; the server keeps reading the files (git status, diffs, checkpoints) on the host.
 */
export const ProjectContainerDistro = Schema.Literals([
  "ubuntu",
  "debian",
  "fedora",
  "archlinux",
  "alpine",
]);
export type ProjectContainerDistro = typeof ProjectContainerDistro.Type;

export const PROJECT_CONTAINER_DEFAULT_DISTRO: ProjectContainerDistro = "ubuntu";

/** Every other distro needs the `dockerExperimentalDistros` server setting. */
export const isExperimentalProjectContainerDistro = (distro: ProjectContainerDistro) =>
  distro !== PROJECT_CONTAINER_DEFAULT_DISTRO;

/** `native` follows the Docker host; the others run emulated when the host differs. */
export const ProjectContainerArchitecture = Schema.Literals(["native", "amd64", "arm64"]);
export type ProjectContainerArchitecture = typeof ProjectContainerArchitecture.Type;

export const PROJECT_CONTAINER_PUBLISHED_PORTS_MAX = 32;

export const ProjectContainerPort = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: 65535 }),
);

export const ProjectContainerConfig = Schema.Struct({
  distro: ProjectContainerDistro,
  architecture: ProjectContainerArchitecture,
  /**
   * Container ports published on the host's loopback under the same number, for dev servers.
   * Unused where the container shares the host's network.
   */
  publishedPorts: Schema.optional(
    Schema.Array(ProjectContainerPort).check(
      Schema.isMaxLength(PROJECT_CONTAINER_PUBLISHED_PORTS_MAX),
    ),
  ),
});
export type ProjectContainerConfig = typeof ProjectContainerConfig.Type;

export const PROJECT_CONTAINER_DETAIL_MAX_LENGTH = 200;
export const PROJECT_CONTAINER_ERROR_MAX_LENGTH = 1000;

/**
 * `unavailable`: Docker is missing or not running. `missing`: no container was made yet.
 * `building` covers the image, `creating` and `starting` the container itself.
 */
export const ProjectContainerPhase = Schema.Literals([
  "unavailable",
  "missing",
  "building",
  "creating",
  "starting",
  "running",
  "stopped",
  "failed",
]);
export type ProjectContainerPhase = typeof ProjectContainerPhase.Type;

export const ProjectContainerGitHubState = Schema.Literals(["unknown", "signed-out", "signed-in"]);
export type ProjectContainerGitHubState = typeof ProjectContainerGitHubState.Type;

/** An agent CLI the image ships, signed in through the login folder all containers share. */
export const ProjectContainerAgent = Schema.Literals(["claude", "codex"]);
export type ProjectContainerAgent = typeof ProjectContainerAgent.Type;

export const ProjectContainerSnapshot = Schema.Struct({
  projectId: ProjectId,
  phase: ProjectContainerPhase,
  /** The step in progress, e.g. the latest image build line. */
  detail: Schema.NullOr(
    Schema.String.check(Schema.isMaxLength(PROJECT_CONTAINER_DETAIL_MAX_LENGTH)),
  ),
  error: Schema.NullOr(Schema.String.check(Schema.isMaxLength(PROJECT_CONTAINER_ERROR_MAX_LENGTH))),
  containerName: Schema.NullOr(TrimmedNonEmptyString),
  image: Schema.NullOr(TrimmedNonEmptyString),
  /** GitHub sign-in is the container's own; `unknown` until the container has run. */
  github: Schema.Struct({
    state: ProjectContainerGitHubState,
    login: Schema.NullOr(TrimmedNonEmptyString),
  }),
  agents: Schema.Array(
    Schema.Struct({
      agent: ProjectContainerAgent,
      signedIn: Schema.Boolean,
    }),
  ),
  sequence: NonNegativeInt,
});
export type ProjectContainerSnapshot = typeof ProjectContainerSnapshot.Type;

export const ProjectContainerSubscribeInput = Schema.Struct({});
export type ProjectContainerSubscribeInput = typeof ProjectContainerSubscribeInput.Type;

/** Every Docker project's container, resent whole whenever one changes. */
export const ProjectContainerListEvent = Schema.Array(ProjectContainerSnapshot);
export type ProjectContainerListEvent = typeof ProjectContainerListEvent.Type;

export const ProjectContainerDockerStatusInput = Schema.Struct({});
export type ProjectContainerDockerStatusInput = typeof ProjectContainerDockerStatusInput.Type;

export const ProjectContainerDockerStatus = Schema.Struct({
  available: Schema.Boolean,
  version: Schema.NullOr(TrimmedNonEmptyString),
  /** The Docker host's own architecture, which `native` resolves to. */
  architecture: Schema.NullOr(Schema.Literals(["amd64", "arm64"])),
  /** Why Docker projects cannot be made here, in words for the person. */
  reason: Schema.NullOr(
    Schema.String.check(Schema.isMaxLength(PROJECT_CONTAINER_ERROR_MAX_LENGTH)),
  ),
  /** Where a new Docker project's folder goes unless the person picks another place. */
  defaultProjectsDirectory: TrimmedNonEmptyString,
});
export type ProjectContainerDockerStatus = typeof ProjectContainerDockerStatus.Type;

export const ProjectContainerActionInput = Schema.Struct({
  projectId: ProjectId,
});
export type ProjectContainerActionInput = typeof ProjectContainerActionInput.Type;

export const ProjectContainerActionResult = Schema.Struct({
  applied: Schema.Boolean,
});
export type ProjectContainerActionResult = typeof ProjectContainerActionResult.Type;

export const ProjectContainerGitHubSignInStartResult = Schema.Struct({
  userCode: TrimmedNonEmptyString,
  verificationUri: TrimmedNonEmptyString,
  expiresAt: IsoDateTime,
});
export type ProjectContainerGitHubSignInStartResult =
  typeof ProjectContainerGitHubSignInStartResult.Type;

export const ProjectContainerGitHubSignInWaitResult = Schema.Struct({
  status: Schema.Literals(["signed-in", "expired", "cancelled", "failed"]),
  login: Schema.NullOr(TrimmedNonEmptyString),
});
export type ProjectContainerGitHubSignInWaitResult =
  typeof ProjectContainerGitHubSignInWaitResult.Type;

export const PROJECT_CONTAINER_REPOSITORY_LIST_MAX = 100;

export const ProjectContainerListRepositoriesInput = Schema.Struct({
  projectId: ProjectId,
  /** Matches the repository name; absent lists the most recently pushed. */
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
});
export type ProjectContainerListRepositoriesInput =
  typeof ProjectContainerListRepositoriesInput.Type;

export const ProjectContainerRepository = Schema.Struct({
  nameWithOwner: TrimmedNonEmptyString,
  description: Schema.NullOr(Schema.String),
  isPrivate: Schema.Boolean,
  url: TrimmedNonEmptyString,
  pushedAt: Schema.NullOr(IsoDateTime),
});
export type ProjectContainerRepository = typeof ProjectContainerRepository.Type;

/** What the GitHub account signed in inside the container can clone. */
export const ProjectContainerListRepositoriesResult = Schema.Struct({
  repositories: Schema.Array(ProjectContainerRepository).check(
    Schema.isMaxLength(PROJECT_CONTAINER_REPOSITORY_LIST_MAX),
  ),
});
export type ProjectContainerListRepositoriesResult =
  typeof ProjectContainerListRepositoriesResult.Type;

export const ProjectContainerAddRepositoryInput = Schema.Struct({
  projectId: ProjectId,
  /** `owner/name` or a clone URL. Cloned inside the container with its own GitHub sign-in. */
  repository: TrimmedNonEmptyString.check(Schema.isMaxLength(2048)),
  /** Folder name under the project folder. Default: the repository's name. */
  directoryName: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(128))),
});
export type ProjectContainerAddRepositoryInput = typeof ProjectContainerAddRepositoryInput.Type;

export const ProjectContainerAddRepositoryResult = Schema.Struct({
  /** The clone's absolute path, the same on the host and in the container. */
  path: TrimmedNonEmptyString,
});
export type ProjectContainerAddRepositoryResult = typeof ProjectContainerAddRepositoryResult.Type;

export class ProjectContainerError extends Schema.TaggedError<ProjectContainerError>()(
  "ProjectContainerError",
  {
    operation: Schema.Literals([
      "docker",
      "build",
      "create",
      "start",
      "stop",
      "remove",
      "exec",
      "github",
      "repository",
      "project",
    ]),
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return this.detail;
  }
}
