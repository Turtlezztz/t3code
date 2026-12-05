import { useAtomRefresh, useAtomValue } from "@effect/atom-react";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
  type AtomCommandResult,
} from "@t3tools/client-runtime/state/runtime";
import {
  AuthOrchestrationOperateScope,
  PROJECT_CONTAINER_DEFAULT_DISTRO,
  type EnvironmentId,
  type ProjectContainerAgent,
  type ProjectContainerConfig,
  type ProjectContainerDockerStatus,
  type ProjectContainerGitHubState,
  type ProjectContainerPhase,
  type ProjectId,
} from "@t3tools/contracts";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";

import { useCopyToClipboard } from "~/hooks/useCopyToClipboard";
import { useStableCallback } from "~/hooks/useStableCallback";
import { m, type MessageResolver } from "~/i18n/messages";
import { reportProjectFailure } from "../../hooks/useProjectGroupUpdate";
import { useEnvironmentSettings } from "../../hooks/useSettings";
import { readLocalApi } from "../../localApi";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";
import { useEnvironments } from "../../state/environments";
import { projectContainerEnvironment, useProjectContainer } from "../../state/projectContainers";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentQuery } from "../../state/query";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import { ProjectContainerPlatformFields } from "../projectContainer/ProjectContainerPlatformFields";
import {
  projectContainerPlatformSupported,
  type ProjectContainerPlatform,
} from "../projectContainer/projectContainerDistros";
import {
  PROJECT_CONTAINER_AGENT_NAMES,
  PROJECT_CONTAINER_AGENT_SIGN_IN_COMMANDS,
  projectContainerArchitectureLabel,
  projectContainerDistroLabel,
  projectContainerPhaseLabel,
  projectContainerPhaseTone,
  type ProjectContainerPhaseTone,
} from "../projectContainer/projectContainerLabels";
import {
  formatPublishedPorts,
  parsePublishedPorts,
  publishedPortsProblemMessage,
  samePublishedPorts,
} from "../projectContainer/publishedPorts";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { DeviceCodePrompt } from "./DeviceCodePrompt";
import {
  GITHUB_SIGN_IN_IDLE,
  gitHubSignInPending,
  nextGitHubSignInState,
  projectContainerActions,
  type GitHubSignInEvent,
  type GitHubSignInState,
} from "./ProjectContainerSettings.logic";
import { SettingsRow, SettingsSection } from "./settingsLayout";

const TONE_BADGE = {
  idle: "outline",
  busy: "info",
  running: "success",
  problem: "error",
} as const satisfies Record<ProjectContainerPhaseTone, string>;

function commandFailureMessage(
  result: Parameters<typeof squashAtomCommandFailure>[0],
  resolve: MessageResolver = m,
): string {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error
    ? (thrownErrorMessage(error, resolve) ?? error.message)
    : resolve(msg("An error occurred."));
}

function reportCommandFailure(title: string, result: AtomCommandResult<unknown, unknown>) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  toastManager.add({ type: "error", title, description: commandFailureMessage(result) });
}

async function confirmDestructive(message: string): Promise<boolean> {
  const api = readLocalApi();
  if (!api) return false;
  return api.dialogs.confirm(message, { variant: "destructive" }).catch(() => false);
}

/** A Docker project's container, or the way to make a host project one. Per checkout. */
export function ProjectContainerSettings({
  members,
}: {
  members: ReadonlyArray<SidebarProjectGroupMember>;
}) {
  const checkouts = members.filter((member) => !member.isScratch);
  return checkouts.map((member) => (
    <CheckoutContainer
      key={member.physicalProjectKey}
      member={member}
      showCheckout={checkouts.length > 1}
    />
  ));
}

