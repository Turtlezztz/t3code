import {
  deriveLogicalProjectKeyFromSettings,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProviderDriverKind } from "@t3tools/contracts";
import { useAtomRefresh } from "@effect/atom-react";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, Var } from "gt-react";
import { ContainerIcon } from "lucide-react";
import { use, useEffect, useRef } from "react";

import { useStableCallback } from "../../hooks/useStableCallback";
import { useClientSettings } from "../../hooks/useSettings";
import {
  useProjectContainerAgentSignIn,
  useProjectContainerPhase,
} from "../../state/projectContainerChat";
import { projectContainerEnvironment, useProjectContainer } from "../../state/projectContainers";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  PROJECT_CONTAINER_AGENT_NAMES,
  PROJECT_CONTAINER_AGENT_SIGN_IN_COMMANDS,
} from "../projectContainer/projectContainerLabels";
import { Button } from "../ui/button";
import { BackgroundThreadContext } from "./backgroundThread";
import { type ComposerBannerStackItem } from "./ComposerBannerStack";
import {
  decideProjectContainerWarmUp,
  projectContainerBlocksSend,
  projectContainerSignInNeeded,
  projectContainerStrip,
} from "./projectContainerChat.logic";

type ProjectRefInput = Pick<EnvironmentProject, "environmentId" | "id">;

/** The live build or start step. Subscribes on its own so a build's output re-renders only it. */
function ProjectContainerProgress({ project }: { readonly project: ProjectRefInput }) {
  const container = useProjectContainer(scopeProjectRef(project.environmentId, project.id));
  return container?.detail ?? null;
}

/** Why the container stopped when the server says, such as after a stretch of inactivity. */
function ProjectContainerStopped(props: {
  readonly project: ProjectRefInput;
  readonly restart: string;
}) {
  const container = useProjectContainer(
    scopeProjectRef(props.project.environmentId, props.project.id),
  );
  const reason = container?.phase === "stopped" ? container.detail : null;
  return reason === null ? props.restart : `${reason} ${props.restart}`;
}

/** Why the container failed, or why Docker is unavailable, as the server reported it. */
function ProjectContainerProblem({ project }: { readonly project: ProjectRefInput }) {
  const container = useProjectContainer(scopeProjectRef(project.environmentId, project.id));
  return container?.error ?? null;
}

/** Buttons of the sign-in notice; "Check again" resubscribes, so the server reads the logins. */
function ProjectContainerSignInActions(props: {
  readonly environmentId: EnvironmentId;
  readonly onOpenTerminal: (() => void) | null;
  readonly onOpenSettings: () => void;
}) {
  const checkAgain = useAtomRefresh(
    projectContainerEnvironment.containers({ environmentId: props.environmentId, input: {} }),
  );
  return (
    <>
      {props.onOpenTerminal === null ? null : (
        <Button size="xs" variant="ghost" onClick={props.onOpenTerminal}>
          <T>Open terminal</T>
        </Button>
      )}
      <Button size="xs" variant="ghost" onClick={checkAgain}>
        <T>Check again</T>
      </Button>
      <Button size="xs" variant="ghost" onClick={props.onOpenSettings}>
        <T>Settings</T>
      </Button>
    </>
  );
}

/**
 * A Docker project's container in the chat view: starts it once when the chat opens on a stopped
 * one, shows its state above the composer until it runs, holds Send while the image builds, and
 * says when the selected agent is signed out inside it. Reads only the phase and the agents'
 * sign-in, so a build's stream of output lines does not re-render the chat view.
 */
