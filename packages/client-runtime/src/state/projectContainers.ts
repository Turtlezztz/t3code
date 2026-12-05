import { WS_METHODS } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import {
  createAtomCommandScheduler,
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "./runtime.ts";
import type { EnvironmentRegistry } from "../connection/registry.ts";
import * as Persistence from "../platform/persistence.ts";

/** Docker projects' containers: status, lifecycle, the GitHub sign-in inside each, cloning. */
export function createProjectContainerEnvironmentAtoms<R, E>(
  runtime: Atom.AtomRuntime<EnvironmentRegistry | Persistence.EnvironmentCacheStore | R, E>,
) {
  const lifecycleScheduler = createAtomCommandScheduler();
  // One lifecycle action per project at a time, so a double click cannot race start and stop.
  const perProject = {
    mode: "serial" as const,
    key: ({ environmentId, input }: { environmentId: string; input: { projectId: string } }) =>
      `${environmentId}:${input.projectId}`,
  };
  return {
    dockerStatus: createEnvironmentRpcQueryAtomFamily(runtime, {
      label: "environment-data:project-container:docker-status",
      tag: WS_METHODS.projectContainerDockerStatus,
    }),
    containers: createEnvironmentRpcSubscriptionAtomFamily(runtime, {
      label: "environment-data:project-container:containers",
      tag: WS_METHODS.subscribeProjectContainers,
    }),
    start: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-container:start",
      tag: WS_METHODS.projectContainerStart,
      scheduler: lifecycleScheduler,
      concurrency: perProject,
    }),
    stop: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-container:stop",
      tag: WS_METHODS.projectContainerStop,
      scheduler: lifecycleScheduler,
      concurrency: perProject,
    }),
    rebuild: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-container:rebuild",
      tag: WS_METHODS.projectContainerRebuild,
      scheduler: lifecycleScheduler,
      concurrency: perProject,
    }),
    // Unscheduled: a pending sign-in waits on the person for minutes.
    startGitHubSignIn: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-container:github-sign-in-start",
      tag: WS_METHODS.projectContainerGitHubSignInStart,
    }),
    waitForGitHubSignIn: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-container:github-sign-in-wait",
      tag: WS_METHODS.projectContainerGitHubSignInWait,
    }),
    cancelGitHubSignIn: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-container:github-sign-in-cancel",
      tag: WS_METHODS.projectContainerGitHubSignInCancel,
    }),
    gitHubSignOut: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-container:github-sign-out",
      tag: WS_METHODS.projectContainerGitHubSignOut,
    }),
    // A command, not a query: listing may start the container and spends its GitHub sign-in.
    listRepositories: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-container:list-repositories",
      tag: WS_METHODS.projectContainerListRepositories,
    }),
    addRepository: createEnvironmentRpcCommand(runtime, {
      label: "environment-data:project-container:add-repository",
      tag: WS_METHODS.projectContainerAddRepository,
      scheduler: lifecycleScheduler,
      concurrency: perProject,
    }),
  };
}
