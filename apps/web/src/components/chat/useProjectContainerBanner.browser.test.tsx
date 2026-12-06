import { RegistryContext } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import {
  EnvironmentId,
  ProjectId,
  ProviderDriverKind,
  type ProjectContainerPhase,
  type ProjectContainerSnapshot,
  type ScopedProjectRef,
} from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import { userEvent } from "vite-plus/test/browser";
import { useEffect } from "react";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { ComposerBannerStack } from "./ComposerBannerStack";
import { useProjectContainerBanner } from "./useProjectContainerBanner";

const mocked = await vi.hoisted(async () => {
  const { Atom } = await import("effect/reactivity");
  const subscription = { reads: 0 };
  return {
    containers: Atom.make<ReadonlyArray<ProjectContainerSnapshot>>([]),
    subscription,
    // Stands in for the containers stream; refreshing it resubscribes.
    subscriptionAtom: Atom.make(() => ++subscription.reads),
    start: vi.fn(() => Promise.resolve({ _tag: "Success", value: { applied: true } })),
  };
});

vi.mock(import("../../state/projectContainers"), async () => {
  const { useAtomValue } = await import("@effect/atom-react");
  return {
    environmentProjectContainersAtom: (() => mocked.containers) as never,
    useProjectContainer: (ref: ScopedProjectRef | null) =>
      useAtomValue(mocked.containers).find((container) => container.projectId === ref?.projectId) ??
      null,
    projectContainerEnvironment: {
      start: mocked.start,
      containers: () => mocked.subscriptionAtom,
    } as never,
  } as never;
});
vi.mock(import("../../state/use-atom-command"), () => ({
  useAtomCommand: (() => mocked.start) as never,
}));

const project = {
  environmentId: EnvironmentId.make("env"),
  id: ProjectId.make("docker-project"),
  workspaceRoot: "/projects/docker",
  container: { distro: "ubuntu", architecture: "native" },
} as unknown as EnvironmentProject;

function snapshot(
  phase: ProjectContainerPhase,
  detail: string | null = null,
  agents: ProjectContainerSnapshot["agents"] = [],
) {
  return [
    {
      projectId: project.id,
      phase,
      detail,
      error: null,
      containerName: null,
      image: null,
      github: { state: "unknown", login: null },
      agents,
      sequence: 0,
    },
  ] satisfies ReadonlyArray<ProjectContainerSnapshot>;
}

const codexSignedOut = [
  { agent: "claude", signedIn: true },
  { agent: "codex", signedIn: false },
] as const satisfies ProjectContainerSnapshot["agents"];

/** Stands in for the chat view: counts its own commits, which a child's update does not cause. */
function ChatViewStandIn({
  onCommit,
  provider,
  onOpenTerminal,
}: {
  readonly onCommit: () => void;
  readonly provider: ProviderDriverKind | null;
  readonly onOpenTerminal: () => void;
}) {
  const { projectContainerBannerItem, projectContainerSendBlockReason } = useProjectContainerBanner(
    project,
    { provider, onOpenTerminal },
  );
  useEffect(() => {
    onCommit();
  });
  return (
    <>
      <ComposerBannerStack
        items={projectContainerBannerItem === null ? [] : [projectContainerBannerItem]}
      />
      <output>{projectContainerSendBlockReason ?? "can send"}</output>
    </>
  );
}

async function renderStandIn(
  initial: ProjectContainerPhase | ReadonlyArray<ProjectContainerSnapshot>,
  provider: ProviderDriverKind | null = null,
) {
  mocked.start.mockClear();
  const registry = AtomRegistry.make();
  registry.set(mocked.containers, typeof initial === "string" ? snapshot(initial) : initial);
  const onCommit = vi.fn();
  const onOpenTerminal = vi.fn();
  const screen = await render(
    <RegistryContext.Provider value={registry}>
      <ChatViewStandIn onCommit={onCommit} provider={provider} onOpenTerminal={onOpenTerminal} />
    </RegistryContext.Provider>,
  );
  const setContainer = (next: ReadonlyArray<ProjectContainerSnapshot>) =>
    act(() => registry.set(mocked.containers, next));
  return { screen, onCommit, onOpenTerminal, setContainer };
}