function CheckoutContainer({
  member,
  showCheckout,
}: {
  member: SidebarProjectGroupMember;
  showCheckout: boolean;
}) {
  const gt = useGT();
  const environmentId = member.environmentId;
  const { environments } = useEnvironments();
  const environment = environments.find((entry) => entry.environmentId === environmentId);
  const isConnected = environment?.connection.phase === "connected";
  const statusQuery = useEnvironmentQuery(
    isConnected ? projectContainerEnvironment.dockerStatus({ environmentId, input: {} }) : null,
  );
  const dockerStatus = statusQuery.data;
  const config = member.container ?? null;
  // A server without Docker projects answers with an error; it has nothing to offer here.
  if (config === null && dockerStatus === null) return null;
  return (
    <SettingsSection id="project-container" title={gt`Container`}>
      {showCheckout ? (
        <p className="truncate px-3 pt-2.5 text-xs text-muted-foreground sm:px-4">
          {member.environmentLabel ?? gt`Environment`} · {member.workspaceRoot}
        </p>
      ) : null}
      {config === null ? (
        <HostProjectContainerChoice
          environmentId={environmentId}
          projectId={member.id}
          isConnected={isConnected}
          dockerStatus={dockerStatus}
        />
      ) : (
        <DockerProjectContainer
          environmentId={environmentId}
          projectId={member.id}
          config={config}
          isConnected={isConnected}
          dockerStatus={dockerStatus}
          sharesHostNetwork={environment?.serverConfig?.environment.platform.os === "linux"}
        />
      )}
    </SettingsSection>
  );
}

function HostProjectContainerChoice(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly isConnected: boolean;
  readonly dockerStatus: ProjectContainerDockerStatus | null;
}) {
  const gt = useGT();
  const { environmentId, projectId, dockerStatus } = props;
  const experimentalDistros = useEnvironmentSettings(
    environmentId,
    (settings) => settings.dockerExperimentalDistros,
  );
  const canEditProject = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);
  const canOperate = useAtomValue(projectContainerEnvironment.start.permissionAtom(environmentId));
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    reportFailure: false,
  });
  const start = useAtomCommand(projectContainerEnvironment.start, { reportFailure: false });
  const [platform, setPlatform] = useState<ProjectContainerPlatform>({
    distro: PROJECT_CONTAINER_DEFAULT_DISTRO,
    architecture: "native",
  });
  const [isSaving, setIsSaving] = useState(false);
  const hostArchitecture = dockerStatus?.architecture ?? null;
  const unavailableReason =
    dockerStatus !== null && !dockerStatus.available
      ? (dockerStatus.reason ?? gt`Docker is not available on this machine.`)
      : null;

  const convert = async () => {
    setIsSaving(true);
    const updated = await updateProject({
      environmentId,
      input: {
        projectId,
        container: { distro: platform.distro, architecture: platform.architecture },
      },
    });
    if (updated._tag === "Failure") {
      setIsSaving(false);
      reportProjectFailure(gt`Could not turn this into a Docker project`, updated);
      return;
    }
    const started = await start({ environmentId, input: { projectId } });
    setIsSaving(false);
    reportCommandFailure(gt`Could not start the container`, started);
  };

  return (
    <SettingsRow
      title={gt`Run in a Docker container`}
      description={
        unavailableReason ??
        gt`Agents and terminals of this project run inside a container. The project folder stays where it is. A thread that already talked to an agent cannot move into the container: continue that work in a new thread.`
      }
      control={
        <Button
          size="xs"
          variant="outline"
          disabled={
            !props.isConnected ||
            !canEditProject ||
            !canOperate ||
            isSaving ||
            dockerStatus === null ||
            unavailableReason !== null ||
            !projectContainerPlatformSupported(platform, hostArchitecture)
          }
          onClick={() => void convert()}
        >
          {isSaving ? <Spinner /> : null}
          <T>Use a container</T>
        </Button>
      }
    >
      {unavailableReason === null ? (
        <div className="pb-2">
          <ProjectContainerPlatformFields
            value={platform}
            onChange={setPlatform}
            experimentalDistros={experimentalDistros}
            hostArchitecture={hostArchitecture}
            disabled={isSaving || !canEditProject}
          />
        </div>
      ) : null}
    </SettingsRow>
  );
}

