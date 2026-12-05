import { Menu as MenuPrimitive } from "@base-ui/react/menu";
import {
  resolveWorkspaceScopeSelection,
  resolveWorktreeRepositorySelection,
  toggleWorkspaceScope,
  workspaceScopeLabel,
  type WorktreeRepositoryChoice,
} from "@t3tools/client-runtime/state/thread-repositories";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { FolderGitIcon, FoldersIcon } from "lucide-react";
import { T, useGT, useMessages } from "gt-react";
import { Fragment, memo, useState } from "react";

import { type ComposerThreadTarget, useComposerDraftStore } from "../composerDraftStore";
import { useWorktreeRepositoryChoices } from "../hooks/useWorktreeRepositoryChoices";
import {
  rememberWorktreeRepositories,
  setWorktreeBaseBranch,
  useRememberedWorktreeRepositories,
  useWorktreeBaseBranch,
} from "../worktreeRepositoryChoiceStore";
import { cn } from "../lib/utils";
import { ComposerContextLabel } from "./ComposerContextLabel";
import { ComposerControl } from "./chat/ComposerControl";
import { useComposerMenuProps } from "./chat/composerEventScope";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemDetail,
  MenuItemLabel,
  MenuPopup,
  MenuSearchInput,
  MenuSeparator,
  MenuTrigger,
} from "./ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

/** A checklist this long gets a filter. */
const FILTER_ABOVE_CHOICES = 8;

function matchesFilter(choice: WorktreeRepositoryChoice, filter: string): boolean {
  return (
    choice.name.toLowerCase().includes(filter) ||
    (choice.relativePath ?? choice.repositoryPath).toLowerCase().includes(filter)
  );
}

/**
 * Which tracked folders a new thread works in. A worktree thread gets a worktree of each chosen
 * repository, the server's default until the user chooses. A thread in the project folder is
 * limited to the chosen folders, starting in the first; none chosen is the whole project.
 */
export const WorktreeRepositoriesControl = memo(function WorktreeRepositoriesControl(props: {
  project: EnvironmentProject;
  draftTarget: ComposerThreadTarget;
  /** A plain project folder has no branch picker of its own, so the base branch is named here. */
  offersBaseBranch: boolean;
  /** "local" picks the scope of a thread in the project folder. Default: "worktree". */
  mode?: "worktree" | "local";
}) {
  return props.mode === "local" ? (
    <WorkspaceScopeMenu project={props.project} draftTarget={props.draftTarget} />
  ) : (
    <WorktreeRepositoriesMenu
      project={props.project}
      draftTarget={props.draftTarget}
      offersBaseBranch={props.offersBaseBranch}
    />
  );
});

/** The folders a started thread in the project folder was limited to. Read-only. */
export function ThreadWorkspaceScopeLabel(props: {
  project: EnvironmentProject;
  workspaceScope: ReadonlyArray<string>;
}) {
  const gt = useGT();
  const messages = useMessages();
  const label = workspaceScopeLabel(
    {
      selected: props.workspaceScope,
      folders: props.project.trackedFolders ?? [],
      container: props.project.container != null,
    },
    messages,
  );
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span className="flex min-w-0 flex-initial items-center gap-1 px-1.75" />}
        aria-label={gt`Folders this thread works in: ${{ selection: label }}`}
        data-composer-context-control
      >
        <FoldersIcon className="size-3 shrink-0" aria-hidden />
        <ComposerContextLabel>{label}</ComposerContextLabel>
      </TooltipTrigger>
      <TooltipPopup className="max-w-96 break-words">
        {props.workspaceScope.map((path) => (
          <div key={path}>{path}</div>
        ))}
      </TooltipPopup>
    </Tooltip>
  );
}

