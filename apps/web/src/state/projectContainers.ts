import { useAtomValue } from "@effect/atom-react";
import { parseScopedProjectKey, scopedProjectKey } from "@t3tools/client-runtime/environment";
import { createProjectContainerEnvironmentAtoms } from "@t3tools/client-runtime/state/project-containers";
import type { EnvironmentId, ProjectContainerSnapshot, ScopedProjectRef } from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentServerConfigsAtom } from "./server";

export const projectContainerEnvironment =
  createProjectContainerEnvironmentAtoms(connectionAtomRuntime);

const EMPTY_CONTAINERS: ReadonlyArray<ProjectContainerSnapshot> = [];
const EMPTY_CONTAINER_ATOM = Atom.make<ProjectContainerSnapshot | null>(null).pipe(
  Atom.withLabel("web-project-container:empty"),
);

export const environmentProjectContainersAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get): ReadonlyArray<ProjectContainerSnapshot> => {
    if (!get(environmentServerConfigsAtom).has(environmentId)) return EMPTY_CONTAINERS;
    const result = get(projectContainerEnvironment.containers({ environmentId, input: {} }));
    return AsyncResult.getOrElse(result, () => EMPTY_CONTAINERS);
  }).pipe(Atom.withLabel(`web-project-containers:${environmentId}`)),
);

const projectContainerAtom = Atom.family((key: string) => {
  const ref = parseScopedProjectKey(key);
  return Atom.make((get): ProjectContainerSnapshot | null => {
    if (ref === null) return null;
    const containers = get(environmentProjectContainersAtom(ref.environmentId));
    return containers.find((container) => container.projectId === ref.projectId) ?? null;
  }).pipe(Atom.withLabel(`web-project-container:${key}`));
});

/** The container of a Docker project; null for a host project or before the first update. */
export function useProjectContainer(ref: ScopedProjectRef | null): ProjectContainerSnapshot | null {
  return useAtomValue(
    ref === null ? EMPTY_CONTAINER_ATOM : projectContainerAtom(scopedProjectKey(ref)),
  );
}

export function useEnvironmentProjectContainers(
  environmentId: EnvironmentId,
): ReadonlyArray<ProjectContainerSnapshot> {
  return useAtomValue(environmentProjectContainersAtom(environmentId));
}
