import { EnvironmentId, ProjectId, type ProjectContainerConfig } from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import { AsyncResult } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import type { SidebarProjectGroupMember } from "../../sidebarProjectGrouping";

const state = vi.hoisted(() => ({
  update: vi.fn<(request: { input: Record<string, unknown> }) => Promise<unknown>>(),
  toast: vi.fn(),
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
vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  useEnvironmentScope: () => true,
  readEnvironmentScope: () => true,
}));
vi.mock(import("~/state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: (() => ({ canReadFiles: false })) as never,
}));
vi.mock(import("~/state/query"), async (original) => ({
  ...(await original()),
  useEnvironmentQuery: (() => ({
    data: null,
    error: null,
    isPending: false,
    refresh: () => {},
  })) as never,
}));
vi.mock(import("~/state/use-atom-query-runner"), () => ({
  useAtomQueryRunner: (() => async () => undefined) as never,
}));
vi.mock(import("~/state/projectContainers"), async () => {
  const { Atom } = await import("effect/reactivity");
  return {
    projectContainerEnvironment: { addRepository: { permissionAtom: () => Atom.make(true) } },
  } as never;
});
vi.mock(import("~/state/use-orchestration-command"), () => ({
  useOrchestrationCommand: (() => state.update) as never,
}));
// No toaster is mounted in these tests; a failure's toast is read at this seam.
vi.mock(import("../ui/toast"), async (original) => {
  const actual = await original();
  return { ...actual, toastManager: { ...actual.toastManager, add: state.toast } };
});

import { ProjectRepositoriesSettings } from "./ProjectRepositoriesSettings";

function member(container: ProjectContainerConfig | null): SidebarProjectGroupMember {
  return {
    id: ProjectId.make("project-1"),
    environmentId: EnvironmentId.make("local"),
    title: "Shop",
    workspaceRoot: "/Users/me/t3-projects/shop",
    physicalProjectKey: "local:project-1",
    environmentLabel: "This Mac",
    isScratch: false,
    trackedFolders: [],
    container,
  } as unknown as SidebarProjectGroupMember;
}

describe("ProjectRepositoriesSettings", () => {
  it("offers Add folder next to Add repository and says when the container sees it", async () => {
    state.update.mockReset();
    await using screen = await render(
      <ProjectRepositoriesSettings
        members={[member({ distro: "ubuntu", architecture: "native" })]}
      />,
    );

    await expect.element(screen.getByRole("button", { name: "Add repository" })).toBeVisible();
    await expect.element(screen.getByRole("button", { name: "Add folder" })).toBeEnabled();
    await expect
      .element(
        screen.getByText(
          "An added folder is shared with the container the next time the container starts.",
        ),
      )
      .toBeVisible();
  });

  it("shows the server's reason when it refuses a folder, and keeps the dialog open", async () => {
    state.toast.mockReset();
    const reason = "/Users/me is too wide to share with the container: it holds your home folder.";
    state.update.mockReset().mockResolvedValue(AsyncResult.failure(Cause.fail(new Error(reason))));
    await using screen = await render(
      <ProjectRepositoriesSettings
        members={[member({ distro: "ubuntu", architecture: "native" })]}
      />,
    );

    await userEvent.click(screen.getByRole("button", { name: "Add folder" }));
    const dialog = page.getByRole("dialog");
    await userEvent.fill(dialog.getByRole("textbox", { name: "Folder path" }), "/Users/me");
    await userEvent.keyboard("{Enter}");

    await vi.waitFor(() =>
      expect(state.toast).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "error",
          title: "Failed to add folder",
          description: reason,
        }),
      ),
    );
    expect(state.update).toHaveBeenCalledWith(
      expect.objectContaining({
        input: { projectId: "project-1", trackFolders: [{ path: "/Users/me", name: "me" }] },
      }),
    );
    await expect.element(dialog).toBeVisible();
  });

  it("keeps Add repository to Docker projects", async () => {
    await using screen = await render(<ProjectRepositoriesSettings members={[member(null)]} />);

    await expect.element(screen.getByRole("button", { name: "Add folder" })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Add repository" }))
      .not.toBeInTheDocument();
  });
});