export function useProjectContainerBanner(
  project: EnvironmentProject | null,
  options: {
    /** The thread's selected provider; Claude and Codex sign in inside the container. */
    readonly provider: ProviderDriverKind | null;
    /** Opens the thread's terminal drawer, whose terminals run inside the container. */
    readonly onOpenTerminal: (() => void) | null;
  },
) {
  const gt = useGT();
  // A side chat or a thread kept mounted out of sight is not where the person is about to send.
  const backgroundThread = use(BackgroundThreadContext);
  const phase = useProjectContainerPhase(project);
  const signIn = useProjectContainerAgentSignIn(project);
  const startContainer = useAtomCommand(projectContainerEnvironment.start, {
    reportFailure: false,
  });
  const navigate = useNavigate();
  const clientSettings = useClientSettings();
  const warmUpVisitRef = useRef<string | null>(null);
  const start = useStableCallback(() => {
    if (!project) return;
    // A failure shows up in the container's own state, which this banner reads.
    void startContainer({ environmentId: project.environmentId, input: { projectId: project.id } });
  });
  const openSettings = useStableCallback(() => {
    if (!project) return;
    const projectKey = deriveLogicalProjectKeyFromSettings(
      project,
      selectProjectGroupingSettings(clientSettings),
    );
    void navigate({ to: "/projects/$projectKey", params: { projectKey } });
  });
  // One decision per visit to a project, made on the first phase that visit sees.
  const visitKey =
    project !== null && project.container != null && !backgroundThread
      ? `${project.environmentId}:${project.id}`
      : null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opening the chat on a stopped container starts it on the server, once per visit, so it is up by the first send
  useEffect(() => {
    if (visitKey === null) return;
    const decision = decideProjectContainerWarmUp({
      phase,
      decidedThisVisit: warmUpVisitRef.current === visitKey,
    });
    if (decision === "wait") return;
    warmUpVisitRef.current = visitKey;
    if (decision === "start") start();
  }, [visitKey, phase, start]);

  const strip = projectContainerStrip(phase);
  const signInAgent = projectContainerSignInNeeded({ phase, driver: options.provider, signIn });
  const sendBlockReason = projectContainerBlocksSend(phase) ? gt`Setting up the container` : null;
  const openProjectContainerSettings =
    project !== null && project.container != null ? openSettings : null;
  if (project === null || (strip === null && signInAgent === null)) {
    return {
      projectContainerBannerItem: null,
      projectContainerSendBlockReason: sendBlockReason,
      openProjectContainerSettings,
    };
  }
  const base = {
    id: `project-container:${project.environmentId}:${project.id}`,
    group: "environment",
    icon: <ContainerIcon />,
  } as const;
  const startButton = (label: "start" | "retry") => (
    <Button size="xs" variant="ghost" onClick={start}>
      {label === "start" ? (
        <T context="verb, starts the project's container">Start</T>
      ) : (
        <T context="verb, starts the project's container again">Retry</T>
      )}
    </Button>
  );
  const settingsButton = (
    <Button size="xs" variant="ghost" onClick={openSettings}>
      <T>Settings</T>
    </Button>
  );
  const item: ComposerBannerStackItem | null = (() => {
    if (signInAgent !== null) {
      const agent = PROJECT_CONTAINER_AGENT_NAMES[signInAgent];
      const command = PROJECT_CONTAINER_AGENT_SIGN_IN_COMMANDS[signInAgent];
      // Sending stays open: an API key provided another way can still work.
      return {
        ...base,
        variant: "warning",
        title: gt`${{ agent }} is not signed in inside this project's container.`,
        description:
          signInAgent === "claude" ? (
            <T>
              Run{" "}
              <code className="font-mono">
                <Var>{command}</Var>
              </code>{" "}
              in this thread's terminal, then type <code className="font-mono">/login</code>.
            </T>
          ) : (
            <T>
              Run{" "}
              <code className="font-mono">
                <Var>{command}</Var>
              </code>{" "}
              in this thread's terminal.
            </T>
          ),
        actions: (
          <ProjectContainerSignInActions
            environmentId={project.environmentId}
            onOpenTerminal={options.onOpenTerminal}
            onOpenSettings={openSettings}
          />
        ),
      };
    }
    if (strip === null) return null;
    switch (strip) {
      case "building":
        return {
          ...base,
          variant: "info",
          title: gt`Setting up the container`,
          description: <ProjectContainerProgress project={project} />,
        };
      case "starting":
        return {
          ...base,
          variant: "info",
          title: gt`Starting the container`,
          description: <ProjectContainerProgress project={project} />,
        };
      case "stopped":
        return {
          ...base,
          variant: "default",
          title: gt`Container stopped`,
          description: (
            <ProjectContainerStopped
              project={project}
              restart={gt`It starts when you send a message.`}
            />
          ),
          actions: startButton("start"),
        };
      case "failed":
        return {
          ...base,
          variant: "error",
          title: gt`The container failed`,
          description: <ProjectContainerProblem project={project} />,
          actions: (
            <>
              {settingsButton}
              {startButton("retry")}
            </>
          ),
        };
      case "unavailable":
        return {
          ...base,
          variant: "warning",
          title: gt`Docker is not available`,
          description: <ProjectContainerProblem project={project} />,
        };
    }
  })();
  return {
    projectContainerBannerItem: item,
    projectContainerSendBlockReason: sendBlockReason,
    openProjectContainerSettings,
  };
}