function DockerProjectContainer(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly config: ProjectContainerConfig;
  readonly isConnected: boolean;
  readonly dockerStatus: ProjectContainerDockerStatus | null;
  readonly sharesHostNetwork: boolean;
}) {
  const { environmentId, projectId } = props;
  const snapshot = useProjectContainer(scopeProjectRef(environmentId, projectId));
  const phase = snapshot?.phase ?? null;
  return (
    <>
      <ContainerStatusRow
        environmentId={environmentId}
        projectId={projectId}
        config={props.config}
        isConnected={props.isConnected}
        hostArchitecture={props.dockerStatus?.architecture ?? null}
        unavailableReason={
          props.dockerStatus?.available === false ? props.dockerStatus.reason : null
        }
        phase={phase}
        detail={snapshot?.detail ?? null}
        error={snapshot?.error ?? null}
        image={snapshot?.image ?? null}
      />
      {props.sharesHostNetwork ? null : (
        <PublishedPortsRow
          key={formatPublishedPorts(props.config.publishedPorts)}
          environmentId={environmentId}
          projectId={projectId}
          config={props.config}
          isConnected={props.isConnected}
        />
      )}
      <GitHubSignInRow
        environmentId={environmentId}
        projectId={projectId}
        isConnected={props.isConnected}
        phase={phase}
        githubState={snapshot?.github.state ?? "unknown"}
        githubLogin={snapshot?.github.login ?? null}
      />
      <AgentSignInRows
        environmentId={environmentId}
        claudeSignedIn={
          snapshot?.agents.find((entry) => entry.agent === "claude")?.signedIn ?? null
        }
        codexSignedIn={snapshot?.agents.find((entry) => entry.agent === "codex")?.signedIn ?? null}
      />
      <StopUsingContainerRow
        environmentId={environmentId}
        projectId={projectId}
        isConnected={props.isConnected}
      />
    </>
  );
}

