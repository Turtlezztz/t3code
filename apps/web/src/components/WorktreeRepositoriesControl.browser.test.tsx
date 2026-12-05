import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { render } from "../../test/render";
import { WorktreeRepositoriesControl } from "./WorktreeRepositoriesControl";

const refresh = vi.fn();

vi.mock("../hooks/useWorktreeRepositoryChoices", () => ({
  useWorktreeRepositoryChoices: () => ({
    choices: Array.from({ length: 9 }, (_, index) => ({
      repositoryPath: `/work/repo-${index + 1}`,
      name: `repo-${index + 1}`,
    })),
    scopeChoices: ["api", "docs", "web"].map((name) => ({
      repositoryPath: `/work/${name}`,
      name,
      relativePath: name,
    })),
    tracksGitRepositories: true,
    refresh,
  }),
}));

const project = {
  id: ProjectId.make("project"),
  environmentId: EnvironmentId.make("environment"),
  title: "work",
  workspaceRoot: "/work",
  defaultModelSelection: null,
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  scripts: [],
} satisfies EnvironmentProject;

it("focuses the repository filter when the menu opens from the keyboard", async () => {
  await using screen = await render(
    <WorktreeRepositoriesControl
      project={project}
      draftTarget={DraftId.make("draft")}
      offersBaseBranch
    />,
  );

  screen
    .getByRole("button", { name: /^Repositories in the new worktree/ })
    .element()
    .focus();
  await userEvent.keyboard("{Enter}");
  const filter = page.getByPlaceholder("Filter repositories");
  await expect.element(filter).toHaveFocus();
  // A repository may have had its first commit since the folders were read.
  expect(refresh).toHaveBeenCalledOnce();
  await userEvent.keyboard("repo-9");
  await expect.element(filter).toHaveValue("repo-9");
  await expect.element(page.getByRole("menuitemcheckbox")).toHaveTextContent("repo-9");
});

it("limits a new project-folder thread to the folders picked, the first being its cwd", async () => {
  const draftId = DraftId.make("draft-scope");
  useComposerDraftStore
    .getState()
    .setProjectDraftThreadId(scopeProjectRef(project.environmentId, project.id), draftId, {
      threadId: ThreadId.make("thread-scope"),
    });
  const scope = () => useComposerDraftStore.getState().getDraftSession(draftId)?.workspaceScope;
  await using screen = await render(
    <WorktreeRepositoriesControl
      project={project}
      draftTarget={draftId}
      offersBaseBranch={false}
      mode="local"
    />,
  );

  const trigger = screen.getByRole("button", { name: /^Folders this thread works in/ });
  await expect.element(trigger).toHaveTextContent("Whole project");
  await trigger.click();
  await page.getByRole("menuitemcheckbox", { name: "web" }).click();
  await page.getByRole("menuitemcheckbox", { name: /^api/ }).click();
  expect(scope()).toEqual(["/work/web", "/work/api"]);
  await expect.element(trigger).toHaveTextContent("web +1");
  // The thread starts in the folder picked first.
  expect(page.getByRole("menuitemcheckbox", { name: /^web/ }).element().textContent).toBe(
    "webstarts here",
  );

  await page.getByRole("menuitemcheckbox", { name: "Entire project" }).click();
  expect(scope()).toBeUndefined();
  await expect.element(trigger).toHaveTextContent("Whole project");
});

it("calls the whole of a Docker project its container", async () => {
  await using screen = await render(
    <WorktreeRepositoriesControl
      project={{
        ...project,
        container: { image: "ubuntu", architecture: "native" } as never,
      }}
      draftTarget={DraftId.make("draft-container")}
      offersBaseBranch={false}
      mode="local"
    />,
  );

  await expect
    .element(screen.getByRole("button", { name: /^Folders this thread works in/ }))
    .toHaveTextContent("Whole container");
});
