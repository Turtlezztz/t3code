import { useAtomValue } from "@effect/atom-react";
import {
  parseScopedProjectKey,
  scopedProjectKey,
  scopeProjectRef,
} from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  ProjectContainerConfig,
  ProjectContainerPhase,
  ProjectContainerSnapshot,
  ProjectId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import {
  type ProjectContainerAgentSignIn,
  UNKNOWN_AGENT_SIGN_IN,
  projectContainerAgentSignIn,
} from "../components/chat/projectContainerChat.logic";
import { environmentProjectContainersAtom } from "./projectContainers";

// Narrow views of one container for the chat view: an image build sends several updates a
// second, and only the small detail line should re-render for them.

const NULL_PHASE_ATOM = Atom.make<ProjectContainerPhase | null>(null).pipe(
  Atom.withLabel("web-project-container-chat:phase:none"),
);
const UNKNOWN_SIGN_IN_ATOM = Atom.make<ProjectContainerAgentSignIn>(UNKNOWN_AGENT_SIGN_IN).pipe(
  Atom.withLabel("web-project-container-chat:sign-in:none"),
);

const containerOf = (
  get: Atom.AtomContext,
  key: string,
): ProjectContainerSnapshot | null | undefined => {
  const ref = parseScopedProjectKey(key);
  if (ref === null) return undefined;
  return (
    get(environmentProjectContainersAtom(ref.environmentId)).find(
      (container) => container.projectId === ref.projectId,
    ) ?? null
  );
};

const phaseAtom = Atom.family((key: string) =>
  Atom.make((get): ProjectContainerPhase | null => containerOf(get, key)?.phase ?? null).pipe(
    Atom.withLabel(`web-project-container-chat:phase:${key}`),
  ),
);

const signInAtom = Atom.family((key: string) =>
  Atom.make((get): ProjectContainerAgentSignIn =>
    projectContainerAgentSignIn(containerOf(get, key)),
  ).pipe(
    Atom.withEquality<ProjectContainerAgentSignIn>(
      (a, b) => a.claude === b.claude && a.codex === b.codex,
    ),
    Atom.withLabel(`web-project-container-chat:sign-in:${key}`),
  ),
);

/** A project as these hooks read it; only one with a `container` is a Docker project. */
export interface ProjectContainerTarget {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly container?: ProjectContainerConfig | null | undefined;
}

const dockerProjectKey = (project: ProjectContainerTarget | null): string | null =>
  project === null || project.container == null
    ? null
    : scopedProjectKey(scopeProjectRef(project.environmentId, project.id));

/** Null for a host project and until a Docker project's container first reports. */
export function useProjectContainerPhase(
  project: ProjectContainerTarget | null,
): ProjectContainerPhase | null {
  const key = dockerProjectKey(project);
  return useAtomValue(key === null ? NULL_PHASE_ATOM : phaseAtom(key));
}

/** Which agents are signed in inside a Docker project's container; all unknown for a host one. */
export function useProjectContainerAgentSignIn(
  project: ProjectContainerTarget | null,
): ProjectContainerAgentSignIn {
  const key = dockerProjectKey(project);
  return useAtomValue(key === null ? UNKNOWN_SIGN_IN_ATOM : signInAtom(key));
}