function ContainerStatusRow(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly config: ProjectContainerConfig;
  readonly isConnected: boolean;
  readonly hostArchitecture: ProjectContainerDockerStatus["architecture"];
  readonly unavailableReason: string | null;
  readonly phase: ProjectContainerPhase | null;
  readonly detail: string | null;
  readonly error: string | null;
  readonly image: string | null;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { environmentId, projectId, phase } = props;
  const canOperate = useAtomValue(projectContainerEnvironment.start.permissionAtom(environmentId));
  const start = useAtomCommand(projectContainerEnvironment.start, { reportFailure: false });
  const stop = useAtomCommand(projectContainerEnvironment.stop, { reportFailure: false });
  const rebuild = useAtomCommand(projectContainerEnvironment.rebuild, { reportFailure: false });
  const [pending, setPending] = useState<"start" | "stop" | "rebuild" | null>(null);
  const actions = phase === null ? null : projectContainerActions(phase);
  const disabled = !canOperate || !props.isConnected || pending !== null;

  const run = async (action: "start" | "stop" | "rebuild") => {
    if (action === "rebuild") {
      const confirmed = await confirmDestructive(
        gt`Rebuild this project's container? It is removed and its image is built again, which stops everything running inside it. Files in the project folder, the GitHub sign-in and agent sign-ins are kept.`,
      );
      if (!confirmed) return;
    }
    setPending(action);
    const command = action === "start" ? start : action === "stop" ? stop : rebuild;
    const result = await command({ environmentId, input: { projectId } });
    setPending(null);
    reportCommandFailure(
      action === "start"
        ? gt`Could not start the container`
        : action === "stop"
          ? gt`Could not stop the container`
          : gt`Could not rebuild the container`,
      result,
    );
  };

  const busy = actions?.busy === true || pending === "start" || pending === "rebuild";
  // A running container's detail is a standing note, such as settings waiting for a restart.
  const note = !busy && phase === "running" ? props.detail : null;
  const progress = busy || (props.detail !== null && note === null);
  const problem =
    phase === "unavailable"
      ? (props.unavailableReason ?? props.error)
      : phase === "failed"
        ? props.error
        : null;

  return (
    <SettingsRow
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate">
            <T>Status</T>
          </span>
          <Badge
            size="sm"
            variant={TONE_BADGE[projectContainerPhaseTone(phase)]}
            role="status"
            data-container-phase={phase ?? undefined}
          >
            {phase === null ? <T>Checking…</T> : projectContainerPhaseLabel(phase, messages)}
          </Badge>
        </span>
      }
      description={
        <>
          <span className="block">
            {projectContainerDistroLabel(props.config.distro)} ·{" "}
            {projectContainerArchitectureLabel(
              props.config.architecture,
              props.hostArchitecture,
              messages,
            )}
          </span>
          {props.image !== null ? (
            <code className="block max-w-full truncate font-mono">{props.image}</code>
          ) : null}
        </>
      }
      control={
        actions === null ? null : (
          <div className="flex items-center gap-2">
            {actions.start ? (
              <Button
                size="xs"
                variant="outline"
                disabled={disabled}
                onClick={() => void run("start")}
              >
                {pending === "start" ? <Spinner /> : null}
                {gt({ context: "verb, starts a container" })`Start`}
              </Button>
            ) : null}
            {actions.stop ? (
              <Button
                size="xs"
                variant="outline"
                disabled={disabled}
                onClick={() => void run("stop")}
              >
                {pending === "stop" ? <Spinner /> : null}
                {gt({ context: "verb, stops a container" })`Stop`}
              </Button>
            ) : null}
            {actions.rebuild ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={disabled}
                onClick={() => void run("rebuild")}
              >
                {gt({ context: "verb, rebuilds a container" })`Rebuild`}
              </Button>
            ) : null}
          </div>
        )
      }
    >
      {progress ? (
        // One fixed-height line: the build prints several lines a second.
        <p className="mb-2 flex h-4 min-w-0 items-center gap-2 text-xs text-muted-foreground">
          <Spinner className="size-3 shrink-0" />
          <span className="min-w-0 truncate font-mono">
            {props.detail ??
              (phase !== null && actions?.busy === true
                ? projectContainerPhaseLabel(phase, messages)
                : gt`Working…`)}
          </span>
        </p>
      ) : null}
      {note !== null ? (
        <p className="mb-2 text-xs wrap-anywhere text-muted-foreground">{note}</p>
      ) : null}
      {problem ? (
        <p role="alert" className="mb-2 text-xs whitespace-pre-wrap wrap-anywhere text-destructive">
          {problem}
        </p>
      ) : null}
    </SettingsRow>
  );
}

