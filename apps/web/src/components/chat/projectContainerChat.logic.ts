import type {
  ProjectContainerAgent,
  ProjectContainerPhase,
  ProjectContainerSnapshot,
  ProviderDriverKind,
  ServerProvider,
} from "@t3tools/contracts";
import { msg } from "gt-react";

import { m, type MessageResolver } from "~/i18n/messages";

/** Per agent: signed in inside the container, or null while the container has not reported. */
export type ProjectContainerAgentSignIn = Readonly<Record<ProjectContainerAgent, boolean | null>>;

export const UNKNOWN_AGENT_SIGN_IN: ProjectContainerAgentSignIn = { claude: null, codex: null };

export function projectContainerAgentSignIn(
  container: Pick<ProjectContainerSnapshot, "agents"> | null | undefined,
): ProjectContainerAgentSignIn {
  if (!container) return UNKNOWN_AGENT_SIGN_IN;
  const signedIn = (agent: ProjectContainerAgent) =>
    container.agents.find((entry) => entry.agent === agent)?.signedIn ?? null;
  return { claude: signedIn("claude"), codex: signedIn("codex") };
}

// The server lets its dev replay agent into Docker projects too: it runs nothing.
const DEV_REPLAY_INSTANCE_ID = "devReplay";

function providerRunsInContainers(
  provider: Pick<ServerProvider, "instanceId" | "runsInContainers">,
): boolean {
  return provider.runsInContainers === true || provider.instanceId === DEV_REPLAY_INSTANCE_ID;
}

function containerAgentForDriver(driver: ProviderDriverKind): ProjectContainerAgent | null {
  if (driver === "claudeAgent") return "claude";
  if (driver === "codex") return "codex";
  return null;
}

/**
 * Providers as a Docker project sees them. Agents that cannot run in the container are
 * unavailable with the reason; Claude and Codex take their sign-in from the container, not from
 * the host's probe, since the image ships its own CLIs.
 */
export function providersForDockerProject(
  providers: ReadonlyArray<ServerProvider>,
  signIn: ProjectContainerAgentSignIn,
  resolve: MessageResolver = m,
): ReadonlyArray<ServerProvider> {
  return providers.map((provider): ServerProvider => {
    if (!providerRunsInContainers(provider)) {
      const reason = resolve(msg("Not available in Docker projects yet."));
      return {
        ...provider,
        status: provider.status === "disabled" ? "disabled" : "error",
        availability: "unavailable",
        unavailableReason: reason,
        message: reason,
      };
    }
    const agent = containerAgentForDriver(provider.driver);
    if (agent === null) return provider;
    const signedIn = signIn[agent];
    const {
      message: _hostMessage,
      compatibilityAdvisory: _hostCompatibility,
      ...containerProvider
    } = provider;
    return {
      ...containerProvider,
      installed: true,
      status: provider.status === "disabled" ? "disabled" : "ready",
      auth: {
        status:
          signedIn === true ? "authenticated" : signedIn === false ? "unauthenticated" : "unknown",
      },
      // Offers the sign-in link in the model picker; the chat view points it at the project.
      setup: { canAuthenticate: signedIn === false, canInstall: false },
      ...(signedIn === false
        ? { message: resolve(msg("Sign in inside the container to use it in this project.")) }
        : {}),
    };
  });
}

/** Whether the chat view starts the container ahead of the first message. */
export type ProjectContainerWarmUp = "wait" | "start" | "skip";

/**
 * Decided once per visit, on the first phase the visit sees: a container someone stops while the
 * chat is open stays stopped, and a failed one waits for the person to retry.
 */
export function decideProjectContainerWarmUp(input: {
  readonly phase: ProjectContainerPhase | null;
  readonly decidedThisVisit: boolean;
}): ProjectContainerWarmUp {
  if (input.decidedThisVisit) return "skip";
  if (input.phase === null) return "wait";
  return input.phase === "stopped" || input.phase === "missing" ? "start" : "skip";
}

/** What the composer strip shows for a container; null when it is running (or not known yet). */
export type ProjectContainerStrip = "building" | "starting" | "stopped" | "failed" | "unavailable";

export function projectContainerStrip(
  phase: ProjectContainerPhase | null,
): ProjectContainerStrip | null {
  switch (phase) {
    case "building":
      return "building";
    case "creating":
    case "starting":
      return "starting";
    case "stopped":
    case "missing":
      return "stopped";
    case "failed":
      return "failed";
    case "unavailable":
      return "unavailable";
    case "running":
    case null:
      return null;
  }
}

/**
 * The agent the selected provider runs as when the running container says it is signed out, so
 * the strip can say so before the turn fails with the provider's raw 401. Not sign-in unknown.
 */
export function projectContainerSignInNeeded(input: {
  readonly phase: ProjectContainerPhase | null;
  readonly driver: ProviderDriverKind | null | undefined;
  readonly signIn: ProjectContainerAgentSignIn;
}): ProjectContainerAgent | null {
  if (input.phase !== "running" || input.driver == null) return null;
  const agent = containerAgentForDriver(input.driver);
  return agent !== null && input.signIn[agent] === false ? agent : null;
}

/**
 * Only an image build holds a message back: the server refuses a turn until the image exists,
 * while it starts a stopped container itself as the message goes out.
 */
export function projectContainerBlocksSend(phase: ProjectContainerPhase | null): boolean {
  return phase === "building";
}