const WorkspaceScopeMenu = memo(function WorkspaceScopeMenu(props: {
  project: EnvironmentProject;
  draftTarget: ComposerThreadTarget;
}) {
  const composerFloatingLayerProps = useComposerMenuProps();
  const { scopeChoices: choices, refresh } = useWorktreeRepositoryChoices(props.project);
  const chosen = useComposerDraftStore(
    (store) => store.getDraftThread(props.draftTarget)?.workspaceScope,
  );
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  const [filter, setFilter] = useState("");
  const gt = useGT();
  const messages = useMessages();

  // One folder is the whole project already.
  if (choices === null || choices.length < 2) return null;

  const container = props.project.container != null;
  const selection = resolveWorkspaceScopeSelection({ choices, chosen, container }, messages);
  const selected = new Set(selection.selected);
  const choose = (paths: ReadonlyArray<string>) =>
    setDraftThreadContext(props.draftTarget, { workspaceScope: paths });
  const normalizedFilter = filter.trim().toLowerCase();
  const visible =
    normalizedFilter === ""
      ? choices
      : choices.filter((choice) => matchesFilter(choice, normalizedFilter));
  const filterable = choices.length > FILTER_ABOVE_CHOICES;
  const Items = filterable ? MenuPrimitive.List : Fragment;

  const menu = (
    <Menu onOpenChange={(open) => (open ? refresh() : setFilter(""))}>
      <MenuTrigger
        render={<ComposerControl size="xs" />}
        className="min-w-0 flex-initial justify-start"
        aria-label={gt`Folders this thread works in: ${{ selection: selection.label }}`}
        data-composer-context-control
      >
        <FoldersIcon className="size-3 shrink-0" aria-hidden />
        <ComposerContextLabel>{selection.label}</ComposerContextLabel>
      </MenuTrigger>
      <MenuPopup align="start" side="top" {...composerFloatingLayerProps}>
        {filterable ? (
          <MenuSearchInput
            autoFocus
            render={<MenuPrimitive.Input />}
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
            placeholder={gt`Filter folders`}
            aria-label={gt`Filter folders`}
          />
        ) : null}
        <Items>
          <MenuGroup>
            <MenuCheckboxItem
              checked={selection.selected.length === 0}
              closeOnClick={false}
              onCheckedChange={() => choose([])}
            >
              <MenuItemLabel>
                {container ? <T>Entire container</T> : <T>Entire project</T>}
              </MenuItemLabel>
            </MenuCheckboxItem>
          </MenuGroup>
          <MenuSeparator />
          <MenuGroup>
            <MenuGroupLabel>
              <T>Or only these; the thread starts in the first you pick</T>
            </MenuGroupLabel>
            {visible.length === 0 ? (
              <MenuItem disabled>
                <T>No folders match</T>
              </MenuItem>
            ) : null}
            {visible.map((choice) => (
              <MenuCheckboxItem
                key={choice.repositoryPath}
                checked={selected.has(choice.repositoryPath)}
                closeOnClick={false}
                onCheckedChange={(next) =>
                  choose(toggleWorkspaceScope(selection.selected, choice.repositoryPath, next))
                }
              >
                <span className="flex min-w-0 items-baseline gap-2">
                  <MenuItemLabel>{choice.name}</MenuItemLabel>
                  {selection.selected[0] === choice.repositoryPath &&
                  selection.selected.length > 1 ? (
                    <MenuItemDetail>
                      <T>starts here</T>
                    </MenuItemDetail>
                  ) : choice.relativePath !== undefined && choice.relativePath !== choice.name ? (
                    <MenuItemDetail>{choice.relativePath}</MenuItemDetail>
                  ) : null}
                </span>
              </MenuCheckboxItem>
            ))}
          </MenuGroup>
        </Items>
      </MenuPopup>
    </Menu>
  );
  return filterable ? (
    <MenuPrimitive.FilterProvider filter={null}>{menu}</MenuPrimitive.FilterProvider>
  ) : (
    menu
  );
});

