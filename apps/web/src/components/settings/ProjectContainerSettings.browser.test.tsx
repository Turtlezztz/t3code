import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  type ProjectContainerConfig,
  type ProjectContainerDockerStatus,
  type ProjectContainerSnapshot,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";

type Command =
  | "start"
  | "stop"
  | "rebuild"
  | "startGitHubSignIn"
  | "waitForGitHubSignIn"
  | "cancelGitHubSignIn"
  | "gitHubSignOut"
  | "update";
type Call = { environmentId: EnvironmentId; input: Record<string, unknown> };

const state = vi.hoisted(() => ({
  snapshot: null as ProjectContainerSnapshot | null,
  dockerStatus: null as ProjectContainerDockerStatus | null,
  commands: {} as Record<string, (call: Call) => Promise<unknown>>,
  confirm: (async () => true) as (message: string) => Promise<boolean>,
}));

vi.mock(import("~/state/projectContainers"), async () => {
  const { Atom } = await import("effect/reactivity");
  const command = (name: string) => ({ name, permissionAtom: () => Atom.make(true) });
  return {
    useProjectContainer: () => state.snapshot,
    projectContainerEnvironment: {
      dockerStatus: () => "dockerStatus",
      containers: () => Atom.make(0),
      start: command("start"),
      stop: command("stop"),
      rebuild: command("rebuild"),
      startGitHubSignIn: command("startGitHubSignIn"),
      waitForGitHubSignIn: command("waitForGitHubSignIn"),
      cancelGitHubSignIn: command("cancelGitHubSignIn"),
      gitHubSignOut: command("gitHubSignOut"),
      listRepositories: command("listRepositories"),
      addRepository: command("addRepository"),
    },
  } as never;
});
vi.mock(import("~/state/projects"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    projectEnvironment: { ...actual.projectEnvironment, update: { name: "update" } },
  } as never;
});
vi.mock(import("~/state/use-atom-command"), () => ({
  useAtomCommand: ((command: { name: Command }) => (call: Call) =>
    state.commands[command.name]!(call)) as never,
}));
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: state.dockerStatus,
    error: null,
    isPending: false,
    refresh: () => {},
  })) as never,
}));
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: (() => ({
    environments: [
      {
        environmentId: EnvironmentId.make("local"),
        connection: { phase: "connected" },
        serverConfig: { environment: { platform: { os: "darwin" } } },
      },
    ],
  })) as never,
}));
vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  useEnvironmentSettings: ((_: unknown, selector: (settings: unknown) => unknown) =>
    selector({ ...DEFAULT_SERVER_SETTINGS, dockerExperimentalDistros: false })) as never,
  useClientSettings: ((selector?: (settings: typeof DEFAULT_CLIENT_SETTINGS) => unknown) =>
    selector ? selector(DEFAULT_CLIENT_SETTINGS) : DEFAULT_CLIENT_SETTINGS) as never,
}));
vi.mock(import("~/localApi"), async (original) => ({
  ...(await original()),
  readLocalApi: (() => ({
    dialogs: { confirm: (message: string) => state.confirm(message) },
  })) as never,
}));

import { ProjectContainerSettings } from "./ProjectContainerSettings";

const environmentId = EnvironmentId.make("local");
const projectId = ProjectId.make("project-1");
const ubuntu: ProjectContainerConfig = { distro: "ubuntu", architecture: "native" };
const ok = <A,>(value: A) => Promise.resolve(AsyncResult.success(value));

function member(container: ProjectContainerConfig | null): SidebarProjectGroupMember {
  return {
    id: projectId,
    environmentId,
    title: "Shop",
    workspaceRoot: "/Users/me/t3-projects/shop",
    physicalProjectKey: "local:project-1",
    environmentLabel: "This Mac",
    isScratch: false,
    container,
  } as unknown as SidebarProjectGroupMember;
}

function snapshot(overrides: Partial<ProjectContainerSnapshot>): ProjectContainerSnapshot {
  return {
    projectId,
    phase: "running",
    detail: null,
    error: null,
    containerName: "t3code-shop",
    image: "t3code-project:ubuntu-arm64-1",
    github: { state: "signed-out", login: null },
    agents: [
      { agent: "claude", signedIn: true },
      { agent: "codex", signedIn: false },
    ],
    sequence: 1,
    ...overrides,
  };
}

function setup(input: {
  snapshot?: ProjectContainerSnapshot | null;
  commands?: Partial<Record<Command, (call: Call) => Promise<unknown>>>;
}) {
  state.snapshot = input.snapshot ?? null;
  state.dockerStatus = {
    available: true,
    version: "29.0.0",
    architecture: "arm64",
    reason: null,
    defaultProjectsDirectory: "/Users/me/t3-projects",
  };
  state.confirm = async () => true;
  const calls = Object.fromEntries(
    (
      [
        "start",
        "stop",
        "rebuild",
        "startGitHubSignIn",
        "waitForGitHubSignIn",
        "cancelGitHubSignIn",
        "gitHubSignOut",
        "update",
      ] as const
    ).map((name) => [
      name,
      vi.fn<(call: Call) => Promise<unknown>>(
        input.commands?.[name] ?? (() => ok({ applied: true })),
      ),
    ]),
  ) as Record<Command, ReturnType<typeof vi.fn<(call: Call) => Promise<unknown>>>>;
  state.commands = calls;
  return calls;
}