function PublishedPortsRow(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly config: ProjectContainerConfig;
  readonly isConnected: boolean;
}) {
  const gt = useGT();
  const messages = useMessages();
  const canEditProject = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    reportFailure: false,
  });
  const [text, setText] = useState(() => formatPublishedPorts(props.config.publishedPorts));
  const [isSaving, setIsSaving] = useState(false);
  const parsed = parsePublishedPorts(text);
  const changed = parsed.ok && !samePublishedPorts(parsed.ports, props.config.publishedPorts);

  const save = async () => {
    if (!parsed.ok || !changed) return;
    setIsSaving(true);
    const result = await updateProject({
      environmentId: props.environmentId,
      input: {
        projectId: props.projectId,
        container: { ...props.config, publishedPorts: parsed.ports },
      },
    });
    setIsSaving(false);
    if (result._tag === "Failure") reportProjectFailure(gt`Could not save the ports`, result);
  };

  return (
    <SettingsRow
      title={gt`Published ports`}
      description={gt`Ports a dev server listens on inside the container, reachable at the same number on the machine. A change applies the next time the container starts: it is recreated, which stops everything running inside it.`}
      control={
        <form
          className="flex w-full items-center gap-2 sm:w-auto"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Input
            size="sm"
            font="mono"
            className="w-full sm:w-48"
            aria-label={gt`Published ports`}
            aria-invalid={!parsed.ok}
            placeholder="3000, 5173"
            autoComplete="off"
            spellCheck={false}
            disabled={!canEditProject || isSaving}
            value={text}
            onChange={(event) => setText(event.currentTarget.value)}
          />
          <Button
            type="submit"
            size="xs"
            variant="outline"
            disabled={!props.isConnected || !canEditProject || isSaving || !changed}
          >
            {isSaving ? <Spinner /> : null}
            {gt({ context: "verb, saves ports" })`Save`}
          </Button>
        </form>
      }
    >
      {parsed.ok ? null : (
        <p role="alert" className="mb-2 text-xs text-destructive">
          {publishedPortsProblemMessage(parsed, messages)}
        </p>
      )}
    </SettingsRow>
  );
}

