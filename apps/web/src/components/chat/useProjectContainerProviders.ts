import type { ServerProvider } from "@t3tools/contracts";
import { useMessages } from "gt-react";

import {
  type ProjectContainerTarget,
  useProjectContainerAgentSignIn,
} from "../../state/projectContainerChat";
import { providersForDockerProject } from "./projectContainerChat.logic";

/**
 * The providers a thread in this project can use: unchanged for a host project, and for a Docker
 * project only those that run in its container, with sign-in read from the container.
 */
export function useProjectContainerProviders(
  providers: ReadonlyArray<ServerProvider>,
  project: ProjectContainerTarget | null,
): ReadonlyArray<ServerProvider> {
  const messages = useMessages();
  const signIn = useProjectContainerAgentSignIn(project);
  return project !== null && project.container != null
    ? providersForDockerProject(providers, signIn, messages)
    : providers;
}