describe("ProjectContainerSettings", () => {
  it("shows a running container and rebuilds it only after confirmation", async () => {
    const calls = setup({ snapshot: snapshot({}) });
    await using screen = await render(<ProjectContainerSettings members={[member(ubuntu)]} />);

    await expect.element(screen.getByRole("status").first()).toHaveTextContent("Running");
    await expect.element(screen.getByText("t3code-project:ubuntu-arm64-1")).toBeVisible();
    await expect.element(screen.getByText("Ubuntu · Native (arm64)")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Start" })).not.toBeInTheDocument();

    state.confirm = async () => false;
    await userEvent.click(screen.getByRole("button", { name: "Rebuild" }));
    expect(calls.rebuild).not.toHaveBeenCalled();

    state.confirm = async () => true;
    await userEvent.click(screen.getByRole("button", { name: "Rebuild" }));
    await vi.waitFor(() =>
      expect(calls.rebuild).toHaveBeenCalledWith({ environmentId, input: { projectId } }),
    );
  });

  it("shows build progress in place of the lifecycle buttons", async () => {
    setup({ snapshot: snapshot({ phase: "building", detail: "#5 RUN apt-get install -y git" }) });
    await using screen = await render(<ProjectContainerSettings members={[member(ubuntu)]} />);

    await expect.element(screen.getByText("#5 RUN apt-get install -y git")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Stop" })).not.toBeInTheDocument();
    await expect.element(screen.getByRole("button", { name: "Rebuild" })).not.toBeInTheDocument();
  });

  it("shows the device code, and cancels the sign-in when the panel goes away", async () => {
    const calls = setup({
      snapshot: snapshot({}),
      commands: {
        startGitHubSignIn: () =>
          ok({
            userCode: "ABCD-1234",
            verificationUri: "https://github.com/login/device",
            expiresAt: "2026-12-05T10:15:00.000Z",
          }),
        waitForGitHubSignIn: () => new Promise(() => {}),
      },
    });
    await using screen = await render(<ProjectContainerSettings members={[member(ubuntu)]} />);
    await userEvent.click(screen.getByRole("button", { name: "Sign in with GitHub" }));
    await expect.element(screen.getByText("ABCD-1234", { exact: true })).toBeInTheDocument();
    await expect
      .element(screen.getByRole("link", { name: "Copy code & open GitHub" }))
      .toHaveAttribute("href", "https://github.com/login/device");
    expect(calls.waitForGitHubSignIn).toHaveBeenCalledTimes(1);

    await screen.unmount();
    expect(calls.cancelGitHubSignIn).toHaveBeenCalledWith({ environmentId, input: { projectId } });
  });

  it("shows a running container's restart note next to its image", async () => {
    setup({
      snapshot: snapshot({ detail: "Restart the container to apply changed settings." }),
    });
    await using screen = await render(<ProjectContainerSettings members={[member(ubuntu)]} />);

    await expect
      .element(screen.getByText("Restart the container to apply changed settings."))
      .toBeVisible();
    await expect.element(screen.getByText("t3code-project:ubuntu-arm64-1")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Stop" })).toBeVisible();
  });

  it("offers the device-code sign-in command for Codex", async () => {
    setup({ snapshot: snapshot({}) });
    await using screen = await render(<ProjectContainerSettings members={[member(ubuntu)]} />);

    await expect
      .element(screen.getByRole("button", { name: "Copy codex login --device-auth" }))
      .toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Copy claude" })).toBeVisible();
  });

  it("validates published ports before saving them into the container settings", async () => {
    const calls = setup({ snapshot: snapshot({}), commands: { update: () => ok(undefined) } });
    await using screen = await render(<ProjectContainerSettings members={[member(ubuntu)]} />);
    const input = screen.getByRole("textbox", { name: "Published ports" });

    await userEvent.fill(input, "3000, 3000");
    await expect.element(screen.getByText("3000 is listed twice.")).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Save" })).toBeDisabled();

    await userEvent.fill(input, "3000, 5173");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await vi.waitFor(() =>
      expect(calls.update).toHaveBeenCalledWith({
        environmentId,
        input: { projectId, container: { ...ubuntu, publishedPorts: [3000, 5173] } },
      }),
    );
  });

  it("turns a host project into a Docker project and starts it", async () => {
    const calls = setup({ commands: { update: () => ok(undefined) } });
    await using screen = await render(<ProjectContainerSettings members={[member(null)]} />);

    await userEvent.click(screen.getByRole("button", { name: "Use a container" }));
    await vi.waitFor(() =>
      expect(calls.start).toHaveBeenCalledWith({ environmentId, input: { projectId } }),
    );
    expect(calls.update).toHaveBeenCalledWith({
      environmentId,
      input: { projectId, container: { distro: "ubuntu", architecture: "native" } },
    });
    expect(page.getByRole("alert").elements()).toHaveLength(0);
  });
});
