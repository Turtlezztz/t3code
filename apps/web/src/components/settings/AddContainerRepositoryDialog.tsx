import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, ProjectContainerRepository, ProjectId } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { LockIcon } from "lucide-react";
import { useEffect, useId, useState } from "react";

import { useStableCallback } from "~/hooks/useStableCallback";
import { m } from "~/i18n/messages";
import { cn } from "../../lib/utils";
import { projectContainerEnvironment, useProjectContainer } from "../../state/projectContainers";
import { useDebouncedValue } from "../../state/queries";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Spinner } from "../ui/spinner";
import { folderNameProblem, repositoryFolderName } from "./ProjectContainerSettings.logic";

type RepositoryList =
  | { readonly status: "loading" }
  | { readonly status: "loaded"; readonly repositories: ReadonlyArray<ProjectContainerRepository> }
  | { readonly status: "failed"; readonly message: string };

const failureText = (result: Parameters<typeof squashAtomCommandFailure>[0]) => {
  const error = squashAtomCommandFailure(result);
  return error instanceof Error ? (thrownErrorMessage(error, m) ?? error.message) : String(error);
};

/** Clones a repository into a Docker project's folder, inside its container. */
export function AddContainerRepositoryDialog(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly onAdded: () => void;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const repositoryId = useId();
  const folderId = useId();
  const searchId = useId();
  const { environmentId, projectId } = props;
  const snapshot = useProjectContainer(scopeProjectRef(environmentId, projectId));
  const signedIn = snapshot?.github.state === "signed-in";
  const listRepositories = useAtomCommand(projectContainerEnvironment.listRepositories, {
    reportFailure: false,
  });
  const addRepository = useAtomCommand(projectContainerEnvironment.addRepository, {
    reportFailure: false,
  });
  const [repository, setRepository] = useState("");
  const [folder, setFolder] = useState("");
  const [search, setSearch] = useState("");
  const [list, setList] = useState<RepositoryList>({ status: "loading" });
  const [isAdding, setIsAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const query = useDebouncedValue(search.trim(), 300);

  const runSearch = useStableCallback(async (text: string, signal: AbortSignal) => {
    setList({ status: "loading" });
    const result = await listRepositories(
      { environmentId, input: { projectId, ...(text === "" ? {} : { query: text }) } },
      { signal },
    );
    if (signal.aborted) return;
    setList(
      result._tag === "Success"
        ? { status: "loaded", repositories: result.value.repositories }
        : { status: "failed", message: failureText(result) },
    );
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs the repository search command for the settled query and aborts the one it replaces
  useEffect(() => {
    if (!signedIn) return;
    const controller = new AbortController();
    void runSearch(query, controller.signal);
    return () => controller.abort();
  }, [query, runSearch, signedIn]);

  const defaultFolder = repositoryFolderName(repository);
  const folderName = folder.trim();
  const folderProblem = folderName === "" ? null : folderNameProblem(folderName);
  const canAdd =
    !isAdding && defaultFolder !== null && folderProblem === null && repository.trim() !== "";

  const add = async () => {
    if (!canAdd) return;
    setIsAdding(true);
    setError(null);
    const result = await addRepository({
      environmentId,
      input: {
        projectId,
        repository: repository.trim(),
        ...(folderName === "" ? {} : { directoryName: folderName }),
      },
    });
    setIsAdding(false);
    if (result._tag === "Success") {
      props.onAdded();
      props.onClose();
      return;
    }
    setError(failureText(result));
  };

  const rowClassName =
    "flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2 py-1.5 text-start outline-none hover:bg-muted/50 focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring";

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        // A clone cannot be stopped halfway, so the dialog stays until it ends.
        if (!open && !isAdding) props.onClose();
      }}
    >
      <DialogPopup>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void add();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>Add repository</T>
            </DialogTitle>
            <DialogDescription>
              <T>
                Cloned into the project folder from inside the container, with its GitHub sign-in.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              {signedIn ? (
                <div className="flex flex-col gap-2">
                  <Label htmlFor={searchId}>
                    <T>Your repositories</T>
                  </Label>
                  <Input
                    id={searchId}
                    type="search"
                    autoComplete="off"
                    spellCheck={false}
                    placeholder={gt`Search by name`}
                    disabled={isAdding}
                    value={search}
                    onChange={(event) => setSearch(event.currentTarget.value)}
                  />
                  <div className="-mx-2 flex max-h-56 min-h-24 flex-col overflow-y-auto">
                    {list.status === "loading" ? (
                      <p
                        role="status"
                        className="flex items-center gap-2 px-2 py-1.5 text-sm text-muted-foreground"
                      >
                        <Spinner className="size-3.5" />
                        <T>Loading repositories…</T>
                      </p>
                    ) : list.status === "failed" ? (
                      <p role="alert" className="px-2 py-1.5 text-sm text-muted-foreground">
                        {list.message}
                      </p>
                    ) : list.repositories.length === 0 ? (
                      <p className="px-2 py-1.5 text-sm text-muted-foreground">
                        {query === "" ? (
                          <T>This account has no repositories yet.</T>
                        ) : (
                          <T>No repositories match.</T>
                        )}
                      </p>
                    ) : (
                      list.repositories.map((entry) => (
                        <button
                          key={entry.nameWithOwner}
                          type="button"
                          disabled={isAdding}
                          aria-pressed={repository === entry.nameWithOwner}
                          className={cn(
                            rowClassName,
                            repository === entry.nameWithOwner && "bg-muted",
                          )}
                          onClick={() => setRepository(entry.nameWithOwner)}
                        >
                          <span className="flex min-w-0 items-center gap-1.5 text-sm">
                            <span className="min-w-0 truncate">{entry.nameWithOwner}</span>
                            {entry.isPrivate ? (
                              <LockIcon
                                aria-label={gt`Private`}
                                className="size-3 shrink-0 text-muted-foreground"
                              />
                            ) : null}
                          </span>
                          {entry.description ? (
                            <span className="min-w-0 truncate text-xs text-muted-foreground">
                              {entry.description}
                            </span>
                          ) : null}
                        </button>
                      ))
                    )}
                  </div>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">
                  <T>
                    Sign in to GitHub in this container to pick from your repositories and clone
                    private ones. Public repositories clone without signing in.
                  </T>
                </p>
              )}
              <div className="flex flex-col gap-2">
                <Label htmlFor={repositoryId}>
                  <T>Repository</T>
                </Label>
                <Input
                  id={repositoryId}
                  font="mono"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={gt`owner/name or a clone URL`}
                  disabled={isAdding}
                  value={repository}
                  onChange={(event) => setRepository(event.currentTarget.value)}
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor={folderId}>
                  <T>Folder name (optional)</T>
                </Label>
                <Input
                  id={folderId}
                  font="mono"
                  autoComplete="off"
                  spellCheck={false}
                  placeholder={defaultFolder ?? ""}
                  aria-invalid={folderProblem !== null}
                  disabled={isAdding}
                  value={folder}
                  onChange={(event) => setFolder(event.currentTarget.value)}
                />
                {folderProblem !== null ? (
                  <p role="alert" className="text-xs text-destructive">
                    {folderProblem === "hidden"
                      ? gt`The folder name cannot start with a dot.`
                      : folderProblem === "dash"
                        ? gt`The folder name cannot start with a dash.`
                        : gt`The folder name must be a single folder, not a path.`}
                  </p>
                ) : null}
              </div>
              {isAdding ? (
                <p
                  role="status"
                  className="flex h-4 min-w-0 items-center gap-2 text-xs text-muted-foreground"
                >
                  <Spinner className="size-3 shrink-0" />
                  <span className="min-w-0 truncate font-mono">
                    {snapshot?.detail ?? gt`Cloning…`}
                  </span>
                </p>
              ) : null}
              {error !== null ? (
                <p
                  role="alert"
                  className="text-xs whitespace-pre-wrap wrap-anywhere text-destructive"
                >
                  {error}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" disabled={isAdding} onClick={props.onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={!canAdd}>
              {isAdding ? <Spinner /> : null}
              <T>Add repository</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