function GitHubSignInRow(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly isConnected: boolean;
  readonly phase: ProjectContainerPhase | null;
  readonly githubState: ProjectContainerGitHubState;
  readonly githubLogin: string | null;
}) {
  const gt = useGT();
  const { environmentId, projectId } = props;
  const canSignIn = useAtomValue(
    projectContainerEnvironment.startGitHubSignIn.permissionAtom(environmentId),
  );
  const startSignIn = useAtomCommand(projectContainerEnvironment.startGitHubSignIn, {
    reportFailure: false,
  });
  const waitForSignIn = useAtomCommand(projectContainerEnvironment.waitForGitHubSignIn, {
    reportFailure: false,
  });
  const cancelSignIn = useAtomCommand(projectContainerEnvironment.cancelGitHubSignIn, {
    reportFailure: false,
  });
  const signOut = useAtomCommand(projectContainerEnvironment.gitHubSignOut, {
    reportFailure: false,
  });
  const [state, setState] = useState<GitHubSignInState>(GITHUB_SIGN_IN_IDLE);
  // Read on unmount and after awaits, where the rendered state may be stale.
  const stateRef = useRef<GitHubSignInState>(GITHUB_SIGN_IN_IDLE);
  const [isSigningOut, setIsSigningOut] = useState(false);
  const dispatch = (event: GitHubSignInEvent) => {
    const next = nextGitHubSignInState(stateRef.current, event);
    stateRef.current = next;
    setState(next);
  };
  const target = { environmentId, input: { projectId } };

  const cancelOnLeave = useStableCallback(() => {
    if (!gitHubSignInPending(stateRef.current)) return;
    stateRef.current = GITHUB_SIGN_IN_IDLE;
    void cancelSignIn({ environmentId, input: { projectId } });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ends the server's pending device sign-in when the panel goes away
  useEffect(() => () => cancelOnLeave(), [cancelOnLeave]);

  const signIn = async () => {
    dispatch({ type: "start" });
    const started = await startSignIn(target);
    if (started._tag !== "Success") {
      dispatch({ type: "start-failed", message: commandFailureMessage(started) });
      return;
    }
    // Cancelled or unmounted while the code was on its way: end the sign-in it started.
    if (stateRef.current.status !== "starting") {
      void cancelSignIn(target);
      return;
    }
    const prompt = started.value;
    dispatch({ type: "prompt", prompt });
    const finished = await waitForSignIn(target);
    dispatch(
      finished._tag === "Success"
        ? { type: "finished", prompt, result: finished.value }
        : { type: "wait-failed", prompt, message: commandFailureMessage(finished) },
    );
  };

  const cancel = () => {
    dispatch({ type: "cancel" });
    void cancelSignIn(target);
  };

  const signOutOfGitHub = async () => {
    const confirmed = await confirmDestructive(
      gt`Sign out of GitHub in this project's container? git and gh inside it lose access to your private repositories until you sign in again.`,
    );
    if (!confirmed) return;
    setIsSigningOut(true);
    const result = await signOut(target);
    setIsSigningOut(false);
    reportCommandFailure(gt`Could not sign out of GitHub`, result);
  };

  const signedIn = props.githubState === "signed-in";
  const containerStarting =
    props.phase === "building" || props.phase === "creating" || props.phase === "starting";
  const waiting = !signedIn && state.status === "waiting" ? state.prompt : null;
  const failure = signedIn
    ? null
    : state.status === "failed"
      ? state.message || gt`GitHub sign-in did not finish. Try again.`
      : state.status === "expired"
        ? gt`The code expired before it was approved. Try again for a new one.`
        : null;

  let description: string;
  let control: ReactNode;
  if (signedIn) {
    description = props.githubLogin
      ? gt`Signed in as ${{ login: props.githubLogin }}`
      : gt`Signed in`;
    control = (
      <Button
        size="xs"
        variant="outline"
        disabled={!canSignIn || !props.isConnected || isSigningOut}
        onClick={() => void signOutOfGitHub()}
      >
        {isSigningOut ? <Spinner /> : null}
        <T>Sign out</T>
      </Button>
    );
  } else if (waiting !== null) {
    description = gt`Approve the sign-in on GitHub with this code.`;
    control = (
      <Button size="xs" variant="ghost" onClick={cancel}>
        <T>Cancel</T>
      </Button>
    );
  } else {
    description =
      state.status === "starting"
        ? containerStarting
          ? gt`Starting the container first. This takes a while when its image is built for the first time.`
          : gt`Asking GitHub for a sign-in code…`
        : props.phase === "running"
          ? gt`Not signed in.`
          : gt`Not signed in. Signing in starts the container.`;
    control = (
      <div className="flex items-center gap-2">
        {state.status === "starting" ? (
          <Button size="xs" variant="ghost" onClick={cancel}>
            <T>Cancel</T>
          </Button>
        ) : null}
        <Button
          size="xs"
          disabled={
            !canSignIn ||
            !props.isConnected ||
            state.status === "starting" ||
            props.phase === "unavailable"
          }
          onClick={() => void signIn()}
        >
          {state.status === "starting" ? <Spinner /> : null}
          {failure !== null ? gt`Try again` : gt`Sign in with GitHub`}
        </Button>
      </div>
    );
  }

  return (
    <SettingsRow
      title={gt`GitHub`}
      description={
        <>
          <span className="block">{description}</span>
          <span className="block">
            <T>
              This sign-in belongs to this project's container only. <code>git</code> and{" "}
              <code>gh</code> inside it use it.
            </T>
          </span>
        </>
      }
      control={control}
    >
      {waiting !== null ? (
        <div className="mb-2 overflow-hidden rounded-xl border border-border">
          <DeviceCodePrompt
            userCode={waiting.userCode}
            verificationUri={waiting.verificationUri}
            expiresAt={waiting.expiresAt}
            className="border-t-0"
          />
        </div>
      ) : null}
      {failure !== null ? (
        <p role="alert" className="mb-2 text-xs whitespace-pre-wrap wrap-anywhere text-destructive">
          {failure}
        </p>
      ) : null}
    </SettingsRow>
  );
}

function AgentSignInRows(props: {
  readonly environmentId: EnvironmentId;
  readonly claudeSignedIn: boolean | null;
  readonly codexSignedIn: boolean | null;
}) {
  const gt = useGT();
  const containers = projectContainerEnvironment.containers({
    environmentId: props.environmentId,
    input: {},
  });
  // Resubscribing makes the server read the shared login folder again.
  const checkAgain = useAtomRefresh(containers);
  return (
    <>
      <SettingsRow
        title={gt`Agent sign-in`}
        description={gt`Shared by every Docker project on this machine. Sign in once from a terminal of any thread in a Docker project: its terminals run inside the container.`}
        control={
          <Button size="xs" variant="ghost" onClick={checkAgain}>
            <T>Check again</T>
          </Button>
        }
      />
      <AgentSignInRow agent="claude" signedIn={props.claudeSignedIn} />
      <AgentSignInRow agent="codex" signedIn={props.codexSignedIn} />
    </>
  );
}

function AgentSignInRow(props: {
  readonly agent: ProjectContainerAgent;
  readonly signedIn: boolean | null;
}) {
  const gt = useGT();
  const command = PROJECT_CONTAINER_AGENT_SIGN_IN_COMMANDS[props.agent];
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1500,
    target: {
      target: "sign-in command",
      unavailableMessage: msg("Clipboard API is unavailable while copying the command."),
      failureMessage: msg("Failed to copy the command to the clipboard."),
    },
  });
  return (
    <SettingsRow
      className="py-2"
      title={
        <span className="flex min-w-0 items-center gap-2">
          <span className="min-w-0 truncate">{PROJECT_CONTAINER_AGENT_NAMES[props.agent]}</span>
          {props.signedIn === null ? null : props.signedIn ? (
            <Badge size="sm" variant="success">
              <T>Signed in</T>
            </Badge>
          ) : (
            <Badge size="sm" variant="outline">
              <T>Not signed in</T>
            </Badge>
          )}
        </span>
      }
      description={
        props.agent === "claude" ? (
          <T>
            Run <code className="font-mono">claude</code> in a terminal, then type{" "}
            <code className="font-mono">/login</code>.
          </T>
        ) : (
          <T>
            Run <code className="font-mono">codex login --device-auth</code> in a terminal, then
            open the link it prints and enter the code.
          </T>
        )
      }
      control={
        <Button
          size="xs"
          variant="ghost"
          aria-label={gt`Copy ${{ command }}`}
          onClick={() => copyToClipboard(command, undefined)}
        >
          {isCopied ? <CheckIcon className="size-3.5" /> : <CopyIcon className="size-3.5" />}
          <code className="font-mono">
            <Var>{command}</Var>
          </code>
        </Button>
      }
    />
  );
}