const WorktreeRepositoriesMenu = memo(function WorktreeRepositoriesMenu(props: {
  project: EnvironmentProject;
  draftTarget: ComposerThreadTarget;
  offersBaseBranch: boolean;
}) {
  const baseBranch = useWorktreeBaseBranch(props.project);
  const composerFloatingLayerProps = useComposerMenuProps();
  const { choices, refresh } = useWorktreeRepositoryChoices(props.project);
  const drafted = useComposerDraftStore(
    (store) => store.getDraftThread(props.draftTarget)?.worktreeRepositories,
  );
  // A new draft starts from the project's last choice.
  const chosen = useRememberedWorktreeRepositories(props.project) ?? undefined;
  const effective = drafted ?? chosen;
  const setDraftThreadContext = useComposerDraftStore((store) => store.setDraftThreadContext);
  const [filter, setFilter] = useState("");
  const gt = useGT();
  const messages = useMessages();

  if (choices === null || choices.length === 0) return null;

  const selection = resolveWorktreeRepositorySelection({ choices, chosen: effective }, messages);
  const selected = new Set(selection.selected);
  const choose = (paths: ReadonlyArray<string>) => {
    setDraftThreadContext(props.draftTarget, { worktreeRepositories: paths });
    rememberWorktreeRepositories(props.project, paths);
  };
  const normalizedFilter = filter.trim().toLowerCase();
  const visible =
    normalizedFilter === ""
      ? choices
      : choices.filter((choice) => matchesFilter(choice, normalizedFilter));
  const filterable = choices.length > FILTER_ABOVE_CHOICES;
  // Base UI focuses a Menu.List on click open; keep small menus without a filter as they were.
  const Items = filterable ? MenuPrimitive.List : Fragment;

  const menu = (
    <Menu onOpenChange={(open) => (open ? refresh() : setFilter(""))}>
      <MenuTrigger
        render={<ComposerControl size="xs" />}
        className={cn(
          "min-w-0 flex-initial justify-start",
          selection.needsChoice && "text-warning-foreground dark:text-warning-foreground",
        )}
        aria-label={gt`Repositories in the new worktree: ${{ selection: selection.label }}`}
        data-composer-context-control
      >
        <FolderGitIcon className="size-3 shrink-0" aria-hidden />
        <ComposerContextLabel>{selection.label}</ComposerContextLabel>
      </MenuTrigger>
      <MenuPopup align="start" side="top" {...composerFloatingLayerProps}>
        {filterable ? (
          <MenuSearchInput
            autoFocus
            render={<MenuPrimitive.Input />}
            value={filter}
            onChange={(event) => setFilter(event.currentTarget.value)}
            placeholder={gt`Filter repositories`}
            aria-label={gt`Filter repositories`}
          />
        ) : null}
        <Items>
          <MenuGroup>
            <MenuGroupLabel>
              {selection.needsChoice
                ? gt`Choose the repositories this thread works on`
                : gt`Each gets its own worktree on the thread's branch`}
            </MenuGroupLabel>
            {visible.length === 0 ? (
              <MenuItem disabled>
                <T>No repositories match</T>
              </MenuItem>
            ) : null}
            {visible.map((choice) => (
              <MenuCheckboxItem
                key={choice.repositoryPath}
                checked={selected.has(choice.repositoryPath)}
                closeOnClick={false}
                onCheckedChange={(next) =>
                  choose(
                    choices.flatMap((candidate) =>
                      (
                        candidate.repositoryPath === choice.repositoryPath
                          ? next
                          : selected.has(candidate.repositoryPath)
                      )
                        ? [candidate.repositoryPath]
                        : [],
                    ),
                  )
                }
              >
                <span className="flex min-w-0 items-baseline gap-2">
                  <MenuItemLabel>{choice.name}</MenuItemLabel>
                  {choice.relativePath !== undefined && choice.relativePath !== choice.name ? (
                    <MenuItemDetail>{choice.relativePath}</MenuItemDetail>
                  ) : null}
                </span>
              </MenuCheckboxItem>
            ))}
          </MenuGroup>
          {props.offersBaseBranch ? (
            <>
              <MenuSeparator />
              <MenuGroup>
                <MenuGroupLabel>
                  <T>Start from this branch where a repository has it</T>
                </MenuGroupLabel>
                <MenuSearchInput
                  value={baseBranch}
                  onChange={(event) =>
                    setWorktreeBaseBranch(props.project, event.currentTarget.value.trim())
                  }
                  placeholder={gt`Each repository's default branch`}
                  aria-label={gt`Base branch`}
                />
              </MenuGroup>
            </>
          ) : null}
          <MenuSeparator />
          <MenuItem
            closeOnClick={false}
            disabled={selected.size === choices.length}
            onClick={() => choose(choices.map((choice) => choice.repositoryPath))}
          >
            <T>Select all</T>
          </MenuItem>
          <MenuItem
            closeOnClick={false}
            disabled={chosen !== undefined && selected.size === 0}
            onClick={() => choose([])}
          >
            <T>Select none</T>
          </MenuItem>
        </Items>
      </MenuPopup>
    </Menu>
  );
  return filterable ? (
    <MenuPrimitive.FilterProvider filter={null}>{menu}</MenuPrimitive.FilterProvider>
  ) : (
    menu
  );
});