it("starts a stopped container once per visit, and not again after someone stops it", async () => {
  const { screen, setContainer } = await renderStandIn("stopped");
  await using _screen = screen;

  await expect.element(screen.getByText("Container stopped")).toBeVisible();
  await expect.element(screen.getByText("can send")).toBeVisible();
  expect(mocked.start).toHaveBeenCalledTimes(1);

  await setContainer(snapshot("running"));
  await expect.element(screen.getByText("Container stopped")).not.toBeInTheDocument();
  // Stopped on the server after a stretch of inactivity, the strip says why and offers Start.
  await setContainer(snapshot("stopped", "Stopped after 10 minutes of inactivity."));
  await expect.element(screen.getByText("Container stopped")).toBeVisible();
  await expect
    .element(
      screen.getByText(
        "Stopped after 10 minutes of inactivity. It starts when you send a message.",
      ),
    )
    .toBeVisible();
  await expect.element(screen.getByRole("button", { name: "Start" })).toBeVisible();
  expect(mocked.start).toHaveBeenCalledTimes(1);
});

it("streams build output into the strip without re-rendering the chat view", async () => {
  const { screen, onCommit, setContainer } = await renderStandIn("failed");
  await using _screen = screen;
  expect(mocked.start).not.toHaveBeenCalled();

  await setContainer(snapshot("building", "Step 1/9"));
  await expect.element(screen.getByText("Step 1/9")).toBeVisible();
  await expect.element(screen.getByText("Setting up the container").first()).toBeVisible();
  const commits = onCommit.mock.calls.length;

  await setContainer(snapshot("building", "Step 2/9"));
  await expect.element(screen.getByText("Step 2/9")).toBeVisible();
  expect(onCommit).toHaveBeenCalledTimes(commits);
});

it("says when the selected agent is signed out inside a running container, without holding Send", async () => {
  const codex = ProviderDriverKind.make("codex");
  const { screen, onCommit, onOpenTerminal, setContainer } = await renderStandIn(
    snapshot("running", null, codexSignedOut),
    codex,
  );
  await using _screen = screen;
  const notice = "Codex is not signed in inside this project's container.";

  await expect.element(screen.getByText(notice)).toBeVisible();
  await expect.element(screen.getByText("codex login --device-auth")).toBeVisible();
  await expect.element(screen.getByText("can send")).toBeVisible();

  await userEvent.click(screen.getByRole("button", { name: "Open terminal" }));
  expect(onOpenTerminal).toHaveBeenCalledTimes(1);
  const reads = mocked.subscription.reads;
  await userEvent.click(screen.getByRole("button", { name: "Check again" }));
  await vi.waitFor(() => expect(mocked.subscription.reads).toBe(reads + 1));

  // A snapshot tick that leaves phase and sign-in alone does not re-render the chat view.
  const commits = onCommit.mock.calls.length;
  await setContainer(snapshot("running", "idle", codexSignedOut));
  expect(onCommit).toHaveBeenCalledTimes(commits);

  await setContainer(snapshot("running", "idle", [{ agent: "codex", signedIn: true }]));
  await expect.element(screen.getByText(notice)).not.toBeInTheDocument();
});

it("stays quiet while sign-in is unknown or another agent is selected", async () => {
  const { screen, setContainer } = await renderStandIn(
    snapshot("running"),
    ProviderDriverKind.make("claudeAgent"),
  );
  await using _screen = screen;
  await expect.element(screen.getByText("can send")).toBeVisible();
  expect(screen.getByRole("button", { name: "Check again" }).elements()).toHaveLength(0);

  await setContainer(snapshot("running", null, codexSignedOut));
  expect(screen.getByRole("button", { name: "Check again" }).elements()).toHaveLength(0);

  await setContainer(snapshot("running", null, [{ agent: "claude", signedIn: false }]));
  await expect
    .element(screen.getByText("Claude is not signed in inside this project's container."))
    .toBeVisible();
});