function StopUsingContainerRow(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly isConnected: boolean;
}) {
  const gt = useGT();
  const canEditProject = useEnvironmentScope(props.environmentId, AuthOrchestrationOperateScope);
  const updateProject = useOrchestrationCommand(projectEnvironment.update, {
    reportFailure: false,
  });
  const [isSaving, setIsSaving] = useState(false);

  const stopUsing = async () => {
    const confirmed = await confirmDestructive(
      gt`Stop running this project in a container? The container is removed, which stops everything running inside it. The project folder and its files stay. New threads run directly on the machine. A thread that already talked to an agent cannot move with it: continue that work in a new thread. The container's GitHub sign-in is kept and comes back if you run the project in a container again.`,
    );
    if (!confirmed) return;
    setIsSaving(true);
    const result = await updateProject({
      environmentId: props.environmentId,
      input: { projectId: props.projectId, container: null },
    });
    setIsSaving(false);
    if (result._tag === "Failure") {
      reportProjectFailure(gt`Could not stop using the container`, result);
    }
  };

  return (
    <SettingsRow
      title={gt`Stop using a container`}
      description={gt`Agents and terminals run directly on the machine again. Files stay where they are.`}
      control={
        <Button
          size="xs"
          variant="destructive-outline"
          disabled={!props.isConnected || !canEditProject || isSaving}
          onClick={() => void stopUsing()}
        >
          {isSaving ? <Spinner /> : null}
          <T>Stop using a container</T>
        </Button>
      }
    />
  );
}
